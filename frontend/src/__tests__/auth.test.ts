// @vitest-environment jsdom
import { JwtVerifier } from 'aws-jwt-verify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  beginDeviceUnlockRecovery,
  beginLogin,
  completeCallback,
  continueDeviceUnlockRecovery,
  getAccessToken,
  logout,
  readTokens,
} from '../auth/auth';
import type { AppConfig } from '../config';

const config: AppConfig = {
  oidcIssuer: 'http://localhost:8080/realms/kb',
  oidcClientId: 'kb-web',
  oidcAuthorizeUrl: 'http://localhost:8080/realms/kb/protocol/openid-connect/auth',
  oidcTokenUrl: 'http://localhost:8080/realms/kb/protocol/openid-connect/token',
  oidcJwksUrl: 'http://localhost:8080/realms/kb/protocol/openid-connect/certs',
  oidcScope: 'openid profile email kb-api',
  oidcLogoutUrl: 'http://localhost:8080/realms/kb/protocol/openid-connect/logout',
  oidcLogoutMode: 'oidc',
  apiUrl: 'http://localhost:8000',
  chatUrl: 'http://localhost:8000/v1/chat',
};

const original = window.location;
let assign: ReturnType<typeof vi.fn>;

beforeEach(() => {
  assign = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { origin: 'http://localhost:8000', search: '', assign },
  });
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: original });
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function target(): URL {
  return new URL(assign.mock.calls[0]?.[0] as string);
}

describe('generic OIDC sign-in', () => {
  it('sends the configured client and scope to the authorize endpoint with PKCE', async () => {
    await beginLogin(config);
    const url = target();
    expect(`${url.origin}${url.pathname}`).toBe(config.oidcAuthorizeUrl);
    expect(url.searchParams.get('client_id')).toBe('kb-web');
    expect(url.searchParams.get('scope')).toBe('openid profile email kb-api');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:8000/callback');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe(sessionStorage.getItem('kb.auth.state'));
  });

  it('logs out with the standard parameters for OIDC providers', () => {
    localStorage.setItem(
      'kb.auth.tokens',
      JSON.stringify({ accessToken: 'a', idToken: 'id-token', refreshToken: 'r', expiresAt: 1 }),
    );
    logout(config);
    const url = target();
    expect(`${url.origin}${url.pathname}`).toBe(config.oidcLogoutUrl);
    expect(url.searchParams.get('client_id')).toBe('kb-web');
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe('http://localhost:8000');
    expect(url.searchParams.get('id_token_hint')).toBe('id-token');
    expect(url.searchParams.has('logout_uri')).toBe(false);
    expect(localStorage.getItem('kb.auth.tokens')).toBeNull();
  });

  it("logs out with Cognito's own parameter in cognito mode", () => {
    logout({ ...config, oidcLogoutMode: 'cognito', oidcLogoutUrl: 'https://kb.auth.test/logout' });
    const url = target();
    expect(url.searchParams.get('logout_uri')).toBe('http://localhost:8000');
    expect(url.searchParams.has('post_logout_redirect_uri')).toBe(false);
    expect(url.searchParams.has('id_token_hint')).toBe(false);
  });

  const expired = { accessToken: 'a', idToken: 'i', refreshToken: 'r', expiresAt: 1 };

  it('refreshes an expired access token and keeps the session in localStorage', async () => {
    localStorage.setItem('kb.auth.tokens', JSON.stringify(expired));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ access_token: 'a2', id_token: 'i2', expires_in: 3600 }),
      ),
    );
    await expect(getAccessToken(config)).resolves.toBe('a2');
    expect(readTokens()).toMatchObject({ accessToken: 'a2', refreshToken: 'r' });
    expect(sessionStorage.getItem('kb.auth.tokens')).toBeNull();
  });

  it('returns to sign-in when the provider rejects the stored refresh token', async () => {
    localStorage.setItem('kb.auth.tokens', JSON.stringify(expired));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 400 })));
    await expect(getAccessToken(config)).rejects.toThrow('Session expired');
    expect(readTokens()).toBeUndefined();
    expect(assign).toHaveBeenCalledWith('http://localhost:8000');
  });

  it('keeps the session when a refresh fails for another reason', async () => {
    localStorage.setItem('kb.auth.tokens', JSON.stringify(expired));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    await expect(getAccessToken(config)).rejects.toThrow('Token exchange failed');
    expect(readTokens()).toMatchObject({ refreshToken: 'r' });
  });
});

describe('device unlock recovery', () => {
  const lockedRecord = JSON.stringify({ format: 'device-unlock-v1' });

  it('uses Cognito logout before starting a new PKCE sign-in and keeps the lock in place', async () => {
    const cognito = { ...config, oidcLogoutMode: 'cognito' } as const;
    localStorage.setItem('kb.auth.tokens', lockedRecord);
    await beginDeviceUnlockRecovery(cognito);
    expect(target().searchParams.get('logout_uri')).toBe(window.location.origin);
    assign.mockClear();

    await continueDeviceUnlockRecovery(cognito);
    expect(target().searchParams.get('code_challenge_method')).toBe('S256');
    expect(target().searchParams.get('state')).toBe(sessionStorage.getItem('kb.auth.state'));
    expect(localStorage.getItem('kb.auth.tokens')).toBe(lockedRecord);
  });

  it('requires fresh provider authentication before replacing a locked session', async () => {
    localStorage.setItem('kb.auth.tokens', lockedRecord);
    let authTime = 1;
    const verify = async (_token: string, options: {
      customJwtCheck: (jwt: { payload: { nonce: string | null; auth_time: number } }) => void;
    }): Promise<void> => {
      options.customJwtCheck({ payload: {
        nonce: sessionStorage.getItem('kb.auth.nonce'), auth_time: authTime,
      } });
    };
    vi.spyOn(JwtVerifier, 'create').mockReturnValue({ verify } as unknown as ReturnType<typeof JwtVerifier.create>);
    vi.stubGlobal('fetch', vi.fn(async () =>
      Response.json({ access_token: 'a', id_token: 'i', refresh_token: 'r', expires_in: 3600 }),
    ));
    const startRecovery = async (): Promise<void> => {
      assign.mockClear();
      await beginDeviceUnlockRecovery(config);
      expect(target().searchParams.get('prompt')).toBe('login');
      window.location.search = `?code=auth-code&state=${target().searchParams.get('state')}`;
    };

    await startRecovery();
    await expect(completeCallback(config)).rejects.toThrow('A fresh sign-in is required');
    expect(localStorage.getItem('kb.auth.tokens')).toBe(lockedRecord);

    await startRecovery();
    authTime = Math.floor(Date.now() / 1000);
    await expect(completeCallback(config)).resolves.toMatchObject({ accessToken: 'a' });
    expect(readTokens()?.refreshToken).toBe('r');
  });
});
