import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useContext } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePlanner } from '../state/store';
import { resolveOsmConfig } from './config';
import { clearOsmToken, loadOsmToken, saveOsmToken, startOAuthLogin } from './oauth';
import { OsmContext } from './osmContext';
import { OsmProvider } from './OsmProvider';

const config = resolveOsmConfig({
  VITE_OSM_SITE_URL: 'https://master.apis.dev.openstreetmap.org',
  VITE_OSM_CLIENT_ID: 'cid-test',
});

function Probe() {
  const { token, authError, connect, disconnect } = useContext(OsmContext);
  return (
    <div>
      <span data-testid="token">{token ?? 'none'}</span>
      <span data-testid="error">{authError ?? ''}</span>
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
  sessionStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('OsmProvider', () => {
  it('loads a stored token, starts PKCE login on connect, and clears the token on disconnect', async () => {
    saveOsmToken(config.siteUrl, 'saved-tok');
    const navigate = vi.fn<(url: string) => void>();
    render(
      <OsmProvider config={config} navigate={navigate}>
        <Probe />
      </OsmProvider>,
    );
    expect(screen.getByTestId('token')).toHaveTextContent('saved-tok');

    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(screen.getByTestId('token')).toHaveTextContent('none');
    expect(loadOsmToken(config.siteUrl)).toBeUndefined();

    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(navigate).toHaveBeenCalledTimes(1);
    const authUrl = new URL(navigate.mock.calls[0]![0]);
    expect(authUrl.origin).toBe('https://master.apis.dev.openstreetmap.org');
    expect(authUrl.pathname).toBe('/oauth2/authorize');
    expect(authUrl.searchParams.get('scope')).toBe('write_notes');
  });

  it('finishes an OAuth callback, cleans the URL, saves the token and reopens the flag report panel', async () => {
    const authUrl = new URL(
      await startOAuthLogin({
        config,
        redirectUri: `${window.location.origin}/`,
        flagId: 'flag-9',
      }),
    );
    const state = authUrl.searchParams.get('state')!;
    window.history.replaceState({}, '', `/?code=ok-code&state=${encodeURIComponent(state)}#kept`);

    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ access_token: 'fresh-tok' }), { status: 200 }),
      );

    render(
      <OsmProvider config={config} fetchFn={fetchFn}>
        <Probe />
      </OsmProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('token')).toHaveTextContent('fresh-tok'));
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#kept');
    expect(loadOsmToken(config.siteUrl)).toBe('fresh-tok');
    expect(usePlanner.getState().reportingFlagId).toBe('flag-9');
    expect(usePlanner.getState().editingFlagId).toBe('flag-9');
  });

  it('surfaces OAuth denial or token exchange failure and strips the query string', async () => {
    await startOAuthLogin({
      config,
      redirectUri: `${window.location.origin}/`,
      flagId: 'flag-3',
    });
    window.history.replaceState({}, '', '/?error=access_denied&error_description=Denied+by+user');

    render(
      <OsmProvider config={config}>
        <Probe />
      </OsmProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('Denied by user'));
    expect(window.location.search).toBe('');
    expect(usePlanner.getState().reportingFlagId).toBe('flag-3');
  });

  it('handles a failed token exchange by showing the error and cleaning the URL', async () => {
    const authUrl = new URL(
      await startOAuthLogin({
        config,
        redirectUri: `${window.location.origin}/`,
      }),
    );
    const state = authUrl.searchParams.get('state')!;
    window.history.replaceState({}, '', `/?code=bad&state=${encodeURIComponent(state)}`);

    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 503 }));
    render(
      <OsmProvider config={config} fetchFn={fetchFn}>
        <Probe />
      </OsmProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent(/HTTP 503/));
    expect(window.location.search).toBe('');
  });
});
