import { describe, expect, it, vi } from 'vitest';
import { OsmError } from '../types';
import { OpenStreetMapReporter } from './OpenStreetMapReporter';
import { mapCreatedNote, mapNearbyNotes, mapWayTags, parseOsmDate } from './response';

const noteFeature = {
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [16.37, 48.21] },
  properties: {
    id: 555123,
    date_created: '2026-12-05 10:15:30 UTC',
    status: 'open',
    comments: [{ text: '  Locked metal gate  ' }, { text: 'Second comment ignored' }],
  },
};

describe('OSM response mappers', () => {
  it('parses OSM UTC timestamps and rejects invalid dates', () => {
    expect(parseOsmDate('2026-12-05 10:15:30 UTC')).toBe('2026-12-05T10:15:30.000Z');
    expect(parseOsmDate('not-a-date')).toBeUndefined();
    expect(parseOsmDate(undefined)).toBeUndefined();
  });

  it('maps a created note and falls back to `now` when date_created is missing', () => {
    const now = () => new Date('2026-12-05T11:00:00.000Z');
    expect(
      mapCreatedNote(
        { properties: { id: 42, status: 'closed' } },
        'https://master.apis.dev.openstreetmap.org',
        now,
      ),
    ).toEqual({
      noteId: 42,
      url: 'https://master.apis.dev.openstreetmap.org/note/42',
      reportedAt: '2026-12-05T11:00:00.000Z',
      status: 'closed',
    });
    expect(
      mapCreatedNote({ properties: { id: 0 } }, 'https://www.openstreetmap.org', now),
    ).toBeUndefined();
  });

  it('maps nearby notes and skips malformed features', () => {
    const notes = mapNearbyNotes(
      {
        features: [
          noteFeature,
          { geometry: { coordinates: [16.3] }, properties: { id: 2 } },
          { geometry: { coordinates: [16.3, 48.2] }, properties: { id: -1 } },
          { geometry: { coordinates: [16.38, 48.22] }, properties: { id: 9, status: 'closed' } },
        ],
      },
      'https://www.openstreetmap.org',
    );
    expect(notes).toEqual([
      {
        id: 555123,
        url: 'https://www.openstreetmap.org/note/555123',
        point: [16.37, 48.21],
        status: 'open',
        text: 'Locked metal gate',
        createdAt: '2026-12-05T10:15:30.000Z',
      },
      {
        id: 9,
        url: 'https://www.openstreetmap.org/note/9',
        point: [16.38, 48.22],
        status: 'closed',
        text: '',
        createdAt: '',
      },
    ]);
  });

  it('extracts tags for the matching way and handles untagged or absent ways', () => {
    expect(
      mapWayTags(
        {
          elements: [
            { type: 'node', id: 10, tags: { highway: 'crossing' } },
            { type: 'way', id: 10, tags: { highway: 'track', surface: 'gravel' } },
          ],
        },
        10,
      ),
    ).toEqual({ highway: 'track', surface: 'gravel' });
    expect(mapWayTags({ elements: [{ type: 'way', id: 10 }] }, 10)).toEqual({});
    expect(mapWayTags({ elements: [{ type: 'way', id: 99 }] }, 10)).toBeUndefined();
  });
});

