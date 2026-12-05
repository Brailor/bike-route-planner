import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePlanner } from '../state/store';
import { resolveOsmConfig, type OsmConfig } from './config';
import { clearOsmToken, completeOAuthCallback, loadOsmToken, startOAuthLogin } from './oauth';
import { OpenStreetMapReporter } from './openstreetmap/OpenStreetMapReporter';
import { OsmContext, type OsmService } from './osmContext';
import { OsmError, type OsmReporter } from './types';

export interface OsmProviderProps {
  children: ReactNode;
  config?: OsmConfig;
  reporter?: OsmReporter;
  /** Override for tests instead of calling `window.location.assign`. */
  navigate?: (url: string) => void;
  fetchFn?: typeof fetch;
}

/**
 * Provides the OpenStreetMap reporter and manages the browser's OAuth 2.0 PKCE token (`write_notes`, ADR 0020).
 * On mount, finishes any `?code=...&state=...` redirect from OSM and cleans the URL query string.
 */
export function OsmProvider({
  children,
  config: configProp,
  reporter: reporterProp,
  navigate = (url) => window.location.assign(url),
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
        } else {
          setAuthError(result.error);
        }
        if (result.flagId) usePlanner.getState().openOsmReport(result.flagId);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        window.history.replaceState({}, '', `${window.location.pathname}${window.location.hash}`);
        setAuthError(err instanceof OsmError ? err.message : 'OpenStreetMap sign-in failed.');
      });
    return () => controller.abort();
  }, [config, fetchFn]);

  const connect = useCallback(
    async (flagId?: string) => {
      setAuthError(undefined);
      try {
        const redirectUri = `${window.location.origin}${window.location.pathname}`;
        const url = await startOAuthLogin({ config, redirectUri, flagId });
        navigate(url);
      } catch (err: unknown) {
        setAuthError(
          err instanceof OsmError ? err.message : 'Could not start OpenStreetMap sign-in.',
        );
      }
    },
    [config, navigate],
  );

  const disconnect = useCallback(() => {
    clearOsmToken(config.siteUrl);
    setToken(undefined);
  }, [config.siteUrl]);

  const clearAuthError = useCallback(() => setAuthError(undefined), []);

  const value = useMemo<OsmService>(
    () => ({ config, reporter, token, authError, connect, disconnect, clearAuthError }),
    [config, reporter, token, authError, connect, disconnect, clearAuthError],
  );

  return <OsmContext.Provider value={value}>{children}</OsmContext.Provider>;
}
