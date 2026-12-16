// Suggestions on the floor plan, computed by rules without a model: the kind of work of a request (set by a person,
// or guessed from trade words in its text), requests around one spot (on a floor and at the same point on the floors
// next to it), groups of one kind of work there, the firm from the building's trade table, the fit-out warranty and
// possible repeats of finished work. Pure functions shared by the server and the page: no network, no platform calls.
import { placeName, pinOf, toIssueRow } from './logic.js';

export const KIND_KEY = 'floorpin.kind';
export const JOB_KEY = 'floorpin.job';
export const HINT_KEY = 'floorpin.hint';

export const KINDS = ['plumbing', 'electrical', 'hvac', 'joinery', 'decorating', 'glazing', 'cleaning', 'other'];
export const KIND_LABELS = {
  plumbing: 'Plumbing', electrical: 'Electrical', hvac: 'HVAC', joinery: 'Joinery',
  decorating: 'Decorating', glazing: 'Glazing', cleaning: 'Cleaning', other: 'Other',
};
// The letter inside a pin; "other" and an unknown kind get a dot.
export const KIND_LETTERS = { plumbing: 'P', electrical: 'E', hvac: 'H', joinery: 'J', decorating: 'D', glazing: 'G', cleaning: 'C' };
export const WARRANTY_KINDS = ['joinery', 'decorating', 'glazing'];
export const JOB_STATES = ['sent', 'done', 'confirmed', 'returned'];
const KIND_BY = ['code', 'model', 'user'];

export const GROUP_RADIUS = 0.11; // share of the plan width
export const REPEAT_RADIUS = 0.03;
export const GROUP_MIN = 3;
export const RATIO_TOLERANCE = 0.01; // plans of neighbouring floors line up only if their proportions match
export const NOT_INCLUDED_MAX = 3;
export const JOB_MAX = 10; // requests per sendJob call
export const TEXT_MAX = 600; // characters of the description read for trade words
export const CLOSED_MAX = 300;
export const SOURCE_LINE = 'Suggested by rules: place and kind of work';

const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const EPS = 1e-9;

// The kind of work in running text: "plumbing", "HVAC".
export const kindText = (kind) => (kind === 'hvac' ? 'HVAC' : kind);

// ——— Kind of work from trade words ———
// General words of each trade (not phrases of any one building). "other" is never given by words.
export const TRADE_WORDS = {
  plumbing: ['leak', 'leaks', 'leaking', 'leaky', 'drip', 'drips', 'dripping', 'tap', 'taps', 'faucet', 'sink', 'sinks',
    'basin', 'toilet', 'toilets', 'wc', 'urinal', 'cistern', 'flush', 'flushing', 'drain', 'drains', 'drainage', 'pipe',
    'pipes', 'pipework', 'plumbing', 'plumber', 'damp', 'wet', 'water', 'soaked', 'flood', 'flooded', 'flooding',
    'overflow', 'overflowing', 'sewage', 'sewer', 'blocked', 'clogged', 'shower', 'valve', 'stopcock', 'mould', 'mold',
    'mouldy', 'mildew', 'musty'],
  electrical: ['light', 'lights', 'lighting', 'lamp', 'lamps', 'bulb', 'bulbs', 'socket', 'sockets', 'outlet', 'outlets',
    'plug', 'power', 'switch', 'switches', 'flicker', 'flickers', 'flickering', 'fuse', 'fuses', 'breaker', 'tripped',
    'tripping', 'electric', 'electrical', 'electrician', 'electricity', 'wiring', 'wire', 'wires', 'cable', 'cables',
    'spark', 'sparks', 'sparking', 'shock', 'outage', 'downlight', 'downlights', 'dimmer'],
  hvac: ['heating', 'heater', 'heaters', 'heat', 'hot', 'cold', 'warm', 'cool', 'cooling', 'chilly', 'freezing', 'stuffy',
    'air', 'aircon', 'conditioning', 'conditioner', 'hvac', 'ventilation', 'vent', 'vents', 'fan', 'fans', 'thermostat',
    'temperature', 'draught', 'draft', 'humid', 'humidity', 'extractor', 'duct', 'ducts', 'ductwork', 'radiator',
    'radiators', 'boiler'],
  joinery: ['door', 'doors', 'hinge', 'hinges', 'latch', 'frame', 'skirting', 'cupboard', 'cupboards', 'cabinet',
    'cabinets', 'drawer', 'drawers', 'shelf', 'shelves', 'shelving', 'worktop', 'countertop', 'wood', 'wooden', 'timber',
    'carpentry', 'carpenter', 'joinery', 'joiner', 'closer', 'architrave', 'floorboard', 'floorboards', 'banister'],
  decorating: ['paint', 'painted', 'painting', 'paintwork', 'repaint', 'decorating', 'decorator', 'plaster', 'plastering',
    'crack', 'cracks', 'wallpaper', 'scuff', 'scuffs', 'scuffed', 'filler', 'peeling', 'flaking', 'bubbling', 'blistering'],
  glazing: ['window', 'windows', 'glass', 'glazing', 'glazed', 'pane', 'panes', 'glazier', 'skylight', 'condensation'],
  cleaning: ['clean', 'cleaned', 'cleaning', 'cleaner', 'cleaners', 'dirty', 'dirt', 'dust', 'dusty', 'stain', 'stains',
    'stained', 'spill', 'spilt', 'spilled', 'spillage', 'sticky', 'mop', 'mopped', 'vacuum', 'hoover', 'rubbish', 'bin',
    'bins', 'litter', 'mess', 'messy', 'grime', 'wipe', 'polish'],
};
const WORD_KIND = new Map();
for (const [kind, list] of Object.entries(TRADE_WORDS)) for (const w of list) WORD_KIND.set(w, kind);

