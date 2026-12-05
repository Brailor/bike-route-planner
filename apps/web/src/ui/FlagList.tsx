import { useContext, useState } from 'react';
import { FLAG_REASONS, flagLengthM, withDetails, type FlagReason } from '../flags/flag';
import { osmEditUrl } from '../osm/format';
import { OsmContext } from '../osm/osmContext';
import { usePlanner } from '../state/store';
import type { AvoidFlag, LonLat } from '../types';
import { FlagDetailsFields } from './FlagDetailsFields';
import { formatDistance } from './format';
import { OsmReportPanel } from './OsmReportPanel';

const flagCount = (n: number) => (n === 1 ? '1 flagged section' : `${n} flagged sections`);

const label = (flag: AvoidFlag) => (flag.reason ? FLAG_REASONS[flag.reason] : 'Flagged section');

/** Reason and note of one flag, reporting it to OSM, or deleting it (asks once more first). */
function FlagEditor({ flag }: { flag: AvoidFlag }) {
  const { updateFlag, deleteFlag, editFlag, openOsmReport, closeOsmReport, setFlagOsmReport } =
    usePlanner.getState();
  const reporting = usePlanner((s) => s.reportingFlagId === flag.id);
  const { reporter } = useContext(OsmContext);
  const [reason, setReason] = useState<FlagReason | ''>(flag.reason ?? '');
  const [note, setNote] = useState(flag.note ?? '');
  const [deleting, setDeleting] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | undefined>();

  if (reporting && !flag.osmReport) {
    const draftFlag = withDetails(flag, { ...(reason && { reason }), note });
    return (
      <div className="flag-editor">
        <OsmReportPanel flag={draftFlag} onClose={closeOsmReport} />
      </div>
    );
  }

  if (deleting)
    return (
      <div className="flag-editor">
        <p>Delete this flag? Routes will be free to use the section again.</p>
        <div className="flag-panel__actions">
          <button
            type="button"
            className="button button--danger"
            onClick={() => deleteFlag(flag.id)}
          >
            Delete
          </button>
          <button type="button" className="button" onClick={() => setDeleting(false)}>
            Keep
          </button>
        </div>
      </div>
    );

  async function refreshStatus() {
    if (!flag.osmReport) return;
    setCheckingStatus(true);
    setStatusError(undefined);
    try {
      const status = await reporter.getNoteStatus(flag.osmReport.noteId);
      setFlagOsmReport(flag.id, { ...flag.osmReport, status });
    } catch (err: unknown) {
      setStatusError(err instanceof Error ? err.message : 'Could not check note status.');
    } finally {
      setCheckingStatus(false);
    }
  }

  const editUrl = osmEditUrl(flag, reporter.siteUrl);

  return (
    <div className="flag-editor">
      <FlagDetailsFields reason={reason} note={note} onReason={setReason} onNote={setNote} />
      <div className="flag-panel__actions">
        <button
          type="button"
          className="button button--primary"
          onClick={() => updateFlag(flag.id, { ...(reason && { reason }), note })}
        >
          Save
        </button>
        <button type="button" className="button" onClick={() => editFlag(undefined)}>
          Cancel
        </button>
        <button type="button" className="button button--danger" onClick={() => setDeleting(true)}>
          Delete…
        </button>
      </div>
      <div className="flag-editor__osm">
        {flag.osmReport ? (
          <>
            <p className="flag-editor__osm-status">
              <a href={flag.osmReport.url} target="_blank" rel="noreferrer">
                OSM note #{flag.osmReport.noteId}
              </a>{' '}
              · {flag.osmReport.status === 'closed' ? 'Resolved' : 'Open'}
            </p>
            {flag.osmReport.status === 'closed' && (
              <p className="field__hint">
                Resolved in OSM — remove this flag after the next map update if fixed.
              </p>
            )}
            {statusError && (
              <p className="status status--error" role="alert">
                {statusError}
              </p>
            )}
            <div className="flag-panel__actions">
              <button
                type="button"
                className="button"
                disabled={checkingStatus}
                onClick={() => void refreshStatus()}
              >
                {checkingStatus ? 'Checking…' : 'Check status'}
              </button>
              <a className="button button--link" href={editUrl} target="_blank" rel="noreferrer">
                Edit in iD ↗
              </a>
            </div>
          </>
        ) : (
          <div className="flag-panel__actions">
            <button type="button" className="button" onClick={() => openOsmReport(flag.id)}>
              Report to OSM…
            </button>
            <a className="button button--link" href={editUrl} target="_blank" rel="noreferrer">
              Edit in iD ↗
            </a>
          </div>
        )}
      </div>
    </div>
  );
}

/** Every flag, with show/hide for the map layer. Picking one shows it on the map and opens it for editing. */
export function FlagList() {
  const flags = usePlanner((s) => s.flags);
  const visible = usePlanner((s) => s.flagsVisible);
  const editingId = usePlanner((s) => s.editingFlagId);
  const { setFlagsVisible, editFlag, showOnMap } = usePlanner.getState();

  if (!flags.length) return null;

  function open(flag: AvoidFlag) {
    if (!visible) setFlagsVisible(true);
    editFlag(flag.id);
    showOnMap(flag.geometry.coordinates.map(([lon = 0, lat = 0]): LonLat => [lon, lat]));
  }

  return (
    <div className="flag-list">
      <div className="flag-list__header">
        <span data-testid="flag-count">{flagCount(flags.length)}</span>
        <label className="field field--inline">
          <input
            type="checkbox"
            checked={visible}
            onChange={(e) => setFlagsVisible(e.target.checked)}
          />
          Show on map
        </label>
      </div>
      {!visible && <p className="status">Hidden flags still apply to every route.</p>}
      <ul className="flag-list__items">
        {flags.map((flag) => (
          <li key={flag.id} className="flag-list__item" aria-current={flag.id === editingId}>
            <button type="button" className="flag-list__open" onClick={() => open(flag)}>
              <span>
                {label(flag)} · {formatDistance(flagLengthM(flag))}
              </span>
              {flag.note && <span className="flag-list__note">{flag.note}</span>}
              {flag.osmReport && (
                <span
                  className={
                    flag.osmReport.status === 'closed'
                      ? 'flag-list__osm flag-list__osm--closed'
                      : 'flag-list__osm'
                  }
                >
                  OSM #{flag.osmReport.noteId} ·{' '}
                  {flag.osmReport.status === 'closed' ? 'Resolved' : 'Reported'}
                </span>
              )}
            </button>
            {flag.id === editingId && <FlagEditor flag={flag} />}
          </li>
        ))}
      </ul>
    </div>
  );
}
