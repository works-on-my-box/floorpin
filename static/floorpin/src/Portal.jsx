// Портал JSM: панель формы создания заявки (арендатор касается места на плане) и блок «Where on the floor»
// в заявке (план с булавкой только этой заявки). Картинки плана приходят с сервера от имени приложения.
// The firm in the portal: "Jobs for <firm>" on the portal page (its jobs, floors and the plan with its pins only;
// nothing at all for anyone outside the firm); in a request sent to the firm — "Mark done", or, when the request is
// one of a job of several, the whole job with its plan and "Mark job done".
import { useEffect, useRef, useState } from 'react';
import { view } from '@forge/bridge';
import { call, blobUrl, goTo } from './api.js';
import { PIN_PATH, PinGlyph } from './icons.jsx';
import PlanView from './PlanView.jsx';
import { toFraction, formSubmission, STATUS_LABELS } from '../../../src/logic.js';
import { firmJobs, requestJobRows } from '../../../src/firm.js';

// The day a job was sent, in the person's own time zone: "21 Nov".
const localDay = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const requestPath = (portalId, key) => `/servicedesk/customer/portal/${portalId}/${key}`;

// "Mark done" / "Mark job done": the answer per request → one line for the person.
async function markDoneCall(keys) {
  const r = await call('markDone', { issueKeys: keys });
  const bad = r.results.filter((x) => !x.ok);
  if (bad.length) {
    const e = new Error(bad.map((x) => x.error).join(' '));
    e.results = r.results;
    throw e;
  }
  return r.results;
}

const NO_PLAN = 'No floor plan for this portal yet';

// Данные панели уходят в форму; заявка отправляется и без булавки (isValid всегда true).
function submitPin(pin) {
  view.submit(formSubmission(pin)).catch((e) => console.warn('[floorpin] submit', e));
}

