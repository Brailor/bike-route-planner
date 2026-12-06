import { createHash } from 'node:crypto';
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

test('create a flagged section, connect OSM in a new tab via PKCE, and create a note in OSM', async ({
  browser,
  baseURL,
}) => {
  // OSM forbids plain http://localhost for OAuth; run this flow on http://127.0.0.1 (or https).
  const url = new URL(baseURL ?? 'http://127.0.0.1:5173');
  const loggedInOnLocalhost = Boolean(process.env.E2E_USER && url.hostname === 'localhost');
  test.skip(
    loggedInOnLocalhost,
    'Container session cookies are scoped to E2E_BASE_URL; run with 127.0.0.1 for OAuth',
  );
  if (url.protocol === 'http:' && url.hostname === 'localhost') url.hostname = '127.0.0.1';
  const appOrigin = url.origin;

  const context = await browser.newContext({
    baseURL: appOrigin,
    storageState: process.env.E2E_USER ? 'e2e/.session.json' : undefined,
  });
  try {
    const page = await context.newPage();

    let authChallenge = '';
    let exchangedVerifier = '';
    let posted: { auth: string | undefined; body: Record<string, string> } | undefined;

    await context.route(/\/oauth2\/authorize\?/, async (route) => {
      const reqUrl = new URL(route.request().url());
      expect(reqUrl.searchParams.get('response_type')).toBe('code');
      expect(reqUrl.searchParams.get('scope')).toBe('write_notes');
      expect(reqUrl.searchParams.get('code_challenge_method')).toBe('S256');
      const redirectUri = reqUrl.searchParams.get('redirect_uri')!;
      const state = reqUrl.searchParams.get('state')!;
      authChallenge = reqUrl.searchParams.get('code_challenge')!;
      expect(redirectUri).toBe(`${appOrigin}/`);
      await route.fulfill({
        status: 302,
        headers: {
          Location: `${redirectUri}?code=e2e-auth-code&state=${encodeURIComponent(state)}`,
        },
      });
    });

    await context.route(/\/oauth2\/token$/, async (route) => {
      const params = new URLSearchParams(route.request().postData() ?? '');
      expect(params.get('grant_type')).toBe('authorization_code');
      expect(params.get('code')).toBe('e2e-auth-code');
      expect(params.get('redirect_uri')).toBe(`${appOrigin}/`);
      exchangedVerifier = params.get('code_verifier') ?? '';
      await route.fulfill({
        json: { access_token: 'e2e-pkce-token', token_type: 'Bearer', scope: 'write_notes' },
      });
    });

    await context.route(/\/api\/0\.6\/notes\.json(\?.*)?$/, async (route) => {
      const req = route.request();
      if (req.method() === 'GET') {
        await route.fulfill({ json: { type: 'FeatureCollection', features: [] } });
        return;
      }
      const params = Object.fromEntries(new URLSearchParams(req.postData() ?? ''));
      posted = { auth: req.headers().authorization, body: params };
      await route.fulfill({
        json: {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [Number(params.lon), Number(params.lat)] },
          properties: {
            id: 99002,
            date_created: '2026-12-06 18:00:00 UTC',
            status: 'open',
            comments: [{ text: params.text }],
          },
        },
      });
    });

    await context.route(/\/api\/0\.6\/way\/\d+\.json$/, (route) =>
      route.fulfill({ json: { elements: [] } }),
    );

    await openMap(page);
    await createPrivateFlag(page);

    await page.getByRole('button', { name: /^Private · / }).click();
    await page.getByRole('button', { name: 'Report to OSM…' }).click();

    const connectBtn = page.getByRole('button', { name: 'Connect OpenStreetMap' });
    if ((await connectBtn.count()) === 0) {
      test.skip(true, 'Requires VITE_OSM_CLIENT_ID in the build');
    }

    const textarea = page.getByRole('textbox', { name: 'OpenStreetMap note' });
    await textarea.fill('Private locked gate verified on site.');

    // Connecting opens OSM in a new tab; our tab stays on the route and receives the token via storage event.
    const popupPromise = context.waitForEvent('page');
    await connectBtn.click();
    const popup = await popupPromise;
    await popup.waitForEvent('close', { timeout: 10_000 }).catch(() => undefined);

    const postBtn = page.getByRole('button', { name: 'Post OSM note' });
    await expect(postBtn).toBeVisible({ timeout: 10_000 });
    // Draft note and route stayed intact in the original tab.
    await expect(textarea).toHaveValue('Private locked gate verified on site.');
    await expect(page.getByTestId('stat-distance')).toHaveText('3.7 km');

    // Confirm PKCE S256 verifier exchanged at /oauth2/token matches the challenge sent to /oauth2/authorize.
    const expectedChallenge = createHash('sha256')
      .update(exchangedVerifier)
      .digest('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(expectedChallenge).toBe(authChallenge);

    await postBtn.click();
    await expect(page.getByRole('link', { name: 'OSM note #99002' })).toBeVisible();
    expect(posted?.auth).toBe('Bearer e2e-pkce-token');
    expect(posted?.body.text).toBe('Private locked gate verified on site.');

    await openMap(page);
    await expect(
      page.getByRole('button', { name: /^Private · .*OSM #99002 · Reported/ }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});
