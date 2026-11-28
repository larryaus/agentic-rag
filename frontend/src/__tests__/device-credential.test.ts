import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createDeviceCredential,
  decryptSession,
  encryptSession,
  getDeviceUnlockKey,
  isDeviceUnlockAvailable,
} from '../auth/device-credential';

const credentialId = new Uint8Array([251, 255]);
const registration = vi.fn();
const assertion = vi.fn();
const platformAvailable = vi.fn();
const clientCapabilities = vi.fn();

function publicKeyCredential(extensions: AuthenticationExtensionsClientOutputs) {
  return {
    type: 'public-key',
    rawId: credentialId.buffer,
    getClientExtensionResults: () => extensions,
  };
}

beforeEach(() => {
  registration.mockReset().mockResolvedValue(publicKeyCredential({ prf: { enabled: true } }));
  assertion.mockReset().mockResolvedValue(publicKeyCredential({
    prf: { results: { first: new Uint8Array(32).fill(21).buffer } },
  }));
  platformAvailable.mockReset().mockResolvedValue(true);
  clientCapabilities.mockReset().mockResolvedValue({ 'extension:prf': true });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PublicKeyCredential', {
    isUserVerifyingPlatformAuthenticatorAvailable: platformAvailable,
    getClientCapabilities: clientCapabilities,
  });
  vi.stubGlobal('navigator', { credentials: { create: registration, get: assertion } });
});

afterEach(() => vi.unstubAllGlobals());

describe('passkey-based session encryption', () => {
  it('offers setup only in a secure context with a user-verifying platform authenticator', async () => {
    await expect(isDeviceUnlockAvailable()).resolves.toBe(true);
    vi.stubGlobal('isSecureContext', false);
    await expect(isDeviceUnlockAvailable()).resolves.toBe(false);
    vi.stubGlobal('isSecureContext', true);
    platformAvailable.mockResolvedValue(false);
    await expect(isDeviceUnlockAvailable()).resolves.toBe(false);
  });

  it('rejects a passkey provider that cannot supply a PRF key', async () => {
    registration.mockResolvedValue(publicKeyCredential({ prf: { enabled: false } }));
    await expect(createDeviceCredential(new AbortController().signal)).rejects.toMatchObject({
      name: 'NotSupportedError',
    });
  });

  it('registers locally and asks for the matching passkey from a separate gesture', async () => {
    const signal = new AbortController().signal;
    const credential = await createDeviceCredential(signal);

    expect(credential.id).toBe('-_8');
    expect(credential.salt).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(registration).toHaveBeenCalledWith({
      publicKey: expect.objectContaining({
        authenticatorSelection: expect.objectContaining({
          authenticatorAttachment: 'platform',
          residentKey: 'required',
          userVerification: 'required',
        }),
        extensions: { prf: {} },
      }),
      signal,
    });
    expect(assertion).not.toHaveBeenCalled();

    const key = await getDeviceUnlockKey(credential, signal);
    expect(key.extractable).toBe(false);
    expect(assertion).toHaveBeenCalledWith({
      publicKey: expect.objectContaining({
        userVerification: 'required',
        allowCredentials: [{ type: 'public-key', id: credentialId, transports: ['internal'] }],
        extensions: { prf: { eval: { first: Buffer.from(credential.salt, 'base64url') } } },
      }),
      signal,
    });
  });

  it('rejects an assertion from a different passkey', async () => {
    const signal = new AbortController().signal;
    const credential = await createDeviceCredential(signal);
    assertion.mockResolvedValue({
      ...publicKeyCredential({ prf: { results: { first: new ArrayBuffer(32) } } }),
      rawId: new Uint8Array([1, 2]).buffer,
    });
    await expect(getDeviceUnlockKey(credential, signal)).rejects.toMatchObject({
      name: 'NotAllowedError',
    });
  });

  it('rejects a malformed PRF output even if the passkey was verified', async () => {
    const signal = new AbortController().signal;
    const credential = await createDeviceCredential(signal);
    assertion.mockResolvedValue(publicKeyCredential({
      prf: { results: { first: new ArrayBuffer(16) } },
    }));
    await expect(getDeviceUnlockKey(credential, signal)).rejects.toMatchObject({
      name: 'NotSupportedError',
    });
  });

  it('reads the session only with the original key and uses a fresh IV for each write', async () => {
    const signal = new AbortController().signal;
    const credential = await createDeviceCredential(signal);
    const key = await getDeviceUnlockKey(credential, signal);
    const session = '{"refreshToken":"private-token"}';
    const encrypted = await encryptSession(key, session);
    const nextWrite = await encryptSession(key, session);
    expect(nextWrite.iv).not.toBe(encrypted.iv);
    expect(encrypted.ciphertext).not.toContain('private-token');
    await expect(decryptSession(key, encrypted)).resolves.toBe(session);

    assertion.mockResolvedValue(publicKeyCredential({
      prf: { results: { first: new Uint8Array(32).fill(22).buffer } },
    }));
    const wrongKey = await getDeviceUnlockKey(credential, signal);
    await expect(decryptSession(wrongKey, encrypted)).rejects.toMatchObject({
      name: 'OperationError',
    });
  });
});
