// Пример здания «Marrowby House»: кнопка загрузки, ход работы (раз в секунду), итог, уборка с подтверждением.
// Работа идёт в очереди на сервере — страницу можно закрыть и открыть снова: ход продолжит показываться.
import { useCallback, useEffect, useRef, useState } from 'react';
import { call } from './api.js';

const POLL_MS = 1000;
const active = (job) => !!job && (job.state === 'queued' || job.state === 'running');
const seconds = (ms) => `${Math.max(1, Math.round((ms || 0) / 1000))} s`;

// Состояние примера на странице: текущая работа, итог последней, запуск загрузки и уборки.
// Уборка — два шага одного нажатия: очередь (заявки, этажи, вложения — от имени приложения), затем шаг от имени
// нажавшего (организации примера: удалить их может только администратор Jira).
export function useSample({ initialJob, onFinished }) {
  const [job, setJob] = useState(initialJob || null);
  const [result, setResult] = useState(null); // {kind: 'done'|'failed'|'already'|'unfinished'|'error', job?, message?}
  const [starting, setStarting] = useState(false);
  const finished = useRef(onFinished);
  finished.current = onFinished;
  const clicked = useRef(0);

  // After a check the page first reads the suggestions again: "Checked for shared causes in …" shows with the new ones.
  const end = useCallback(async (next, sample) => {
    console.info('[floorpin] sample', next.op, next.state, `${next.ms} ms`, JSON.stringify(next.phases || {}), next.refused ? JSON.stringify(next.refused) : '');
    const reread = finished.current(next, sample);
    if (next.op === 'check') await reread;
    setJob(null);
    setResult({ kind: next.state === 'done' ? 'done' : 'failed', job: next });
  }, []);

  // Шаг уборки от имени нажавшего; вызов укладывается в ≈20 с — если организаций больше, страница зовёт ещё раз.
  const userStep = useCallback(async (from) => {
    const base = { id: 'user-step', op: 'remove', state: 'running', note: 'Removing organizations', done: 9, total: 10, phases: (from && from.phases) || {} };
    setJob(base);
    try {
      let r;
      for (let i = 0; i < 20; i += 1) {
        r = await call('finishSampleRemoval');
        if (!r.more) break;
        setJob({ ...base, note: `Removing organizations (${r.left} left)` });
      }
      end({ ...base, state: 'done', ms: Date.now() - (clicked.current || Date.now()), lines: r.lines || [], refused: r.refused || null }, null);
    } catch (e) {
      end({ ...base, state: 'failed', note: e.message, error: null }, null);
    }
  }, [end]);

  useEffect(() => {
    if (!active(job) || job.id === 'user-step') return undefined;
    let live = true;
    const t = setTimeout(async () => {
      try {
        const r = await call('sampleStatus', { jobId: job.id });
        if (!live) return;
        const next = r.job || { ...job, state: 'failed', note: 'The job was lost. Try again.' };
        if (active(next)) { setJob(next); return; }
        if (next.op === 'remove' && next.state === 'done' && next.userStep) { userStep(next); return; }
        end(next, r.sample);
      } catch (e) {
        if (live) setJob({ ...job }); // сеть моргнула — спросить ещё раз
      }
    }, POLL_MS);
    return () => { live = false; clearTimeout(t); };
  }, [job, end, userStep]);

  const start = useCallback(async (name, payload) => {
    setStarting(true);
    setResult(null);
    clicked.current = Date.now();
    try {
      const r = await call(name, payload);
      if (r.already) setResult({ kind: 'already', message: r.message });
      else if (r.unfinished) setResult({ kind: 'unfinished', message: r.message });
      else if (r.none) setResult({ kind: 'error', message: r.message });
      else if (r.userStep) userStep(null);
      else if (r.job) setJob(r.job);
    } catch (e) {
      setResult({ kind: 'error', message: e.message });
    } finally {
      setStarting(false);
    }
  }, [userStep]);

  return {
    job, result, starting, busy: starting || active(job),
    track: (j) => { if (active(j)) setJob(j); },
    load: () => start('loadSample'),
    remove: () => start('removeSample'),
    // the model reads the requests: "Check for shared causes", or "Check again" with a request of the changed place
    check: (again) => start('checkSuggestions', again ? { again } : {}),
    dismiss: () => setResult(null),
  };
}

