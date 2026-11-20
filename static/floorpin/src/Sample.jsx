// Пример здания «Marrowby House»: кнопка загрузки, ход работы (раз в секунду), итог, уборка с подтверждением.
// Работа идёт в очереди на сервере — страницу можно закрыть и открыть снова: ход продолжит показываться.
import { useCallback, useEffect, useRef, useState } from 'react';
import { call } from './api.js';

const POLL_MS = 1000;
const active = (job) => !!job && (job.state === 'queued' || job.state === 'running');
const seconds = (ms) => `${Math.max(1, Math.round((ms || 0) / 1000))} s`;

// Состояние примера на странице: текущая работа, итог последней, запуск загрузки и уборки.
export function useSample({ initialJob, onFinished }) {
  const [job, setJob] = useState(initialJob || null);
  const [result, setResult] = useState(null); // {kind: 'done'|'failed'|'already'|'error', job?, message?}
  const [starting, setStarting] = useState(false);
  const finished = useRef(onFinished);
  finished.current = onFinished;

  useEffect(() => {
    if (!active(job)) return undefined;
    let live = true;
    const t = setTimeout(async () => {
      try {
        const r = await call('sampleStatus', { jobId: job.id });
        if (!live) return;
        const next = r.job || { ...job, state: 'failed', note: 'The job was lost. Try again.' };
        if (active(next)) { setJob(next); return; }
        setJob(null);
        console.info('[floorpin] sample', next.op, next.state, `${next.ms} ms`, JSON.stringify(next.phases || {}));
        setResult({ kind: next.state === 'done' ? 'done' : 'failed', job: next });
        finished.current(next, r.sample);
      } catch (e) {
        if (live) setJob({ ...job }); // сеть моргнула — спросить ещё раз
      }
    }, POLL_MS);
    return () => { live = false; clearTimeout(t); };
  }, [job]);

  const start = useCallback(async (name) => {
    setStarting(true);
    setResult(null);
    try {
      const r = await call(name);
      if (r.already) setResult({ kind: 'already', message: r.message });
      else if (r.none) setResult({ kind: 'error', message: r.message });
      else if (r.job) setJob(r.job);
    } catch (e) {
      setResult({ kind: 'error', message: e.message });
    } finally {
      setStarting(false);
    }
  }, []);

  return {
    job, result, starting, busy: starting || active(job),
    track: (j) => { if (active(j)) setJob(j); },
    load: () => start('loadSample'),
    remove: () => start('removeSample'),
    dismiss: () => setResult(null),
  };
}

// Полоса хода и итог — над планом.
export function SampleStatus({ sample, canSample, onRemove }) {
  const { job, result } = sample;
  if (active(job)) {
    const pct = job.total ? Math.min(100, Math.round((100 * job.done) / job.total)) : 0;
    return (
      <div className="fp-sample-status" role="status" aria-live="polite">
        <div className="fp-sample-head">
          <span className="fp-spinner" aria-hidden="true" />
          <strong>{job.op === 'remove' ? 'Removing the sample building' : 'Loading the sample building'}</strong>
          <span className="fp-sample-note">{job.note}</span>
        </div>
        <div className="fp-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <div className="fp-progress-bar" style={{ width: `${pct}%` }} />
        </div>
      </div>
    );
  }
  if (!result) return null;
  if (result.kind === 'already') {
    return (
      <div className="fp-banner" role="status">
        <span>{result.message}.</span>
        {canSample && <button type="button" className="fp-btn fp-btn--small" onClick={onRemove}>Remove sample</button>}
      </div>
    );
  }
  if (result.kind === 'done') {
    const j = result.job;
    const title = j.op === 'remove' ? `Sample removed in ${seconds(j.ms)}` : `Sample building loaded in ${seconds(j.ms)}`;
    return (
      <div className="fp-sample-status fp-sample-status--done" role="status">
        <div className="fp-sample-head"><strong>{title}</strong>
          <button type="button" className="fp-btn fp-btn--subtle fp-btn--small fp-sample-close" onClick={sample.dismiss}>Dismiss</button>
        </div>
        {j.op !== 'remove' && <p>Marrowby House: three floors with their tenants and contractors as organizations, and 30 requests pinned where they are.</p>}
        {(j.lines || []).map((l) => <p key={l} className="fp-subtle">{l}</p>)}
      </div>
    );
  }
  const j = result.job;
  return (
    <div className="fp-section-message fp-section-message--error fp-sample-error" role="alert">
      <div className="fp-section-message-title">
        {j ? (j.op === 'remove' ? 'The sample was not fully removed' : 'The sample building did not finish loading') : 'The sample could not be started'}
      </div>
      <p>{j ? j.note : result.message}</p>
      {j && j.error && <p className="fp-subtle fp-sample-detail">{j.error}</p>}
      {canSample && j && (
        <div className="fp-form-actions">
          <button type="button" className="fp-btn" onClick={j.op === 'remove' ? onRemove : sample.load}>{j.op === 'remove' ? 'Remove again' : 'Continue loading'}</button>
          {j.op !== 'remove' && <button type="button" className="fp-btn fp-btn--subtle" onClick={onRemove}>Remove sample</button>}
        </div>
      )}
    </div>
  );
}

// Карточка в пустом состоянии.
export function SampleOffer({ sample }) {
  return (
    <div className="fp-sample-offer">
      <div>
        <div className="fp-sample-offer-title">Try it with a sample building</div>
        <p className="fp-subtle">Marrowby House: three floors, four tenants, six contractors and 30 requests pinned where they are. Takes about a minute.</p>
      </div>
      <button type="button" className="fp-btn fp-btn--primary" onClick={sample.load} disabled={sample.busy}>
        {sample.busy ? 'Loading…' : 'Load sample building'}
      </button>
    </div>
  );
}

// Меню страницы «⋯»: загрузить или убрать пример.
export function PageMenu({ loaded, sample, onRemove }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const pick = (fn) => { setOpen(false); fn(); };
  return (
    <div className="fp-menu" ref={box}>
      <button type="button" className="fp-btn fp-btn--subtle fp-menu-button" aria-haspopup="menu" aria-expanded={open} aria-label="More actions" onClick={() => setOpen(!open)}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="fp-icon"><circle cx="3" cy="8" r="1.5" fill="currentColor" /><circle cx="8" cy="8" r="1.5" fill="currentColor" /><circle cx="13" cy="8" r="1.5" fill="currentColor" /></svg>
      </button>
      {open && (
        <div className="fp-menu-list" role="menu">
          <button type="button" role="menuitem" className="fp-menu-item" disabled={sample.busy} onClick={() => pick(sample.load)}>Load sample building</button>
          {loaded && <button type="button" role="menuitem" className="fp-menu-item" disabled={sample.busy} onClick={() => pick(onRemove)}>Remove sample</button>}
        </div>
      )}
    </div>
  );
}

// Подтверждение уборки.
export function RemoveSampleDialog({ open, onCancel, onConfirm }) {
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="fp-dialog" aria-labelledby="fp-remove-title" onClose={onCancel} onCancel={onCancel}>
      {open && (
        <>
          <h2 id="fp-remove-title" className="fp-dialog-title">Remove the sample building?</h2>
          <p>This deletes the sample requests, the three sample floors with their plans, and the sample organizations. Your own floors, pins and requests stay as they are.</p>
          <div className="fp-form-actions fp-dialog-actions">
            <button type="button" className="fp-btn fp-btn--subtle" onClick={onCancel}>Cancel</button>
            <button type="button" className="fp-btn fp-btn--danger" onClick={onConfirm}>Remove sample</button>
          </div>
        </>
      )}
    </dialog>
  );
}
