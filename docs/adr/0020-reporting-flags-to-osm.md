# 0020: Reporting flagged sections to OpenStreetMap

- Status: accepted
- Date: 2026-12-05

## Context

Flagged sections (README M2) fix routing for the user, but many flags reflect genuine OpenStreetMap data errors:
missing `access=private` or `bicycle=no` signs, overgrown or vanished tracks, or wrong `surface` / `tracktype` /
`smoothness` tags. Reporting those upstream helps every OSM-based router and lets the user drop personal flags once
the map is fixed.

Not every flag belongs in OSM (e.g. a hill that is merely too steep for the rider's gearing), and OSM notes are
public and permanent, so reporting must always be an explicit, user-reviewed action rather than automatic.

## Decision

- **In-app OSM Notes via OSM API v0.6 (`POST /api/0.6/notes.json`), plus a deep link to iD.** Creating a note asks
  local mappers to verify and update the tags, while linking to `osm.org/edit?editor=id&way=<id>` lets riders who
  prefer to edit tags directly do so safely. Direct changeset uploads (`write_api`) are out of scope: a flagged
  stretch is often only part of a longer OSM way, and splitting ways safely requires handling relations, turn
  restrictions and conflicts.
- **OAuth 2.0 with PKCE (`write_notes` scope), no anonymous notes.** Legacy Basic Auth and OAuth 1.0a are gone, and
  anonymous notes cannot receive mapper replies or status notifications and are prone to spam restrictions. PKCE is
  implemented directly with the Web Crypto API (no extra dependencies).
- **Direct browser requests to `api.openstreetmap.org`.** The OSM API supports CORS and public PKCE clients. Calling
  it from the browser keeps OSM tokens off `services/api`, avoids sharing Fly.io's egress IP for OSM rate limits, and
  needs no changes to `apps/web/Caddyfile`. The base URL and client ID are configurable (`VITE_OSM_API_URL`,
  `VITE_OSM_CLIENT_ID`) so development and manual testing run against OSM's dev sandbox
  (`https://master.apis.dev.openstreetmap.org`) rather than live OSM.
- **Behind an adapter (`apps/web/src/osm/`), like routing (ADR 0003) and geocoding (ADR 0006).** The UI talks to an
  `OsmReporter` interface; tests use fakes and recorded/synthetic fixtures and never hit OSM.
- **Context and closing the loop:**
  - Before submitting, the dialog checks nearby open OSM notes (`GET /api/0.6/notes.json?bbox=...&closed=0`) to
    prevent duplicates, and fetches the affected ways' current tags (`GET /api/0.6/way/<id>.json`) so the rider can
    see what OSM currently says.
  - The pre-filled note includes the reason, user note, approximate stretch length and clickable `osm.org/way/<id>`
    links.
  - The returned note ID, URL, timestamp and status (`open` / `closed`) are stored on the flag (`AvoidFlag.osmReport`)
    so reported flags aren't submitted twice and their resolution status can be refreshed (`GET /api/0.6/notes/<id>.json`).

## Consequences

- Each browser/device connects to OSM once (the OAuth token stays in that browser).
- `services/api/src/flags.ts` validates `osmReport` strictly (positive integer ID, OSM production or sandbox note URL,
  ISO timestamp, `open` or `closed`), so logged-in accounts sync report status across devices.
- Creating a flag stays fast and offline-safe; reporting happens explicitly afterwards from the flag editor.
- Production and sandbox OAuth 2.0 public clients must be registered on `openstreetmap.org` and
  `master.apis.dev.openstreetmap.org` with the app's redirect URI.