// Полоса хода и итог — над планом.
export function SampleStatus({ sample, canSample, onRemove, unfinished }) {
  const { job, result } = sample;
  if (active(job)) {
    const pct = job.total ? Math.min(100, Math.round((100 * job.done) / job.total)) : 0;
    return (
      <div className="fp-sample-status" role="status" aria-live="polite">
        <div className="fp-sample-head">
          <span className="fp-spinner" aria-hidden="true" />
          <strong>{job.op === 'remove' ? 'Removing the sample building' : job.op === 'check' ? 'Checking for shared causes' : 'Loading the sample building'}</strong>
          <span className="fp-sample-note">{job.note}</span>
        </div>
        <div className="fp-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <div className="fp-progress-bar" style={{ width: `${pct}%` }} />
        </div>
      </div>
    );
  }
  if ((!result && unfinished) || (result && result.kind === 'unfinished')) {
    return (
      <div className="fp-banner" role="status">
        <span><strong>Sample removal is not finished.</strong> Part of the sample is still in this project or on the site.</span>
        {canSample && <button type="button" className="fp-btn fp-btn--small" onClick={sample.remove}>Finish removal</button>}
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
    const title = j.op === 'remove' ? `Sample removed in ${seconds(j.ms)}`
      : j.op === 'check' ? `Checked for shared causes in ${seconds(j.ms)}` : `Sample building loaded in ${seconds(j.ms)}`;
    return (
      <div className="fp-sample-status fp-sample-status--done" role="status">
        <div className="fp-sample-head"><strong>{title}</strong>
          <button type="button" className="fp-btn fp-btn--subtle fp-btn--small fp-sample-close" onClick={sample.dismiss}>Dismiss</button>
        </div>
        {j.op === 'load' && <p>{loadedText(j.counts)}</p>}
        {(j.lines || []).map((l) => <p key={l} className="fp-subtle">{l}</p>)}
      </div>
    );
  }
  const j = result.job;
  return (
    <div className="fp-section-message fp-section-message--error fp-sample-error" role="alert">
      <div className="fp-section-message-title">
        {j ? (j.op === 'remove' ? 'The sample was not fully removed' : j.op === 'check' ? 'The check for shared causes did not finish' : 'The sample building did not finish loading') : 'The sample could not be started'}
      </div>
      <p>{j ? j.note : result.message}</p>
      {j && j.error && <p className="fp-subtle fp-sample-detail">{j.error}</p>}
      {canSample && j && j.op !== 'check' && (
        <div className="fp-form-actions">
          <button type="button" className="fp-btn" onClick={j.op === 'remove' ? onRemove : sample.load}>{j.op === 'remove' ? 'Remove again' : 'Continue loading'}</button>
          {j.op !== 'remove' && <button type="button" className="fp-btn fp-btn--subtle" onClick={onRemove}>Remove sample</button>}
        </div>
      )}
    </div>
  );
}

// «…and 30 requests pinned where they are: 26 open, 4 already done.» — числа из итога работы.
function loadedText(c) {
  const head = 'Marrowby House: three floors with their tenants and contractors as organizations';
  if (!c) return `${head}, and requests pinned where they are.`;
  const tail = c.done ? `: ${c.open} open, ${c.done} already done.` : '.';
  return `${head}, and ${c.requests} requests pinned where they are${tail}`;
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

// Меню страницы «⋯»: загрузить или убрать пример; «Firms» — окно таблицы фирм (onFirms — у того, кто может их выбрать).
export function PageMenu({ loaded, sample, onRemove, onFirms }) {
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
          {onFirms && <button type="button" role="menuitem" className="fp-menu-item" onClick={() => pick(onFirms)}>Firms</button>}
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
