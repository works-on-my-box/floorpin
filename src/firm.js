// The firm's side of a job: what marking done, confirming and returning do to the job of a request, the progress
// of a job ("3 of 5 done"), the jobs of one firm for the portal and the job of one request there, the firm's returns in
// the last 90 days and the texts of the comments. Pure functions shared by the server and the page: no network, no
// platform calls.
// Nobody's account is kept: who pressed comes from the call and is never written.
import { sortKeys, keyNumber, floorList, floorGeometry, jobComment, jobPage } from './hints.js';

export const NOTE_MAX = 200; // characters of the reason of a return
export const RETURNS_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const STATES = ['sent', 'done', 'confirmed', 'returned'];

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// The reason of a return as typed: plain text on one line, at most 200 characters; nothing left — null.
export function cleanNote(note) {
  if (typeof note !== 'string') return null;
  // control and invisible direction characters become spaces
  const s = note.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, NOTE_MAX) : null;
}

// What one action does to the job of one request.
//   done    — the firm marks it done: from sent or returned; only a member of the firm's organization (member);
//   confirm — the building team accepts it: from done;
//   return  — the building team sends it back: from done; returns + 1, the reason is kept as text.
// Answer: {job} — the value to write; {already: true} — it is in that state already, nothing to write;
// {refused} — not allowed now ('not-member' or the words after the request key).
export function jobStep(job, action, { now, note, member } = {}) {
  if (!job || !STATES.includes(job.state)) return { refused: 'is not at a firm' };
  if (action === 'done') {
    if (!member) return { refused: 'not-member' };
    if (job.state === 'done') return { already: true };
    if (job.state === 'confirmed') return { refused: 'is already confirmed' };
    return { job: { ...job, state: 'done', doneAt: now } };
  }
  if (action === 'confirm') {
    if (job.state === 'confirmed') return { already: true };
    if (job.state !== 'done') return { refused: 'is not marked done yet' };
    return { job: { ...job, state: 'confirmed', confirmedAt: now } };
  }
  if (action === 'return') {
    if (job.state === 'returned') return { already: true };
    if (job.state === 'confirmed') return { refused: 'is already confirmed' };
    if (job.state !== 'done') return { refused: 'is not marked done yet' };
    const next = { ...job, state: 'returned', returns: job.returns + 1, returnedAt: now };
    const text = cleanNote(note);
    if (text) next.returnNote = text; else delete next.returnNote;
    return { job: next };
  }
  return { refused: 'cannot be changed this way' };
}

// The moment the job came into its present state: a comment for the next step is looked for only after it, so a
// repeated call adds no second comment while a new round (done, returned, done again) gets its own.
export function stateSince(job) {
  const at = { sent: job.at, done: job.doneAt, confirmed: job.confirmedAt, returned: job.returnedAt }[job.state];
  return at || job.at || null;
}

// ——— Comments ———
// The plain text of each comment; wikiDone, wikiReturn and wikiJob give what is posted. The service desk API reads a comment as wiki
// markup (22 Nov: "*x*" became bold, "[a|url]" a link, "{noformat}" a panel), so a firm's name and the reason of a
// return go in escaped: each markup character after a backslash (shown as itself). A backslash cannot be escaped
// ("\\" is a line break) — it goes in as "/".
const WIKI_SPECIAL = /[*_?\-+^~{}[\]|!#()]/g;
export const wikiText = (s) => String(s).replace(/\\/g, '/').replace(WIKI_SPECIAL, (c) => `\\${c}`);
export const doneComment = (firm) => `${firm} marked this done. The building team will check it.`;
export const CONFIRM_COMMENT = 'Floorpin: confirmed.';
export const returnComment = (firm, note) => (note ? `Returned to ${firm}: ${note}` : `Returned to ${firm}.`);
// What is posted for a comment made of fixed words and data (firm, reason): the data escaped.
export const wikiDone = (firm) => doneComment(wikiText(firm));
export const wikiReturn = (firm, note) => returnComment(wikiText(firm), note ? wikiText(note) : note);
// The internal comment of a request sent to a firm (jobComment in src/hints.js) as posted: the firm's name escaped.
export const wikiJob = (key, keys, firm, lead, repeatOf) => jobComment(key, keys, wikiText(firm), lead, repeatOf);
export const notMemberText = (firm) => `Only ${firm} can mark this done.`;

// ——— Progress of a job ———
// From the states of its requests: done counts confirmed ones too; the building team can check the job when every
// request is done or confirmed and at least one is waiting; the job is back with the firm while any request is
// returned; confirmed when all are.
export function jobProgress(states) {
  const counts = { sent: 0, done: 0, confirmed: 0, returned: 0 };
  for (const s of states || []) if (s in counts) counts[s] += 1;
  const total = (states || []).length;
  const done = counts.done + counts.confirmed;
  const canCheck = counts.done > 0 && done === total;
  const state = total && counts.confirmed === total ? 'confirmed' : counts.returned > 0 ? 'returned' : canCheck ? 'done' : 'sent';
  return { state, done, total, counts, canCheck, canMarkDone: counts.sent + counts.returned > 0 };
}

// The line of a job on the plan page under "Job sent to …".
export function progressLine(p) {
  if (p.state === 'confirmed') return 'Confirmed';
  const of = `${p.done} of ${p.total} done`;
  return p.state === 'returned' ? `Returned · ${of}` : of;
}

// Jobs of the plan page (jobsList) with their progress.
export function withProgress(jobs, rows) {
  const byKey = new Map((rows || []).filter((r) => r && r.job).map((r) => [r.key, r.job]));
  return (jobs || []).map((j) => {
    const progress = jobProgress(j.keys.map((k) => (byKey.get(k) || {}).state).filter(Boolean));
    return { ...j, progress, status: progressLine(progress) };
  });
}

// ——— Returns of a firm ———
// The returns of the firm's jobs, not of its requests: one return of a job of three requests is one return. Requests
// sent together share a lead request and are one job (no lead — the request is a job of its own); a job counts the
// most returns among its requests whose last return is no older than 90 days, and the firm's count is the sum over
// its jobs, open and finished (rows the page has read; a request counted once).
export function firmReturns(rows, orgId, nowMs, days = RETURNS_DAYS) {
  const from = nowMs - days * DAY_MS;
  const seen = new Set();
  const jobs = new Map(); // lead -> returns of the job
  for (const r of rows || []) {
    if (!r || !r.job || r.job.orgId !== String(orgId) || seen.has(r.key)) continue;
    seen.add(r.key);
    const at = Date.parse(r.job.returnedAt || '');
    if (!(r.job.returns > 0 && Number.isFinite(at) && at >= from)) continue;
    const lead = r.job.lead || r.key;
    jobs.set(lead, Math.max(jobs.get(lead) || 0, r.job.returns));
  }
  let n = 0;
  for (const returns of jobs.values()) n += returns;
  return n;
}

export const returnsLine = (n) => (n > 0 ? `${plural(n, 'return', 'returns')} in the last ${RETURNS_DAYS} days` : null);

// ——— The firm's view in the portal ———
// The day a job was sent, as "21 Nov" (UTC unless the page passes its own).
const utcDay = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
};

