import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { resolveOsmConfig } from '../osm/config';
import { OsmContext, type OsmService } from '../osm/osmContext';
import type { OsmReporter } from '../osm/types';
import { usePlanner } from '../state/store';
import { fixtureRoute } from '../test/route';
import { FlagList } from './FlagList';

const store = () => usePlanner.getState();

/** Two flags on the fixture route: a private one with a note, and one without details. */
function withFlags() {
  store().setRoute(fixtureRoute);
  store().startFlagSelection();
  store().confirmFlag({ reason: 'private', note: 'gate locked' });
  store().startFlagSelection();
  store().confirmFlag({});
  render(<FlagList />);
  return store().flags.map((f) => f.id) as [string, string];
}

const item = (name: RegExp) => screen.getByRole('button', { name });

describe('FlagList', () => {
  it('shows nothing without flags', () => {
    const { container } = render(<FlagList />);
    expect(container).toBeEmptyDOMElement();
  });

  it('lists each flag with its reason, length and note', () => {
    withFlags();
    expect(screen.getByTestId('flag-count')).toHaveTextContent('2 flagged sections');
    expect(item(/^Private · \d/)).toHaveTextContent('gate locked');
    expect(item(/^Flagged section · \d/)).toBeInTheDocument();
  });

  it('opens a flag for editing and shows it on the map', async () => {
    const [a] = withFlags();
    await userEvent.click(item(/^Private/));
    expect(store().editingFlagId).toBe(a);
    expect(store().mapFocus?.points).toHaveLength(store().flags[0]!.geometry.coordinates.length);
    expect(screen.getByRole('combobox', { name: 'Reason (optional)' })).toHaveValue('private');
    expect(screen.getByRole('textbox', { name: 'Note (optional)' })).toHaveValue('gate locked');
  });

  it('saves edited details', async () => {
    const [a] = withFlags();
    await userEvent.click(item(/^Private/));
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Reason (optional)' }),
      'Too steep',
    );
    await userEvent.clear(screen.getByRole('textbox', { name: 'Note (optional)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(store().flags.find((f) => f.id === a)).toMatchObject({ reason: 'too_steep' });
    expect(store().flags.find((f) => f.id === a)).not.toHaveProperty('note');
    expect(item(/^Too steep/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('starts the form from the flag that was opened', async () => {
    withFlags();
    await userEvent.click(item(/^Private/));
    await userEvent.click(item(/^Flagged section/));
    expect(screen.getByRole('combobox', { name: 'Reason (optional)' })).toHaveValue('');
  });

  it('asks before deleting, and can keep the flag', async () => {
    const [a, b] = withFlags();
    await userEvent.click(item(/^Private/));
    await userEvent.click(screen.getByRole('button', { name: 'Delete…' }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(store().flags).toHaveLength(2);

    await userEvent.click(screen.getByRole('button', { name: 'Delete…' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(store().flags.map((f) => f.id)).toEqual([b]);
    expect(screen.getByTestId('flag-count')).toHaveTextContent('1 flagged section');
    expect(a).not.toBe(b);
  });

  it('hides and shows the layer, noting that hidden flags still apply', async () => {
    withFlags();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show on map' }));
    expect(store().flagsVisible).toBe(false);
    expect(screen.getByText('Hidden flags still apply to every route.')).toBeInTheDocument();

    // Opening a flag shows the layer again: it's highlighted there.
    await userEvent.click(item(/^Private/));
    expect(store().flagsVisible).toBe(true);
  });

  it('follows a flag opened from the map', () => {
    const [, b] = withFlags();
    act(() => store().editFlag(b));
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(item(/^Flagged section/).closest('li')).toHaveAttribute('aria-current', 'true');
  });

  it('opens Report to OSM and offers an Edit in iD link from the flag editor', async () => {
    store().setRoute(fixtureRoute);
    store().startFlagSelection();
    store().confirmFlag({ reason: 'private', note: 'locked gate' });
    const reporter: OsmReporter = {
      siteUrl: 'https://www.openstreetmap.org',
      createNote: vi.fn<OsmReporter['createNote']>(),
      findNearbyNotes: vi.fn<OsmReporter['findNearbyNotes']>().mockResolvedValue([]),
      getNoteStatus: vi.fn<OsmReporter['getNoteStatus']>().mockResolvedValue('open'),
      getWayTags: vi.fn<OsmReporter['getWayTags']>().mockResolvedValue(undefined),
    };
    const service: OsmService = {
      config: resolveOsmConfig({ VITE_OSM_CLIENT_ID: 'cid' }),
      reporter,
      token: 'tok',
      authError: undefined,
      loopbackUrl: undefined,
      connect: vi.fn<OsmService['connect']>().mockResolvedValue(undefined),
      disconnect: vi.fn<OsmService['disconnect']>(),
      clearAuthError: vi.fn<OsmService['clearAuthError']>(),
    };
    render(
      <OsmContext.Provider value={service}>
        <FlagList />
      </OsmContext.Provider>,
    );

    await userEvent.click(item(/^Private/));
    const wayId = store().flags[0]?.osmWayIds?.[0];
    expect(screen.getByRole('link', { name: /Edit in iD/ })).toHaveAttribute(
      'href',
      `https://www.openstreetmap.org/edit?editor=id&way=${wayId}`,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Report to OSM…' }));
    expect(screen.getByRole('textbox', { name: 'OpenStreetMap note' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('shows reported OSM note status and refreshes it to Resolved', async () => {
    store().setRoute(fixtureRoute);
    store().startFlagSelection();
    store().confirmFlag({ reason: 'overgrown' });
    const flagId = store().flags[0]!.id;
    store().setFlagOsmReport(flagId, {
      noteId: 555,
      url: 'https://www.openstreetmap.org/note/555',
      reportedAt: '2026-12-05T10:00:00.000Z',
      status: 'open',
    });

    const getNoteStatus = vi
      .fn<OsmReporter['getNoteStatus']>()
      .mockRejectedValueOnce(new Error('OSM unavailable'))
      .mockResolvedValueOnce('closed');
    const reporter: OsmReporter = {
      siteUrl: 'https://www.openstreetmap.org',
      createNote: vi.fn<OsmReporter['createNote']>(),
      findNearbyNotes: vi.fn<OsmReporter['findNearbyNotes']>().mockResolvedValue([]),
      getNoteStatus,
      getWayTags: vi.fn<OsmReporter['getWayTags']>().mockResolvedValue(undefined),
    };
    const service: OsmService = {
      config: resolveOsmConfig({}),
      reporter,
      token: undefined,
      authError: undefined,
      loopbackUrl: undefined,
      connect: vi.fn<OsmService['connect']>().mockResolvedValue(undefined),
      disconnect: vi.fn<OsmService['disconnect']>(),
      clearAuthError: vi.fn<OsmService['clearAuthError']>(),
    };
    render(
      <OsmContext.Provider value={service}>
        <FlagList />
      </OsmContext.Provider>,
    );

    expect(item(/^Overgrown/)).toHaveTextContent('OSM #555 · Reported');
    await userEvent.click(item(/^Overgrown/));
    expect(screen.getByRole('link', { name: 'OSM note #555' })).toHaveAttribute(
      'href',
      'https://www.openstreetmap.org/note/555',
    );

    await userEvent.click(screen.getByRole('button', { name: 'Check status' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('OSM unavailable'));

    await userEvent.click(screen.getByRole('button', { name: 'Check status' }));
    await waitFor(() => expect(item(/^Overgrown/)).toHaveTextContent('OSM #555 · Resolved'));
    expect(screen.getByText(/remove this flag after the next map update/i)).toBeInTheDocument();
    expect(store().flags[0]?.osmReport?.status).toBe('closed');
  });
});
