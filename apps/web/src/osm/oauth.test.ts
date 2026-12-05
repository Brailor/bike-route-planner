import { describe, expect, it, vi } from 'vitest';
import { OSM_API_URL, resolveOsmConfig } from './config';
import { OSM_SITE_URL } from './format';
import {
  base64UrlEncode,
  buildAuthorizeUrl,
  clearOsmToken,
  completeOAuthCallback,
  deriveCodeChallenge,
  exchangeCode,
  loadOsmToken,
  OSM_OAUTH_SCOPE,
  parseOAuthCallback,
  randomBase64Url,
  saveOsmToken,
  startOAuthLogin,
} from './oauth';
import { OsmError } from './types';

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => {
      map.delete(k);
    },
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function blockedStorage(): Storage {
  const fail = () => {
    throw new Error('SecurityError');
  };
  return {
    length: 0,
    clear: fail,
    getItem: fail,
    key: fail,
    removeItem: fail,
    setItem: fail,
  };
}

describe('resolveOsmConfig', () => {
  it('defaults to production OSM site and api.openstreetmap.org', () => {
    expect(resolveOsmConfig({})).toEqual({
      siteUrl: OSM_SITE_URL,
      apiUrl: OSM_API_URL,
      clientId: undefined,
    });
  });

  it('points API calls at the sandbox automatically when VITE_OSM_SITE_URL is overridden', () => {
    expect(
      resolveOsmConfig({
        VITE_OSM_SITE_URL: 'https://master.apis.dev.openstreetmap.org/',
        VITE_OSM_CLIENT_ID: '  abc123  ',
      }),
    ).toEqual({
      siteUrl: 'https://master.apis.dev.openstreetmap.org',
      apiUrl: 'https://master.apis.dev.openstreetmap.org',
      clientId: 'abc123',
    });
  });

  it('honours an explicit VITE_OSM_API_URL override', () => {
    expect(
      resolveOsmConfig({
        VITE_OSM_API_URL: 'https://api.example.test/',
      }),
    ).toEqual({
      siteUrl: OSM_SITE_URL,
      apiUrl: 'https://api.example.test',
      clientId: undefined,
    });
  });
});

describe('PKCE helpers', () => {
  it('encodes base64url without +, / or = padding', () => {
    // 0xfb, 0xff, 0xfe -> standard base64 "+//+" -> base64url "-__-" (and 1-byte padding stripped)
    expect(base64UrlEncode(new Uint8Array([0xfb, 0xff, 0xfe]))).toBe('-__-');
    expect(base64UrlEncode(new Uint8Array([0xff]))).toBe('_w');
  });

  it('derives the RFC 7636 Appendix B S256 challenge vector', async () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    await expect(deriveCodeChallenge(verifier)).resolves.toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it('generates a verifier of the requested byte length', () => {
    const v = randomBase64Url(32, (buf) => buf.fill(1));
    expect(v.length).toBe(43);
  });

  it('builds the OSM authorize URL with write_notes scope and S256 challenge', () => {
    const url = new URL(
      buildAuthorizeUrl({
        siteUrl: 'https://master.apis.dev.openstreetmap.org',
        clientId: 'cid-1',
        redirectUri: 'http://localhost:5173/',
        codeChallenge: 'chal',
        state: 'st-1',
      }),
    );
    expect(url.origin).toBe('https://master.apis.dev.openstreetmap.org');
    expect(url.pathname).toBe('/oauth2/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'cid-1',
      redirect_uri: 'http://localhost:5173/',
      scope: OSM_OAUTH_SCOPE,
      code_challenge: 'chal',
      code_challenge_method: 'S256',
      state: 'st-1',
    });
  });
});

describe('parseOAuthCallback', () => {
  it('parses code+state, error descriptions, and ignores unrelated query strings', () => {
    expect(parseOAuthCallback('?code=abc&state=xyz')).toEqual({ code: 'abc', state: 'xyz' });
    expect(parseOAuthCallback('?error=access_denied&error_description=User+cancelled')).toEqual({
      error: 'User cancelled',
    });
    expect(parseOAuthCallback('?error=access_denied')).toEqual({ error: 'access_denied' });
    expect(parseOAuthCallback('?code=only-code')).toBeUndefined();
    expect(parseOAuthCallback('')).toBeUndefined();
  });
});

describe('token storage', () => {
  it('scopes tokens by siteUrl so sandbox and production stay separate', () => {
    const storage = memoryStorage();
    saveOsmToken(OSM_SITE_URL, 'prod-tok', storage);
    saveOsmToken('https://master.apis.dev.openstreetmap.org', 'dev-tok', storage);
    expect(loadOsmToken(OSM_SITE_URL, storage)).toBe('prod-tok');
    expect(loadOsmToken('https://master.apis.dev.openstreetmap.org', storage)).toBe('dev-tok');
    clearOsmToken(OSM_SITE_URL, storage);
    expect(loadOsmToken(OSM_SITE_URL, storage)).toBeUndefined();
    expect(loadOsmToken('https://master.apis.dev.openstreetmap.org', storage)).toBe('dev-tok');
  });

  it('degrades gracefully when browser storage is blocked', () => {
    const storage = blockedStorage();
    expect(loadOsmToken(OSM_SITE_URL, storage)).toBeUndefined();
    expect(() => saveOsmToken(OSM_SITE_URL, 'tok', storage)).not.toThrow();
    expect(() => clearOsmToken(OSM_SITE_URL, storage)).not.toThrow();
  });
});

