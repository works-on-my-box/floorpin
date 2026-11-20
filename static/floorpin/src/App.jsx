// Страница «Floor plan» проекта: выбор этажа, план с булавками, фильтры, список «Without a pin», новый этаж.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { call, flag, openIssue, planUrl } from './api.js';
import PlanView from './PlanView.jsx';
import AddFloorForm from './AddFloorForm.jsx';
import { EmptyPlanArt, PinGlyph, PlusIcon } from './icons.jsx';
import { useSample, SampleStatus, SampleOffer, PageMenu, RemoveSampleDialog } from './Sample.jsx';
import { splitByPin, filterPins, countByStatus, replacePin, makePin, STATUS_LABELS } from '../../../src/logic.js';

const MAX_PAGES = 20; // до 2000 открытых заявок
const STATUS_FILTERS = [['all', 'All open'], ['todo', STATUS_LABELS.todo], ['progress', STATUS_LABELS.progress]];

const remembered = {
  get: (k) => { try { return window.localStorage.getItem(k); } catch (e) { return null; } },
  set: (k, v) => { try { window.localStorage.setItem(k, v); } catch (e) { /* хранилище браузера недоступно — не важно */ } },
};

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export default function App({ ctx }) {
  const projectId = ctx.extension.project.id;
  const floorMemo = `floorpin:floor:${projectId}`;
  const [phase, setPhase] = useState('loading'); // loading | error | ready
  const [loadError, setLoadError] = useState('');
  const [building, setBuilding] = useState(null);
  const [canEdit, setCanEdit] = useState(false);
  const [canSample, setCanSample] = useState(false);
  const [sampleInfo, setSampleInfo] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [rows, setRows] = useState([]);
  const [issues, setIssues] = useState({ state: 'loading', more: false, error: '' });
  const [floorId, setFloorId] = useState(null);
  const [status, setStatus] = useState('all');
  const [placing, setPlacing] = useState(null);
  const [adding, setAdding] = useState(false);
  const [plan, setPlan] = useState({ src: null, error: '', ms: null });
  const [planTry, setPlanTry] = useState(0);
  const planStart = useRef(0);
  const planCard = useRef(null);

  const loadIssues = useCallback(async () => {
    setIssues({ state: 'loading', more: false, error: '' });
    try {
      let all = [];
      let token = null;
      let pages = 0;
      do {
        const r = await call('listIssues', token ? { nextPageToken: token } : {});
        all = all.concat(r.issues);
        token = r.nextPageToken;
        pages += 1;
        setRows(all);
      } while (token && pages < MAX_PAGES);
      setIssues({ state: 'ready', more: !!token, error: '' });
    } catch (e) {
      setIssues({ state: 'error', more: false, error: e.message });
    }
  }, []);

  const sample = useSample({
    onFinished: (job, summary) => {
      // после загрузки — первый этаж примера; после уборки — как было запомнено
      const first = job.op === 'load' && job.state === 'done' && summary && summary.firstFloor;
      if (first) remembered.set(floorMemo, first);
      load(true);
    },
  });

  const load = useCallback(async (quiet) => {
    if (!quiet) setPhase('loading');
    loadIssues();
    try {
      const r = await call('getBuilding');
      setBuilding(r.building);
      setCanEdit(!!r.canEdit);
      setCanSample(!!r.canSample);
      setSampleInfo(r.sample);
      sample.track(r.job);
      const floors = r.building.floors;
      const memo = remembered.get(floorMemo);
      setFloorId((floors.find((f) => f.id === memo) || floors[0] || {}).id || null);
      setPhase('ready');
    } catch (e) {
      setLoadError(e.message);
      setPhase('error');
    }
  }, [floorMemo, loadIssues]);

  useEffect(() => { load(); }, [load]);

  const sampleLoaded = !!sampleInfo;
  const sampleBar = (
    <SampleStatus
      sample={sample} canSample={canSample} onRemove={() => setConfirmRemove(true)}
      unfinished={!!sampleInfo && sampleInfo.state === 'removing'}
    />
  );
  const removeDialog = (
    <RemoveSampleDialog
      open={confirmRemove} onCancel={() => setConfirmRemove(false)}
      onConfirm={() => { setConfirmRemove(false); sample.remove(); }}
    />
  );

  const floors = building ? building.floors : [];
  const floor = floors.find((f) => f.id === floorId) || null;

  useEffect(() => {
    if (!floor) return undefined;
    let live = true;
    planStart.current = performance.now();
    setPlan({ src: null, error: '', ms: null });
    planUrl(floor.id, floor.plan.attachmentId)
      .then((src) => { if (live) setPlan((p) => ({ ...p, src })); })
      .catch((e) => { if (live) setPlan({ src: null, error: e.message, ms: null }); });
    return () => { live = false; };
  }, [floor && floor.id, floor && floor.plan.attachmentId, planTry]);

  // на узком экране список под планом — при «Place on plan» план прокручивается в окно
  useEffect(() => {
    if (placing && planCard.current) planCard.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [placing]);

  useEffect(() => {
    if (!placing) return undefined;
    const esc = (e) => { if (e.key === 'Escape') setPlacing(null); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [placing]);

  const { pinned, unpinned } = useMemo(() => splitByPin(rows, floors), [rows, floors]);
  const onFloor = useMemo(() => (floor ? filterPins(pinned, { floorId: floor.id, status: 'all' }) : []), [pinned, floor]);
  const counts = countByStatus(onFloor);
  const shownPins = status === 'all' ? onFloor : onFloor.filter((r) => r.status.group === status);
  const shownUnpinned = status === 'all' ? unpinned : unpinned.filter((r) => r.status.group === status);

  function chooseFloor(id) {
    setFloorId(id);
    setPlacing(null);
    remembered.set(floorMemo, id);
  }

  function savePin(key, x, y, placed) {
    const before = rows.find((r) => r.key === key);
    const pin = makePin(floor.id, x, y);
    setRows((rs) => replacePin(rs, key, pin));
    call('setPin', { issueKey: key, floorId: floor.id, x: pin.x, y: pin.y })
      .then(() => { if (placed) flag('success', `${key} is on ${floor.name}`); })
      .catch((e) => {
        setRows((rs) => replacePin(rs, key, before ? before.pin : null));
        flag('error', placed ? `${key} was not placed` : `${key} was not moved`, e.message);
      });
  }

  function floorAdded(next, added) {
    setBuilding(next);
    setAdding(false);
    chooseFloor(added.id);
    flag('success', `${added.name} added`, 'Place open requests on the plan from the list next to it.');
  }

  if (phase === 'loading') {
    return (
      <div className="fp-app">
        <div className="fp-loading" role="status"><span className="fp-spinner" aria-hidden="true" />Loading floor plans…</div>
      </div>
    );
  }

  if (phase === 'error') {
    return (
      <div className="fp-app">
        <div className="fp-section-message fp-section-message--error" role="alert">
          <div className="fp-section-message-title">The floor plans could not be loaded</div>
          <p>{loadError}</p>
          <button type="button" className="fp-btn" onClick={load}>Try again</button>
        </div>
      </div>
    );
  }

  if (!floors.length) {
    return (
      <div className="fp-app">
        {sampleBar}
        {removeDialog}
        <div className="fp-empty">
          <EmptyPlanArt />
          <h2 className="fp-empty-title">Add your first floor</h2>
          <p className="fp-empty-text">Upload a floor plan and name the floor. Open requests in this project can then be pinned to the spot where the problem is.</p>
          {canSample && !sample.busy && !(sampleInfo && sampleInfo.state === 'removing') && <SampleOffer sample={sample} />}
          {canEdit
            ? <div className="fp-empty-form"><AddFloorForm suggestedName="" onAdded={floorAdded} /></div>
            : <p className="fp-subtle">Someone who can edit requests in this project can add the first floor.</p>}
        </div>
      </div>
    );
  }

  const legendNote = issues.state === 'loading' && !rows.length
    ? 'Loading requests…'
    : shownPins.length
      ? `${plural(shownPins.length, 'request', 'requests')} on ${floor.name}`
      : status === 'all' ? `No open requests on ${floor.name}` : `No requests ${STATUS_LABELS[status].toLowerCase()} on ${floor.name}`;

  return (
    <div className="fp-app" data-plan-ms={plan.ms ?? ''}>
      <div className="fp-toolbar">
        <div className="fp-filters">
          <label className="fp-select">
            <span className="fp-visually-hidden">Floor</span>
            <select value={floorId || ''} onChange={(e) => chooseFloor(e.target.value)}>
              {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </label>
          <div className="fp-segmented" role="group" aria-label="Status">
            {STATUS_FILTERS.map(([key, label]) => (
              <button key={key} type="button" className="fp-segment" aria-pressed={status === key} onClick={() => setStatus(key)}>
                {label}<span className="fp-segment-count">{counts[key]}</span>
              </button>
            ))}
          </div>
          {/* здесь встанут фильтры «вид работ» и «подрядчик» */}
        </div>
        <div className="fp-actions">
          {canEdit && (
            <button type="button" className="fp-btn" onClick={() => setAdding(true)}><PlusIcon />Add floor</button>
          )}
          {canSample && <PageMenu loaded={sampleLoaded} sample={sample} onRemove={() => setConfirmRemove(true)} />}
        </div>
      </div>

      {sampleBar}

      {placing && (
        <div className="fp-banner" role="status">
          <span>Click the spot on <strong>{floor.name}</strong> where <strong>{placing}</strong> is.</span>
          <button type="button" className="fp-btn fp-btn--subtle fp-btn--small" onClick={() => setPlacing(null)}>Cancel</button>
        </div>
      )}

      <div className="fp-layout">
        <section ref={planCard} className="fp-plan-card" aria-label={`Floor plan: ${floor.name}`}>
          {plan.src ? (
            <PlanView
              src={plan.src} floor={floor} pins={shownPins} canEdit={canEdit} placing={placing}
              onPlace={(x, y) => { const key = placing; setPlacing(null); savePin(key, x, y, true); }}
              onMove={(key, x, y) => savePin(key, x, y, false)}
              onOpen={openIssue}
              onLoaded={() => setPlan((p) => (p.ms === null ? { ...p, ms: Math.round(performance.now() - planStart.current) } : p))}
            />
          ) : plan.error ? (
            <div className="fp-plan-message" role="alert">
              <p>The plan image of {floor.name} could not be loaded. {plan.error}</p>
              <button type="button" className="fp-btn" onClick={() => setPlanTry((n) => n + 1)}>Try again</button>
            </div>
          ) : (
            <div className="fp-plan-message" role="status"><span className="fp-spinner" aria-hidden="true" />Loading plan…</div>
          )}
          <div className="fp-legend">
            <span className="fp-legend-item"><PinGlyph tone="todo" />To do</span>
            <span className="fp-legend-item"><PinGlyph tone="progress" />In progress</span>
            <span className="fp-legend-note">{legendNote}</span>
          </div>
        </section>

        <aside className="fp-side" aria-labelledby="fp-unpinned-title">
          <h2 id="fp-unpinned-title" className="fp-side-title">
            Without a pin
            {issues.state !== 'loading' && <span className="fp-badge">{shownUnpinned.length}</span>}
          </h2>
          <p className="fp-side-help">{canEdit ? 'Open requests that are not on any floor yet. Place them where the problem is.' : 'Open requests that are not on any floor yet.'}</p>
          {issues.state === 'error' ? (
            <div className="fp-inline-error" role="alert">
              <p>Requests could not be loaded. {issues.error}</p>
              <button type="button" className="fp-btn fp-btn--small" onClick={loadIssues}>Try again</button>
            </div>
          ) : issues.state === 'loading' && !rows.length ? (
            <div className="fp-side-loading" role="status"><span className="fp-spinner" aria-hidden="true" />Loading requests…</div>
          ) : shownUnpinned.length === 0 ? (
            <p className="fp-side-empty">{status === 'all' ? 'Every open request has a pin.' : `Every request ${STATUS_LABELS[status].toLowerCase()} has a pin.`}</p>
          ) : (
            <ul className="fp-list">
              {shownUnpinned.map((r) => (
                <li key={r.key} className={`fp-item${placing === r.key ? ' fp-item--placing' : ''}`}>
                  <div className="fp-item-head">
                    <button type="button" className="fp-key" onClick={() => openIssue(r.key)}>{r.key}</button>
                    <span className={`fp-lozenge fp-lozenge--${r.status.group}`}>{r.status.name || STATUS_LABELS[r.status.group]}</span>
                  </div>
                  <div className="fp-item-summary">{r.summary}</div>
                  {canEdit && (
                    <button
                      type="button" className="fp-btn fp-btn--small fp-item-action" aria-pressed={placing === r.key}
                      onClick={() => setPlacing(placing === r.key ? null : r.key)} disabled={!plan.src}
                    >
                      {placing === r.key ? 'Click the plan…' : 'Place on plan'}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {issues.more && <p className="fp-side-help">Showing the first {MAX_PAGES * 100} open requests.</p>}
        </aside>
      </div>

      <AddFloorDialog open={adding} onClose={() => setAdding(false)} onAdded={floorAdded} />
      {removeDialog}
    </div>
  );
}

function AddFloorDialog({ open, onClose, onAdded }) {
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="fp-dialog" aria-labelledby="fp-dialog-title" onClose={onClose} onCancel={onClose}>
      {open && (
        <>
          <h2 id="fp-dialog-title" className="fp-dialog-title">Add a floor</h2>
          <AddFloorForm onAdded={onAdded} onCancel={onClose} autoFocus />
        </>
      )}
    </dialog>
  );
}
