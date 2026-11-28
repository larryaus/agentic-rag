// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getAccessToken, readTokens } from '../auth/auth';
import { App } from '../App';
import type { AppConfig } from '../config';

const mocks = vi.hoisted(() => ({
  isDeviceUnlockAvailable: vi.fn(),
  createDeviceCredential: vi.fn(),
  getDeviceUnlockKey: vi.fn(),
  encryptSession: vi.fn(),
  decryptSession: vi.fn(),
}));
vi.mock('../auth/device-credential', () => mocks);
vi.mock('../config', () => ({ loadConfig: () => config }));
vi.mock('../components/AppShell', () => ({ AppShell: MockAppShell }));

function MockAppShell(props: {
  deviceUnlockControls?: React.ReactNode;
  initialSessionId?: string;
  onSessionChange?: (id: string) => void;
}): React.JSX.Element {
  const [sessionId, setSessionId] = useState(props.initialSessionId);
  return (
    <main>
      <p>Private conversation</p>
      <button onClick={() => {
        setSessionId('saved');
        props.onSessionChange?.('saved');
      }}>Open saved conversation</button>
      {sessionId === 'saved' ? <p>Saved conversation content</p> : null}
      {props.deviceUnlockControls}
    </main>
  );
}

const config: AppConfig = {
  oidcIssuer: 'https://auth.test',
  oidcClientId: 'client',
  oidcAuthorizeUrl: 'https://auth.test/authorize',
  oidcTokenUrl: 'https://auth.test/token',
  oidcJwksUrl: 'https://auth.test/jwks',
  oidcScope: 'openid kb-api/access',
  oidcLogoutUrl: 'https://auth.test/logout',
  oidcLogoutMode: 'cognito',
  apiUrl: 'https://api.test',
  chatUrl: 'https://chat.test',
};

const storageKey = 'kb.auth.tokens';
const credential = { id: 'credential', salt: 'salt' };
const originalLocation = window.location;
const assign = vi.fn();

function seedSession(expiresAt = Date.now() + 3_600_000): void {
  localStorage.setItem(storageKey, JSON.stringify({
    accessToken: 'secret-access', idToken: 'secret-id', refreshToken: 'secret-refresh', expiresAt,
  }));
}

beforeEach(() => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { origin: 'https://kb.test', assign },
  });
  mocks.isDeviceUnlockAvailable.mockResolvedValue(true);
  mocks.createDeviceCredential.mockResolvedValue(credential);
  mocks.getDeviceUnlockKey.mockResolvedValue({});
  const encrypted = new Map<string, string>();
  mocks.encryptSession.mockImplementation(async (_key: unknown, data: string) => {
    const ciphertext = `opaque-${encrypted.size}`;
    encrypted.set(ciphertext, data);
    return { iv: 'iv', ciphertext };
  });
  mocks.decryptSession.mockImplementation(async (_key: unknown, value: { ciphertext: string }) =>
    encrypted.get(value.ciphertext),
  );
  seedSession();
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

async function enableDeviceUnlock(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'Enable device unlock' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm device unlock' }));
  await screen.findByRole('button', { name: 'Lock now' });
}

it('encrypts an opted-in session and requires verification after backgrounding', async () => {
  render(<App />);
  await enableDeviceUnlock();
  expect(localStorage.getItem(storageKey)).not.toContain('secret-');
  expect(await getAccessToken(config)).toBe('secret-access');

  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  expect(screen.queryByText('Private conversation')).not.toBeInTheDocument();
  await expect(getAccessToken(config)).rejects.toThrow();

  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  mocks.getDeviceUnlockKey.mockRejectedValueOnce(new DOMException('Canceled', 'NotAllowedError'));
  fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(readTokens()).toBeUndefined();

  fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
  expect(await screen.findByText('Private conversation')).toBeInTheDocument();
  expect(await getAccessToken(config)).toBe('secret-access');
  fireEvent.click(screen.getByRole('button', { name: 'Turn off device unlock' }));
  expect(localStorage.getItem(storageKey)).toContain('secret-refresh');
});

it('keeps the opt-in off when the device check fails and offers recovery when locked', async () => {
  const firstRender = render(<App />);
  mocks.getDeviceUnlockKey.mockRejectedValueOnce(new Error('Device refused verification'));
  fireEvent.click(await screen.findByRole('button', { name: 'Enable device unlock' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm device unlock' }));
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(await getAccessToken(config)).toBe('secret-access');

  fireEvent.click(screen.getByRole('button', { name: 'Confirm device unlock' }));
  await screen.findByRole('button', { name: 'Lock now' });
  fireEvent.click(screen.getByRole('button', { name: 'Lock now' }));
  firstRender.unmount();
  render(<App />);
  expect(screen.queryByText('Private conversation')).not.toBeInTheDocument();
  const stored = localStorage.getItem(storageKey);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
  expect(localStorage.getItem(storageKey)).toBe(stored);
  expect(readTokens()).toBeUndefined();
  expect(assign).toHaveBeenCalledWith('https://auth.test/logout?client_id=client&logout_uri=https%3A%2F%2Fkb.test');
  await screen.findByRole('button', { name: 'Unlock' });
});

it('cannot publish a refresh that finishes after the session locks', async () => {
  seedSession(1);
  render(<App />);
  await enableDeviceUnlock();
  const stored = localStorage.getItem(storageKey);
  let finish!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; })));
  const accessToken = getAccessToken(config);
  fireEvent.click(screen.getByRole('button', { name: 'Lock now' }));
  finish(Response.json({ access_token: 'new-access', id_token: 'new-id', expires_in: 3600 }));
  await expect(accessToken).rejects.toThrow();
  expect(localStorage.getItem(storageKey)).toBe(stored);
  expect(readTokens()).toBeUndefined();
});

it('keeps refreshed tokens encrypted and restores them after unlocking again', async () => {
  seedSession(1);
  render(<App />);
  await enableDeviceUnlock();
  const fetch = vi.fn(async () =>
    Response.json({ access_token: 'new-access', id_token: 'new-id', expires_in: 3600 }),
  );
  vi.stubGlobal('fetch', fetch);
  await expect(Promise.all([getAccessToken(config), getAccessToken(config)]))
    .resolves.toEqual(['new-access', 'new-access']);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(storageKey)).not.toContain('new-access');
  fireEvent.click(screen.getByRole('button', { name: 'Lock now' }));
  fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
  await screen.findByText('Private conversation');
  expect(readTokens()).toMatchObject({ accessToken: 'new-access', refreshToken: 'secret-refresh' });
});

it('discards retained conversation state when another tab replaces the locked session', async () => {
  render(<App />);
  await enableDeviceUnlock();
  fireEvent.click(screen.getByRole('button', { name: 'Open saved conversation' }));
  expect(screen.getByText('Saved conversation content')).toBeInTheDocument();
  const oldValue = localStorage.getItem(storageKey);
  const newValue = JSON.stringify({
    accessToken: 'another-user', idToken: 'id', refreshToken: 'refresh', expiresAt: 1,
  });
  localStorage.setItem(storageKey, newValue);
  fireEvent(window, new StorageEvent('storage', { key: storageKey, oldValue, newValue }));
  expect(screen.queryByText('Saved conversation content')).not.toBeInTheDocument();
  expect(readTokens()?.accessToken).toBe('another-user');
});
