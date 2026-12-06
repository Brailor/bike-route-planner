import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { resolveOsmConfig } from '../osm/config';
import { OsmContext, type OsmService } from '../osm/osmContext';
import { OsmError, type OsmReporter } from '../osm/types';
import { usePlanner } from '../state/store';
import type { AvoidFlag } from '../types';
import { OsmReportPanel } from './OsmReportPanel';

const flag: AvoidFlag = {
  id: 'flag-1',
  geometry: {
    type: 'LineString',
    coordinates: [
      [16.3, 48.2],
      [16.304, 48.2],
    ],
  },
  osmWayIds: [123456],
  reason: 'bad_surface',
  note: 'Deep mud and ruts',
  createdAt: '2026-12-05T09:00:00.000Z',
};

function makeReporter(overrides: Partial<OsmReporter> = {}): OsmReporter {
  return {
    siteUrl: 'https://www.openstreetmap.org',
    createNote: vi.fn<OsmReporter['createNote']>().mockResolvedValue({
      noteId: 777,
      url: 'https://www.openstreetmap.org/note/777',
      reportedAt: '2026-12-05T10:00:00.000Z',
      status: 'open',
    }),
    findNearbyNotes: vi.fn<OsmReporter['findNearbyNotes']>().mockResolvedValue([]),
    getNoteStatus: vi.fn<OsmReporter['getNoteStatus']>().mockResolvedValue('open'),
    getWayTags: vi.fn<OsmReporter['getWayTags']>().mockResolvedValue(undefined),
    ...overrides,
  };
}

function renderPanel(
  options: {
    flag?: AvoidFlag;
    service?: Partial<OsmService>;
    reporter?: Partial<OsmReporter>;
    onClose?: () => void;
  } = {},
) {
  const f = options.flag ?? flag;
  usePlanner.setState({ flags: [f], editingFlagId: f.id, reportingFlagId: f.id });
  const reporter = makeReporter(options.reporter);
  const service: OsmService = {
    config: resolveOsmConfig({ VITE_OSM_CLIENT_ID: 'cid-1' }),
    reporter,
    token: 'tok-1',
    authError: undefined,
    loopbackUrl: undefined,
    connect: vi.fn<OsmService['connect']>().mockResolvedValue(undefined),
    disconnect: vi.fn<OsmService['disconnect']>(),
    clearAuthError: vi.fn<OsmService['clearAuthError']>(),
    ...options.service,
  };
  const onClose = options.onClose ?? vi.fn();
  render(
    <OsmContext.Provider value={service}>
      <OsmReportPanel flag={f} onClose={onClose} />
    </OsmContext.Provider>,
  );
  return { service, reporter, onClose };
}

