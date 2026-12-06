import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePlanner } from '../state/store';
import { resolveOsmConfig, type OsmConfig } from './config';
import {
  clearOsmToken,
  completeOAuthCallback,
  loadOsmToken,
  loopbackRedirectUrl,
  osmTokenStorageKey,
  startOAuthLogin,
} from './oauth';
import { OpenStreetMapReporter } from './openstreetmap/OpenStreetMapReporter';
import { OsmContext, type OsmService } from './osmContext';
import { OsmError, type OsmReporter } from './types';

export interface PopupTab {
  location: { href: string };
  close: () => void;
}

export interface OsmProviderProps {
  children: ReactNode;
  config?: OsmConfig;
  reporter?: OsmReporter;
  /** Override for tests instead of calling `window.open('', '_blank')`. */
  openTab?: () => PopupTab | null;
  /** Same-tab fallback when `openTab` is blocked by the browser. */
  navigate?: (url: string) => void;
  /** Override for tests instead of calling `window.close()` in the OAuth callback tab. */
  closeTab?: () => void;
  /** Override for tests instead of reading `window.location`. */
  location?: Pick<Location, 'protocol' | 'hostname' | 'port' | 'origin' | 'pathname'>;
  fetchFn?: typeof fetch;
}

type CallbackNotice = { kind: 'connected' } | { kind: 'error'; message: string };

/**
 * Provides the OpenStreetMap reporter and manages the browser's OAuth 2.0 PKCE token (`write_notes`, ADR 0020).
 * Opens OAuth sign-in in a new tab so the current route and draft note stay intact; picks up the saved token
 * across tabs via the `storage` event.
 */
export function OsmProvider({
  children,
  config: configProp,
  reporter: reporterProp,
  openTab = () => window.open('', '_blank'),
  navigate = (url) => window.location.assign(url),
  closeTab = () => window.close(),
  location: locationProp,
  fetchFn,
}: OsmProviderProps) {
  const config = useMemo(() => configProp ?? resolveOsmConfig(), [configProp]);
  const reporter = useMemo(
    () =>
      reporterProp ??
      new OpenStreetMapReporter({
        apiUrl: config.apiUrl,
        siteUrl: config.siteUrl,
        fetchFn,
      }),
    [reporterProp, config.apiUrl, config.siteUrl, fetchFn],
  );
  const [token, setToken] = useState<string | undefined>(() => loadOsmToken(config.siteUrl));
  const [authError, setAuthError] = useState<string | undefined>();
  const [callbackNotice, setCallbackNotice] = useState<CallbackNotice | undefined>();

  const loc = locationProp ?? window.location;
  const loopbackUrl = loopbackRedirectUrl(loc);

  // Sync token changes made by the OAuth callback tab (or another tab disconnecting).
  useEffect(() => {
    const key = osmTokenStorageKey(config.siteUrl);
    const onStorage = (e: StorageEvent) => {
      if (e.key !== key) return;
      setToken(e.newValue || undefined);
      if (e.newValue) setAuthError(undefined);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [config.siteUrl]);

  useEffect(() => {
    const search = window.location.search;
    if (!search) return;
    const controller = new AbortController();
    completeOAuthCallback({ search, config, fetchFn, signal: controller.signal })
      .then((result) => {
        if (!result || controller.signal.aborted) return;
        // Strip `?code=...&state=...` or `?error=...` so reloading doesn't replay the callback.
        window.history.replaceState({}, '', `${window.location.pathname}${window.location.hash}`);
        if ('token' in result) {
          setToken(result.token);
          setAuthError(undefined);
          if (result.openedInNewTab) {
            setCallbackNotice({ kind: 'connected' });
            closeTab();
          } else if (result.flagId) {
            usePlanner.getState().openOsmReport(result.flagId);
          }
        } else {
          setAuthError(result.error);
          if (result.openedInNewTab) {
            setCallbackNotice({ kind: 'error', message: result.error });
          } else if (result.flagId) {
            usePlanner.getState().openOsmReport(result.flagId);
          }
        }
      })
      .catch(() => {
        // Only AbortError reaches here; completeOAuthCallback turns other failures into `{ error }`.
      });
    return () => controller.abort();
  }, [config, fetchFn, closeTab]);

  const connect = useCallback(
    async (flagId?: string) => {
      setAuthError(undefined);
      if (loopbackUrl) {
        setAuthError(`Open the app at ${loopbackUrl} to sign in with OpenStreetMap.`);
        return;
      }
      // Open the tab synchronously inside the click gesture so popup blockers allow it.
      const tab = openTab();
      try {
        const redirectUri = `${loc.origin}${loc.pathname}`;
        const url = await startOAuthLogin({
          config,
          redirectUri,
          flagId,
          openedInNewTab: Boolean(tab),
        });
        if (tab) tab.location.href = url;
        else navigate(url);
      } catch (err: unknown) {
        tab?.close();
        setAuthError(
          err instanceof OsmError ? err.message : 'Could not start OpenStreetMap sign-in.',
        );
      }
    },
    [config, loc.origin, loc.pathname, loopbackUrl, navigate, openTab],
  );

  const disconnect = useCallback(() => {
    clearOsmToken(config.siteUrl);
    setToken(undefined);
  }, [config.siteUrl]);

  const clearAuthError = useCallback(() => setAuthError(undefined), []);

  const value = useMemo<OsmService>(
    () => ({
      config,
      reporter,
      token,
      authError,
      loopbackUrl,
      connect,
      disconnect,
      clearAuthError,
    }),
    [config, reporter, token, authError, loopbackUrl, connect, disconnect, clearAuthError],
  );

  if (callbackNotice) {
    return (
      <div className="login">
        <div className="login__form">
          <h1>OpenStreetMap</h1>
          {callbackNotice.kind === 'connected' ? (
            <p>Connected to OpenStreetMap. You can close this tab and return to Route Planner.</p>
          ) : (
            <p className="status status--error" role="alert">
              {callbackNotice.message}
            </p>
          )}
          <button type="button" className="button" onClick={() => setCallbackNotice(undefined)}>
            Open Route Planner here
          </button>
        </div>
      </div>
    );
  }

  return <OsmContext.Provider value={value}>{children}</OsmContext.Provider>;
}
