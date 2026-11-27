// Suggestions next to the plan: groups around one spot (by rules, with the model's suggestion when there is one),
// places the model has not read yet, jobs already at a firm (how far the firm is, Confirm and Return, the firm's
// returns, "View as <firm> in the portal" for a sample firm), the check button, the card of a selected pin (kind of
// work, suggested firm, warranty, possible repeat, the firm's side) and the kind-of-work list. Where no firm is set for
// a kind of work, someone who may choose the firms gets "Choose a firm" (the "Firms" window, Firms.jsx).
// Request texts, the model's words and the reasons of returns are data: they are rendered as text only.
import { useState } from 'react';
import {
  KINDS, KIND_LABELS, KIND_LETTERS, effectiveKind, firmFor, firmLine, warrantyNote, repeatText, repeatFirm, formatDate,
} from '../../../src/hints.js';
import { STATUS_LABELS } from '../../../src/logic.js';
import { NOTE_MAX } from '../../../src/firm.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// The state of a request at a firm, for the card of its pin.
export const JOB_STATE_TEXT = { sent: 'sent', done: 'marked done', confirmed: 'confirmed', returned: 'returned' };

// The kind of work of a request: a list of eight kinds; a kind guessed from keywords is marked "by keywords", a kind
// the model gave "suggested"; a kind the model was not sure of shows its guess with "not sure" and counts as not set.
export function KindSelect({ row, canEdit, onKind, id }) {
  const eff = effectiveKind(row);
  const notSet = eff.unsure ? `${KIND_LABELS[eff.guess]}? · not sure` : 'Kind not set';
  const label = eff.kind ? KIND_LABELS[eff.kind] : notSet;
  return (
    <span className="fp-kind">
      {canEdit ? (
        <span className="fp-select fp-select--small">
          <label className="fp-visually-hidden" htmlFor={id}>{`Kind of work of ${row.key}`}</label>
          <select id={id} value={eff.kind || ''} onChange={(e) => onKind(row.key, e.target.value)}>
            {!eff.kind && <option value="" disabled>{notSet}</option>}
            {KINDS.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
          </select>
        </span>
      ) : <span className="fp-kind-name">{label}</span>}
      {eff.by === 'words' && <span className="fp-tag" title={`Keywords: ${eff.words.join(', ')}`}>by keywords</span>}
      {eff.by === 'model' && eff.kind && <span className="fp-tag">suggested</span>}
    </span>
  );
}

// "Send …?" asked in place, with Send and Cancel.
function Confirm({ text, busy, onSend, onCancel }) {
  return (
    <div className="fp-confirm" role="group" aria-label="Confirm">
      <p className="fp-confirm-text">{text}</p>
      <div className="fp-confirm-actions">
        <button type="button" className="fp-btn fp-btn--primary fp-btn--small" disabled={busy} onClick={onSend}>
          {busy ? <span className="fp-spinner fp-spinner--inverse" aria-hidden="true" /> : null}Send
        </button>
        <button type="button" className="fp-btn fp-btn--subtle fp-btn--small" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

// Where no firm is set for a kind of work: opens the "Firms" window (only for someone who may choose the firms).
const ChooseFirm = ({ onClick }) => (
  <button type="button" className="fp-btn fp-btn--small fp-choose-firm" onClick={onClick}>Choose a firm</button>
);

const Failures = ({ list }) => (list && list.length ? (
  <ul className="fp-hint-errors" role="alert">{list.map((f) => <li key={f.key}>{f.error}</li>)}</ul>
) : null);

// One group: title, the model's cause, the line, basis (with the model's quote of each request), the requests of the
// same place left out, the source, what changed since the model's suggestion, and one button.
function GroupHint({ hint, selected, firmsReady, canEdit, canAsk, busy, onSelect, onSend, onAgain, sending, failures, onChooseFirm }) {
  const [asking, setAsking] = useState(false);
  const n = hint.keys.length;
  const line = firmsReady ? hint.line : hint.by === 'model' ? null : 'They may share one cause.';
  return (
    <li className={`fp-hint${selected ? ' fp-hint--selected' : ''}`} data-hint={hint.id} data-by={hint.by}>
      <button type="button" className="fp-hint-head" aria-pressed={selected} onClick={() => onSelect(hint.id)}>
        <span className="fp-hint-title">{hint.title}</span>
      </button>
      {hint.causeLine && <p className="fp-hint-cause">{hint.causeLine}</p>}
      {line && <p className="fp-hint-line">{line}</p>}
      <ul className="fp-hint-basis" aria-label="Requests in this group">
        {hint.basis.map((b) => (
          <li key={b.key}>{b.text}{b.quote && <span className="fp-hint-quote">{`“${b.quote}”`}</span>}</li>
        ))}
      </ul>
      {hint.notIncluded.length > 0 && (
        <ul className="fp-hint-left" aria-label="Requests nearby that are not included">
          {hint.notIncluded.map((x) => <li key={x.key}>{x.text}</li>)}
        </ul>
      )}
      <p className="fp-hint-source">{hint.source}</p>
      {hint.stale && (
        <div className="fp-hint-stale" role="status">
          {hint.stale.lines.map((l) => <p key={l}>{l}</p>)}
          {canEdit && canAsk && (
            <button type="button" className="fp-btn fp-btn--small" disabled={busy} onClick={() => onAgain(hint.stale.again)}>Check again</button>
          )}
        </div>
      )}
      {firmsReady && !hint.firm && <p className="fp-hint-nofirm">{hint.noFirm}</p>}
      {firmsReady && !hint.firm && onChooseFirm && <ChooseFirm onClick={onChooseFirm} />}
      {firmsReady && hint.firm && canEdit && (asking ? (
        <Confirm
          text={`Send ${plural(n, 'request', 'requests')} as one job to ${hint.firm.name}?`} busy={sending}
          onCancel={() => setAsking(false)}
          onSend={() => onSend({ keys: hint.keys, firm: hint.firm, hintId: hint.id })}
        />
      ) : (
        <button type="button" className="fp-btn fp-btn--primary fp-btn--small fp-hint-send" onClick={() => setAsking(true)}>
          {`Send as one job to ${hint.firm.name}`}
        </button>
      ))}
      <Failures list={failures} />
    </li>
  );
}

// A place of three or more requests the model has not read yet, where the rules find no group.
function PlaceHint({ hint, selected, onSelect }) {
  return (
    <li className={`fp-hint fp-hint--neutral${selected ? ' fp-hint--selected' : ''}`} data-hint={hint.id}>
      <button type="button" className="fp-hint-head" aria-pressed={selected} onClick={() => onSelect(hint.id)}>
        <span className="fp-hint-title">{hint.title}</span>
      </button>
      <p className="fp-hint-line">{hint.line}</p>
    </li>
  );
}

// Under the suggestions: "Check for shared causes" while a place or a request is left for the model, "Checked <date>"
// when none is, or one line instead when the model cannot be asked now.
function CheckRow({ check }) {
  if (check.paused) return <p className="fp-check-line" role="status" data-check="paused">{check.paused}</p>;
  if (check.needed && check.canEdit) {
    return (
      <div className="fp-check">
        <button type="button" className="fp-btn fp-btn--small" disabled={check.busy} onClick={() => check.onCheck()} data-check="button">
          {check.busy ? <span className="fp-spinner" aria-hidden="true" /> : null}Check for shared causes
        </button>
      </div>
    );
  }
  if (!check.needed && check.at) return <p className="fp-check-line" data-check="done">{`Checked ${formatDate(check.at.slice(0, 10))}`}</p>;
  return null;
}

// Confirm or Return the firm's work (a job, or one request from its card). Return asks for a reason, which may stay
// empty; the firm and the tenant see it in the request.
function CheckWork({ id, firm, keys, busy, onStep, failures, single }) {
  const [returning, setReturning] = useState(false);
  const [note, setNote] = useState('');
  if (!keys.length) return null;
  if (returning) {
    return (
      <form className="fp-return" onSubmit={(e) => { e.preventDefault(); onStep({ action: 'return', keys, note, id, firm }); }}>
        <label className="fp-label" htmlFor={`fp-return-${id}`}>What is still wrong? <span className="fp-optional">(optional)</span></label>
        <textarea
          id={`fp-return-${id}`} className="fp-input fp-return-note" rows={2} maxLength={NOTE_MAX} value={note}
          onChange={(e) => setNote(e.target.value)} disabled={busy}
        />
        <p className="fp-help">{`${firm} and the tenant see this in the request.`}</p>
        <div className="fp-confirm-actions">
          <button type="submit" className="fp-btn fp-btn--primary fp-btn--small" disabled={busy}>
            {busy ? <span className="fp-spinner fp-spinner--inverse" aria-hidden="true" /> : null}{`Return to ${firm}`}
          </button>
          <button type="button" className="fp-btn fp-btn--subtle fp-btn--small" disabled={busy} onClick={() => setReturning(false)}>Cancel</button>
        </div>
        <Failures list={failures} />
      </form>
    );
  }
  return (
    <div className="fp-check-work" role="group" aria-label={single ? 'Check this request' : 'Check this job'}>
      <button type="button" className="fp-btn fp-btn--primary fp-btn--small" disabled={busy} onClick={() => onStep({ action: 'confirm', keys, id, firm })}>
        {busy ? <span className="fp-spinner fp-spinner--inverse" aria-hidden="true" /> : null}Confirm
      </button>
      <button type="button" className="fp-btn fp-btn--small" disabled={busy} onClick={() => setReturning(true)}>Return</button>
      <Failures list={failures} />
    </div>
  );
}

// "View as <firm> in the portal" for a firm of the sample building; while viewing — open the portal or stop.
function ViewAs({ firm, busy, onView, onOpen }) {
  if (firm.viewing) {
    return (
      <div className="fp-view-as">
        <div className="fp-confirm-actions">
          <button type="button" className="fp-btn fp-btn--small" onClick={onOpen}>Open the portal</button>
          <button type="button" className="fp-btn fp-btn--subtle fp-btn--small" disabled={busy} onClick={() => onView(firm.orgId, false)}>
            {busy ? <span className="fp-spinner" aria-hidden="true" /> : null}{`Stop viewing as ${firm.name}`}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="fp-view-as">
      <button type="button" className="fp-btn fp-btn--small fp-view-as-btn" disabled={busy} onClick={() => onView(firm.orgId, true)}>
        {busy ? <span className="fp-spinner" aria-hidden="true" /> : null}{`View as ${firm.name} in the portal`}
      </button>
      <p className="fp-help">Adds you to this sample organization so the portal shows what the firm sees.</p>
    </div>
  );
}

export function HintsPanel({ hints, jobs, selected, firmsReady, canEdit, check, onSelect, onSend, sending, failures, firmSide, onChooseFirm }) {
  const checkShown = !!(check.paused || (check.needed && check.canEdit) || (!check.needed && check.at));
  if (!hints.length && !jobs.length && !checkShown) return null;
  return (
    <section className="fp-hints fp-side-block" aria-labelledby="fp-hints-title">
      {(hints.length > 0 || checkShown) && (
        <>
          <h2 id="fp-hints-title" className="fp-side-title">Suggestions{hints.length > 0 && <span className="fp-badge">{hints.length}</span>}</h2>
          {hints.length > 0 && (
            <ul className="fp-hint-list">
              {hints.map((h) => (h.neutral ? (
                <PlaceHint key={h.id} hint={h} selected={selected === h.id} onSelect={onSelect} />
              ) : (
                <GroupHint
                  key={h.id} hint={h} selected={selected === h.id} firmsReady={firmsReady} canEdit={canEdit}
                  canAsk={!check.paused} busy={check.busy} onAgain={check.onCheck}
                  onSelect={onSelect} onSend={onSend} sending={sending === h.id} failures={failures[h.id]} onChooseFirm={onChooseFirm}
                />
              )))}
            </ul>
          )}
          <CheckRow check={check} />
        </>
      )}
      {jobs.length > 0 && (
        <>
          <h2 id={hints.length || checkShown ? undefined : 'fp-hints-title'} className="fp-side-title fp-jobs-title">Jobs<span className="fp-badge">{jobs.length}</span></h2>
          <ul className="fp-job-list">
            {jobs.map((j, i) => (
              <li key={j.id} className="fp-job-item" data-job-state={j.progress.state}>
                <button type="button" className="fp-job" aria-pressed={selected === `job:${j.id}`} onClick={() => onSelect(`job:${j.id}`)} data-job={j.id}>
                  <span className={`fp-job-ring fp-job-ring--${j.progress.state}`} aria-hidden="true" />{j.text}
                </button>
                <p className="fp-job-status">{j.status}</p>
                {firmSide.returnsOf(j.orgId) && <p className="fp-job-returns">{firmSide.returnsOf(j.orgId)}</p>}
                {canEdit && j.progress.canCheck && (
                  <CheckWork
                    id={`job:${j.id}`} firm={j.firm} keys={j.keys.filter((k) => firmSide.stateOf(k) === 'done')}
                    busy={firmSide.busy === `job:${j.id}`} onStep={firmSide.onStep} failures={failures[`job:${j.id}`]}
                  />
                )}
                {canEdit && firmSide.sample(j.orgId) && jobs.findIndex((x) => x.orgId === j.orgId) === i && (
                  <ViewAs
                    firm={firmSide.sample(j.orgId)} busy={firmSide.viewBusy === j.orgId}
                    onView={(orgId, on) => firmSide.onView(orgId, on, j)} onOpen={() => firmSide.onOpenPortal(j)}
                  />
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// The card of the selected pin.
export function PinCard({ row, floorName, building, orgs, repeat, today, canEdit, onKind, onSend, onOpen, onClose, sending, failures, firmSide, onChooseFirm }) {
  const [asking, setAsking] = useState(false);
  const eff = effectiveKind(row);
  const firmsReady = orgs !== null;
  const job = row.job;
  const firm = eff.kind && firmsReady ? (repeat ? repeatFirm(repeat, eff.kind, building, orgs) : firmFor(eff.kind, building, orgs)) : null;
  const warranty = eff.kind ? warrantyNote(eff.kind, building, today) : null;
  const jobFirm = job && orgs ? orgs[job.orgId] || `organization ${job.orgId}` : null;
  return (
    <section className="fp-pin-card" aria-label={`${row.key} on ${floorName}`} data-card={row.key}>
      <div className="fp-item-head">
        <button type="button" className="fp-key" onClick={() => onOpen(row.key)}>{row.key}</button>
        <span className={`fp-lozenge fp-lozenge--${row.status.group}`}>{row.status.name || STATUS_LABELS[row.status.group]}</span>
        <button type="button" className="fp-btn fp-btn--subtle fp-btn--small fp-card-close" aria-label="Close" onClick={onClose}>×</button>
      </div>
      <div className="fp-item-summary">{row.summary}</div>
      <p className="fp-card-place fp-subtle">{[floorName, row.pin && row.pin.near].filter(Boolean).join(' · ')}</p>
      <KindSelect row={row} canEdit={canEdit} onKind={onKind} id={`fp-kind-card-${row.key}`} />
      {warranty && <p className="fp-note fp-note--warranty">{warranty}</p>}
      {repeat && !job && <p className="fp-note fp-note--repeat">{repeatText(repeat.of, firm)}</p>}
      {job ? (
        <>
          <p className="fp-card-job">
            <span className={`fp-job-ring fp-job-ring--${job.state}`} aria-hidden="true" />{jobFirm ? `At ${jobFirm} · ${JOB_STATE_TEXT[job.state]}` : 'At a firm'}
          </p>
          {firmSide.returnsOf(job.orgId) && <p className="fp-job-returns">{firmSide.returnsOf(job.orgId)}</p>}
          {job.state === 'returned' && job.returnNote && <p className="fp-note fp-note--returned">{`Returned: ${job.returnNote}`}</p>}
          {canEdit && job.state === 'done' && jobFirm && (
            <CheckWork
              id={`card:${row.key}`} firm={jobFirm} keys={[row.key]} single busy={firmSide.busy === `card:${row.key}`}
              onStep={firmSide.onStep} failures={null}
            />
          )}
          {job.state === 'confirmed' && (
            <button type="button" className="fp-btn fp-btn--link fp-card-resolve" onClick={() => onOpen(row.key)}>Resolve in Jira</button>
          )}
        </>
      ) : eff.kind && firmsReady ? (
        <>
          <p className="fp-card-firm">{firmLine(eff.kind, firm)}</p>
          {!firm && onChooseFirm && <ChooseFirm onClick={onChooseFirm} />}
          {firm && canEdit && (asking ? (
            <Confirm
              text={`Send ${row.key} to ${firm.name}?`} busy={sending}
              onCancel={() => setAsking(false)}
              onSend={() => onSend({ keys: [row.key], firm, repeatOf: repeat ? repeat.of : undefined, hintId: `card:${row.key}` })}
            />
          ) : (
            <button type="button" className="fp-btn fp-btn--primary fp-btn--small" onClick={() => setAsking(true)}>{`Send to ${firm.name}`}</button>
          ))}
        </>
      ) : null}
      <Failures list={failures} />
    </section>
  );
}

// Letters inside pins, for the legend.
export const KindLegend = () => (
  <span className="fp-legend-kinds" aria-label="Letters in pins: kind of work">
    {KINDS.filter((k) => KIND_LETTERS[k]).map((k) => (
      <span key={k} className="fp-legend-kind"><span className="fp-letter" aria-hidden="true">{KIND_LETTERS[k]}</span>{KIND_LABELS[k]}</span>
    ))}
  </span>
);