describe('OsmReportPanel', () => {
  it('loads nearby notes and current OSM way tags, and enriches an untouched note', async () => {
    renderPanel({
      reporter: {
        findNearbyNotes: vi.fn<OsmReporter['findNearbyNotes']>().mockResolvedValue([
          {
            id: 404,
            url: 'https://www.openstreetmap.org/note/404',
            point: [16.302, 48.2],
            status: 'open',
            text: 'Already reported mud here',
            createdAt: '2026-12-01T10:00:00.000Z',
          },
        ]),
        getWayTags: vi
          .fn<OsmReporter['getWayTags']>()
          .mockResolvedValue({ highway: 'track', surface: 'asphalt', source: 'ignored' }),
      },
    });

    await waitFor(() =>
      expect(screen.getByText(/1 open OSM note already exists nearby/)).toBeInTheDocument(),
    );
    expect(screen.getByRole('link', { name: 'Note #404' })).toHaveAttribute(
      'href',
      'https://www.openstreetmap.org/note/404',
    );
    expect(screen.getByText(/Way 123456: highway=track, surface=asphalt/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'OpenStreetMap note' })).toHaveValue(
      [
        'Surface is worse than mapped for cycling (~296 m)',
        '',
        'Deep mud and ruts',
        '',
        'Way:',
        'https://www.openstreetmap.org/way/123456 (highway=track, surface=asphalt)',
        '',
        '#bike-route-planner',
      ].join('\n'),
    );
  });

  it('does not overwrite the note once the user has started editing it', async () => {
    let resolveTags!: (tags: Record<string, string>) => void;
    const tagsPromise = new Promise<Record<string, string>>((r) => {
      resolveTags = r;
    });
    renderPanel({
      reporter: { getWayTags: vi.fn<OsmReporter['getWayTags']>().mockReturnValue(tagsPromise) },
    });

    const box = screen.getByRole('textbox', { name: 'OpenStreetMap note' });
    await userEvent.clear(box);
    await userEvent.type(box, 'My custom description');
    resolveTags({ highway: 'track', surface: 'asphalt' });

    await waitFor(() =>
      expect(screen.getByText(/Way 123456: highway=track, surface=asphalt/)).toBeInTheDocument(),
    );
    expect(box).toHaveValue('My custom description');
  });

  it('shows the personal-preference caution for too_steep and handles nearby lookup failure softly', async () => {
    renderPanel({
      flag: { ...flag, reason: 'too_steep' },
      reporter: {
        findNearbyNotes: vi
          .fn<OsmReporter['findNearbyNotes']>()
          .mockRejectedValue(new OsmError('offline', 'unavailable')),
      },
    });
    expect(screen.getByText(/personal preference/i)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText(/Couldn’t check nearby OSM notes/)).toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'Post OSM note' })).toBeEnabled();
  });

  it('posts the note, saves the OsmReport on the flag, and closes the panel', async () => {
    const createNote = vi.fn<OsmReporter['createNote']>().mockResolvedValue({
      noteId: 777,
      url: 'https://www.openstreetmap.org/note/777',
      reportedAt: '2026-12-05T10:00:00.000Z',
      status: 'open',
    });
    const { onClose } = renderPanel({ reporter: { createNote } });
    const box = screen.getByRole('textbox', { name: 'OpenStreetMap note' });
    await userEvent.clear(box);
    await userEvent.type(box, 'Track is deep mud');

    await userEvent.click(screen.getByRole('button', { name: 'Post OSM note' }));

    expect(createNote).toHaveBeenCalledWith({
      point: [16.302, 48.2],
      text: 'Track is deep mud',
      accessToken: 'tok-1',
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(usePlanner.getState().flags[0]?.osmReport).toEqual({
      noteId: 777,
      url: 'https://www.openstreetmap.org/note/777',
      reportedAt: '2026-12-05T10:00:00.000Z',
      status: 'open',
    });
  });

  it('disconnects and prompts to reconnect when OSM rejects the token (401/403)', async () => {
    const { service, onClose } = renderPanel({
      reporter: {
        createNote: vi
          .fn<OsmReporter['createNote']>()
          .mockRejectedValue(new OsmError('Expired', 'unauthorized')),
      },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Post OSM note' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/sign-in expired/i));
    expect(service.disconnect).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows Connect OpenStreetMap when signed out, loopback warning on http://localhost, and unconfigured notice without clientId', async () => {
    const { service } = renderPanel({
      service: { token: undefined, authError: 'Cancelled' },
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Cancelled');
    await userEvent.click(screen.getByRole('button', { name: 'Connect OpenStreetMap' }));
    expect(service.connect).toHaveBeenCalledWith('flag-1');

    // On http://localhost, OSM rejects the redirect URI: show a clickable 127.0.0.1 link instead.
    renderPanel({
      service: { token: undefined, loopbackUrl: 'http://127.0.0.1:8080/' },
    });
    expect(screen.getByRole('link', { name: 'http://127.0.0.1:8080/' })).toHaveAttribute(
      'href',
      'http://127.0.0.1:8080/',
    );

    // Without clientId, note posting says so while keeping Edit in iD available.
    renderPanel({
      service: { config: resolveOsmConfig({}), token: undefined },
    });
    expect(screen.getByText(/not configured|isn’t configured/i)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Edit in iD/ })[0]).toHaveAttribute(
      'href',
      'https://www.openstreetmap.org/edit?editor=id&way=123456',
    );
  });

  it('disables posting when the note text is blank', async () => {
    renderPanel();
    const box = screen.getByRole('textbox', { name: 'OpenStreetMap note' });
    await userEvent.clear(box);
    expect(screen.getByRole('button', { name: 'Post OSM note' })).toBeDisabled();
  });
});
