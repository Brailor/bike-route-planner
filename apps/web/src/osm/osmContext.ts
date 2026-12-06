import { createContext } from 'react';
import { resolveOsmConfig, type OsmConfig } from './config';
import { OpenStreetMapReporter } from './openstreetmap/OpenStreetMapReporter';
import type { OsmReporter } from './types';

export interface OsmService {
  config: OsmConfig;
  reporter: OsmReporter;
  token: string | undefined;
  authError: string | undefined;
  /** Set when opened via `http://localhost`: the `http://127.0.0.1` URL OSM requires for local OAuth. */
  loopbackUrl: string | undefined;
  connect: (flagId?: string) => Promise<void>;
  disconnect: () => void;
  clearAuthError: () => void;
}

const defaultConfig = resolveOsmConfig();
const defaultReporter = new OpenStreetMapReporter({
  apiUrl: defaultConfig.apiUrl,
  siteUrl: defaultConfig.siteUrl,
});

/** OpenStreetMap API reporter and OAuth 2.0 session (ADR 0020). */
export const OsmContext = createContext<OsmService>({
  config: defaultConfig,
  reporter: defaultReporter,
  token: undefined,
  authError: undefined,
  loopbackUrl: undefined,
  connect: async () => {},
  disconnect: () => {},
  clearAuthError: () => {},
});
