// Suggestions next to the plan: groups around one spot (computed by rules), jobs already at a firm, the card of a
// selected pin (kind of work, suggested firm, warranty, possible repeat) and the kind-of-work list.
// Request texts are data: they are rendered as text only.
import { useState } from 'react';
import {
  KINDS, KIND_LABELS, KIND_LETTERS, effectiveKind, firmFor, firmLine, warrantyNote, repeatText, repeatFirm,
} from '../../../src/hints.js';
import { STATUS_LABELS } from '../../../src/logic.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// The kind of work of a request: a list of eight kinds; a kind guessed from keywords is marked "by keywords".
export function KindSelect({ row, canEdit, onKind, id }) {
  const eff = effectiveKind(row);
  const label = eff.kind ? KIND_LABELS[eff.kind] : 'Kind not set';
  return (
    <span className="fp-kind">
      {canEdit ? (
        <span className="fp-select fp-select--small">
          <label className="fp-visually-hidden" htmlFor={id}>{`Kind of work of ${row.key}`}</label>
          <select id={id} value={eff.kind || ''} onChange={(e) => onKind(row.key, e.target.value)}>
            {!eff.kind && <option value="" disabled>Kind not set</option>}
            {KINDS.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
          </select>
        </span>
      ) : <span className="fp-kind-name">{label}</span>}
      {eff.by === 'words' && <span className="fp-tag" title={`Keywords: ${eff.words.join(', ')}`}>by keywords</span>}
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

const Failures = ({ list }) => (list && list.length ? (
  <ul className="fp-hint-errors" role="alert">{list.map((f) => <li key={f.key}>{f.error}</li>)}</ul>
) : null);

// One group: title, the line, basis, the requests of the same place left out, the source and one button.
function GroupHint({ hint, selected, firmsReady, canEdit, onSelect, onSend, sending, failures }) {
  const [asking, setAsking] = useState(false);
  const n = hint.keys.length;
  return (
    <li className={`fp-hint${selected ? ' fp-hint--selected' : ''}`} data-hint={hint.id}>
      <button type="button" className="fp-hint-head" aria-pressed={selected} onClick={() => onSelect(hint.id)}>
        <span className="fp-hint-title">{hint.title}</span>
      </button>
      <p className="fp-hint-line">{firmsReady ? hint.line : 'They may share one cause.'}</p>
      <ul className="fp-hint-basis" aria-label="Requests in this group">
        {hint.basis.map((b) => <li key={b.key}>{b.text}</li>)}
      </ul>
      {hint.notIncluded.length > 0 && (
        <ul className="fp-hint-left" aria-label="Requests nearby that are not included">
          {hint.notIncluded.map((x) => <li key={x.key}>{x.text}</li>)}
        </ul>
      )}
      <p className="fp-hint-source">{hint.source}</p>
      {firmsReady && !hint.firm && <p className="fp-hint-nofirm">{hint.noFirm}</p>}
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

export function HintsPanel({ hints, jobs, selected, firmsReady, canEdit, onSelect, onSend, sending, failures }) {
  if (!hints.length && !jobs.length) return null;
  return (
    <section className="fp-hints fp-side-block" aria-labelledby="fp-hints-title">
      {hints.length > 0 && (
        <>
          <h2 id="fp-hints-title" className="fp-side-title">Suggestions<span className="fp-badge">{hints.length}</span></h2>
          <ul className="fp-hint-list">
            {hints.map((h) => (
              <GroupHint
                key={h.id} hint={h} selected={selected === h.id} firmsReady={firmsReady} canEdit={canEdit}
                onSelect={onSelect} onSend={onSend} sending={sending === h.id} failures={failures[h.id]}
              />
            ))}
          </ul>
        </>
      )}
      {jobs.length > 0 && (
        <>
          <h2 id={hints.length ? undefined : 'fp-hints-title'} className="fp-side-title fp-jobs-title">Jobs<span className="fp-badge">{jobs.length}</span></h2>
          <ul className="fp-job-list">
            {jobs.map((j) => (
              <li key={j.id}>
                <button type="button" className="fp-job" aria-pressed={selected === `job:${j.id}`} onClick={() => onSelect(`job:${j.id}`)} data-job={j.id}>
                  <span className="fp-job-ring" aria-hidden="true" />{j.text}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// The card of the selected pin.
export function PinCard({ row, floorName, building, orgs, repeat, today, canEdit, onKind, onSend, onOpen, onClose, sending, failures }) {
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
        <p className="fp-card-job"><span className="fp-job-ring" aria-hidden="true" />{jobFirm ? `At ${jobFirm} · ${job.state}` : 'At a firm'}</p>
      ) : eff.kind && firmsReady ? (
        <>
          <p className="fp-card-firm">{firmLine(eff.kind, firm)}</p>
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
