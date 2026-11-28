import {
  decryptSession,
  encryptSession,
  getDeviceUnlockKey,
  type DeviceCredential,
  type EncryptedSession,
} from './device-credential';

export const SESSION_STORAGE_KEY = 'kb.auth.tokens';

export type TokenSet = {
  accessToken: string;
  idToken: string;
  refreshToken: string;
  expiresAt: number;
};

const LOCK_FORMAT = 'device-unlock-v1';

type LockedRecord = {
  format: typeof LOCK_FORMAT;
  credential: DeviceCredential;
  encrypted: EncryptedSession;
};

type SessionVersion = { raw: string | null; revision: number };
type OpenLock = { raw: string; tokens: TokenSet; key: CryptoKey; record: LockedRecord };
type ActiveSession = SessionVersion & { tokens: TokenSet };
export type SessionStatus = 'signed-out' | 'signed-in' | 'locked' | 'unlocked';

// The single storage slot contains either the legacy tokens or their ciphertext. The
// decrypted tokens and key exist only in the current page while device unlock is open.
let openLock: OpenLock | undefined;
let revision = 0;

export function sessionVersion(): SessionVersion {
  const raw = localStorage.getItem(SESSION_STORAGE_KEY);
  if (openLock !== undefined && openLock.raw !== raw) lockSession();
  return { raw, revision };
}

export function isCurrentSession(version: SessionVersion): boolean {
  return version.raw === localStorage.getItem(SESSION_STORAGE_KEY) && version.revision === revision;
}

function requireCurrentSession(version: SessionVersion): void {
  if (!isCurrentSession(version)) throw new Error('The session changed. Please try again.');
}

function parseRecord(raw: string | null): unknown {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function parseTokens(value: unknown): TokenSet | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const tokens = value as Partial<TokenSet>;
  if (
    typeof tokens.accessToken === 'string' &&
    typeof tokens.idToken === 'string' &&
    typeof tokens.refreshToken === 'string' &&
    typeof tokens.expiresAt === 'number'
  ) return tokens as TokenSet;
  return undefined;
}

function isLockedRecord(value: unknown): value is Partial<LockedRecord> {
  return value !== null && typeof value === 'object' &&
    'format' in value && value.format === LOCK_FORMAT;
}

export function isSavedDeviceLock(raw: string | null): boolean {
  return isLockedRecord(parseRecord(raw));
}

export function getSessionStatus(): SessionStatus {
  const { raw } = sessionVersion();
  if (openLock !== undefined) return 'unlocked';
  const record = parseRecord(raw);
  if (isLockedRecord(record)) return 'locked';
  return parseTokens(record) === undefined ? 'signed-out' : 'signed-in';
}

export function readActiveSession(): ActiveSession | undefined {
  const version = sessionVersion();
  if (openLock !== undefined) return { ...version, tokens: openLock.tokens };
  const record = parseRecord(version.raw);
  if (isLockedRecord(record)) return undefined;
  const tokens = parseTokens(record);
  return tokens === undefined ? undefined : { ...version, tokens };
}

export function storeNewSession(version: SessionVersion, tokens: TokenSet, recovered: boolean): void {
  requireCurrentSession(version);
  if (!recovered && isSavedDeviceLock(version.raw)) {
    throw new Error('Unlock or sign out of the saved session first.');
  }
  localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(tokens));
  lockSession();
}

function writeLockedSession(record: LockedRecord, key: CryptoKey, tokens: TokenSet): void {
  const raw = JSON.stringify(record);
  localStorage.setItem(SESSION_STORAGE_KEY, raw);
  openLock = { raw, tokens, key, record };
}

export async function storeRefreshedSession(version: SessionVersion, tokens: TokenSet): Promise<void> {
  requireCurrentSession(version);
  if (openLock === undefined) {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(tokens));
    return;
  }
  const { key, record } = openLock;
  const encrypted = await encryptSession(key, JSON.stringify(tokens));
  requireCurrentSession(version);
  writeLockedSession({ ...record, encrypted }, key, tokens);
}

export async function enableDeviceUnlock(credential: DeviceCredential, signal: AbortSignal): Promise<void> {
  const session = readActiveSession();
  if (session === undefined || openLock !== undefined) {
    throw new Error('Sign in before enabling device unlock.');
  }
  const key = await getDeviceUnlockKey(credential, signal);
  const encrypted = await encryptSession(key, JSON.stringify(session.tokens));
  signal.throwIfAborted();
  requireCurrentSession(session);
  writeLockedSession({ format: LOCK_FORMAT, credential, encrypted }, key, session.tokens);
  revision += 1;
}

export async function unlockSession(signal: AbortSignal): Promise<void> {
  const version = sessionVersion();
  const value = parseRecord(version.raw);
  if (version.raw === null || !isLockedRecord(value) ||
    typeof value.credential?.id !== 'string' || typeof value.credential.salt !== 'string' ||
    typeof value.encrypted?.iv !== 'string' || typeof value.encrypted.ciphertext !== 'string') {
    throw new Error('The saved session is unavailable. Sign in again to continue.');
  }
  const record: LockedRecord = {
    format: LOCK_FORMAT, credential: value.credential, encrypted: value.encrypted,
  };
  const key = await getDeviceUnlockKey(record.credential, signal);
  const tokens = parseTokens(parseRecord(await decryptSession(key, record.encrypted)));
  if (tokens === undefined) throw new Error('The saved session could not be opened.');
  signal.throwIfAborted();
  requireCurrentSession(version);
  openLock = { raw: version.raw, key, tokens, record };
  revision += 1;
}

export function disableDeviceUnlock(): void {
  const session = readActiveSession();
  if (session === undefined || openLock === undefined) return;
  localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session.tokens));
  lockSession();
}

export function lockSession(): void {
  openLock = undefined;
  revision += 1;
}

export function clearSession(): void {
  lockSession();
  localStorage.removeItem(SESSION_STORAGE_KEY);
}
