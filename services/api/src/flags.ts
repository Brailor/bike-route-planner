import { isDate, isId, lineCoordinates } from './items.ts';

/** An OpenStreetMap note filed from a flag (ADR 0020). */
export interface OsmReport {
  noteId: number;
  url: string;
  reportedAt: string;
  status?: (typeof OSM_REPORT_STATUSES)[number];
}

/** A "do not ride" flag as the app stores it (apps/web/src/types.ts AvoidFlag). */
export interface Flag {
  id: string;
  geometry: { type: 'LineString'; coordinates: number[][] };
  osmWayIds?: number[];
  reason?: (typeof REASONS)[number];
  note?: string;
  osmReport?: OsmReport;
  createdAt: string;
}

const REASONS = ['overgrown', 'private', 'too_steep', 'bad_surface', 'other'] as const;
const OSM_REPORT_STATUSES = ['open', 'closed'] as const;
const OSM_NOTE_HOSTS = [
  'https://www.openstreetmap.org',
  'https://master.apis.dev.openstreetmap.org',
] as const;
export const MAX_POINTS = 10_000;
export const MAX_NOTE_CHARS = 2000;

function parseOsmReport(value: unknown): OsmReport | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { noteId, url, reportedAt, status } = value as Record<string, unknown>;
  if (typeof noteId !== 'number' || !Number.isSafeInteger(noteId) || noteId <= 0) return undefined;
  if (typeof url !== 'string' || !OSM_NOTE_HOSTS.some((host) => url === `${host}/note/${noteId}`))
    return undefined;
  if (!isDate(reportedAt)) return undefined;
  if (status !== undefined && !OSM_REPORT_STATUSES.includes(status as OsmReport['status'] & string))
    return undefined;
  return {
    noteId,
    url,
    reportedAt: new Date(reportedAt).toISOString(),
    ...(status !== undefined && { status: status as OsmReport['status'] }),
  };
}

/**
 * The flag in `body`, rebuilt from the fields the app uses, or undefined if it isn't a valid flag. What comes back
 * is all the database ever stores, so a client can't park arbitrary data on the server.
 */
export function parseFlag(body: unknown): Flag | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const { id, geometry, osmWayIds, reason, note, osmReport, createdAt } = body as Record<
    string,
    unknown
  >;
  const coordinates = lineCoordinates(geometry, MAX_POINTS);
  if (!isId(id) || !isDate(createdAt) || !coordinates) return undefined;
  if (
    osmWayIds !== undefined &&
    !(
      Array.isArray(osmWayIds) &&
      osmWayIds.length <= MAX_POINTS &&
      osmWayIds.every(Number.isSafeInteger)
    )
  )
    return undefined;
  if (reason !== undefined && !REASONS.includes(reason as Flag['reason'] & string))
    return undefined;
  if (note !== undefined && !(typeof note === 'string' && note.length <= MAX_NOTE_CHARS))
    return undefined;
  const parsedReport = osmReport === undefined ? undefined : parseOsmReport(osmReport);
  if (osmReport !== undefined && !parsedReport) return undefined;
  return {
    id,
    geometry: { type: 'LineString', coordinates },
    ...(osmWayIds !== undefined && { osmWayIds: osmWayIds as number[] }),
    ...(reason !== undefined && { reason: reason as Flag['reason'] }),
    ...(note !== undefined && { note }),
    ...(parsedReport !== undefined && { osmReport: parsedReport }),
    createdAt: new Date(createdAt).toISOString(),
  };
}