export const textWords = (text) => (typeof text === 'string' ? text.toLowerCase().match(/[a-z]+/g) || [] : []);

// {kind, words}: the kind with most distinct trade words in the text; none, or two kinds level — kind null.
export function kindByWords(summary, description) {
  const hits = {};
  for (const w of new Set(textWords(`${summary || ''} ${description || ''}`))) {
    const k = WORD_KIND.get(w);
    if (k) (hits[k] = hits[k] || []).push(w);
  }
  let best = null;
  let tie = false;
  for (const k of Object.keys(hits)) {
    if (!best || hits[k].length > hits[best].length) { best = k; tie = false; } else if (hits[k].length === hits[best].length) tie = true;
  }
  return best && !tie ? { kind: best, words: hits[best] } : { kind: null, words: [] };
}

// Plain text of an Atlassian document (ADF), at most max characters.
export function adfText(doc, max = TEXT_MAX) {
  if (typeof doc === 'string') return doc.replace(/\s+/g, ' ').trim().slice(0, max);
  const out = [];
  const walk = (n) => {
    if (!isObj(n) || out.join(' ').length > max) return;
    if (n.type === 'text' && typeof n.text === 'string') out.push(n.text);
    else if (n.type === 'hardBreak') out.push(' ');
    if (Array.isArray(n.content)) {
      for (const c of n.content) walk(c);
      if (n.type !== 'text') out.push(' ');
    }
  };
  walk(doc);
  return out.join('').replace(/\s+/g, ' ').trim().slice(0, max);
}

// ——— Properties ———
// floorpin.kind: {v:1, kind, by, at, unsure?}; anything else — null. unsure: the model's closest guess when the text
// did not let it choose (kept only for a kind by the model).
export function readKind(value) {
  if (!isObj(value) || value.v !== 1 || !KINDS.includes(value.kind) || !KIND_BY.includes(value.by)) return null;
  const kind = { v: 1, kind: value.kind, by: value.by, at: typeof value.at === 'string' ? value.at : null };
  if (value.by === 'model' && value.unsure === true) kind.unsure = true;
  return kind;
}

const strings = (list) => Array.isArray(list) && list.every((k) => typeof k === 'string');

// floorpin.hint of the anchor request of a group: {v:1, at, group:[keys], kind, cause, basis:[{key, quote}],
// notIncluded:[{key, reason}], by:'model', model}; anything else — null.
export function readHint(value) {
  if (!isObj(value) || value.v !== 1 || value.by !== 'model' || !KINDS.includes(value.kind)) return null;
  if (!strings(value.group) || value.group.length < GROUP_MIN || typeof value.cause !== 'string' || !value.cause) return null;
  const basis = Array.isArray(value.basis) ? value.basis.filter((b) => isObj(b) && typeof b.key === 'string' && typeof b.quote === 'string') : [];
  const notIncluded = Array.isArray(value.notIncluded) ? value.notIncluded.filter((n) => isObj(n) && typeof n.key === 'string' && typeof n.reason === 'string') : [];
  return {
    v: 1, at: typeof value.at === 'string' ? value.at : null, group: [...value.group], kind: value.kind, cause: value.cause,
    basis: basis.map(({ key, quote }) => ({ key, quote })), notIncluded: notIncluded.map(({ key, reason }) => ({ key, reason })),
    by: 'model', model: typeof value.model === 'string' ? value.model : null,
  };
}

