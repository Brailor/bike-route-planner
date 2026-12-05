// Engine-neutral contract for reporting flagged sections to OpenStreetMap (ADR 0020).
import type { LonLat, OsmReport } from '../types';

export type OsmNoteStatus = 'open' | 'closed';

/** An existing OpenStreetMap note near a flagged stretch, shown so the user doesn't file a duplicate. */
export interface NearbyOsmNote {
  id: number;
  url: string;
  point: LonLat;
  status: OsmNoteStatus;
  /** First comment's text (trimmed); empty when the note had no text. */
  text: string;
  createdAt: string;
}

export interface CreateNoteRequest {
  /** [lon, lat] (GeoJSON order). */
  point: LonLat;
  text: string;
  /** OAuth 2.0 bearer access token (`write_notes` scope). */
  accessToken: string;
}

export interface OsmReporter {
  /** Site origin for public links (`/note/<id>`, `/way/<id>`, `/edit`). */
  readonly siteUrl: string;
  /** Files a new OSM note and returns the report record to store on the flag. */
  createNote(request: CreateNoteRequest, signal?: AbortSignal): Promise<OsmReport>;
  /** Open OSM notes within `radiusM` metres of `point`. */
  findNearbyNotes(point: LonLat, radiusM?: number, signal?: AbortSignal): Promise<NearbyOsmNote[]>;
  /** Current status (`open` or `closed`) of an existing OSM note. */
  getNoteStatus(noteId: number, signal?: AbortSignal): Promise<OsmNoteStatus>;
  /** Current OSM tags for a way, or `undefined` if the way was deleted or isn't found (404/410). */
  getWayTags(wayId: number, signal?: AbortSignal): Promise<Record<string, string> | undefined>;
}

export type OsmErrorKind = 'unauthorized' | 'unavailable' | 'bad_request';

export class OsmError extends Error {
  constructor(
    message: string,
    /**
     * 'unauthorized' when the OAuth token is missing, expired or lacks `write_notes`;
     * 'unavailable' when OSM can't be reached, rate-limits us (429) or sends an unreadable answer.
     */
    readonly kind: OsmErrorKind,
  ) {
    super(message);
    this.name = 'OsmError';
  }
}
