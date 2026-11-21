// Страница «Floor plan» проекта: выбор этажа, план с булавками, фильтры, список «Without a pin», новый этаж.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { call, flag, openIssue, planUrl } from './api.js';
import PlanView from './PlanView.jsx';
import AddFloorForm from './AddFloorForm.jsx';
import { EmptyPlanArt, PinGlyph, PlusIcon } from './icons.jsx';
import { useSample, SampleStatus, SampleOffer, PageMenu, RemoveSampleDialog } from './Sample.jsx';
import { HintsPanel, PinCard, KindSelect, KindLegend } from './Hints.jsx';
import { splitByPin, filterPins, countByStatus, replacePin, makePin, STATUS_LABELS } from '../../../src/logic.js';
import {
  KINDS, KIND_LABELS, KIND_LETTERS, effectiveKind, jobsList, repeatsOf, warrantyNote,
} from '../../../src/hints.js';
import { pageSuggestions, needsCheck, pausedLine } from '../../../src/suggest.js';

const MAX_PAGES = 20; // до 2000 открытых заявок
const STATUS_FILTERS = [['all', 'All open'], ['todo', STATUS_LABELS.todo], ['progress', STATUS_LABELS.progress]];

const remembered = {
  get: (k) => { try { return window.localStorage.getItem(k); } catch (e) { return null; } },
  set: (k, v) => { try { window.localStorage.setItem(k, v); } catch (e) { /* хранилище браузера недоступно — не важно */ } },
};

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// A moment for the person, in their time zone: "21 Nov, 15:00".
const shortTime = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// Today in the person's own time zone, for the warranty end date.
function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const kindOf = (r) => effectiveKind(r).kind;
const matchesKind = (r, filter) => filter === 'all' || (filter === 'none' ? !kindOf(r) : kindOf(r) === filter);
const matchesFirm = (r, filter) => filter === 'all' || (r.job && r.job.orgId === filter);
const replaceRow = (rows, key, patch) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r));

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
  const [closed, setClosed] = useState({ rows: [], ms: null });
  const [orgs, setOrgs] = useState(null); // organizations of the service project {id: name}; null — not read yet
  const [kindFilter, setKindFilter] = useState('all');
  const [firmFilter, setFirmFilter] = useState('all');
  const [selected, setSelected] = useState(null); // 'group:<anchor>' or 'job:<lead>:<orgId>'
  const [cardKey, setCardKey] = useState(null);
  const [sending, setSending] = useState(null);
  const [failures, setFailures] = useState({});
  const [suggest, setSuggest] = useState({ record: null, model: null }); // the model suggestions: judged places, model state
  const closedAsked = useRef(false);
  const cardRef = useRef(null);
  const today = useMemo(localDate, []);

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

  const loadSuggest = useCallback(() => {
    call('suggestState')
      .then((r) => setSuggest({ record: r.record || null, model: r.model || null }))
      .catch((e) => { console.warn('[floorpin] suggestions', e); setSuggest({ record: null, model: { reason: 'unavailable' } }); });
  }, []);

  const loadFirms = useCallback(() => {
    const t0 = performance.now();
    call('listFirms')
      .then((r) => { setOrgs(r.orgs || {}); document.body.dataset.firmsMs = String(Math.round(performance.now() - t0)); })
      .catch((e) => { console.warn('[floorpin] firms', e); setOrgs({}); });
  }, []);

  const load = useCallback(async (quiet) => {
    if (!quiet) setPhase('loading');
    closedAsked.current = false;
    setClosed({ rows: [], ms: null });
    loadIssues();
    loadFirms();
    loadSuggest();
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
  }, [floorMemo, loadIssues, loadFirms, loadSuggest]);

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

  // Finished requests are read once the plan is on screen; the plan and the list do not wait for them.
  useEffect(() => {
    if (plan.ms === null || closedAsked.current) return;
    closedAsked.current = true;
    const t0 = performance.now();
    call('listClosed')
      .then((r) => setClosed({ rows: r.issues || [], ms: Math.round(performance.now() - t0), serverMs: r.ms }))
      .catch((e) => { console.warn('[floorpin] closed requests', e); setClosed({ rows: [], ms: -1 }); });
  }, [plan.ms]);

  // на узком экране список под планом — при «Place on plan» план прокручивается в окно
  useEffect(() => {
    if (placing && planCard.current) planCard.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [placing]);

  useEffect(() => {
    if (!placing && !cardKey) return undefined;
    const esc = (e) => { if (e.key === 'Escape') { if (placing) setPlacing(null); else setCardKey(null); } };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [placing, cardKey]);

  // on a narrow screen the card is under the plan — bring it into view
  useEffect(() => {
    if (cardKey && cardRef.current) cardRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [cardKey]);

  const hints = useMemo(() => (building ? pageSuggestions(rows, building, orgs || {}, suggest.record) : []), [rows, building, orgs, suggest.record]);
  const check = {
    canEdit,
    needed: !!building && issues.state === 'ready' && needsCheck(rows, building, suggest.record),
    at: suggest.record && suggest.record.at,
    paused: pausedLine(suggest.model, shortTime),
    busy: sample.busy,
    onCheck: (again) => sample.check(again),
  };
  const jobs = useMemo(() => jobsList(rows, orgs || {}), [rows, orgs]);
  const repeats = useMemo(() => (building ? repeatsOf(rows, closed.rows, building) : {}), [rows, closed.rows, building]);
  const selection = useMemo(() => {
    if (!selected) return null;
    if (selected.startsWith('job:')) {
      const j = jobs.find((x) => `job:${x.id}` === selected);
      return j ? { keys: j.keys } : null;
    }
    const h = hints.find((x) => x.id === selected);
    return h ? { keys: h.keys } : null;
  }, [selected, hints, jobs]);
  const selKeys = useMemo(() => new Set(selection ? selection.keys : []), [selection]);
  const firmOptions = useMemo(() => {
    const seen = new Map();
    for (const t of (building && building.trades) || []) if (t && t.orgId && orgs && orgs[t.orgId]) seen.set(String(t.orgId), orgs[t.orgId]);
    for (const j of jobs) if (!seen.has(j.orgId)) seen.set(j.orgId, j.firm);
    return [...seen].map(([orgId, name]) => ({ orgId, name }));
  }, [building, orgs, jobs]);

  const { pinned, unpinned } = useMemo(() => splitByPin(rows, floors), [rows, floors]);
  const onFloor = useMemo(() => (floor ? filterPins(pinned, { floorId: floor.id, status: 'all' }) : [])
    .filter((r) => matchesKind(r, kindFilter) && matchesFirm(r, firmFilter)), [pinned, floor, kindFilter, firmFilter]);
  const counts = countByStatus(onFloor);
  const shownPins = (status === 'all' ? onFloor : onFloor.filter((r) => r.status.group === status)).map((r) => {
    const k = kindOf(r);
    return { ...r, mark: { letter: KIND_LETTERS[k] || null, kindLabel: k ? KIND_LABELS[k] : null, ring: !!r.job, hl: selKeys.has(r.key), dim: !!selection && !selKeys.has(r.key) } };
  });
  const ghosts = floor ? pinned.filter((r) => selKeys.has(r.key) && r.pin.floor !== floor.id)
    .map((r) => ({ key: r.key, x: r.pin.x, y: r.pin.y, letter: KIND_LETTERS[kindOf(r)] || null })) : [];
  const shownUnpinned = (status === 'all' ? unpinned : unpinned.filter((r) => r.status.group === status))
    .filter((r) => matchesKind(r, kindFilter) && matchesFirm(r, firmFilter));
  const cardRow = cardKey ? rows.find((r) => r.key === cardKey && r.pin) || null : null;
  const floorCount = (id) => (selection ? pinned.filter((r) => selKeys.has(r.key) && r.pin.floor === id).length : 0);

  function selectHint(id) {
    if (selected === id) { setSelected(null); return; }
    setSelected(id);
    const keys = id.startsWith('job:') ? ((jobs.find((x) => `job:${x.id}` === id) || {}).keys || []) : ((hints.find((x) => x.id === id) || {}).keys || []);
    const mine = pinned.filter((r) => keys.includes(r.key));
    if (floor && mine.length && !mine.some((r) => r.pin.floor === floor.id)) chooseFloor(mine[0].pin.floor);
  }

  function setKind(key, kind) {
    const before = rows.find((r) => r.key === key);
    setRows((rs) => replaceRow(rs, key, { kind: { v: 1, kind, by: 'user', at: null } }));
    call('setKind', { issueKey: key, kind })
      .then((r) => setRows((rs) => replaceRow(rs, key, { kind: r.kind })))
      .catch((e) => {
        setRows((rs) => replaceRow(rs, key, { kind: before ? before.kind : null }));
        flag('error', `The kind of work of ${key} was not saved`, e.message);
      });
  }

  async function sendJob({ keys, firm, repeatOf, hintId }) {
    setSending(hintId);
    setFailures((f) => ({ ...f, [hintId]: [] }));
    try {
      const r = await call('sendJob', { issueKeys: keys, orgId: firm.orgId, ...(repeatOf ? { repeatOf } : {}) });
      const ok = r.results.filter((x) => x.ok && x.job);
      const bad = r.results.filter((x) => !x.ok);
      setRows((rs) => rs.map((row) => {
        const hit = ok.find((x) => x.key === row.key);
        return hit ? { ...row, job: hit.job } : row;
      }));
      if (ok.length) {
        setSelected(`job:${r.lead}:${firm.orgId}`);
        flag('success', `Job sent to ${firm.name} · ${plural(ok.length, 'request', 'requests')}`);
      }
      if (bad.length) {
        setFailures((f) => ({ ...f, [hintId]: bad }));
        flag('error', `${plural(bad.length, 'request was', 'requests were')} not sent`, bad.map((x) => x.error).join(' '));
      }
    } catch (e) {
      setFailures((f) => ({ ...f, [hintId]: [{ key: 'all', error: e.message }] }));
      flag('error', 'The job was not sent', e.message);
    } finally {
      setSending(null);
    }
  }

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
    <div className="fp-app" data-plan-ms={plan.ms ?? ''} data-closed-ms={closed.ms ?? ''} data-closed-server-ms={closed.serverMs ?? ''} data-hints={hints.length}>
      <div className="fp-toolbar">
        <div className="fp-filters">
          <label className="fp-select">
            <span className="fp-visually-hidden">Floor</span>
            <select value={floorId || ''} onChange={(e) => chooseFloor(e.target.value)}>
              {floors.map((f) => {
                const n = floorCount(f.id);
                return <option key={f.id} value={f.id}>{n ? `${f.name} · ${n}` : f.name}</option>;
              })}
            </select>
          </label>
          <div className="fp-segmented" role="group" aria-label="Status">
            {STATUS_FILTERS.map(([key, label]) => (
              <button key={key} type="button" className="fp-segment" aria-pressed={status === key} onClick={() => setStatus(key)}>
                {label}<span className="fp-segment-count">{counts[key]}</span>
              </button>
            ))}
          </div>
          <label className="fp-select fp-select--filter">
            <span className="fp-visually-hidden">Kind of work</span>
            <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
              <option value="all">All kinds of work</option>
              {KINDS.map((k) => <option key={k} value={k}>{KIND_LETTERS[k] ? `${KIND_LETTERS[k]} · ${KIND_LABELS[k]}` : KIND_LABELS[k]}</option>)}
              <option value="none">Kind not set</option>
            </select>
          </label>
          {firmOptions.length > 0 && (
            <label className="fp-select fp-select--filter">
              <span className="fp-visually-hidden">Firm</span>
              <select value={firmFilter} onChange={(e) => setFirmFilter(e.target.value)}>
                <option value="all">All firms</option>
                {firmOptions.map((f) => <option key={f.orgId} value={f.orgId}>{`At ${f.name}`}</option>)}
              </select>
            </label>
          )}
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
              src={plan.src} floor={floor} pins={shownPins} ghosts={ghosts} selectedKey={cardKey} canEdit={canEdit} placing={placing}
              onPlace={(x, y) => { const key = placing; setPlacing(null); savePin(key, x, y, true); }}
              onMove={(key, x, y) => savePin(key, x, y, false)}
              onSelect={(key) => setCardKey((k) => (k === key ? null : key))}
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
            <span className="fp-legend-item"><PinGlyph tone="sent" />At a firm</span>
            {ghosts.length > 0 && <span className="fp-legend-item"><PinGlyph tone="ghost" />Same spot on another floor</span>}
            <span className="fp-legend-note">{legendNote}</span>
            <KindLegend />
          </div>
        </section>

        <aside className="fp-side" aria-label="Requests">
          {cardRow && (
            <div ref={cardRef} className="fp-side-block">
              <PinCard
                key={cardRow.key} row={cardRow} floorName={(floors.find((f) => f.id === cardRow.pin.floor) || {}).name || ''}
                building={building} orgs={orgs} repeat={repeats[cardRow.key] || null} today={today} canEdit={canEdit}
                onKind={setKind} onSend={sendJob} onOpen={openIssue} onClose={() => setCardKey(null)}
                sending={sending === `card:${cardRow.key}`} failures={failures[`card:${cardRow.key}`]}
              />
            </div>
          )}
          <HintsPanel
            hints={hints} jobs={jobs} selected={selected} firmsReady={orgs !== null} canEdit={canEdit} check={check}
            onSelect={selectHint} onSend={sendJob} sending={sending} failures={failures}
          />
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
                  <KindSelect row={r} canEdit={canEdit} onKind={setKind} id={`fp-kind-${r.key}`} />
                  {kindOf(r) && warrantyNote(kindOf(r), building, today) && <p className="fp-note fp-note--warranty">{warrantyNote(kindOf(r), building, today)}</p>}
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
