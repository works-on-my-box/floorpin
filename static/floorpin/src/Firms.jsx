// The "Firms" window: for each kind of work, the organization of this service project a job goes to ("No firm" —
// none). The organizations are read when the window opens: one may have just been added under Customers. While the
// sample building is loaded its firms are used: the lists are off and the window says why.
import { useEffect, useRef, useState } from 'react';
import { call } from './api.js';
import { KINDS, KIND_LABELS, FIRMS_SAMPLE } from '../../../src/hints.js';

const has = (names, id) => !!id && !!names && Object.prototype.hasOwnProperty.call(names, id);

export function FirmsDialog({ open, building, sampleLoaded, onClose, onSaved }) {
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="fp-dialog fp-firms" aria-labelledby="fp-firms-title" onClose={onClose} onCancel={onClose}>
      {open && <FirmsForm building={building} sampleLoaded={sampleLoaded} onClose={onClose} onSaved={onSaved} />}
    </dialog>
  );
}

function FirmsForm({ building, sampleLoaded, onClose, onSaved }) {
  const [orgs, setOrgs] = useState({ state: 'loading', names: {}, error: '' });
  const [choice, setChoice] = useState(() => Object.fromEntries(KINDS.map((k) => {
    const row = ((building && building.trades) || []).find((t) => t && t.kind === k);
    return [k, row && row.orgId != null ? String(row.orgId) : ''];
  })));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    call('listFirms')
      .then((r) => { if (live) setOrgs({ state: 'ready', names: r.orgs || {}, error: '' }); })
      .catch((e) => { if (live) setOrgs({ state: 'error', names: {}, error: e.message }); });
    return () => { live = false; };
  }, []);

  const options = Object.entries(orgs.names).sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]));
  const none = orgs.state === 'ready' && !options.length;
  const valueOf = (k) => (has(orgs.names, choice[k]) ? choice[k] : '');

  async function save(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const r = await call('setTrades', { trades: KINDS.map((kind) => ({ kind, orgId: valueOf(kind) })) });
      onSaved(r.building, r.orgs || orgs.names);
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  }

  return (
    <form className="fp-form" onSubmit={save}>
      <h2 id="fp-firms-title" className="fp-dialog-title">Firms</h2>
      <p>Choose the organization of this service project that each kind of work goes to. A request sent to a firm is shared with the members of that organization in the portal.</p>
      {sampleLoaded && <p className="fp-firms-note" role="status">{FIRMS_SAMPLE}</p>}
      {orgs.state === 'loading' && <div className="fp-side-loading" role="status"><span className="fp-spinner" aria-hidden="true" />Loading organizations…</div>}
      {orgs.state === 'error' && <div className="fp-inline-error" role="alert"><p>{`The organizations could not be read. ${orgs.error}`}</p></div>}
      {none && <p className="fp-firms-note" role="status">This service project has no organizations yet. Add one under Customers, then choose it here.</p>}
      {orgs.state === 'ready' && !none && (
        <div className="fp-firms-list">
          {KINDS.map((k) => (
            <div key={k} className="fp-firms-row" data-kind={k}>
              <label className="fp-label" htmlFor={`fp-firm-${k}`}>{KIND_LABELS[k]}</label>
              <span className="fp-select">
                <select
                  id={`fp-firm-${k}`} value={valueOf(k)} disabled={sampleLoaded || saving}
                  onChange={(e) => setChoice((c) => ({ ...c, [k]: e.target.value }))}
                >
                  <option value="">No firm</option>
                  {options.map(([id, name]) => <option key={id} value={id}>{name || `organization ${id}`}</option>)}
                </select>
              </span>
            </div>
          ))}
        </div>
      )}
      {error && <div className="fp-inline-error" role="alert"><p>{`The firms were not saved. ${error}`}</p></div>}
      <div className="fp-form-actions">
        <button type="button" className="fp-btn fp-btn--subtle" onClick={onClose} disabled={saving}>Cancel</button>
        <button type="submit" className="fp-btn fp-btn--primary" disabled={sampleLoaded || saving || orgs.state !== 'ready' || none}>
          {saving ? <span className="fp-spinner fp-spinner--inverse" aria-hidden="true" /> : null}Save
        </button>
      </div>
    </form>
  );
}
