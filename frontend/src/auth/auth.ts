/**
 * Authorization code + PKCE is paired with state and a signature-verified nonce claim.
 * Works with any OpenID Connect provider; Cognito differs only in its logout parameters.
 */
import { JwtVerifier } from 'aws-jwt-verify';

import type { AppConfig } from '../config';
import {
  clearSession,
  getSessionStatus,
  isCurrentSession,
  readActiveSession,
  sessionVersion,
  storeNewSession,
  storeRefreshedSession,
  type TokenSet,
} from './session';

const VERIFIER_KEY = 'kb.auth.codeVerifier';
const STATE_KEY = 'kb.auth.state';
const NONCE_KEY = 'kb.auth.nonce';
const RECOVERY_TIME_KEY = 'kb.auth.recoveryTime';
const RECOVERY_LOGOUT_KEY = 'kb.auth.recoveryLogout';

/** The identity provider answered a token request and refused it. */
class TokenRejectedError extends Error {}

export type { TokenSet } from './session';

type SessionVersion = ReturnType<typeof sessionVersion>;
let pendingRefresh: { version: SessionVersion; request: Promise<string> } | undefined;

type TokenResponse = {
  access_token?: unknown;
  id_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
};

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function randomValue(bytes = 32): string {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return base64Url(data);
}

async function challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(verifier),
  );
  return base64Url(new Uint8Array(digest));
}

function redirectUri(): string {
  return `${window.location.origin}/callback`;
}

function parseTokenResponse(
  payload: TokenResponse,
  existingRefreshToken = '',
): TokenSet {
  if (
    typeof payload.access_token !== 'string' ||
    typeof payload.id_token !== 'string' ||
    typeof payload.expires_in !== 'number'
  ) {
    throw new Error('The identity provider returned an invalid token response');
  }
  const refreshToken =
    typeof payload.refresh_token === 'string'
      ? payload.refresh_token
      : existingRefreshToken;
  return {
    accessToken: payload.access_token,
    idToken: payload.id_token,
    refreshToken,
    expiresAt: Date.now() + payload.expires_in * 1000,
  };
}

async function tokenRequest(
  config: AppConfig,
  params: URLSearchParams,
): Promise<TokenResponse> {
  const response = await fetch(config.oidcTokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: params,
  });
  if (response.status === 400 || response.status === 401) {
    throw new TokenRejectedError('Token exchange failed');
  }
  if (!response.ok) {
    throw new Error('Token exchange failed');
  }
  return (await response.json()) as TokenResponse;
}

export async function beginLogin(config: AppConfig, recovery = false): Promise<void> {
  const codeVerifier = randomValue(64);
  const state = randomValue();
  const nonce = randomValue();
  sessionStorage.setItem(VERIFIER_KEY, codeVerifier);
  sessionStorage.setItem(STATE_KEY, state);
  sessionStorage.setItem(NONCE_KEY, nonce);
  if (recovery) {
    sessionStorage.setItem(RECOVERY_TIME_KEY, String(Math.floor(Date.now() / 1000)));
  } else {
    sessionStorage.removeItem(RECOVERY_TIME_KEY);
  }

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: config.oidcClientId,
    redirect_uri: redirectUri(),
    scope: config.oidcScope,
    code_challenge_method: 'S256',
    code_challenge: await challenge(codeVerifier),
    state,
    nonce,
  });
  if (recovery && config.oidcLogoutMode === 'oidc') params.set('prompt', 'login');
  window.location.assign(
    `${config.oidcAuthorizeUrl}?${params.toString()}`,
  );
}

async function verifyCallbackIdToken(
  config: AppConfig,
  idToken: string,
  nonce: string,
  recoveryTime: string | null,
): Promise<void> {
  const verifier = JwtVerifier.create({
    issuer: config.oidcIssuer,
    audience: config.oidcClientId,
    jwksUri: config.oidcJwksUrl,
  });
  await verifier.verify(idToken, {
    customJwtCheck: ({ payload }) => {
      if (payload.nonce !== nonce) {
        throw new Error('ID token nonce mismatch');
      }
      if (recoveryTime !== null && (
        typeof payload.auth_time !== 'number' || !(payload.auth_time >= Number(recoveryTime))
      )) {
        throw new Error('A fresh sign-in is required to reset device unlock.');
      }
    },
  });
}

