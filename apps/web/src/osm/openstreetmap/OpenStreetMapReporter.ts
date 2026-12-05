import type { LonLat, OsmReport } from '../../types';
import { OSM_API_URL } from '../config';
import { nearbyNotesBbox, OSM_SITE_URL } from '../format';
import {
  OsmError,
  type CreateNoteRequest,
  type NearbyOsmNote,
  type OsmNoteStatus,
  type OsmReporter,
} from '../types';
import {
  mapCreatedNote,
  mapNearbyNotes,
  mapNoteStatus,
  mapWayTags,
  type OsmNoteFeatureJson,
  type OsmNotesCollectionJson,
  type OsmWayResponseJson,
} from './response';

export class OpenStreetMapReporter implements OsmReporter {
  readonly siteUrl: string;
  private readonly apiUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;

  constructor(options?: {
    apiUrl?: string;
    siteUrl?: string;
    fetchFn?: typeof fetch;
    now?: () => Date;
  }) {
    this.siteUrl = (options?.siteUrl ?? OSM_SITE_URL).replace(/\/+$/, '');
    this.apiUrl = (options?.apiUrl ?? OSM_API_URL).replace(/\/+$/, '');
    this.fetchFn = options?.fetchFn ?? ((...args) => fetch(...args));
    this.now = options?.now ?? (() => new Date());
  }

  private async request(path: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.apiUrl}${path}`, { ...init, signal });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new OsmError('OpenStreetMap is not reachable', 'unavailable');
    }
    return res;
  }

  private async parseJson<T>(res: Response): Promise<T> {
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new OsmError('OpenStreetMap sign-in expired or lacks permission', 'unauthorized');
      }
      const kind = res.status >= 500 || res.status === 429 ? 'unavailable' : 'bad_request';
      throw new OsmError(`OpenStreetMap request failed (HTTP ${res.status})`, kind);
    }
    const json = (await res.json().catch(() => undefined)) as T | undefined;
    if (json === undefined) {
      throw new OsmError('OpenStreetMap sent an unreadable answer', 'unavailable');
    }
    return json;
  }

  async createNote(request: CreateNoteRequest, signal?: AbortSignal): Promise<OsmReport> {
    const text = request.text.trim();
    if (!text) throw new OsmError('Note text cannot be empty', 'bad_request');
    const [lon, lat] = request.point;
    const body = new URLSearchParams({
      lat: String(lat),
      lon: String(lon),
      text,
    });
    const res = await this.request(
      '/api/0.6/notes.json',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${request.accessToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      },
      signal,
    );
    const json = await this.parseJson<OsmNoteFeatureJson>(res);
    const report = mapCreatedNote(json, this.siteUrl, this.now);
    if (!report) throw new OsmError('OpenStreetMap sent an unreadable note', 'unavailable');
    return report;
  }

  async findNearbyNotes(
    point: LonLat,
    radiusM = 100,
    signal?: AbortSignal,
  ): Promise<NearbyOsmNote[]> {
    const bbox = nearbyNotesBbox(point, radiusM)
      .map((n) => n.toFixed(6))
      .join(',');
    const res = await this.request(
      `/api/0.6/notes.json?bbox=${bbox}&closed=0`,
      { method: 'GET' },
      signal,
    );
    const json = await this.parseJson<OsmNotesCollectionJson>(res);
    return mapNearbyNotes(json, this.siteUrl);
  }

  async getNoteStatus(noteId: number, signal?: AbortSignal): Promise<OsmNoteStatus> {
    const res = await this.request(`/api/0.6/notes/${noteId}.json`, { method: 'GET' }, signal);
    const json = await this.parseJson<OsmNoteFeatureJson>(res);
    const status = mapNoteStatus(json);
    if (!status) throw new OsmError('OpenStreetMap sent an unreadable note', 'unavailable');
    return status;
  }

  async getWayTags(
    wayId: number,
    signal?: AbortSignal,
  ): Promise<Record<string, string> | undefined> {
    const res = await this.request(`/api/0.6/way/${wayId}.json`, { method: 'GET' }, signal);
    if (res.status === 404 || res.status === 410) return undefined;
    const json = await this.parseJson<OsmWayResponseJson>(res);
    return mapWayTags(json, wayId);
  }
}
