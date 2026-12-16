// The model's part of the suggestions on the page and in the check of the requests: which places (clusters of open
// requests around one spot) still need the model, which requests have no kind of work yet, and how a group the
// rules make shows the model's suggestion for it. Pure functions shared by the server and the page.
// The record suggest:<projectId> in the app storage: {v:1, at, clusters:[{keys, at}], paused} — the places the model
// has judged, each with the requests it held then; paused: {reason:'budget', until} when the spend limit refused.
import {
  GROUP_MIN, placeClusters, floorGeometry, groupHints, formatDate, sortKeys,
} from './hints.js';

export const suggestKey = (projectId) => `suggest:${projectId}`;

// Names people know for the model IDs (MODEL_PREFERENCE in src/model.js); an ID not in the table is shown as it is.
const MODEL_NAMES = {
  'claude-sonnet-5': 'Claude Sonnet 5',
  'claude-sonnet-4-6': 'Claude Sonnet 4.6',
  'claude-haiku-4-5': 'Claude Haiku 4.5',
  'claude-haiku-4-5-20251001': 'Claude Haiku 4.5',
};
export const modelName = (id) => MODEL_NAMES[id] || String(id ?? '');

const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
const sameSet = (a, b) => a.length === b.length && a.every((k) => b.includes(k));
const overlap = (a, b) => a.filter((k) => b.includes(k)).length;

// The record from the store; anything else — an empty one.
export function readRecord(value) {
  const clusters = isObj(value) && Array.isArray(value.clusters)
    ? value.clusters.filter((c) => isObj(c) && Array.isArray(c.keys) && c.keys.every((k) => typeof k === 'string'))
      .map((c) => ({ keys: sortKeys(c.keys), at: typeof c.at === 'string' ? c.at : null }))
    : [];
  const p = isObj(value) && isObj(value.paused) ? value.paused : null;
  const paused = p && p.reason === 'budget' ? { reason: 'budget', until: typeof p.until === 'string' ? p.until : null } : null;
  return { v: 1, at: isObj(value) && typeof value.at === 'string' ? value.at : null, clusters, paused };
}

// Open requests with a pin on a floor of the building. A restricted request (isRestricted in src/hints.js) is not one:
// the check of the requests does not read it, so the page counts it neither in a place for the model nor as a request
// without a kind of work.
function openPinned(rows, building) {
  const geo = floorGeometry(building && building.floors);
  return (rows || []).filter((r) => r && r.status && r.status.group !== 'done' && r.pin && geo.index.has(r.pin.floor) && !r.restricted);
}

// The places of three or more open pinned requests not at a firm, each with its state:
//   current   — the model judged it with these very requests;
//   stale     — a suggestion of the model covers some of its requests, but the requests there changed since;
//   unchecked — no suggestion of the model covers it (never judged, or judged with no group and changed since).
// hints: the model's suggestions on any open request with a group request here; entry: the judged place that shares
// most requests with it.
export function placeStates(rows, building, record) {
  const rec = readRecord(record);
  const items = openPinned(rows, building).filter((r) => !r.job);
  const hints = (rows || []).filter((r) => r && r.hint && r.status && r.status.group !== 'done').map((r) => r.hint);
  return placeClusters(items, building && building.floors).filter((c) => c.length >= GROUP_MIN).map((c) => {
    const keys = c.map((r) => r.key);
    const own = hints.filter((h) => h.group.some((k) => keys.includes(k)));
    const entry = rec.clusters.filter((e) => overlap(e.keys, keys) > 0).sort((a, b) => overlap(b.keys, keys) - overlap(a.keys, keys))[0] || null;
    const state = entry && sameSet(entry.keys, keys) ? 'current' : own.length ? 'stale' : 'unchecked';
    return { keys, rows: c, state, hints: own, entry };
  });
}

// What a check of the requests asks the model: the unchecked places (and, with again — a request key of a stale
// suggestion, from its "Check again" — that place too), and the open pinned requests with no kind of work in
// floorpin.kind (a kind a person set is never asked again, nor a kind the model gave).
export function checkPlan(rows, building, record, { again = null } = {}) {
  const places = placeStates(rows, building, record);
  const judge = places.filter((p) => p.state === 'unchecked' || (again && p.state === 'stale' && (p.keys.includes(again) || p.hints.some((h) => h.group.includes(again)))));
  const kinds = openPinned(rows, building).filter((r) => !r.kind);
  return { places, judge, kinds };
}

// Whether the page offers "Check for shared causes": an unchecked place or a request without a kind of work.
export function needsCheck(rows, building, record) {
  const plan = checkPlan(rows, building, record);
  return plan.judge.length > 0 || plan.kinds.length > 0;
}

// The record after a check: the places judged now with their requests, and the earlier entries of the places that
// still share requests with a place on the plan (so a stale suggestion keeps what it was made from).
export function nextRecord(places, judgedKeys, at) {
  const clusters = [];
  for (const p of places) {
    if (judgedKeys.some((keys) => sameSet(keys, p.keys))) clusters.push({ keys: p.keys, at });
    else if (p.entry && !clusters.some((c) => sameSet(c.keys, p.entry.keys))) clusters.push(p.entry);
  }
  return { v: 1, at, clusters, paused: null };
}