export const makeKind = (kind, at) => ({ v: 1, kind, by: 'user', at });

// floorpin.job: {v:1, orgId, state, returns, at, lead?, repeatOf?, doneAt?, confirmedAt?, returnedAt?, returnNote?};
// anything else — null.
export function readJob(value) {
  if (!isObj(value) || value.v !== 1 || typeof value.orgId !== 'string' || !/^[1-9][0-9]*$/.test(value.orgId)) return null;
  if (!JOB_STATES.includes(value.state)) return null;
  const job = {
    v: 1, orgId: value.orgId, state: value.state,
    returns: Number.isInteger(value.returns) && value.returns >= 0 ? value.returns : 0,
    at: typeof value.at === 'string' ? value.at : null,
  };
  // the lead request and the earlier one of a repeat are request keys (the lead goes into the path of a portal page)
  if (typeof value.lead === 'string' && KEY_RE.test(value.lead)) job.lead = value.lead;
  if (typeof value.repeatOf === 'string' && KEY_RE.test(value.repeatOf)) job.repeatOf = value.repeatOf;
  // the firm's side (src/firm.js): when it was marked done, confirmed, returned, and the reason of the last return
  for (const k of ['doneAt', 'confirmedAt', 'returnedAt']) if (typeof value[k] === 'string' && value[k]) job[k] = value[k];
  if (typeof value.returnNote === 'string' && value.returnNote) job.returnNote = value.returnNote.slice(0, 200);
  return job;
}

export function makeJob({ orgId, lead, repeatOf, at }) {
  const job = { v: 1, orgId: String(orgId), state: 'sent', returns: 0, at, lead };
  if (repeatOf) job.repeatOf = repeatOf;
  return job;
}

// The kind a request is treated as: set in floorpin.kind (by a person or by the model), otherwise by keywords
// (computed on the fly, never written back). A kind the model was not sure of is no kind: it goes into no group and
// picks no firm; guess is what the model leaned to.
export function effectiveKind(row) {
  if (row && row.kind && row.kind.unsure && KINDS.includes(row.kind.kind)) return { kind: null, by: 'model', unsure: true, guess: row.kind.kind };
  if (row && row.kind && KINDS.includes(row.kind.kind)) return { kind: row.kind.kind, by: row.kind.by };
  if (row && row.words && row.words.kind) return { kind: row.words.kind, by: 'words', words: row.words.words };
  return { kind: null, by: null };
}

// A request Jira keeps from some of the people who see its project: it has an issue security level (fields.security,
// company-managed projects) or is restricted to some roles (fields.issuerestriction.issuerestrictions with a list
// that is not empty, team-managed projects). No field, null, an empty restriction or a form not known — not
// restricted. The check of the requests and the firm's block in the portal read requests as the app and leave such
// a request out.
export function isRestricted(fields) {
  if (!isObj(fields)) return false;
  if (isObj(fields.security)) return true;
  const r = isObj(fields.issuerestriction) ? fields.issuerestriction.issuerestrictions : null;
  return isObj(r) && Object.values(r).some((list) => Array.isArray(list) && list.length > 0);
}

// A request from Jira (search or bulk fetch with ROW_FIELDS / ROW_PROPS) as a row of the plan page.
export function toPlanRow(issue) {
  const row = toIssueRow(issue);
  const props = (issue && issue.properties) || {};
  const f = (issue && issue.fields) || {};
  return {
    ...row, kind: readKind(props[KIND_KEY]), job: readJob(props[JOB_KEY]), hint: readHint(props[HINT_KEY]),
    words: kindByWords(row.summary, adfText(f.description)), restricted: isRestricted(f),
  };
}

// ——— Keys ———
export const keyNumber = (key) => Number(String(key).split('-').pop()) || 0;
export const byKey = (a, b) => keyNumber(a.key) - keyNumber(b.key) || String(a.key).localeCompare(String(b.key));
export const sortKeys = (keys) => [...keys].sort((a, b) => keyNumber(a) - keyNumber(b) || String(a).localeCompare(String(b)));

