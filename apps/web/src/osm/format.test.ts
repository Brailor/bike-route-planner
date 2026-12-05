import { describe, expect, it } from 'vitest';
import { distanceM } from '../geo';
import type { AvoidFlag } from '../types';
import {
  buildOsmNoteText,
  flagMidpoint,
  MAX_WAYS_IN_NOTE,
  nearbyNotesBbox,
  OSM_REASON_GUIDANCE,
  osmEditUrl,
  osmNoteUrl,
  pickRelevantTags,
} from './format';

const baseFlag: AvoidFlag = {
  id: 'f1',
  geometry: {
    type: 'LineString',
    coordinates: [
      [16.3, 48.2],
      [16.304, 48.2], // ~296 m east at 48.2° N
    ],
  },
  osmWayIds: [123456],
  reason: 'private',
  note: 'Locked metal gate with Fahrverbot sign',
  createdAt: '2026-12-05T09:00:00.000Z',
};

describe('flagMidpoint', () => {
  it('interpolates halfway by distance along uneven segments', () => {
    const flag: Pick<AvoidFlag, 'geometry'> = {
      geometry: {
        type: 'LineString',
        // First segment 0.001° (~74 m), second segment 0.003° (~223 m); half of 0.004° is at 16.302.
        coordinates: [
          [16.3, 48.2],
          [16.301, 48.2],
          [16.304, 48.2],
        ],
      },
    };
    const [lon, lat] = flagMidpoint(flag);
    expect(lon).toBeCloseTo(16.302, 5);
    expect(lat).toBeCloseTo(48.2, 5);
  });

  it('returns the first point for a zero-length line', () => {
    const flag: Pick<AvoidFlag, 'geometry'> = {
      geometry: {
        type: 'LineString',
        coordinates: [
          [16.3, 48.2],
          [16.3, 48.2],
        ],
      },
    };
    expect(flagMidpoint(flag)).toEqual([16.3, 48.2]);
  });
});

describe('nearbyNotesBbox', () => {
  it('builds a [minLon, minLat, maxLon, maxLat] box of the requested radius in metres', () => {
    const point: [number, number] = [16.37, 48.21];
    const [minLon, minLat, maxLon, maxLat] = nearbyNotesBbox(point, 100);
    expect(distanceM(point, [maxLon, point[1]])).toBeCloseTo(100, 0);
    expect(distanceM(point, [minLon, point[1]])).toBeCloseTo(100, 0);
    expect(distanceM(point, [point[0], maxLat])).toBeCloseTo(100, 0);
    expect(distanceM(point, [point[0], minLat])).toBeCloseTo(100, 0);
    // At 48° N longitude degrees are shorter than latitude degrees, so dLon > dLat.
    expect(maxLon - minLon).toBeGreaterThan(maxLat - minLat);
  });
});

describe('pickRelevantTags', () => {
  it('keeps cycling-relevant tags in canonical order and ignores unrelated tags', () => {
    expect(
      pickRelevantTags({
        name: 'Forstweg',
        source: 'survey',
        surface: 'asphalt',
        highway: 'track',
        access: 'private',
        tracktype: 'grade2',
        empty: '',
      }),
    ).toEqual([
      ['highway', 'track'],
      ['surface', 'asphalt'],
      ['tracktype', 'grade2'],
      ['access', 'private'],
    ]);
  });
});

describe('buildOsmNoteText', () => {
  it('includes reason summary, length, user note, way link and app hashtag', () => {
    const text = buildOsmNoteText(baseFlag);
    expect(text).toBe(
      [
        'Private property or cycling not allowed (~296 m)',
        '',
        'Locked metal gate with Fahrverbot sign',
        '',
        'Way:',
        'https://www.openstreetmap.org/way/123456',
        '',
        '#bike-route-planner',
      ].join('\n'),
    );
  });

  it('includes current relevant way tags and honours a custom sandbox siteUrl', () => {
    const text = buildOsmNoteText(
      { ...baseFlag, osmWayIds: [10, 20] },
      {
        siteUrl: 'https://master.apis.dev.openstreetmap.org/',
        wayTags: {
          10: { highway: 'track', surface: 'asphalt', name: 'Ignored' },
          20: { name: 'Only irrelevant tags' },
        },
      },
    );
    expect(text).toContain('Ways:');
    expect(text).toContain(
      'https://master.apis.dev.openstreetmap.org/way/10 (highway=track, surface=asphalt)',
    );
    expect(text).toContain('https://master.apis.dev.openstreetmap.org/way/20');
    expect(text).not.toContain('Ignored');
  });

  it('caps the listed ways and summarises the remainder', () => {
    const wayIds = Array.from({ length: MAX_WAYS_IN_NOTE + 2 }, (_, i) => i + 1);
    const text = buildOsmNoteText({ ...baseFlag, osmWayIds: wayIds });
    expect(text).toContain(`https://www.openstreetmap.org/way/${MAX_WAYS_IN_NOTE}`);
    expect(text).not.toContain(`https://www.openstreetmap.org/way/${MAX_WAYS_IN_NOTE + 1}`);
    expect(text).toContain('(+2 more ways)');
  });

  it('falls back cleanly when reason, note, ways and length are missing', () => {
    const bare: AvoidFlag = {
      id: 'f2',
      geometry: {
        type: 'LineString',
        coordinates: [
          [16.3, 48.2],
          [16.3, 48.2],
        ],
      },
      note: '   ',
      createdAt: baseFlag.createdAt,
    };
    expect(buildOsmNoteText(bare)).toBe('Unrideable cycling section\n\n#bike-route-planner');
  });

  it('warns that too_steep is often a personal preference', () => {
    expect(OSM_REASON_GUIDANCE.too_steep.caution).toMatch(/personal preference/i);
    expect(OSM_REASON_GUIDANCE.private.caution).toBeUndefined();
  });
});

describe('osmEditUrl and osmNoteUrl', () => {
  it('links directly to the first OSM way in iD when known', () => {
    expect(osmEditUrl(baseFlag)).toBe('https://www.openstreetmap.org/edit?editor=id&way=123456');
    expect(osmEditUrl(baseFlag, 'https://master.apis.dev.openstreetmap.org/')).toBe(
      'https://master.apis.dev.openstreetmap.org/edit?editor=id&way=123456',
    );
  });

  it('falls back to iD centred on the flag midpoint in lat/lon order without way IDs', () => {
    const noWays = { geometry: baseFlag.geometry };
    expect(osmEditUrl(noWays)).toBe(
      'https://www.openstreetmap.org/edit?editor=id#map=17/48.20000/16.30200',
    );
  });

  it('builds a clean note URL with no double slash', () => {
    expect(osmNoteUrl(98765)).toBe('https://www.openstreetmap.org/note/98765');
    expect(osmNoteUrl(98765, 'https://master.apis.dev.openstreetmap.org/')).toBe(
      'https://master.apis.dev.openstreetmap.org/note/98765',
    );
  });
});