const requestsWord = (n) => (n === 1 ? 'request' : 'requests');

// The lines under a suggestion whose place changed since the model judged it.
export function staleLines(place, hint) {
  const was = place.entry ? place.entry.keys : [...hint.group, ...hint.notIncluded.map((n) => n.key)];
  const added = place.keys.filter((k) => !was.includes(k)).length;
  const gone = was.filter((k) => !place.keys.includes(k)).length;
  const lines = [];
  if (added) lines.push(`${added} new ${requestsWord(added)} near this group since this suggestion`);
  if (gone) lines.push(`${gone} ${requestsWord(gone)} of this place closed or sent to a firm since this suggestion`);
  if (!lines.length) lines.push('The requests here changed since this suggestion');
  return lines;
}

export const NEUTRAL_LINE = 'Kinds of work are not set.';

// The suggestions of the page: the groups of the rules (src/hints.js), each with the model's suggestion for it when
// there is one (the cause, a quote of each request, the reasons of the requests left out, who suggested it and when,
// and whether the place changed since), and one neutral line for each unchecked place where the rules find no group.
export function pageSuggestions(rows, building, orgNames, record) {
  const groups = groupHints(rows, building, orgNames);
  const places = placeStates(rows, building, record);
  const summary = new Map((rows || []).map((r) => [r.key, r.summary]));
  const out = groups.map((g) => {
    const place = places.find((p) => p.keys.includes(g.anchor));
    const hint = place && place.hints.filter((h) => h.kind === g.kind)
      .sort((a, b) => overlap(b.group, g.keys) - overlap(a.group, g.keys))[0];
    if (!hint || !overlap(hint.group, g.keys)) return { ...g, by: 'rules' };
    const n = g.keys.length;
    const quotes = new Map(hint.basis.map((b) => [b.key, b.quote]));
    const reasons = new Map(hint.notIncluded.map((x) => [x.key, x.reason]));
    // "Likely one cause: Likely a shared…" says "likely" twice: a cause that starts with it loses it in this line.
    const said = hint.cause.replace(/^likely\s+/i, '');
    return {
      ...g,
      by: 'model',
      cause: hint.cause,
      causeLine: `Likely one cause: ${said.charAt(0).toUpperCase()}${said.slice(1)}`,
      line: g.firm ? `One job for ${g.firm.name} instead of ${n} call-outs.` : `One job instead of ${n} call-outs.`,
      basis: g.basis.map((b) => (quotes.has(b.key) ? { ...b, quote: quotes.get(b.key) } : b)),
      notIncluded: g.notIncluded.map((x) => (reasons.has(x.key)
        ? { ...x, reason: reasons.get(x.key), text: `Not included: ${x.key} ${summary.get(x.key) || ''} — ${reasons.get(x.key)}` }
        : x)),
      source: `Suggested by ${modelName(hint.model)} from the request texts and where they are pinned${hint.at ? ` · ${formatDate(hint.at.slice(0, 10))}` : ''}. It does not see the plan image.`,
      stale: place.state === 'stale' ? { lines: staleLines(place, hint), again: hint.group[0] } : null,
    };
  });
  for (const p of places) {
    if (p.state !== 'unchecked' || groups.some((g) => p.keys.includes(g.anchor))) continue;
    out.push({ id: `place:${p.keys[0]}`, neutral: true, anchor: p.keys[0], keys: p.keys, title: `${p.keys.length} open requests around one spot.`, line: NEUTRAL_LINE });
  }
  return out.sort((a, b) => Number(String(a.anchor).split('-').pop()) - Number(String(b.anchor).split('-').pop()));
}

// The line that stands instead of the check button when the model cannot be called now; null — it can.
// state: {reason: 'budget' | 'off' | 'unavailable', until?}; time(iso) formats a moment for the person.
export function pausedLine(state, time = (iso) => iso) {
  if (!state || !state.reason) return null;
  if (state.reason === 'budget') {
    return state.until
      ? `Suggestions from the model are paused for this site until ${time(state.until)}. Rules still work.`
      : 'Suggestions from the model are paused for this site for now. Rules still work.';
  }
  if (state.reason === 'off') return 'Suggestions from the model are paused for this site. Rules still work.';
  return 'Suggestions from the model are not available right now. Rules still work.';
}

// The state of the model for the page: switched off (src/guard-config.js or the flag), no model on the site, or the
// spend limit refused a check until a moment that has not come yet; null — the model can be asked.
export function modelState({ off, model, record, now }) {
  if (off) return { reason: 'off' };
  if (!model) return { reason: 'unavailable' };
  const p = readRecord(record).paused;
  if (p && (!p.until || Date.parse(p.until) > now)) return { reason: 'budget', until: p.until };
  return null;
}
