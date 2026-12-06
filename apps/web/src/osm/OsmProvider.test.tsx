import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useContext } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePlanner } from '../state/store';
import { resolveOsmConfig } from './config';
import {
  clearOsmToken,
  loadOsmToken,
  osmTokenStorageKey,
  saveOsmToken,
  startOAuthLogin,
} from './oauth';
import { OsmContext } from './osmContext';
import { OsmProvider, type PopupTab } from './OsmProvider';

const config = resolveOsmConfig({
  VITE_OSM_SITE_URL: 'https://master.apis.dev.openstreetmap.org',
  VITE_OSM_CLIENT_ID: 'cid-test',
});

const loopbackLocation = {
  protocol: 'http:',
  hostname: '127.0.0.1',
  port: '8080',
  origin: 'http://127.0.0.1:8080',
  pathname: '/',
};

function Probe() {
  const { token, authError, loopbackUrl, connect, disconnect } = useContext(OsmContext);
  return (
    <div>
      <span data-testid="token">{token ?? 'none'}</span>
      <span data-testid="error">{authError ?? ''}</span>
      <span data-testid="loopback">{loopbackUrl ?? ''}</span>
      <button type="button" onClick={() => void connect('flag-1')}>
        Connect
      </button>
      <button type="button" onClick={disconnect}>
        Disconnect
      </button>
    </div>
  );
}

afterEach(() => {
  clearOsmToken(config.siteUrl);
  localStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('OsmProvider', () => {
  it('opens OAuth sign-in in a new tab, syncs tokens across tabs, and clears on disconnect', async () => {
    saveOsmToken(config.siteUrl, 'saved-tok');
    const tab: PopupTab = { location: { href: '' }, close: vi.fn() };
    const openTab = vi.fn(() => tab);
    const navigate = vi.fn<(url: string) => void>();

    render(
      <OsmProvider
        config={config}
        location={loopbackLocation}
        openTab={openTab}
        navigate={navigate}
      >
        <Probe />
      </OsmProvider>,
    );
    expect(screen.getByTestId('token')).toHaveTextContent('saved-tok');

    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(screen.getByTestId('token')).toHaveTextContent('none');
    expect(loadOsmToken(config.siteUrl)).toBeUndefined();

    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    const authUrl = new URL(tab.location.href);
    expect(authUrl.origin).toBe('https://master.apis.dev.openstreetmap.org');
    expect(authUrl.pathname).toBe('/oauth2/authorize');
    expect(authUrl.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8080/');
    expect(authUrl.searchParams.get('scope')).toBe('write_notes');

    // Unrelated storage events are ignored; the active site's token key updates this tab in place.
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated', newValue: 'wrong' }));
    });
    expect(screen.getByTestId('token')).toHaveTextContent('none');
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: osmTokenStorageKey(config.siteUrl),
          newValue: 'from-other-tab',
        }),
      );
    });
    expect(screen.getByTestId('token')).toHaveTextContent('from-other-tab');
  });

  it('falls back to same-tab navigation when popups are blocked, and refuses http://localhost', async () => {
    const navigate = vi.fn<(url: string) => void>();
    const { unmount } = render(
      <OsmProvider
        config={config}
        location={loopbackLocation}
        openTab={() => null}
        navigate={navigate}
      >
        <Probe />
      </OsmProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(navigate).toHaveBeenCalledTimes(1);
    unmount();

    const openTab = vi.fn(() => null);
    render(
      <OsmProvider
        config={config}
        location={{
          protocol: 'http:',
          hostname: 'localhost',
          port: '8080',
          origin: 'http://localhost:8080',
          pathname: '/',
        }}
        openTab={openTab}
        navigate={navigate}
      >
        <Probe />
      </OsmProvider>,
    );
    expect(screen.getByTestId('loopback')).toHaveTextContent('http://127.0.0.1:8080/');
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(openTab).not.toHaveBeenCalled();
    expect(screen.getByTestId('error')).toHaveTextContent('http://127.0.0.1:8080/');
  });

  it('closes the OAuth tab and shows a close hint when opened in a new tab', async () => {
    const authUrl = new URL(
      await startOAuthLogin({
        config,
        redirectUri: 'http://127.0.0.1:8080/',
        flagId: 'flag-9',
        openedInNewTab: true,
      }),
    );
    const state = authUrl.searchParams.get('state')!;
    window.history.replaceState({}, '', `/?code=ok-code&state=${encodeURIComponent(state)}#kept`);

    const closeTab = vi.fn();
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ access_token: 'fresh-tok' }), { status: 200 }),
      );

    render(
      <OsmProvider
        config={config}
        location={loopbackLocation}
        closeTab={closeTab}
        fetchFn={fetchFn}
      >
        <Probe />
      </OsmProvider>,
    );

    await waitFor(() =>
      expect(
        screen.getByText(/Connected to OpenStreetMap\. You can close this tab/),
      ).toBeInTheDocument(),
    );
    expect(closeTab).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#kept');
    expect(loadOsmToken(config.siteUrl)).toBe('fresh-tok');

    await userEvent.click(screen.getByRole('button', { name: 'Open Route Planner here' }));
    expect(screen.getByTestId('token')).toHaveTextContent('fresh-tok');
  });

  it('reopens the flag report panel on a same-tab callback and surfaces OAuth errors', async () => {
    const authUrl = new URL(
      await startOAuthLogin({
        config,
        redirectUri: 'http://127.0.0.1:8080/',
        flagId: 'flag-9',
      }),
    );
    const state = authUrl.searchParams.get('state')!;
    window.history.replaceState({}, '', `/?code=ok-code&state=${encodeURIComponent(state)}`);

    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ access_token: 'same-tab-tok' }), { status: 200 }),
      );

    const { unmount } = render(
      <OsmProvider config={config} location={loopbackLocation} fetchFn={fetchFn}>
        <Probe />
      </OsmProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('token')).toHaveTextContent('same-tab-tok'));
    expect(usePlanner.getState().reportingFlagId).toBe('flag-9');
    unmount();

    await startOAuthLogin({
      config,
      redirectUri: 'http://127.0.0.1:8080/',
      flagId: 'flag-3',
    });
    window.history.replaceState({}, '', '/?error=access_denied&error_description=Denied+by+user');

    render(
      <OsmProvider config={config} location={loopbackLocation}>
        <Probe />
      </OsmProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('Denied by user'));
    expect(window.location.search).toBe('');
    expect(usePlanner.getState().reportingFlagId).toBe('flag-3');
  });

  it('shows the error in the new tab when token exchange fails', async () => {
    const authUrl = new URL(
      await startOAuthLogin({
        config,
        redirectUri: 'http://127.0.0.1:8080/',
        openedInNewTab: true,
      }),
    );
    const state = authUrl.searchParams.get('state')!;
    window.history.replaceState({}, '', `/?code=bad&state=${encodeURIComponent(state)}`);

    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 503 }));
    render(
      <OsmProvider config={config} location={loopbackLocation} fetchFn={fetchFn}>
        <Probe />
      </OsmProvider>,
    );

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/HTTP 503/));
    expect(window.location.search).toBe('');
  });
});