// The open requests sent to one firm, one job per lead request: its requests, floors, the day it was sent, progress,
// the requests "Mark job done" marks (sent or returned, at most 10 at a time) and the reason of the last return while
// the job is back with the firm. rows: {key, summary, pin, job} of requests the person sees.
export function firmJobs(rows, orgId, floors, day = utcDay) {
  const geo = floorGeometry(floors);
  const jobs = new Map();
  for (const r of rows || []) {
    if (!r || !r.job || r.job.orgId !== String(orgId)) continue;
    const lead = r.job.lead || r.key;
    if (!jobs.has(lead)) jobs.set(lead, []);
    jobs.get(lead).push(r);
  }
  return [...jobs.entries()].map(([lead, list]) => {
    const keys = sortKeys(list.map((r) => r.key));
    const sorted = keys.map((k) => list.find((r) => r.key === k));
    const floorIds = [...new Set(sorted.filter((r) => r.pin && geo.index.has(r.pin.floor)).map((r) => r.pin.floor))]
      .sort((a, b) => geo.index.get(a) - geo.index.get(b));
    const names = floorIds.map((id) => geo.byId.get(id).name);
    const progress = jobProgress(sorted.map((r) => r.job.state));
    const sentAt = sorted.map((r) => r.job.at).filter(Boolean).sort()[0] || null;
    const back = sorted.filter((r) => r.job.state === 'returned').sort((a, b) => String(b.job.returnedAt || '').localeCompare(String(a.job.returnedAt || '')))[0];
    const line = [plural(keys.length, 'request', 'requests'), names.length ? floorList(names) : null, sentAt ? `sent ${day(sentAt)}` : null]
      .filter(Boolean).join(' · ');
    return {
      lead,
      keys,
      page: jobPage(lead, keys),
      floors: floorIds,
      line,
      progress,
      status: progress.state === 'confirmed' ? 'Confirmed by the building team'
        : progress.state === 'returned' ? `Returned by the building team · ${progress.done} of ${progress.total} done`
          : progress.state === 'done' ? 'Marked done · the building team will check it'
            : `${progress.done} of ${progress.total} done`,
      returnNote: back ? back.job.returnNote || null : null,
      markKeys: sorted.filter((r) => r.job.state === 'sent' || r.job.state === 'returned').map((r) => r.key).slice(0, 10),
    };
  }).sort((a, b) => keyNumber(a.lead) - keyNumber(b.lead));
}

// The job of the request open in the portal, for its request block: the rows of the firm's view (portalJobs) of the
// same firm and the same lead request as the open one. The request is not among the rows, or its job is this request
// alone — null: the block stays as it is.
export function requestJobRows(rows, key) {
  const own = (rows || []).find((r) => r && r.job && r.key === key);
  if (!own) return null;
  const lead = own.job.lead || own.key;
  const list = rows.filter((r) => r && r.job && r.job.orgId === own.job.orgId && (r.job.lead || r.key) === lead);
  return list.length > 1 ? list : null;
}

// Where "View as <firm> in the portal" and "Open the portal" go for a job of the plan page: the portal page of a
// request of the job (job.page: the lead request when it is in the job, see jobPage in src/hints.js; without it — the
// lead request), where the request block shows the whole job.
export const jobPagePath = (portalPath, job) => {
  const page = job && (job.page || job.lead);
  return page ? `${portalPath}/${page}` : portalPath;
};

// Is this person (accountId from the call) among the users of an organization (pages of the JSM answer)?
export const isMember = (users, accountId) => !!accountId && (users || []).some((u) => u && u.accountId === accountId);
