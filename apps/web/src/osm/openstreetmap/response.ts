// Pure mapping of OpenStreetMap API v0.6 JSON payloads to domain types (ADR 0020).
import type { OsmReport } from '../../types';
import { osmNoteUrl } from '../format';
import type { NearbyOsmNote, OsmNoteStatus } from '../types';

export interface OsmNoteCommentJson {
  text?: string;
}

export interface OsmNoteFeatureJson {
  geometry?: { coordinates?: number[] };
  properties?: {
    id?: number;
    date_created?: string;
    status?: string;
    comments?: OsmNoteCommentJson[];
  };
}

export interface OsmNotesCollectionJson {
  features?: OsmNoteFeatureJson[];
}

export interface OsmWayResponseJson {
  elements?: {
    type?: string;
    id?: number;
    tags?: Record<string, string>;
  }[];
}

/** Parses OSM's `"YYYY-MM-DD HH:MM:SS UTC"` (or ISO) timestamp into canonical ISO 8601. */
export function parseOsmDate(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

export function mapNoteStatus(feature: OsmNoteFeatureJson | undefined): OsmNoteStatus | undefined {
  const status = feature?.properties?.status;
  return status === 'open' || status === 'closed' ? status : undefined;
}

export function mapCreatedNote(
  feature: OsmNoteFeatureJson | undefined,
  siteUrl: string,
  now: () => Date = () => new Date(),
): OsmReport | undefined {
  const id = feature?.properties?.id;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return undefined;
  const status = mapNoteStatus(feature) ?? 'open';
  return {
    noteId: id,
    url: osmNoteUrl(id, siteUrl),
    reportedAt: parseOsmDate(feature?.properties?.date_created) ?? now().toISOString(),
    status,
  };
}

export function mapNearbyNotes(
  collection: OsmNotesCollectionJson | undefined,
  siteUrl: string,
): NearbyOsmNote[] {
  const out: NearbyOsmNote[] = [];
  for (const feature of collection?.features ?? []) {
    const id = feature.properties?.id;
    const [lon, lat] = feature.geometry?.coordinates ?? [];
    if (
      typeof id !== 'number' ||
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      lon === undefined ||
      lat === undefined
    ) {
      continue;
    }
    const status = mapNoteStatus(feature) ?? 'open';
    out.push({
      id,
      url: osmNoteUrl(id, siteUrl),
      point: [lon, lat],
      status,
      text: feature.properties?.comments?.[0]?.text?.trim() ?? '',
      createdAt: parseOsmDate(feature.properties?.date_created) ?? '',
    });
  }
  return out;
}

export function mapWayTags(
  response: OsmWayResponseJson | undefined,
  wayId: number,
): Record<string, string> | undefined {
  const way = response?.elements?.find((el) => el.type === 'way' && el.id === wayId);
  if (!way) return undefined;
  return way.tags ? { ...way.tags } : {};
}
