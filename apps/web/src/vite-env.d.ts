/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** ArcGIS Location Platform API key for satellite tiles (ADR 0009); without it, no satellite background. */
  readonly VITE_ESRI_API_KEY?: string;
  /** OpenStreetMap public OAuth 2.0 client ID for filing notes (ADR 0020). */
  readonly VITE_OSM_CLIENT_ID?: string;
  /** Optional OSM site/OAuth origin override (set to https://master.apis.dev.openstreetmap.org for sandbox testing). */
  readonly VITE_OSM_SITE_URL?: string;
  /** Optional OSM API v0.6 origin override (defaults to https://api.openstreetmap.org, or VITE_OSM_SITE_URL). */
  readonly VITE_OSM_API_URL?: string;
}