describe('OpenStreetMapReporter', () => {
  it('posts a form-encoded note with Bearer auth and returns the OsmReport', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(noteFeature), { status: 200 }));
    const reporter = new OpenStreetMapReporter({
      apiUrl: 'https://master.apis.dev.openstreetmap.org/',
      siteUrl: 'https://master.apis.dev.openstreetmap.org/',
      fetchFn,
    });

    const report = await reporter.createNote({
      point: [16.37, 48.21],
      text: '  Locked metal gate  ',
      accessToken: 'tok-abc',
    });

    expect(report).toEqual({
      noteId: 555123,
      url: 'https://master.apis.dev.openstreetmap.org/note/555123',
      reportedAt: '2026-12-05T10:15:30.000Z',
      status: 'open',
    });
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://master.apis.dev.openstreetmap.org/api/0.6/notes.json');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      Authorization: 'Bearer tok-abc',
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    expect(Object.fromEntries(new URLSearchParams(init?.body as string))).toEqual({
      lat: '48.21',
      lon: '16.37',
      text: 'Locked metal gate',
    });
  });

  it('refuses blank note text without calling fetch', async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const reporter = new OpenStreetMapReporter({ fetchFn });
    await expect(
      reporter.createNote({ point: [16.37, 48.21], text: '   ', accessToken: 'tok' }),
    ).rejects.toMatchObject({ kind: 'bad_request' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('queries open nearby notes with bbox=minLon,minLat,maxLon,maxLat&closed=0', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ type: 'FeatureCollection', features: [noteFeature] }), {
        status: 200,
      }),
    );
    const reporter = new OpenStreetMapReporter({ fetchFn });
    const notes = await reporter.findNearbyNotes([16.37, 48.21], 100);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.id).toBe(555123);

    const calledUrl = new URL(fetchFn.mock.calls[0]![0] as string);
    expect(calledUrl.origin).toBe('https://api.openstreetmap.org');
    expect(calledUrl.pathname).toBe('/api/0.6/notes.json');
    expect(calledUrl.searchParams.get('closed')).toBe('0');
    const [minLon, minLat, maxLon, maxLat] = calledUrl.searchParams
      .get('bbox')!
      .split(',')
      .map(Number);
    expect(minLon!).toBeLessThan(16.37);
    expect(maxLon!).toBeGreaterThan(16.37);
    expect(minLat!).toBeLessThan(48.21);
    expect(maxLat!).toBeGreaterThan(48.21);
  });

  it('fetches note status and rejects unreadable status answers', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ properties: { id: 5, status: 'closed' } }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ properties: { id: 5, status: 'mystery' } }), { status: 200 }),
      );
    const reporter = new OpenStreetMapReporter({ fetchFn });
    await expect(reporter.getNoteStatus(5)).resolves.toBe('closed');
    expect(fetchFn.mock.calls[0]![0]).toBe('https://api.openstreetmap.org/api/0.6/notes/5.json');
    await expect(reporter.getNoteStatus(5)).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('fetches way tags and returns undefined on 404 or 410 Gone', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ elements: [{ type: 'way', id: 77, tags: { surface: 'asphalt' } }] }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(new Response('', { status: 410 }));
    const reporter = new OpenStreetMapReporter({ fetchFn });

    await expect(reporter.getWayTags(77)).resolves.toEqual({ surface: 'asphalt' });
    expect(fetchFn.mock.calls[0]![0]).toBe('https://api.openstreetmap.org/api/0.6/way/77.json');
    await expect(reporter.getWayTags(78)).resolves.toBeUndefined();
    await expect(reporter.getWayTags(79)).resolves.toBeUndefined();
  });

  it('classifies HTTP 401/403 as unauthorized, 429/5xx/network/bad JSON as unavailable, and 400 as bad_request', async () => {
    for (const [status, expectedKind] of [
      [401, 'unauthorized'],
      [403, 'unauthorized'],
      [400, 'bad_request'],
      [429, 'unavailable'],
      [502, 'unavailable'],
    ] as const) {
      const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }));
      const reporter = new OpenStreetMapReporter({ fetchFn });
      await expect(
        reporter.createNote({ point: [16.37, 48.21], text: 'hi', accessToken: 'tok' }),
      ).rejects.toMatchObject({ name: 'OsmError', kind: expectedKind });
    }

    const badJson = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('not json', { status: 200 }));
    await expect(
      new OpenStreetMapReporter({ fetchFn: badJson }).getNoteStatus(1),
    ).rejects.toMatchObject({
      kind: 'unavailable',
    });

    const missingId = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ properties: {} }), { status: 200 }));
    await expect(
      new OpenStreetMapReporter({ fetchFn: missingId }).createNote({
        point: [16.37, 48.21],
        text: 'hi',
        accessToken: 'tok',
      }),
    ).rejects.toMatchObject({ kind: 'unavailable' });

    const offline = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(
      new OpenStreetMapReporter({ fetchFn: offline }).getWayTags(1),
    ).rejects.toBeInstanceOf(OsmError);
  });

  it('rethrows abort errors directly', async () => {
    const controller = new AbortController();
    const abortErr = new DOMException('Aborted', 'AbortError');
    controller.abort();
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(abortErr);
    const reporter = new OpenStreetMapReporter({ fetchFn });
    await expect(reporter.findNearbyNotes([16.37, 48.21], 100, controller.signal)).rejects.toBe(
      abortErr,
    );
  });
});
