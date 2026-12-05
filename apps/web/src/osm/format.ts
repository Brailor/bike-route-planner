// Pure OpenStreetMap note formatting, geometry and URL helpers (ADR 0020).
import { flagLengthM, type FlagReason } from '../flags/flag';
import { distanceM, segmentLengthsM } from '../geo';
import type { AvoidFlag, LonLat } from '../types';
import { formatDistance } from '../ui/format';

export const OSM_SITE_URL = 'https://www.openstreetmap.org';

/** Ways listed individually in a note before summarising the rest, so long flags don't flood the text. */
export const MAX_WAYS_IN_NOTE = 5;

/** OSM tags that matter most when judging whether a road or path is rideable by bike. */
export const RELEVANT_OSM_TAGS = [
  'highway',
  'surface',
  'tracktype',
  'smoothness',
  'access',
  'bicycle',
  'trail_visibility',
] as const;

export interface ReasonGuidance {
  summary: string;
  prompt: string;
  caution?: string;
}

export const OSM_REASON_GUIDANCE: Record<FlagReason, ReasonGuidance> = {
  overgrown: {
    summary: 'Path is overgrown or impassable',
    prompt: 'Say whether the path is temporarily overgrown or no longer exists on the ground.',
  },
  private: {
    summary: 'Private property or cycling not allowed',
    prompt: 'Mention what is on the ground (sign, locked gate, fence, Fahrverbot).',
  },
  bad_surface: {
    summary: 'Surface is worse than mapped for cycling',
    prompt: 'Describe the actual surface (mud, deep gravel, rocks, roots, washed out).',
  },
  too_steep: {
    summary: 'Path is too steep or impassable',
    prompt: 'Explain what makes it impassable (steps, washed-out ramp, wrong highway type).',
    caution:
      'Steepness alone is usually a personal preference rather than an OSM error unless the path is steps, impassable, or wrongly tagged.',
  },
  other: {
    summary: 'Unrideable cycling section',
    prompt: 'Describe what is wrong on the ground so a local mapper can verify and fix the tags.',
  },
};

const stripTrailingSlash = (url: string) => url.replace(/\/+$/, '');

/** Cycling-relevant tags from an OSM way, in a fixed order. */
export function pickRelevantTags(tags: Record<string, string>): [string, string][] {
  const out: [string, string][] = [];
  for (const key of RELEVANT_OSM_TAGS) {
    const value = tags[key];
    if (value) out.push([key, value]);
  }
  return out;
}

/**
 * Point halfway by distance along the flag's line, in [lon, lat] order. Falls back to the last point when the line
 * has zero length.
 */
export function flagMidpoint(flag: Pick<AvoidFlag, 'geometry'>): LonLat {
  const coords = flag.geometry.coordinates;
  const first = coords[0] ?? [0, 0];
  const lengths = segmentLengthsM(coords);
  const half = lengths.reduce((sum, l) => sum + l, 0) / 2;
  let acc = 0;
  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i] ?? 0;
    if (acc + len >= half && len > 0) {
      const t = (half - acc) / len;
      const a = coords[i] ?? first;
      const b = coords[i + 1] ?? a;
      return [
        (a[0] ?? 0) + ((b[0] ?? 0) - (a[0] ?? 0)) * t,
        (a[1] ?? 0) + ((b[1] ?? 0) - (a[1] ?? 0)) * t,
      ];
    }
    acc += len;
  }
  const last = coords.at(-1) ?? first;
  return [last[0] ?? 0, last[1] ?? 0];
}

/**
 * Bounding box `radiusM` metres around `point`, in OSM `bbox` order: `[minLon, minLat, maxLon, maxLat]`.
 */
export function nearbyNotesBbox(
  [lon, lat]: LonLat,
  radiusM = 100,
): [minLon: number, minLat: number, maxLon: number, maxLat: number] {
  const kx = distanceM([lon - 0.5, lat], [lon + 0.5, lat]);
  const ky = distanceM([lon, lat - 0.5], [lon, lat + 0.5]);
  const dLon = radiusM / kx;
  const dLat = radiusM / ky;
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
}

export interface BuildNoteOptions {
  /** Current OSM tags keyed by way ID, when fetched beforehand. */
  wayTags?: Record<number, Record<string, string>>;
  siteUrl?: string;
}

/** Pre-filled OpenStreetMap note body for a flagged section, ready for the user to review and edit. */
export function buildOsmNoteText(flag: AvoidFlag, options: BuildNoteOptions = {}): string {
  const site = stripTrailingSlash(options.siteUrl ?? OSM_SITE_URL);
  const heading = flag.reason
    ? OSM_REASON_GUIDANCE[flag.reason].summary
    : 'Unrideable cycling section';
  const lengthM = flagLengthM(flag);
  const lines: string[] = [lengthM > 0 ? `${heading} (~${formatDistance(lengthM)})` : heading];

  const userNote = flag.note?.trim();
  if (userNote) lines.push('', userNote);

  const wayIds = flag.osmWayIds ?? [];
  if (wayIds.length > 0) {
    lines.push('', wayIds.length === 1 ? 'Way:' : 'Ways:');
    for (const id of wayIds.slice(0, MAX_WAYS_IN_NOTE)) {
      const tags = options.wayTags?.[id] ? pickRelevantTags(options.wayTags[id]) : [];
      const suffix = tags.length ? ` (${tags.map(([k, v]) => `${k}=${v}`).join(', ')})` : '';
      lines.push(`${site}/way/${id}${suffix}`);
    }
    if (wayIds.length > MAX_WAYS_IN_NOTE) {
      lines.push(`(+${wayIds.length - MAX_WAYS_IN_NOTE} more ways)`);
    }
  }

  lines.push('', '#bike-route-planner');
  return lines.join('\n');
}

/** Deep link to edit the flagged way in OpenStreetMap's iD editor (or at the flag's midpoint without way IDs). */
export function osmEditUrl(
  flag: Pick<AvoidFlag, 'geometry' | 'osmWayIds'>,
  siteUrl = OSM_SITE_URL,
): string {
  const site = stripTrailingSlash(siteUrl);
  const wayId = flag.osmWayIds?.[0];
  if (wayId !== undefined) return `${site}/edit?editor=id&way=${wayId}`;
  const [lon, lat] = flagMidpoint(flag);
  // OSM's map hash expects zoom/lat/lon (not GeoJSON lon/lat).
  return `${site}/edit?editor=id#map=17/${lat.toFixed(5)}/${lon.toFixed(5)}`;
}

/** Public page for an OpenStreetMap note. */
export function osmNoteUrl(noteId: number, siteUrl = OSM_SITE_URL): string {
  return `${stripTrailingSlash(siteUrl)}/note/${noteId}`;
}
