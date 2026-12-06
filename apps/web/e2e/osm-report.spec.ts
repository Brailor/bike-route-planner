import { expect, test, type Page } from '@playwright/test';
import { fixture, openMap, stubRouting, type RouteBody } from './support';

const plain = fixture('gravel-offroad-80');
const rerouted = fixture('gravel-flagged');

type FlaggedBody = RouteBody & { custom_model?: { areas?: { features: unknown[] } } };
const hasFlags = (body: FlaggedBody) => Boolean(body.custom_model?.areas?.features.length);

async function seedOsmToken(page: Page, token = 'e2e-osm-token') {
  // Open once so localStorage is on the app's origin, then seed for both prod and sandbox origins.
  await openMap(page);
  await page.evaluate((tok) => {
    localStorage.setItem('brp:osm-token:https://www.openstreetmap.org', tok);
    localStorage.setItem('brp:osm-token:https://master.apis.dev.openstreetmap.org', tok);
  }, token);
  await openMap(page);
}

async function createPrivateFlag(page: Page) {
  await stubRouting(page, (body) => (hasFlags(body) ? rerouted : plain).response);
  await page.mouse.click(800, 350);
  await page.mouse.click(950, 500);
  await expect(page.getByTestId('stat-distance')).toBeVisible();
  await page.getByRole('button', { name: 'Flag a section' }).click();
  await page.getByRole('combobox', { name: 'Reason (optional)' }).selectOption('Private');
  await page.getByRole('textbox', { name: 'Note (optional)' }).fill('Locked metal gate');
  await page.getByRole('button', { name: 'Flag & reroute' }).click();
  await expect(page.getByTestId('flag-count')).toHaveText('1 flagged section');
}

test('report a flagged section to OSM, persist the note across reloads and refresh its status', async ({
  page,
}) => {
  await seedOsmToken(page);
  await createPrivateFlag(page);

  let posted: { auth: string | undefined; body: Record<string, string> } | undefined;
  let noteStatus: 'open' | 'closed' = 'open';

  await page.route(/\/api\/0\.6\/notes\.json(\?.*)?$/, async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      await route.fulfill({
        json: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [16.5, 48.2] },
              properties: {
                id: 404,
                date_created: '2026-12-01 08:00:00 UTC',
                status: 'open',
                comments: [{ text: 'Possible gate at north end' }],
              },
            },
          ],
        },
      });
      return;
    }
    const params = Object.fromEntries(new URLSearchParams(req.postData() ?? ''));
    posted = { auth: req.headers().authorization, body: params };
    await route.fulfill({
      json: {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [Number(params.lon), Number(params.lat)] },
        properties: {
          id: 99001,
          date_created: '2026-12-05 10:00:00 UTC',
          status: 'open',
          comments: [{ text: params.text }],
        },
      },
    });
  });

  await page.route(/\/api\/0\.6\/way\/(\d+)\.json$/, async (route) => {
    const id = Number(
      route
        .request()
        .url()
        .match(/\/way\/(\d+)\.json$/)?.[1],
    );
    await route.fulfill({
      json: {
        elements: [{ type: 'way', id, tags: { highway: 'track', surface: 'asphalt' } }],
      },
    });
  });

  await page.route(/\/api\/0\.6\/notes\/99001\.json$/, async (route) => {
    await route.fulfill({
      json: { properties: { id: 99001, status: noteStatus } },
    });
  });

  // Open the flag editor and verify the direct iD link carries a real OSM way ID from the route.
  await page.getByRole('button', { name: /^Private · / }).click();
  const editLink = page.getByRole('link', { name: /Edit in iD/ });
  await expect(editLink).toHaveAttribute('href', /\/edit\?editor=id&way=\d+$/);

  // Open Report to OSM: nearby duplicate warning and current way tags load and enrich the note.
  await page.getByRole('button', { name: 'Report to OSM…' }).click();
  await expect(page.getByText(/1 open OSM note already exists nearby/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Note #404' })).toBeVisible();
  await expect(page.getByText(/highway=track, surface=asphalt/).first()).toBeVisible();

  const textarea = page.getByRole('textbox', { name: 'OpenStreetMap note' });
  await expect(textarea).toHaveValue(/Locked metal gate/);
  await expect(textarea).toHaveValue(/\/way\/\d+ \(highway=track, surface=asphalt\)/);
  await textarea.fill(`${await textarea.inputValue()}\nConfirmed today.`);

  await page.getByRole('button', { name: 'Post OSM note' }).click();

  await expect(page.getByRole('link', { name: 'OSM note #99001' })).toBeVisible();
  expect(posted?.auth).toBe('Bearer e2e-osm-token');
  expect(posted?.body.text).toContain('Confirmed today.');
  expect(Number(posted?.body.lat)).toBeGreaterThan(47);
  expect(Number(posted?.body.lon)).toBeGreaterThan(15);

  // Reported status persists across a reload.
  await openMap(page);
  await expect(
    page.getByRole('button', { name: /^Private · .*OSM #99001 · Reported/ }),
  ).toBeVisible();

  // Refreshing note status picks up a resolved note and persists that too.
  noteStatus = 'closed';
  await page.getByRole('button', { name: /^Private · / }).click();
  await page.getByRole('button', { name: 'Check status' }).click();
  await expect(
    page.getByRole('button', { name: /^Private · .*OSM #99001 · Resolved/ }),
  ).toBeVisible();
  await expect(page.getByText(/remove this flag after the next map update/i)).toBeVisible();

  await openMap(page);
  await expect(
    page.getByRole('button', { name: /^Private · .*OSM #99001 · Resolved/ }),
  ).toBeVisible();
});

test('expired OSM token clears the session and keeps the draft note intact', async ({ page }) => {
  await seedOsmToken(page, 'expired-tok');
  await createPrivateFlag(page);

  await page.route(/\/api\/0\.6\/notes\.json(\?.*)?$/, async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { type: 'FeatureCollection', features: [] } });
      return;
    }
    await route.fulfill({ status: 401, body: 'Unauthorized' });
  });
  await page.route(/\/api\/0\.6\/way\/\d+\.json$/, (route) =>
    route.fulfill({ json: { elements: [] } }),
  );

  await page.getByRole('button', { name: /^Private · / }).click();
  const siteOrigin = new URL(
    (await page.getByRole('link', { name: /Edit in iD/ }).getAttribute('href'))!,
  ).origin;
  await page.getByRole('button', { name: 'Report to OSM…' }).click();
  const textarea = page.getByRole('textbox', { name: 'OpenStreetMap note' });
  await textarea.fill('Do not lose this text');

  await page.getByRole('button', { name: 'Post OSM note' }).click();

  await expect(page.getByRole('alert')).toHaveText(/sign-in expired/i);
  await expect(textarea).toHaveValue('Do not lose this text');
  await expect(page.getByRole('button', { name: 'Post OSM note' })).toHaveCount(0);
  const remaining = await page.evaluate(
    (origin) => localStorage.getItem(`brp:osm-token:${origin}`),
    siteOrigin,
  );
  expect(remaining).toBeNull();
});
