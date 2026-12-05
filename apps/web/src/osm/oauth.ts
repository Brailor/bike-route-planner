// OAuth 2.0 Authorization Code + PKCE client for OpenStreetMap (`write_notes` scope, ADR 0020).
import type { OsmConfig } from './config';
import { OsmError } from './types';

export const OSM_OAUTH_SCOPE = 'write_notes';
const TOKEN_KEY_PREFIX = 'brp:osm-token:';
const PENDING_AUTH_KEY = 'brp:osm-oauth-pending';

export interface PendingOsmAuth {
  state: string;
  codeVerifier: string;
  redirectUri: string;
  /** Flag whose report panel started the login, so the app can reopen it on return. */
  flagId?: string;
}

/** RFC 7636 base64url without padding. */
export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomBase64Url(
  byteLength = 32,
  fillRandom: (buf: Uint8Array<ArrayBuffer>) => Uint8Array = (buf) => crypto.getRandomValues(buf),
): string {
  return base64UrlEncode(fillRandom(new Uint8Array(byteLength)));
}

/** SHA-256 PKCE code challenge (`S256`) for `verifier`. */
export async function deriveCodeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64UrlEncode(new Uint8Array(digest));
}

export function buildAuthorizeUrl(params: {
  siteUrl: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
}): string {
  const url = new URL('/oauth2/authorize', params.siteUrl);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('scope', OSM_OAUTH_SCOPE);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', params.state);
  return url.toString();
}

export type OAuthCallback = { code: string; state: string } | { error: string };

/** Reads the query string returned by OpenStreetMap after authorization, or `undefined` on a normal load. */
export function parseOAuthCallback(search: string): OAuthCallback | undefined {
  const params = new URLSearchParams(search);
  const error = params.get('error');
  if (error) return { error: params.get('error_description') || error };
  const code = params.get('code');
  const state = params.get('state');
  if (code && state) return { code, state };
  return undefined;
}

/** Exchanges an authorization code + PKCE verifier for an OAuth 2.0 bearer token. */
export async function exchangeCode(params: {
  siteUrl: string;
  clientId: string;
  redirectUri: string;
  code: string;
  codeVerifier: string;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}): Promise<string> {
  const fetchFn = params.fetchFn ?? ((...args) => fetch(...args));
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    code: params.code,
    code_verifier: params.codeVerifier,
  });

  let res: Response;
  try {
    res = await fetchFn(new URL('/oauth2/token', params.siteUrl).toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: params.signal,
    });
  } catch (err) {
    if (params.signal?.aborted) throw err;
    throw new OsmError('OpenStreetMap is not reachable', 'unavailable');
  }

  if (!res.ok) {
    const kind = res.status >= 500 || res.status === 429 ? 'unavailable' : 'unauthorized';
    throw new OsmError(`OpenStreetMap sign-in failed (HTTP ${res.status})`, kind);
  }

  const json = (await res.json().catch(() => undefined)) as { access_token?: unknown } | undefined;
  if (typeof json?.access_token !== 'string' || !json.access_token) {
    throw new OsmError('OpenStreetMap returned an unreadable token response', 'unavailable');
  }
  return json.access_token;
}

const tokenKey = (siteUrl: string) => `${TOKEN_KEY_PREFIX}${siteUrl}`;

export function loadOsmToken(siteUrl: string, storage: Storage = localStorage): string | undefined {
  try {
    return storage.getItem(tokenKey(siteUrl)) || undefined;
  } catch {
    return undefined;
  }
}

export function saveOsmToken(siteUrl: string, token: string, storage: Storage = localStorage) {
  try {
    storage.setItem(tokenKey(siteUrl), token);
  } catch {
    // Blocked storage: token lives in memory for this session only.
  }
}

export function clearOsmToken(siteUrl: string, storage: Storage = localStorage) {
  try {
    storage.removeItem(tokenKey(siteUrl));
  } catch {
    // Nothing to clear when storage is blocked.
  }
}

function savePendingAuth(pending: PendingOsmAuth, storage: Storage) {
  storage.setItem(PENDING_AUTH_KEY, JSON.stringify(pending));
}

function takePendingAuth(storage: Storage): PendingOsmAuth | undefined {
  try {
    const raw = storage.getItem(PENDING_AUTH_KEY);
    storage.removeItem(PENDING_AUTH_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<PendingOsmAuth>;
    if (
      typeof parsed.state === 'string' &&
      typeof parsed.codeVerifier === 'string' &&
      typeof parsed.redirectUri === 'string'
    ) {
      return {
        state: parsed.state,
        codeVerifier: parsed.codeVerifier,
        redirectUri: parsed.redirectUri,
        ...(typeof parsed.flagId === 'string' && { flagId: parsed.flagId }),
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Prepares PKCE + CSRF state, saves them in `sessionStorage`, and returns the OSM authorize URL to navigate to.
 */
export async function startOAuthLogin(params: {
  config: OsmConfig;
  redirectUri: string;
  flagId?: string;
  session?: Storage;
}): Promise<string> {
  if (!params.config.clientId) {
    throw new OsmError('OpenStreetMap sign-in is not configured', 'bad_request');
  }
  const codeVerifier = randomBase64Url(32);
  const state = randomBase64Url(16);
  const codeChallenge = await deriveCodeChallenge(codeVerifier);
  savePendingAuth(
    {
      state,
      codeVerifier,
      redirectUri: params.redirectUri,
      ...(params.flagId !== undefined && { flagId: params.flagId }),
    },
    params.session ?? sessionStorage,
  );
  return buildAuthorizeUrl({
    siteUrl: params.config.siteUrl,
    clientId: params.config.clientId,
    redirectUri: params.redirectUri,
    codeChallenge,
    state,
  });
}

export type CompleteOAuthResult =
  { token: string; flagId?: string } | { error: string; flagId?: string };

/**
 * Finishes an OSM OAuth redirect when `search` carries `?code=...&state=...` or `?error=...`.
 * Returns `undefined` when `search` is not an OAuth callback.
 */
export async function completeOAuthCallback(params: {
  search: string;
  config: OsmConfig;
  session?: Storage;
  local?: Storage;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}): Promise<CompleteOAuthResult | undefined> {
  const callback = parseOAuthCallback(params.search);
  if (!callback) return undefined;

  const pending = takePendingAuth(params.session ?? sessionStorage);
  if ('error' in callback) {
    return {
      error: callback.error,
      ...(pending?.flagId !== undefined && { flagId: pending.flagId }),
    };
  }
  if (!pending || pending.state !== callback.state) {
    return { error: 'OpenStreetMap sign-in did not match this session. Please try again.' };
  }
  if (!params.config.clientId) {
    return { error: 'OpenStreetMap sign-in is not configured.' };
  }

  const token = await exchangeCode({
    siteUrl: params.config.siteUrl,
    clientId: params.config.clientId,
    redirectUri: pending.redirectUri,
    code: callback.code,
    codeVerifier: pending.codeVerifier,
    fetchFn: params.fetchFn,
    signal: params.signal,
  });
  saveOsmToken(params.config.siteUrl, token, params.local ?? localStorage);
  return { token, ...(pending.flagId !== undefined && { flagId: pending.flagId }) };
}