// ——— Place ———
// Floors by order, with each plan's height / width; floors next to each other in that order line up only if the
// proportions of their plans differ by no more than 1 %.
export function floorGeometry(floors) {
  const sorted = [...(floors || [])].filter((f) => isObj(f) && f.id).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const index = new Map(sorted.map((f, i) => [f.id, i]));
  const ratio = new Map(sorted.map((f) => [f.id, f.plan && f.plan.w > 0 && f.plan.h > 0 ? f.plan.h / f.plan.w : null]));
  const byId = new Map(sorted.map((f) => [f.id, f]));
  return { sorted, index, ratio, byId };
}

export function floorsLinked(a, b, geo) {
  if (a === b) return geo.index.has(a);
  const ia = geo.index.get(a);
  const ib = geo.index.get(b);
  if (ia === undefined || ib === undefined || Math.abs(ia - ib) !== 1) return false;
  const ra = geo.ratio.get(a);
  const rb = geo.ratio.get(b);
  if (!ra || !rb) return false;
  return Math.max(ra, rb) / Math.min(ra, rb) - 1 <= RATIO_TOLERANCE + EPS;
}

// Distance between two pins in shares of the plan width (dy is scaled by the plan's height / width).
export function pinDistance(p, q, geo) {
  const rp = geo.ratio.get(p.floor) || 1;
  const rq = geo.ratio.get(q.floor) || 1;
  return Math.hypot(p.x - q.x, p.y * rp - q.y * rq);
}

const linked = (a, b, geo, radius) => floorsLinked(a.pin.floor, b.pin.floor, geo) && pinDistance(a.pin, b.pin, geo) <= radius + EPS;

// Requests around one spot: connected sets of two or more items ({key, pin}) where each link is within the radius
// on the same floor or on the next floor up or down with a plan of the same proportions. Items keep their order by
// key inside a set; sets are ordered by their first key. Items whose floor is not in the building are left out.
export function placeClusters(items, floors, radius = GROUP_RADIUS) {
  const geo = floorGeometry(floors);
  const list = (items || []).filter((r) => r && r.pin && geo.index.has(r.pin.floor));
  const parent = list.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      if (linked(list[i], list[j], geo, radius)) parent[find(i)] = find(j);
    }
  }
  const sets = new Map();
  list.forEach((r, i) => { const root = find(i); if (!sets.has(root)) sets.set(root, []); sets.get(root).push(r); });
  return [...sets.values()].filter((s) => s.length > 1).map((s) => s.sort(byKey)).sort((a, b) => byKey(a[0], b[0]));
}