export async function completeCallback(config: AppConfig): Promise<TokenSet> {
  const existingSession = sessionVersion();
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const returnedState = params.get('state');
  const expectedState = sessionStorage.getItem(STATE_KEY);
  const codeVerifier = sessionStorage.getItem(VERIFIER_KEY);
  const nonce = sessionStorage.getItem(NONCE_KEY);
  const recoveryTime = sessionStorage.getItem(RECOVERY_TIME_KEY);
  try {
    if (
      code === null ||
      returnedState === null ||
      expectedState === null ||
      codeVerifier === null ||
      nonce === null ||
      returnedState !== expectedState
    ) {
      throw new Error('Invalid authorization callback');
    }
    const response = await tokenRequest(
      config,
      new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: config.oidcClientId,
        code,
        redirect_uri: redirectUri(),
        code_verifier: codeVerifier,
      }),
    );
    const tokens = parseTokenResponse(response);
    await verifyCallbackIdToken(config, tokens.idToken, nonce, recoveryTime);
    storeNewSession(existingSession, tokens, recoveryTime !== null);
    return tokens;
  } finally {
    sessionStorage.removeItem(VERIFIER_KEY);
    sessionStorage.removeItem(STATE_KEY);
    sessionStorage.removeItem(NONCE_KEY);
    sessionStorage.removeItem(RECOVERY_TIME_KEY);
  }
}

export function readTokens(): TokenSet | undefined {
  return readActiveSession()?.tokens;
}

export async function getAccessToken(config: AppConfig): Promise<string> {
  const session = readActiveSession();
  if (session === undefined) {
    throw new Error('Not signed in');
  }
  const { tokens, ...version } = session;
  if (tokens.expiresAt - Date.now() > 5 * 60 * 1000) {
    return tokens.accessToken;
  }
  if (tokens.refreshToken === '') {
    clearTokens();
    throw new Error('Session expired');
  }
  if (pendingRefresh !== undefined && isCurrentSession(pendingRefresh.version)) {
    return pendingRefresh.request;
  }
  const request = refreshAccessToken(config, version, tokens.refreshToken);
  pendingRefresh = { version, request };
  try {
    return await request;
  } finally {
    if (pendingRefresh?.request === request) pendingRefresh = undefined;
  }
}

async function refreshAccessToken(
  config: AppConfig, version: SessionVersion, refreshToken: string,
): Promise<string> {
  let response: TokenResponse;
  try {
    response = await tokenRequest(
      config,
      new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: config.oidcClientId,
        refresh_token: refreshToken,
      }),
    );
  } catch (cause) {
    // A stored refresh token eventually expires or is revoked. Return to the sign-in
    // screen then; a network failure keeps the session so it can be retried.
    if (cause instanceof TokenRejectedError) {
      if (isCurrentSession(version)) {
        clearTokens();
        window.location.assign(window.location.origin);
      }
      throw new Error('Session expired');
    }
    throw cause;
  }
  const refreshed = parseTokenResponse(response, refreshToken);
  await storeRefreshedSession(version, refreshed);
  return refreshed.accessToken;
}

export function clearTokens(): void {
  clearSession();
}

export function logout(config: AppConfig): void {
  const idToken = readTokens()?.idToken;
  clearTokens();
  redirectToLogout(config, idToken);
}

export async function beginDeviceUnlockRecovery(config: AppConfig): Promise<void> {
  if (config.oidcLogoutMode === 'oidc') {
    await beginLogin(config, true);
    return;
  }
  // Cognito's classic hosted UI ignores prompt=login. Clear its browser SSO before
  // authorizing again, and keep the local vault until fresh authentication is verified.
  sessionStorage.setItem(RECOVERY_LOGOUT_KEY, 'true');
  redirectToLogout(config);
}

export async function continueDeviceUnlockRecovery(config: AppConfig): Promise<void> {
  if (sessionStorage.getItem(RECOVERY_LOGOUT_KEY) === null) return;
  sessionStorage.removeItem(RECOVERY_LOGOUT_KEY);
  if (getSessionStatus() === 'locked') await beginLogin(config, true);
}

function redirectToLogout(config: AppConfig, idToken?: string): void {
  const params = new URLSearchParams({ client_id: config.oidcClientId });
  if (config.oidcLogoutMode === 'cognito') {
    params.set('logout_uri', window.location.origin);
  } else {
    params.set('post_logout_redirect_uri', window.location.origin);
    // The hint lets a standard provider end the session without asking to confirm.
    if (idToken !== undefined) params.set('id_token_hint', idToken);
  }
  window.location.assign(`${config.oidcLogoutUrl}?${params.toString()}`);
}
