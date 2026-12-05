import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setPassword } from './accounts.ts';
import { openDb } from './db.ts';
import { MAX_NOTE_CHARS, MAX_POINTS, parseFlag, type Flag } from './flags.ts';
import { listItems, removeItem, saveItem } from './items.ts';

const flag = {
  id: 'a1b2-c3',
  geometry: {
    type: 'LineString',
    coordinates: [
      [16.37, 48.2],
      [16.38, 48.21, 180],
    ],
  },
  reason: 'private',
  note: 'Gate locked',
  createdAt: '2026-11-18T09:00:00.000Z',
};

const osmReport = {
  noteId: 12345,
  url: 'https://www.openstreetmap.org/note/12345',
  reportedAt: '2026-12-05T10:00:00.000Z',
  status: 'open' as const,
};

test('parseFlag keeps a valid flag and drops fields the app doesn’t use', () => {
  assert.deepEqual(parseFlag({ ...flag, extra: 'x'.repeat(100) }), flag);
  assert.deepEqual(parseFlag({ ...flag, osmWayIds: [12, 34] }), { ...flag, osmWayIds: [12, 34] });
  assert.deepEqual(parseFlag({ ...flag, osmReport: { ...osmReport, extra: 'drop' } }), {
    ...flag,
    osmReport,
  });
  const sandboxReport = {
    noteId: 7,
    url: 'https://master.apis.dev.openstreetmap.org/note/7',
    reportedAt: '2026-12-05T10:00:00.000Z',
  };
  assert.deepEqual(parseFlag({ ...flag, osmReport: sandboxReport }), {
    ...flag,
    osmReport: sandboxReport,
  });
  const bare = { id: flag.id, geometry: flag.geometry, createdAt: flag.createdAt };
  assert.deepEqual(parseFlag(bare), bare);
});

test('parseFlag refuses anything that isn’t a flag', () => {
  const line = (coordinates: unknown) => ({
    ...flag,
    geometry: { type: 'LineString', coordinates },
  });
  for (const bad of [
    undefined,
    'flag',
    { ...flag, id: '' },
    { ...flag, id: '../x' },
    { ...flag, id: 'x'.repeat(65) },
    { ...flag, createdAt: 'yesterday' },
    { ...flag, geometry: { type: 'MultiPoint', coordinates: flag.geometry.coordinates } },
    line([[16, 48]]),
    line([
      [16, 48],
      [16, '48'],
    ]),
    line([
      [16, 48],
      [16, Infinity],
    ]),
    line([[16, 48], [16]]),
    line(Array.from({ length: MAX_POINTS + 1 }, () => [16, 48])),
    { ...flag, osmWayIds: [1.5] },
    { ...flag, reason: 'muddy' },
    { ...flag, note: 7 },
    { ...flag, note: 'x'.repeat(MAX_NOTE_CHARS + 1) },
    { ...flag, osmReport: null },
    { ...flag, osmReport: '12345' },
    {
      ...flag,
      osmReport: { ...osmReport, noteId: 0, url: 'https://www.openstreetmap.org/note/0' },
    },
    {
      ...flag,
      osmReport: { ...osmReport, noteId: 1.5, url: 'https://www.openstreetmap.org/note/1.5' },
    },
    { ...flag, osmReport: { ...osmReport, url: 'https://evil.example/note/12345' } },
    { ...flag, osmReport: { ...osmReport, url: 'https://www.openstreetmap.org/note/99999' } },
    { ...flag, osmReport: { ...osmReport, reportedAt: 'never' } },
    { ...flag, osmReport: { ...osmReport, status: 'pending' } },
  ])
    assert.equal(parseFlag(bad), undefined, JSON.stringify(bad)?.slice(0, 80));
  assert.ok(parseFlag(line(Array.from({ length: MAX_POINTS }, () => [16, 48]))));
  assert.ok(parseFlag({ ...flag, osmReport: { ...osmReport, status: 'closed' } }));
});

test('each user lists, replaces and removes only their own items, oldest first', async () => {
  const db = openDb(':memory:');
  await setPassword(db, 'anna');
  await setPassword(db, 'ben');
  const [anna, ben] = [1, 2];
  const at = (id: string, day: number) => ({
    ...parseFlag(flag)!,
    id,
    createdAt: `2026-11-0${day}T00:00:00.000Z`,
  });
  // Saved in neither date nor id order.
  const older = at('older', 1);
  saveItem(db, 'flags', anna, at('m-newest', 3));
  saveItem(db, 'flags', anna, older);
  saveItem(db, 'flags', anna, at('a-middle', 2));
  const bens: Flag = { ...older, note: 'Ben’s' };
  saveItem(db, 'flags', ben, bens);
  assert.deepEqual(
    (listItems(db, 'flags', anna) as { id: string }[]).map((f) => f.id),
    ['older', 'a-middle', 'm-newest'],
  );

  const changed: Flag = { ...older, note: 'Changed' };
  saveItem(db, 'flags', anna, changed);
  assert.equal((listItems(db, 'flags', anna)[0] as { note?: string }).note, 'Changed');
  assert.equal((listItems(db, 'flags', ben)[0] as { note?: string }).note, 'Ben’s');

  removeItem(db, 'flags', ben, 'older');
  assert.deepEqual(listItems(db, 'flags', ben), []);
  assert.equal(listItems(db, 'flags', anna).length, 3);
});