// ——— Text ———
export function joinAnd(list) {
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

const pluralWord = (w) => (/(s|x|ch|sh)$/i.test(w) ? `${w}es` : `${w}s`);

// Floor names as they are, in floor order: "Levels 2, 3 and 4" when every name starts with the same first word,
// otherwise the names in full ("Ground floor, Level 2 and Roof").
export function floorList(names) {
  const list = (names || []).map((n) => String(n).replace(/\s+/g, ' ').trim());
  if (list.length > 1 && list.every((n) => n.includes(' '))) {
    const first = list.map((n) => n.slice(0, n.indexOf(' ')));
    if (first.every((w) => w.toLowerCase() === first[0].toLowerCase())) {
      return `${pluralWord(first[0])} ${joinAnd(list.map((n) => n.slice(n.indexOf(' ') + 1)))}`;
    }
  }
  return joinAnd(list);
}

const requestsWord = (n) => (n === 1 ? 'request' : 'requests');

// ——— Firms ———
// The firm for a kind of work from the building's trade table; its name comes from the organizations of the
// service project (orgNames: {id: name}). No row, no organization id or the organization is gone — null.
export function firmFor(kind, building, orgNames) {
  const row = ((building && building.trades) || []).find((t) => isObj(t) && t.kind === kind);
  const id = row && row.orgId != null ? String(row.orgId) : null;
  const name = id && orgNames ? orgNames[id] : null;
  return id && name ? { orgId: id, name } : null;
}

export const isTradeOrg = (orgId, building) => ((building && building.trades) || [])
  .some((t) => isObj(t) && t.orgId != null && String(t.orgId) === String(orgId));

export const firmLine = (kind, firm) => (firm ? `Suggested firm: ${firm.name}` : `No firm is set for ${kindText(kind)}`);

// ——— The firms of a building (the "Firms" window) ———
// For each kind of work a project administrator of a service project picks an organization of this service project,
// or no firm. While the sample building is loaded (its record is there, in any state) the sample's table is used and
// the window does not change it; removing the sample brings back the table chosen here.
export const FIRMS_NOT_ADMIN = 'Only a project administrator can choose the firms.';
export const FIRMS_NOT_SERVICE = 'Firms need a Jira Service Management project.';
export const FIRMS_SAMPLE = 'The sample building sets the firms while it is loaded. Remove the sample to choose your own.';

const ORG_ID_RE = /^[1-9][0-9]*$/;
const noFirm = (orgId) => orgId === null || orgId === undefined || orgId === '';

// The rows of the window: [{kind, orgId}], at most one for each kind of work; orgId — an organization of this
// service project (orgNames: {id: name}, read when the window is saved) or empty for no firm.
// null — fine, otherwise the text for the person.
export function tradesInputError(rows, orgNames) {
  if (!Array.isArray(rows) || !rows.every(isObj)) return 'The firms are not valid.';
  if (rows.length > KINDS.length) return `Choose firms for at most ${KINDS.length} kinds of work.`;
  if (!rows.every((r) => KINDS.includes(r.kind))) return 'Unknown kind of work.';
  if (new Set(rows.map((r) => r.kind)).size !== rows.length) return 'A kind of work is listed twice.';
  const linked = (id) => typeof id === 'string' && ORG_ID_RE.test(id) && !!orgNames && Object.prototype.hasOwnProperty.call(orgNames, id);
  if (!rows.every((r) => noFirm(r.orgId) || linked(r.orgId))) return 'This organization is not linked to this service project.';
  return null;
}

// Who may save the window: a project administrator (perms of the person: {browse, admin}) of a service project
// (service). The refusal {error: {code, message}}, or null. It is checked before the organizations are read as the
// app (setTrades in src/index.js).
export function tradesRefusal({ perms, service }) {
  const refuse = (code, message) => ({ error: { code, message } });
  if (!perms || !perms.browse) return refuse('no-access', 'You do not have access to this project.');
  if (!perms.admin) return refuse('no-admin', FIRMS_NOT_ADMIN);
  if (!service) return refuse('not-service', FIRMS_NOT_SERVICE);
  return null;
}

// Saving the window. perms — of the person ({browse, admin}), service — a service project, sample — the record of
// the sample (any state) or nothing. Answer: {error: {code, message}}, or the building with the new trade table:
// only the kinds that have a firm, in the order of KINDS.
export function tradesChange({ perms, service, sample, building, orgNames, rows }) {
  const refuse = (code, message) => ({ error: { code, message } });
  const denied = tradesRefusal({ perms, service });
  if (denied) return denied;
  if (sample) return refuse('sample-loaded', FIRMS_SAMPLE);
  const problem = tradesInputError(rows, orgNames);
  if (problem) return refuse('bad-input', problem);
  const firmOf = new Map(rows.filter((r) => !noFirm(r.orgId)).map((r) => [r.kind, r.orgId]));
  const trades = KINDS.filter((k) => firmOf.has(k)).map((kind) => ({ kind, orgId: firmOf.get(kind) }));
  return { building: { ...building, trades } };
}

// ——— Groups ———
// Open pinned requests not yet sent to a firm, grouped by place; inside a place, three or more of one kind are a
// group. Each group comes with its basis: which requests, where, and the requests of the same place left out.
export function groupHints(rows, building, orgNames) {
  const floors = (building && building.floors) || [];
  const geo = floorGeometry(floors);
  const items = (rows || []).filter((r) => r && r.status && r.status.group !== 'done' && r.pin && !r.job && geo.index.has(r.pin.floor));
  const kindOf = new Map(items.map((r) => [r.key, effectiveKind(r).kind]));
  const hints = [];
  for (const cluster of placeClusters(items, floors)) {
    const byKind = new Map();
    for (const r of cluster) {
      const k = kindOf.get(r.key);
      if (!k) continue;
      if (!byKind.has(k)) byKind.set(k, []);
      byKind.get(k).push(r);
    }
    for (const [kind, members] of byKind) {
      if (members.length < GROUP_MIN) continue;
      const inGroup = new Set(members.map((r) => r.key));
      const nearest = (r) => Math.min(...members.map((m) => pinDistance(r.pin, m.pin, geo)));
      const left = cluster.filter((r) => !inGroup.has(r.key))
        .map((r) => ({ r, d: nearest(r) }))
        .sort((a, b) => a.d - b.d || byKey(a.r, b.r))
        .slice(0, NOT_INCLUDED_MAX)
        .map(({ r }) => {
          const k = kindOf.get(r.key);
          const reason = k ? kindText(k) : 'kind not set';
          return { key: r.key, reason, text: `Not included: ${r.key} ${r.summary} — ${reason}` };
        });
      const floorIds = [...new Set(members.map((r) => r.pin.floor))].sort((a, b) => geo.index.get(a) - geo.index.get(b));
      const names = floorIds.map((id) => geo.byId.get(id).name);
      const n = members.length;
      const firm = firmFor(kind, building, orgNames);
      const title = floorIds.length > 1
        ? `${n} open ${kindText(kind)} ${requestsWord(n)} around one spot on ${floorList(names)}`
        : `${n} open ${kindText(kind)} ${requestsWord(n)} close together on ${names[0]}`;
      const basis = members.map((r) => {
        const f = geo.byId.get(r.pin.floor);
        const place = r.pin.near || placeName(f, r.pin.x, r.pin.y);
        return { key: r.key, floor: r.pin.floor, text: [r.key, f.name, place, r.summary].filter(Boolean).join(' · ') };
      });
      hints.push({
        id: `group:${members[0].key}`,
        kind,
        anchor: members[0].key,
        keys: members.map((r) => r.key),
        floors: floorIds,
        title,
        line: firm
          ? `They may share one cause. One job for ${firm.name} instead of ${n} call-outs.`
          : `They may share one cause. One job instead of ${n} call-outs.`,
        basis,
        notIncluded: left,
        firm,
        noFirm: firm ? null : firmLine(kind, null),
        source: SOURCE_LINE,
      });
    }
  }
  return hints.sort((a, b) => keyNumber(a.anchor) - keyNumber(b.anchor));
}

// The request a link to a job goes to: its lead request when it is among the requests of the job, otherwise the first
// of them by key (the lead request did not go to the firm, or is closed). keys — sorted.
export const jobPage = (lead, keys) => (keys.includes(lead) ? lead : keys[0]);

// Requests already at a firm, one line per job (requests sent together share a lead request); page — where a link to
// the job goes (jobPage).
export function jobsList(rows, orgNames) {
  const jobs = new Map();
  for (const r of rows || []) {
    if (!r || !r.job || (r.status && r.status.group === 'done')) continue;
    const lead = r.job.lead || r.key;
    const id = `${lead}:${r.job.orgId}`;
    if (!jobs.has(id)) jobs.set(id, { id, lead, orgId: r.job.orgId, state: r.job.state, keys: [] });
    jobs.get(id).keys.push(r.key);
  }
  return [...jobs.values()].map((j) => {
    const name = (orgNames && orgNames[j.orgId]) || `organization ${j.orgId}`;
    const keys = sortKeys(j.keys);
    return { ...j, keys, page: jobPage(j.lead, keys), firm: name, text: `Job sent to ${name} · ${keys.length} ${requestsWord(keys.length)}` };
  }).sort((a, b) => keyNumber(a.lead) - keyNumber(b.lead));
}

// ——— Warranty ———
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function addMonths(date, months) {
  const m = DATE_RE.exec(date || '');
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1 + months;
  const first = new Date(Date.UTC(y, mo, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(Number(m[3]), last))).toISOString().slice(0, 10);
}

export const formatDate = (date) => {
  const m = DATE_RE.exec(date || '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
};

// End of the fit-out warranty: handover + warrantyMonths of the building; no dates — null.
export function warrantyUntil(building) {
  const b = building || {};
  if (!DATE_RE.test(b.handover || '') || !Number.isInteger(b.warrantyMonths) || b.warrantyMonths <= 0) return null;
  return addMonths(b.handover, b.warrantyMonths);
}

// The warranty note of an open request of a fit-out kind while the warranty runs (today: 'YYYY-MM-DD').
export function warrantyNote(kind, building, today) {
  if (!WARRANTY_KINDS.includes(kind)) return null;
  const until = warrantyUntil(building);
  if (!until || !DATE_RE.test(today || '') || today > until) return null;
  return `Fit-out warranty runs until ${formatDate(until)}. This may be covered: check before ordering paid work.`;
}

// ——— Repeats ———
// An open request is a possible repeat when a finished request of the same kind lies on the same floor within
// 0.03 of the plan width. closedRows are newest first; the nearest wins. Result: {key: {of, orgId}}.
export function repeatsOf(openRows, closedRows, building) {
  const geo = floorGeometry(building && building.floors);
  const done = (closedRows || []).filter((c) => c && c.pin && geo.index.has(c.pin.floor))
    .map((c) => ({ c, kind: effectiveKind(c).kind }))
    .filter((x) => x.kind);
  const out = {};
  for (const r of openRows || []) {
    if (!r || !r.pin || r.job || (r.status && r.status.group === 'done') || !geo.index.has(r.pin.floor)) continue;
    const kind = effectiveKind(r).kind;
    if (!kind) continue;
    let best = null;
    let bestD = Infinity;
    for (const { c, kind: ck } of done) {
      if (ck !== kind || c.pin.floor !== r.pin.floor || c.key === r.key) continue;
      const d = pinDistance(r.pin, c.pin, geo);
      if (d <= REPEAT_RADIUS + EPS && d < bestD) { best = c; bestD = d; }
    }
    if (best) out[r.key] = { of: best.key, orgId: best.job ? best.job.orgId : null };
  }
  return out;
}

export const repeatText = (of, firm) => (firm
  ? `Possible repeat of ${of} (done) at the same spot. Consider returning it to ${firm.name}.`
  : `Possible repeat of ${of} (done) at the same spot.`);

// The firm to return a repeat to: the firm of the finished request if it was sent through Floorpin, else by the table.
export function repeatFirm(repeat, kind, building, orgNames) {
  if (repeat && repeat.orgId && orgNames && orgNames[repeat.orgId] && isTradeOrg(repeat.orgId, building)) {
    return { orgId: repeat.orgId, name: orgNames[repeat.orgId] };
  }
  return firmFor(kind, building, orgNames);
}

// ——— Sending a job ———
// The internal comment each request gets when it is sent to a firm.
export function jobComment(key, keys, firmName, lead, repeatOf) {
  if (keys.length > 1) {
    return `Floorpin: one job for ${firmName} together with ${keys.filter((k) => k !== key).join(', ')}. Lead request: ${lead}.`;
  }
  return repeatOf ? `Floorpin: sent to ${firmName}. Possible repeat of ${repeatOf} (done).` : `Floorpin: sent to ${firmName}.`;
}

// Organizations of a request after sending it to a firm: the ones already there stay (the tenant's too).
export function withOrg(current, orgId) {
  const ids = (current || []).map((o) => (isObj(o) ? o.id : o)).filter((id) => id != null).map((id) => String(id));
  const unique = [...new Set(ids)];
  const changed = !unique.includes(String(orgId));
  return { changed, ids: (changed ? [...unique, String(orgId)] : unique).map(Number) };
}

const KEY_RE = /^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/;

// What the page asks for: 1–10 distinct request keys, a firm of the trade table, a repeat only for one request.
// null — fine, otherwise the text for the person.
export function jobRequestError({ issueKeys, orgId, repeatOf }, building) {
  if (!Array.isArray(issueKeys) || !issueKeys.length) return 'Choose the requests to send.';
  if (issueKeys.length > JOB_MAX) return `Send at most ${JOB_MAX} requests at a time.`;
  if (!issueKeys.every((k) => typeof k === 'string' && KEY_RE.test(k))) return 'Unknown request.';
  if (new Set(issueKeys).size !== issueKeys.length) return 'A request is listed twice.';
  if (typeof orgId !== 'string' || !isTradeOrg(orgId, building)) return 'This firm is not in the trade table of the building.';
  if (repeatOf !== undefined && repeatOf !== null) {
    if (issueKeys.length !== 1 || typeof repeatOf !== 'string' || !KEY_RE.test(repeatOf)) return 'A repeat is sent one request at a time.';
  }
  return null;
}

// Why one fetched request (as the person sees it) cannot be sent; null — it can.
export function jobIssueProblem(issue, projectId, plansIssue) {
  const f = (issue && issue.fields) || {};
  if (!issue || issue.key === plansIssue || !f.project || String(f.project.id) !== String(projectId)) return 'is not a request of this project you can see';
  if (f.status && f.status.statusCategory && f.status.statusCategory.key === 'done') return 'is already done';
  if (!pinOf(issue.properties)) return 'has no pin on the plan';
  return null;
}
