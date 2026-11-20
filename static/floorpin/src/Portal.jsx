// Портал JSM: панель формы создания заявки (арендатор касается места на плане) и блок «Where on the floor»
// в заявке (план с булавкой только этой заявки). Картинки плана приходят с сервера от имени приложения.
import { useEffect, useRef, useState } from 'react';
import { view } from '@forge/bridge';
import { call, blobUrl } from './api.js';
import { PIN_PATH } from './icons.jsx';
import { toFraction, formSubmission } from '../../../src/logic.js';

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

  async function load() {
    setState({ phase: 'loading' });
    try {
      const r = await call('portalRequest');
      if (!r.pin) { setState({ phase: 'empty', hasFloors: r.hasFloors }); return; }
      setState({ phase: 'ready', pin: r.pin, near: r.near, floor: r.floor, src: blobUrl(r.plan.mime, r.plan.data), serverMs: r.ms });
    } catch (e) {
      setState({ phase: 'error', message: e.message });
    }
  }

  useEffect(() => { load(); }, []);

  if (state.phase === 'loading') {
    return <div className="fp-portal-line" role="status"><span className="fp-spinner" aria-hidden="true" />Loading floor plan…</div>;
  }
  if (state.phase === 'empty') {
    return <p className="fp-portal-line fp-subtle">{state.hasFloors ? 'No spot on the floor plan was marked for this request.' : NO_PLAN}</p>;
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
      <div className="fp-portal-card">
        <PinPlan src={state.src} floorName={state.floor.name} pin={state.pin} onLoaded={planLoaded} />
      </div>
    </div>
  );
}