describe('exchangeCode', () => {
  const baseParams = {
    siteUrl: 'https://master.apis.dev.openstreetmap.org',
    clientId: 'cid-1',
    redirectUri: 'http://localhost:5173/',
    code: 'auth-code',
    codeVerifier: 'verifier-1',
  };

  it('posts form-encoded PKCE params and returns the access token', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ access_token: 'tok-99', token_type: 'Bearer' }), {
        status: 200,
      }),
    );
    const token = await exchangeCode({ ...baseParams, fetchFn });
    expect(token).toBe('tok-99');
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://master.apis.dev.openstreetmap.org/oauth2/token');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/x-www-form-urlencoded' });
    expect(Object.fromEntries(new URLSearchParams(init?.body as string))).toEqual({
      grant_type: 'authorization_code',
      client_id: 'cid-1',
      redirect_uri: 'http://localhost:5173/',
      code: 'auth-code',
      code_verifier: 'verifier-1',
    });
  });

  it('classifies HTTP 400/401 as unauthorized and 429/5xx/network/bad JSON as unavailable', async () => {
    for (const status of [400, 401]) {
      const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }));
      await expect(exchangeCode({ ...baseParams, fetchFn })).rejects.toMatchObject({
        name: 'OsmError',
        kind: 'unauthorized',
      });
    }
    for (const status of [429, 503]) {
      const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }));
      await expect(exchangeCode({ ...baseParams, fetchFn })).rejects.toMatchObject({
        name: 'OsmError',
        kind: 'unavailable',
      });
    }
    const emptyToken = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ access_token: '' }), { status: 200 }));
    await expect(exchangeCode({ ...baseParams, fetchFn: emptyToken })).rejects.toMatchObject({
      kind: 'unavailable',
    });

    const offline = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(exchangeCode({ ...baseParams, fetchFn: offline })).rejects.toBeInstanceOf(
      OsmError,
    );
  });

  it('passes abort errors through untouched', async () => {
    const controller = new AbortController();
    const abortErr = new DOMException('Aborted', 'AbortError');
    controller.abort();
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(abortErr);
    await expect(exchangeCode({ ...baseParams, fetchFn, signal: controller.signal })).rejects.toBe(
      abortErr,
    );
  });
});

describe('startOAuthLogin and completeOAuthCallback', () => {
  const config = resolveOsmConfig({
    VITE_OSM_SITE_URL: 'https://master.apis.dev.openstreetmap.org',
    VITE_OSM_CLIENT_ID: 'cid-1',
  });

  it('completes a round-trip login, verifies state, saves the token and returns flagId', async () => {
    const session = memoryStorage();
    const local = memoryStorage();
    const authUrl = new URL(
      await startOAuthLogin({
        config,
        redirectUri: 'http://localhost:5173/',
        flagId: 'flag-42',
        session,
      }),
    );
    const state = authUrl.searchParams.get('state')!;
    const challenge = authUrl.searchParams.get('code_challenge')!;

    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const sent = new URLSearchParams(init?.body as string);
      // Confirm the verifier sent to /oauth2/token matches the challenge sent to /oauth2/authorize.
      expect(await deriveCodeChallenge(sent.get('code_verifier')!)).toBe(challenge);
      return new Response(JSON.stringify({ access_token: 'live-tok' }), { status: 200 });
    });

    const result = await completeOAuthCallback({
      search: `?code=ok-code&state=${encodeURIComponent(state)}`,
      config,
      session,
      local,
      fetchFn,
    });
    expect(result).toEqual({ token: 'live-tok', flagId: 'flag-42' });
    expect(loadOsmToken(config.siteUrl, local)).toBe('live-tok');

    // Pending auth was consumed once: replaying the same callback is rejected.
    const replay = await completeOAuthCallback({
      search: `?code=ok-code&state=${encodeURIComponent(state)}`,
      config,
      session,
      local,
      fetchFn,
    });
    expect(replay).toEqual({
      error: 'OpenStreetMap sign-in did not match this session. Please try again.',
    });
  });

  it('rejects a mismatched CSRF state without calling the token endpoint', async () => {
    const session = memoryStorage();
    await startOAuthLogin({ config, redirectUri: 'http://localhost:5173/', session });
    const fetchFn = vi.fn<typeof fetch>();
    const result = await completeOAuthCallback({
      search: '?code=ok&state=wrong-state',
      config,
      session,
      local: memoryStorage(),
      fetchFn,
    });
    expect(result).toEqual({
      error: 'OpenStreetMap sign-in did not match this session. Please try again.',
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('returns the error and flagId when the user cancels on OSM', async () => {
    const session = memoryStorage();
    await startOAuthLogin({
      config,
      redirectUri: 'http://localhost:5173/',
      flagId: 'flag-7',
      session,
    });
    const result = await completeOAuthCallback({
      search: '?error=access_denied&error_description=Cancelled',
      config,
      session,
      local: memoryStorage(),
    });
    expect(result).toEqual({ error: 'Cancelled', flagId: 'flag-7' });
  });

  it('returns undefined when the URL is not a callback, and errors cleanly without clientId', async () => {
    expect(await completeOAuthCallback({ search: '', config })).toBeUndefined();
    const unconfigured = resolveOsmConfig({});
    await expect(
      startOAuthLogin({ config: unconfigured, redirectUri: 'http://localhost:5173/' }),
    ).rejects.toMatchObject({ kind: 'bad_request' });

    const session = memoryStorage();
    await startOAuthLogin({ config, redirectUri: 'http://localhost:5173/', session });
    const raw = JSON.parse(session.getItem('brp:osm-oauth-pending')!) as { state: string };
    expect(
      await completeOAuthCallback({
        search: `?code=ok&state=${raw.state}`,
        config: unconfigured,
        session,
      }),
    ).toEqual({ error: 'OpenStreetMap sign-in is not configured.' });
  });
});
