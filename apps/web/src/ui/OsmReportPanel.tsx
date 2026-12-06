import { useContext, useEffect, useRef, useState } from 'react';
import {
  buildOsmNoteText,
  flagMidpoint,
  MAX_WAYS_IN_NOTE,
  OSM_REASON_GUIDANCE,
  osmEditUrl,
  pickRelevantTags,
} from '../osm/format';
import { OsmContext } from '../osm/osmContext';
import { OsmError, type NearbyOsmNote } from '../osm/types';
import { usePlanner } from '../state/store';
import type { AvoidFlag } from '../types';

interface OsmReportPanelProps {
  flag: AvoidFlag;
  onClose: () => void;
}

/**
 * Form inside the flag editor for posting a flagged section as an OpenStreetMap note (ADR 0020).
 * Checks nearby open notes for duplicates and fetches the affected ways' current OSM tags before posting.
 */
export function OsmReportPanel({ flag, onClose }: OsmReportPanelProps) {
  const { config, reporter, token, authError, loopbackUrl, connect, disconnect, clearAuthError } =
    useContext(OsmContext);
  const { setFlagOsmReport } = usePlanner.getState();

  const [text, setText] = useState(() => buildOsmNoteText(flag, { siteUrl: reporter.siteUrl }));
  const dirtyRef = useRef(false);
  const [loadingContext, setLoadingContext] = useState(true);
  const [nearbyNotes, setNearbyNotes] = useState<NearbyOsmNote[]>([]);
  const [nearbyError, setNearbyError] = useState(false);
  const [wayTags, setWayTags] = useState<Record<number, Record<string, string>>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | undefined>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const midpoint = flagMidpoint(flag);
    const wayIds = (flag.osmWayIds ?? []).slice(0, MAX_WAYS_IN_NOTE);

    const nearbyPromise = reporter.findNearbyNotes(midpoint, 100, signal).then(
      (notes) => {
        if (!signal.aborted) {
          setNearbyNotes(notes);
          setNearbyError(false);
        }
      },
      () => {
        if (!signal.aborted) setNearbyError(true);
      },
    );

    const waysPromise = Promise.all(
      wayIds.map(async (id): Promise<[number, Record<string, string> | undefined]> => {
        try {
          return [id, await reporter.getWayTags(id, signal)];
        } catch {
          return [id, undefined];
        }
      }),
    ).then((entries) => {
      if (signal.aborted) return;
      const collected: Record<number, Record<string, string>> = {};
      for (const [id, tags] of entries) {
        if (tags) collected[id] = tags;
      }
      setWayTags(collected);
      if (!dirtyRef.current && Object.keys(collected).length > 0) {
        setText(buildOsmNoteText(flag, { wayTags: collected, siteUrl: reporter.siteUrl }));
      }
    });

    void Promise.all([nearbyPromise, waysPromise]).then(() => {
      if (!signal.aborted) setLoadingContext(false);
    });

    return () => controller.abort();
  }, [flag, reporter]);

  const guidance = OSM_REASON_GUIDANCE[flag.reason ?? 'other'];
  const waySummaries = (flag.osmWayIds ?? [])
    .slice(0, MAX_WAYS_IN_NOTE)
    .map((id) => ({ id, tags: wayTags[id] ? pickRelevantTags(wayTags[id]) : [] }))
    .filter((entry) => entry.tags.length > 0);

  async function submit() {
    if (!token || !text.trim()) return;
    setSubmitting(true);
    setSubmitError(undefined);
    clearAuthError();
    try {
      const report = await reporter.createNote({
        point: flagMidpoint(flag),
        text,
        accessToken: token,
      });
      setFlagOsmReport(flag.id, report);
      onClose();
    } catch (err: unknown) {
      if (err instanceof OsmError && err.kind === 'unauthorized') {
        disconnect();
        setSubmitError('OpenStreetMap sign-in expired. Connect again to post.');
      } else {
        setSubmitError(err instanceof Error ? err.message : 'Could not post OpenStreetMap note.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="osm-report" aria-label="Report to OpenStreetMap">
      {guidance.caution && (
        <p className="status status--warning" role="status">
          {guidance.caution}
        </p>
      )}

      {loadingContext && <p className="field__hint">Checking OpenStreetMap…</p>}

      {nearbyNotes.length > 0 && (
        <div className="osm-report__nearby" role="status">
          <p className="status status--warning">
            {nearbyNotes.length === 1
              ? '1 open OSM note already exists nearby — check before posting a duplicate:'
              : `${nearbyNotes.length} open OSM notes already exist nearby — check before posting a duplicate:`}
          </p>
          <ul className="osm-report__list">
            {nearbyNotes.map((note) => (
              <li key={note.id}>
                <a href={note.url} target="_blank" rel="noreferrer">
                  Note #{note.id}
                </a>
                {note.text && `: ${note.text}`}
              </li>
            ))}
          </ul>
        </div>
      )}

      {nearbyError && <p className="field__hint">Couldn’t check nearby OSM notes.</p>}

      {waySummaries.length > 0 && (
        <div className="osm-report__tags">
          <span className="field__hint">Current OSM tags:</span>
          <ul className="osm-report__list">
            {waySummaries.map(({ id, tags }) => (
              <li key={id}>
                Way {id}: {tags.map(([k, v]) => `${k}=${v}`).join(', ')}
              </li>
            ))}
          </ul>
        </div>
      )}

      <label className="field">
        <span className="field__label">OpenStreetMap note</span>
        <textarea
          rows={6}
          value={text}
          onChange={(e) => {
            dirtyRef.current = true;
            setText(e.target.value);
          }}
        />
      </label>
      <p className="field__hint">
        {guidance.prompt} Public on OpenStreetMap — leave out personal details.
      </p>

      {(submitError || authError) && (
        <p className="status status--error" role="alert">
          {submitError ?? authError}
        </p>
      )}

      {token ? (
        <div className="flag-panel__actions">
          <button
            type="button"
            className="button button--primary"
            disabled={submitting || !text.trim()}
            onClick={() => void submit()}
          >
            {submitting ? 'Posting…' : 'Post OSM note'}
          </button>
          <button type="button" className="button" disabled={submitting} onClick={disconnect}>
            Disconnect OSM
          </button>
        </div>
      ) : !config.clientId ? (
        <p className="field__hint">
          OpenStreetMap note posting isn’t configured in this build. You can still edit the way
          directly in iD.
        </p>
      ) : loopbackUrl ? (
        <p className="status status--warning" role="status">
          OpenStreetMap doesn’t allow sign-in from <code>http://localhost</code>. Open the app at{' '}
          <a href={loopbackUrl}>{loopbackUrl}</a> to connect.
        </p>
      ) : (
        <>
          <div className="flag-panel__actions">
            <button
              type="button"
              className="button button--primary"
              onClick={() => void connect(flag.id)}
            >
              Connect OpenStreetMap
            </button>
          </div>
          <p className="field__hint">
            Opens OpenStreetMap in a new tab so local mappers can reply or notify you when fixed.
          </p>
        </>
      )}

      <div className="flag-panel__actions">
        <button type="button" className="button" onClick={onClose}>
          Back
        </button>
        <a
          className="button button--link"
          href={osmEditUrl(flag, reporter.siteUrl)}
          target="_blank"
          rel="noreferrer"
        >
          Edit in iD ↗
        </a>
      </div>
    </div>
  );
}
