import { OSM_SITE_URL } from './format';

export const OSM_API_URL = 'https://api.openstreetmap.org';

export interface OsmConfig {
  /** Public site and OAuth 2.0 origin (e.g. https://www.openstreetmap.org or sandbox). */
  siteUrl: string;
  /** API v0.6 origin (https://api.openstreetmap.org in production; same as siteUrl on the sandbox). */
  apiUrl: string;
  /** Public OAuth 2.0 client ID; unset when OSM reporting isn't configured in this build. */
  clientId: string | undefined;
}

const stripTrailingSlash = (url: string) => url.replace(/\/+$/, '');

/**
 * Resolves the OSM endpoints and OAuth client ID from Vite env variables. Setting `VITE_OSM_SITE_URL` to the OSM
 * dev sandbox automatically points API calls there too unless `VITE_OSM_API_URL` overrides it.
 */
export function resolveOsmConfig(
  env: {
    VITE_OSM_SITE_URL?: string;
    VITE_OSM_API_URL?: string;
    VITE_OSM_CLIENT_ID?: string;
  } = import.meta.env,
): OsmConfig {
  const siteUrl = stripTrailingSlash(env.VITE_OSM_SITE_URL?.trim() || OSM_SITE_URL);
  const defaultApiUrl = siteUrl === OSM_SITE_URL ? OSM_API_URL : siteUrl;
  const apiUrl = stripTrailingSlash(env.VITE_OSM_API_URL?.trim() || defaultApiUrl);
  const clientId = env.VITE_OSM_CLIENT_ID?.trim() || undefined;
  return { siteUrl, apiUrl, clientId };
}