// План этажа с одной булавкой; onTap — касание плана (доли ширины и высоты картинки).
function PinPlan({ src, floorName, pin, onTap, onLoaded }) {
  const img = useRef(null);
  const [size, setSize] = useState(null);

  useEffect(() => {
    const el = img.current;
    if (!el) return undefined;
    const measure = () => { if (el.clientWidth) setSize({ w: el.clientWidth, h: el.clientHeight }); };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [src]);

  function tap(e) {
    if (!onTap) return;
    const p = toFraction(e.clientX, e.clientY, img.current.getBoundingClientRect());
    if (p) onTap(p.x, p.y);
  }

  return (
    <div className={`fp-plan fp-plan--portal${onTap ? ' fp-plan--tap' : ''}`} onClick={tap}>
      <img
        ref={img} src={src} draggable={false}
        alt={onTap ? `Floor plan of ${floorName}. Tap the spot where the problem is.` : `Floor plan of ${floorName}`}
        onLoad={() => { setSize({ w: img.current.clientWidth, h: img.current.clientHeight }); if (onLoaded) onLoaded(); }}
      />
      {size && pin && (
        <svg className="fp-pins" width={size.w} height={size.h} aria-hidden="true">
          <g className="fp-pin fp-pin--mine" transform={`translate(${(pin.x * size.w).toFixed(1)} ${(pin.y * size.h).toFixed(1)}) scale(1.2)`}>
            <path className="fp-pin-body" d={PIN_PATH} />
            <circle className="fp-pin-dot" cx="0" cy="-19" r="3.6" />
          </g>
        </svg>
      )}
    </div>
  );
}

// Когда показан план: миллисекунды от начала загрузки фрейма (performance.now() фрейма) до onload картинки.
function usePlanTimer() {
  const [ms, setMs] = useState(null);
  return [ms, () => setMs((m) => (m === null ? Math.round(performance.now()) : m))];
}

export function PortalCreate() {
  const [phase, setPhase] = useState('loading'); // loading | none | ready | error
  const [error, setError] = useState('');
  const [floors, setFloors] = useState([]);
  const [floorId, setFloorId] = useState(null);
  const [plans, setPlans] = useState({}); // floorId → {src} | {error}
  const [pin, setPin] = useState(null); // {floor, x, y}
  const [planMs, planLoaded] = usePlanTimer();

  async function load() {
    setPhase('loading');
    try {
      const r = await call('portalForm');
      if (!r.floors.length) { setPhase('none'); return; }
      setFloors(r.floors);
      setFloorId(r.floors[0].id);
      if (r.plan) setPlans({ [r.plan.floorId]: { src: blobUrl(r.plan.mime, r.plan.data) } });
      submitPin(null);
      setPhase('ready');
    } catch (e) {
      setError(e.message);
      setPhase('error');
      submitPin(null);
    }
  }

  useEffect(() => { load(); }, []);

  async function loadPlan(id) {
    setPlans((p) => ({ ...p, [id]: undefined }));
    try {
      const r = await call('portalPlan', { floorId: id });
      setPlans((p) => ({ ...p, [id]: { src: blobUrl(r.plan.mime, r.plan.data) } }));
    } catch (e) {
      setPlans((p) => ({ ...p, [id]: { error: e.message } }));
    }
  }

  function chooseFloor(id) {
    setFloorId(id);
    if (pin) { setPin(null); submitPin(null); } // булавка — одна и на выбранном этаже
    if (!plans[id] || plans[id].error) loadPlan(id);
  }

  function place(x, y) {
    const next = { floor: floorId, x, y };
    setPin(next);
    submitPin(next);
  }

  function remove() {
    setPin(null);
    submitPin(null);
  }

  if (phase === 'loading') {
    return <div className="fp-portal-line" role="status"><span className="fp-spinner" aria-hidden="true" />Loading floor plan…</div>;
  }
  if (phase === 'none') return <p className="fp-portal-line fp-subtle">{NO_PLAN}</p>;
  if (phase === 'error') {
    return (
      <div className="fp-portal-line" role="alert">
        <span className="fp-subtle">The floor plan could not be loaded. You can still send the request.</span>
        <button type="button" className="fp-btn fp-btn--small" onClick={load}>Try again</button>
      </div>
    );
  }

  const floor = floors.find((f) => f.id === floorId);
  const plan = plans[floorId];
  return (
    <div className="fp-portal-create" data-plan-ms={planMs ?? ''}>
      <div className="fp-portal-head">
        <label className="fp-label" htmlFor="fp-portal-floor">Where on the floor <span className="fp-optional">(optional)</span></label>
        <span className="fp-select fp-select--portal">
          <select id="fp-portal-floor" value={floorId} onChange={(e) => chooseFloor(e.target.value)}>
            {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </span>
        <p className="fp-help fp-portal-hint">Tap the plan to show where</p>
      </div>
      <div className="fp-portal-card">
        {plan && plan.src ? (
          <PinPlan src={plan.src} floorName={floor.name} pin={pin && pin.floor === floorId ? pin : null} onTap={place} onLoaded={planLoaded} />
        ) : plan && plan.error ? (
          <div className="fp-plan-message fp-plan-message--portal" role="alert">
            <p>The plan of {floor.name} could not be loaded.</p>
            <button type="button" className="fp-btn fp-btn--small" onClick={() => loadPlan(floorId)}>Try again</button>
          </div>
        ) : (
          <div className="fp-plan-message fp-plan-message--portal" role="status"><span className="fp-spinner" aria-hidden="true" />Loading plan…</div>
        )}
        <div className="fp-portal-foot">
          <span className="fp-portal-status" role="status">
            {pin ? <>Pinned on <strong>{floor.name}</strong></> : 'No pin yet'}
          </span>
          {pin && <button type="button" className="fp-btn fp-btn--subtle fp-btn--small" onClick={remove}>Remove pin</button>}
        </div>
      </div>
    </div>
  );
}

export function PortalRequest() {
  const [state, setState] = useState({ phase: 'loading' });
  const [planMs, planLoaded] = usePlanTimer();
  // The job of this request for a member of its firm, when it is a job of several requests: null | {phase: 'loading'}
  // | {phase: 'ready', rows, floors, portalId}. Asked only after the server has said the person is in the firm.
  const [firm, setFirm] = useState(null);

  async function loadJob(key) {
    setFirm({ phase: 'loading' });
    try {
      const r = await call('portalJobs');
      const rows = requestJobRows(r.rows, key);
      setFirm(rows ? { phase: 'ready', rows, floors: r.floors, portalId: r.portalId } : null);
    } catch (e) {
      console.warn('[floorpin] job', e);
      setFirm(null); // the job is extra: on a failure the block stays as it is
    }
  }

  async function load() {
    setState({ phase: 'loading' });
    setFirm(null);
    try {
      const r = await call('portalRequest');
      if (!r.pin) setState({ phase: 'empty', hasFloors: r.hasFloors, job: r.job || null });
      else setState({ phase: 'ready', pin: r.pin, near: r.near, floor: r.floor, src: blobUrl(r.plan.mime, r.plan.data), serverMs: r.ms, job: r.job || null });
      if (r.job) loadJob(r.job.key);
    } catch (e) {
      setState({ phase: 'error', message: e.message });
    }
  }

  useEffect(() => { load(); }, []);

  const jobShown = firm && firm.phase === 'ready' && state.job;
  // While the job is loading, "Mark done" of this one request is not shown: the job may be of several requests, and
  // its "Mark job done" comes with it. A job of this request alone gets "Mark done" when the loading ends.
  const jobLoading = !!firm && firm.phase === 'loading';
  const loadingJob = jobLoading && (
    <div className="fp-portal-line fp-job-loading" role="status"><span className="fp-spinner" aria-hidden="true" />Loading the job…</div>
  );
  const requestJob = jobShown && (
    <RequestJob
      firmName={state.job.firm} current={state.job.key} rows={firm.rows} floors={firm.floors} portalId={firm.portalId}
      plan={state.phase === 'ready' ? { floorId: state.floor.id, src: state.src } : null}
    />
  );

  if (state.phase === 'loading') {
    return <div className="fp-portal-line" role="status"><span className="fp-spinner" aria-hidden="true" />Loading floor plan…</div>;
  }
  if (state.phase === 'empty') {
    return (
      <>
        <p className="fp-portal-line fp-subtle">{state.hasFloors ? 'No spot on the floor plan was marked for this request.' : NO_PLAN}</p>
        {requestJob || (state.job && !jobLoading && <FirmDone job={state.job} onDone={(job) => setState((st) => ({ ...st, job }))} />)}
        {loadingJob}
      </>
    );
  }
  if (state.phase === 'error') {
    return (
      <div className="fp-portal-line" role="alert">
        <span className="fp-subtle">The floor plan could not be loaded.</span>
        <button type="button" className="fp-btn fp-btn--small" onClick={load}>Try again</button>
      </div>
    );
  }
  return (
    <div className="fp-portal-request" data-plan-ms={planMs ?? ''} data-server-ms={state.serverMs ?? ''}>
      <p className="fp-portal-place">
        <strong>{state.floor.name}</strong>
        {state.near && <span className="fp-subtle"> · near {state.near}</span>}
      </p>
      {requestJob || (
        <>
          <div className="fp-portal-card">
            <PinPlan src={state.src} floorName={state.floor.name} pin={state.pin} onLoaded={planLoaded} />
          </div>
          {state.job && !jobLoading && <FirmDone job={state.job} onDone={(job) => setState((st) => ({ ...st, job }))} />}
        </>
      )}
      {loadingJob}
    </div>
  );
}

// The whole job of the open request, for a member of its firm: "Job for <firm>", the card of the job as in "Jobs for
// <firm>" (this request marked and not a link) and one plan with the pins of all its requests — the floor of this
// request first, its plan already here from the request block.
function RequestJob({ firmName, current, rows, floors, portalId, plan }) {
  const [list, setList] = useState(rows);
  const marking = useMarkJob(setList);
  const [floorId, setFloorId] = useState(null);
  const own = list.find((r) => r.key === current);
  const withPins = floors.filter((f) => list.some((r) => r.pin && r.pin.floor === f.id));
  const shownFloor = withPins.find((f) => f.id === (floorId || (own && own.pin && own.pin.floor))) || withPins[0] || null;
  const plans = useFloorPlans(shownFloor && shownFloor.id, plan ? { [plan.floorId]: { src: plan.src } } : {});
  const job = firmJobs(list, list[0].job.orgId, floors, localDay)[0];
  const open = (key) => { if (key !== current) goTo(requestPath(portalId, key)); };
  return (
    <section className="fp-firm-section fp-request-job" aria-labelledby="fp-request-job-title" data-job-keys={job.keys.length}>
      <h2 id="fp-request-job-title" className="fp-side-title">{`Job for ${firmName}`}</h2>
      <div className="fp-firm-layout">
        <ul className="fp-firm-jobs">
          <FirmJob
            job={job} rows={list} current={current} busy={marking.busy === job.lead} error={marking.errors[job.lead]}
            onMark={marking.mark} onOpen={open}
          />
        </ul>
        {shownFloor && (
          <FirmPlan rows={list} floors={withPins} shownFloor={shownFloor} onFloor={setFloorId} plan={plans[shownFloor.id]} onOpen={open} selectedKey={current} />
        )}
      </div>
    </section>
  );
}

// In a request sent to the firm, for a member of the firm only: its state, the reason of a return, "Mark done".
function FirmDone({ job, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function mark() {
    setBusy(true);
    setError('');
    try {
      await markDoneCall([job.key]);
      onDone({ ...job, state: 'done', returnNote: null });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const text = { sent: `Sent to ${job.firm}`, returned: `Returned to ${job.firm}`, done: `${job.firm} marked this done. The building team will check it.`, confirmed: 'Confirmed by the building team' }[job.state];
  return (
    <div className="fp-firm-done" data-job-state={job.state}>
      <p className="fp-firm-done-state">{text}</p>
      {job.state === 'returned' && job.returnNote && <p className="fp-note fp-note--returned">{`Returned: ${job.returnNote}`}</p>}
      {(job.state === 'sent' || job.state === 'returned') && (
        <button type="button" className="fp-btn fp-btn--primary fp-btn--small" disabled={busy} onClick={mark}>
          {busy ? <span className="fp-spinner fp-spinner--inverse" aria-hidden="true" /> : null}Mark done
        </button>
      )}
      {error && <p className="fp-form-error" role="alert">{error}</p>}
    </div>
  );
}

// "Jobs for <firm>" on the portal page. Nothing is drawn until the server says the person is in a firm with jobs, so
// a tenant sees no block and no space.
export function PortalJobs() {
  const [state, setState] = useState({ phase: 'loading' });
  const [floorId, setFloorId] = useState(null);
  const marking = useMarkJob((f) => setState((st) => ({ ...st, rows: f(st.rows) })));

  async function load() {
    try {
      const r = await call('portalJobs');
      if (!r.firms || !r.firms.length) { setState({ phase: 'none' }); return; }
      setState({ phase: 'ready', firms: r.firms, rows: r.rows, floors: r.floors, portalId: r.portalId });
    } catch (e) {
      console.warn('[floorpin] jobs', e);
      setState({ phase: 'none' }); // the block is extra: on a failure the portal page stays as it is
    }
  }
  useEffect(() => { load(); }, []);

  const ready = state.phase === 'ready';
  const floorsWithPins = ready ? state.floors.filter((f) => state.rows.some((r) => r.pin && r.pin.floor === f.id)) : [];
  const shownFloor = floorsWithPins.find((f) => f.id === floorId) || floorsWithPins[0] || null;
  const plans = useFloorPlans(shownFloor && shownFloor.id);

  if (!ready) return null;

  const open = (key) => goTo(requestPath(state.portalId, key));

  return (
    <div className="fp-firm" data-firms={state.firms.length}>
      {state.firms.map((firm) => {
        const rows = state.rows.filter((r) => r.job.orgId === firm.orgId);
        const jobs = firmJobs(rows, firm.orgId, state.floors, localDay);
        return (
          <section key={firm.orgId} className="fp-firm-section" aria-labelledby={`fp-firm-${firm.orgId}`}>
            <h2 id={`fp-firm-${firm.orgId}`} className="fp-side-title">{`Jobs for ${firm.name}`}<span className="fp-badge">{jobs.length}</span></h2>
            <div className="fp-firm-layout">
              <ul className="fp-firm-jobs">
                {jobs.map((j) => (
                  <FirmJob
                    key={j.lead} job={j} rows={rows} busy={marking.busy === j.lead} error={marking.errors[j.lead]}
                    onMark={marking.mark} onOpen={open}
                  />
                ))}
              </ul>
              {shownFloor && (
                <FirmPlan rows={rows} floors={floorsWithPins} shownFloor={shownFloor} onFloor={setFloorId} plan={plans[shownFloor.id]} onOpen={open} />
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

// Plans of the floors shown in the firm's view, each asked once: floorId → {loading} | {src} | {error}. initial — plans
// the block already has.
function useFloorPlans(floorId, initial) {
  const [plans, setPlans] = useState(initial || {});
  useEffect(() => {
    if (!floorId || plans[floorId]) return;
    setPlans((p) => ({ ...p, [floorId]: { loading: true } }));
    call('portalPlan', { floorId })
      .then((r) => setPlans((p) => ({ ...p, [floorId]: { src: blobUrl(r.plan.mime, r.plan.data) } })))
      .catch((e) => setPlans((p) => ({ ...p, [floorId]: { error: e.message } })));
  }, [floorId]);
  return plans;
}

// "Mark job done": the requests of the job that are sent or returned; the new states go into the rows (setRows takes a
// function of the rows). busy — the lead request of the job being marked; errors — by lead request.
function useMarkJob(setRows) {
  const [busy, setBusy] = useState(null);
  const [errors, setErrors] = useState({});
  function apply(results) {
    setRows((rows) => rows.map((r) => { const hit = results.find((x) => x.ok && x.job && x.key === r.key); return hit ? { ...r, job: { ...r.job, state: hit.job.state } } : r; }));
  }
  async function mark(job) {
    setBusy(job.lead);
    setErrors((x) => ({ ...x, [job.lead]: '' }));
    try {
      apply(await markDoneCall(job.markKeys));
    } catch (e) {
      if (e.results) apply(e.results);
      setErrors((x) => ({ ...x, [job.lead]: e.message }));
    } finally {
      setBusy(null);
    }
  }
  return { busy, errors, mark };
}

// One job of the firm: its line, how far it is, the reason of a return, its requests (a key opens the request in the
// portal; current — the request open now, marked and not a link) and "Mark job done".
function FirmJob({ job, rows, current, busy, error, onMark, onOpen }) {
  return (
    <li className="fp-firm-job" data-job-state={job.progress.state}>
      <p className="fp-firm-job-line"><span className={`fp-job-ring fp-job-ring--${job.progress.state}`} aria-hidden="true" />{job.line}</p>
      <p className="fp-firm-job-status">{job.status}</p>
      {job.progress.state === 'returned' && job.returnNote && <p className="fp-note fp-note--returned">{`Returned: ${job.returnNote}`}</p>}
      <ul className="fp-firm-keys" aria-label="Requests in this job">
        {job.keys.map((k) => {
          const r = rows.find((x) => x.key === k);
          return k === current
            ? <li key={k} className="fp-firm-key--current" aria-current="page"><span className="fp-key fp-key--current">{k}</span> <span className="fp-firm-summary">{r.summary}</span></li>
            : <li key={k}><button type="button" className="fp-key" onClick={() => onOpen(k)}>{k}</button> <span className="fp-firm-summary">{r.summary}</span></li>;
        })}
      </ul>
      {job.markKeys.length > 0 && (
        <button type="button" className="fp-btn fp-btn--primary fp-btn--small" disabled={busy} onClick={() => onMark(job)}>
          {busy ? <span className="fp-spinner fp-spinner--inverse" aria-hidden="true" /> : null}Mark job done
        </button>
      )}
      {error && <p className="fp-form-error" role="alert">{error}</p>}
    </li>
  );
}

// The plan beside the firm's jobs: floor tabs when its pins are on more than one floor, the plan with its pins only
// (selectedKey — the pin drawn as active), the legend.
function FirmPlan({ rows, floors, shownFloor, onFloor, plan, onOpen, selectedKey }) {
  const pins = rows.filter((r) => r.pin && r.pin.floor === shownFloor.id).map((r) => ({
    key: r.key, summary: r.summary, status: { name: r.status.name || STATUS_LABELS[r.status.group], group: r.status.group === 'progress' ? 'progress' : 'todo' },
    pin: r.pin,
    mark: { ring: r.job.state !== 'confirmed', jobState: r.job.state, stateLabel: { sent: 'Sent to your firm', done: 'Marked done', confirmed: 'Confirmed', returned: 'Returned to your firm' }[r.job.state] },
  }));
  return (
    <div className="fp-firm-plan">
      {floors.length > 1 && (
        <div className="fp-segmented fp-firm-floors" role="group" aria-label="Floor">
          {floors.map((f) => (
            <button key={f.id} type="button" className="fp-segment" aria-pressed={f.id === shownFloor.id} onClick={() => onFloor(f.id)}>
              {f.name}<span className="fp-segment-count">{rows.filter((r) => r.pin && r.pin.floor === f.id).length}</span>
            </button>
          ))}
        </div>
      )}
      {floors.length === 1 && <p className="fp-firm-floor-name">{shownFloor.name}</p>}
      <div className="fp-portal-card">
        {plan && plan.src ? (
          <PlanView src={plan.src} floor={shownFloor} pins={pins} selectedKey={selectedKey} canEdit={false} placing={null} onSelect={onOpen} onMove={() => {}} onPlace={() => {}} />
        ) : plan && plan.error ? (
          <div className="fp-plan-message fp-plan-message--portal" role="alert"><p>{`The plan of ${shownFloor.name} could not be loaded.`}</p></div>
        ) : (
          <div className="fp-plan-message fp-plan-message--portal" role="status"><span className="fp-spinner" aria-hidden="true" />Loading plan…</div>
        )}
        <div className="fp-legend">
          <span className="fp-legend-item"><PinGlyph tone="sent" />Sent to your firm</span>
          {rows.some((r) => r.job.state === 'returned') && <span className="fp-legend-item"><PinGlyph tone="returned" />Returned</span>}
          {rows.some((r) => r.job.state === 'confirmed') && <span className="fp-legend-item"><PinGlyph tone="confirmed" />Confirmed</span>}
          <span className="fp-legend-note">Open a request from the list or its pin</span>
        </div>
      </div>
    </div>
  );
}
