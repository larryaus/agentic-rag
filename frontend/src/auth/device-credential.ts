export type DeviceCredential = { id: string; salt: string };
export type EncryptedSession = { iv: string; ciphertext: string };

function encode(bytes: Uint8Array): string {
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function randomBytes(length = 32): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(length));
}

export async function isDeviceUnlockAvailable(): Promise<boolean> {
  if (
    !globalThis.isSecureContext ||
    typeof PublicKeyCredential === 'undefined' ||
    navigator.credentials === undefined ||
    crypto.subtle === undefined
  ) {
    return false;
  }
  try {
    if (!(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())) {
      return false;
    }
    const capabilities = await PublicKeyCredential.getClientCapabilities?.();
    // Older browsers may implement PRF without this capability probe.
    return capabilities?.['extension:prf'] !== false;
  } catch {
    return false;
  }
}

function requirePublicKeyCredential(result: Credential | null): PublicKeyCredential {
  if (result?.type !== 'public-key') {
    throw new DOMException('No passkey was returned.', 'NotAllowedError');
  }
  return result as PublicKeyCredential;
}

export async function createDeviceCredential(signal: AbortSignal): Promise<DeviceCredential> {
  signal.throwIfAborted();
  const credential = requirePublicKeyCredential(await navigator.credentials.create({
    publicKey: {
      rp: { name: 'Knowledge Base Assistant' },
      user: { id: randomBytes(), name: 'Device unlock', displayName: 'Device unlock' },
      challenge: randomBytes(),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        requireResidentKey: true,
        residentKey: 'required',
        userVerification: 'required',
      },
      extensions: { prf: {} },
    },
    signal,
  }));
  signal.throwIfAborted();
  if (credential.getClientExtensionResults().prf?.enabled !== true) {
    throw new DOMException(
      'This passkey provider cannot protect an app session.', 'NotSupportedError',
    );
  }
  return { id: encode(new Uint8Array(credential.rawId)), salt: encode(randomBytes()) };
}

export async function getDeviceUnlockKey(
  credential: DeviceCredential,
  signal: AbortSignal,
): Promise<CryptoKey> {
  signal.throwIfAborted();
  const assertion = requirePublicKeyCredential(await navigator.credentials.get({
    publicKey: {
      challenge: randomBytes(),
      allowCredentials: [{ type: 'public-key', id: decode(credential.id), transports: ['internal'] }],
      userVerification: 'required',
      extensions: { prf: { eval: { first: decode(credential.salt) } } },
    },
    signal,
  }));
  signal.throwIfAborted();
  if (encode(new Uint8Array(assertion.rawId)) !== credential.id) {
    throw new DOMException('The returned passkey does not match this session.', 'NotAllowedError');
  }
  const keyBytes = assertion.getClientExtensionResults().prf?.results?.first;
  if (keyBytes?.byteLength !== 32) {
    throw new DOMException(
      'This passkey provider cannot unlock this app session.', 'NotSupportedError',
    );
  }
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  signal.throwIfAborted();
  return key;
}

export async function encryptSession(key: CryptoKey, data: string): Promise<EncryptedSession> {
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, key, new TextEncoder().encode(data),
  );
  return { iv: encode(iv), ciphertext: encode(new Uint8Array(ciphertext)) };
}

export async function decryptSession(key: CryptoKey, value: EncryptedSession): Promise<string> {
  const data = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decode(value.iv) }, key, decode(value.ciphertext),
  );
  return new TextDecoder().decode(data);
}
