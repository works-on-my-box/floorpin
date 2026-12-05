// "One job per cause": send one or more requests to a firm of the building's trade table. The person who presses
// must be able to edit requests and see every request; the changes themselves are made as the app: the firm's
// organization is added to the request's Organizations (the ones there stay), an internal comment is left
// (customers get no message) and floorpin.job is written. The status of the request is not changed.
// Each step first checks what is already done, so a repeated call adds nothing twice.
import api, { route } from '@forge/api';
import { AppError, call, issuesByKeys, firmRequestIds, deskOrgNames } from './jira.js';
import { PIN_KEY, FORM_PIN_KEY, portalFloors } from './logic.js';
import {
  JOB_KEY, JOB_MAX, readJob, makeJob, jobComment, withOrg, jobRequestError, jobIssueProblem, sortKeys, adfText, isTradeOrg,
  toPlanRow,
} from './hints.js';
import { serviceFieldIds } from './sample.js';
import {
  jobStep, stateSince, cleanNote, doneComment, CONFIRM_COMMENT, returnComment, notMemberText, isMember, wikiDone, wikiReturn,
  wikiJob,
} from './firm.js';

const KEY_RE = /^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/;

// The platform through env: the test swaps in Jira in memory (test/jobs.test.mjs).
export const env = {
  app: () => api.asApp(), user: () => api.asUser(), now: () => new Date().toISOString(),
  sleep: (ms) => new Promise((r) => { setTimeout(r, ms); }),
};

let orgFieldCache = null;

// The id of the Organizations field on this site (customfield_… differs between sites).
export async function organizationsField() {
  if (!orgFieldCache) {
    const id = serviceFieldIds(await call(env.app(), route`/rest/api/3/field`)).organizations;
    if (!id) throw new AppError('no-org-field', 'This site has no Organizations field of Jira Service Management.');
    orgFieldCache = id;
  }
  return orgFieldCache;
}
export const resetFieldCache = () => { orgFieldCache = null; };

// The requests as the person sees them (bulk fetch shows only what they may browse).
async function requestsForUser(keys) {
  const j = await call(env.user(), route`/rest/api/3/issue/bulkfetch`, {
    method: 'POST',
    json: { issueIdsOrKeys: keys, fields: ['project', 'status'], properties: [PIN_KEY, FORM_PIN_KEY, JOB_KEY] },
  });
  return new Map(((j && j.issues) || []).map((i) => [i.key, i]));
}

async function hasComment(key, text) {
  const j = await call(env.app(), route`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=100`);
  return ((j && j.comments) || []).some((c) => adfText(c.body, 1000) === text);
}

async function sendOne(key, issue, ctx) {
  const problem = issue ? jobIssueProblem(issue, ctx.projectId, ctx.plansIssue) : 'is not a request of this project you can see';
  if (problem) return { key, ok: false, error: `${key} ${problem}.` };
  const existing = readJob((issue.properties || {})[JOB_KEY]);
  if (existing) return { key, ok: true, already: true, job: existing };
  try {
    // 1. internal comment, once: looked for as it reads in the request, posted with the firm's name escaped (wikiJob)
    const text = jobComment(key, ctx.keys, ctx.firm.name, ctx.lead, ctx.repeatOf);
    if (!(await hasComment(key, text))) {
      const body = wikiJob(key, ctx.keys, ctx.firm.name, ctx.lead, ctx.repeatOf);
      await call(env.app(), route`/rest/servicedeskapi/request/${key}/comment`, { method: 'POST', json: { body, public: false } });
    }
    // 2. the firm's organization next to the ones already there
    const cur = await call(env.app(), route`/rest/api/3/issue/${key}?fields=${ctx.field}`);
    const next = withOrg(cur && cur.fields && cur.fields[ctx.field], ctx.firm.orgId);
    if (next.changed) {
      await call(env.app(), route`/rest/api/3/issue/${key}`, { method: 'PUT', json: { fields: { [ctx.field]: next.ids } } });
    }
    // 3. the job
    const job = makeJob({ orgId: ctx.firm.orgId, lead: ctx.lead, repeatOf: ctx.repeatOf, at: env.now() });
    await call(env.app(), route`/rest/api/3/issue/${key}/properties/${JOB_KEY}`, { method: 'PUT', json: job });
    return { key, ok: true, job };
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    return { key, ok: false, error: `${key} was not sent. ${e.message}`, detail: e.detail };
  }
}

// payload: {issueKeys, orgId, repeatOf?}; building — from the app storage; orgNames — organizations of the
// service project. Answer: {firm, lead, results:[{key, ok, already?, job?, error?}]}.
export async function sendJob(projectId, payload, building, orgNames) {
  const { issueKeys, orgId, repeatOf } = payload || {};
  const problem = jobRequestError({ issueKeys, orgId, repeatOf }, building);
  if (problem) throw new AppError('bad-input', problem);
  const name = orgNames && orgNames[orgId];
  if (!name || !isTradeOrg(orgId, building)) throw new AppError('no-firm', 'This firm is not linked to the service project.');
  const keys = sortKeys(issueKeys);
  const [seen, field] = await Promise.all([requestsForUser(repeatOf ? [...keys, repeatOf] : keys), organizationsField()]);
  const earlier = repeatOf && seen.get(repeatOf);
  if (repeatOf && !(earlier && earlier.fields && earlier.fields.project && String(earlier.fields.project.id) === String(projectId))) {
    throw new AppError('not-found', `${repeatOf} is not a request of this project you can see.`);
  }
  const ctx = { projectId, plansIssue: building.plansIssue, keys, lead: keys[0], repeatOf: repeatOf || undefined, firm: { orgId, name }, field };
  const results = await Promise.all(keys.map((k) => sendOne(k, seen.get(k), ctx)));
  return { firm: ctx.firm, lead: ctx.lead, results };
}

// ——— The firm's side: marked done by the firm, confirmed or returned by the building team ———
// Who pressed comes from the call (accountId) and is never written. A member of the firm's organization marks its
// requests done from the portal; the building team (EDIT_ISSUES, checked by the caller) confirms or returns them on
// the plan page. Each request: a comment once for this round (internal for a confirmation, public otherwise — the
// tenant and the firm see it), then floorpin.job. The status of the request is not changed.

// The users of an organization, as the app (pages of 50).
export async function orgMembers(orgId) {
  const users = [];
  for (let start = 0; start < 2000;) {
    const page = await call(env.app(), route`/rest/servicedeskapi/organization/${String(orgId)}/user?start=${start}&limit=50`);
    const vals = (page && page.values) || [];
    users.push(...vals);
    if (!page || page.isLastPage !== false || !vals.length) break;
    start += vals.length;
  }
  return users;
}

export async function isMemberOf(orgId, accountId) {
  return isMember(await orgMembers(orgId), accountId);
}

// Is there a comment with this text made after the moment (the request's present state began)?
async function hasCommentSince(key, text, since) {
  const from = Date.parse(since || '') || 0;
  const j = await call(env.app(), route`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=100`);
  return ((j && j.comments) || []).some((c) => (Date.parse(c.created || '') || 0) >= from && adfText(c.body, 1000) === text);
}

// One request: the step from src/firm.js, the comment of this round, the job.
async function stepOne(key, job, action, opts, comment) {
  const step = jobStep(job, action, { ...opts, now: env.now() });
  if (step.already) return { key, ok: true, already: true, job };
  if (step.refused) return { key, ok: false, refused: step.refused, error: `${key} ${step.refused}.` };
  try {
    // comment.text — as it reads in the request (to find it again); comment.wiki — as posted (markup escaped)
    if (!(await hasCommentSince(key, comment.text, stateSince(job)))) {
      await call(env.app(), route`/rest/servicedeskapi/request/${key}/comment`, { method: 'POST', json: { body: comment.wiki || comment.text, public: comment.public } });
    }
    await call(env.app(), route`/rest/api/3/issue/${key}/properties/${JOB_KEY}`, { method: 'PUT', json: step.job });
    return { key, ok: true, job: step.job };
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    return { key, ok: false, error: `${key} was not changed. ${e.message}`, detail: e.detail };
  }
}

function keysError(issueKeys) {
  if (!Array.isArray(issueKeys) || !issueKeys.length) return 'Choose the requests.';
  if (issueKeys.length > JOB_MAX) return `At most ${JOB_MAX} requests at a time.`;
  if (!issueKeys.every((k) => typeof k === 'string' && KEY_RE.test(k))) return 'Unknown request.';
  if (new Set(issueKeys).size !== issueKeys.length) return 'A request is listed twice.';
  return null;
}

// The requests as the app, with their project and job: the portal user has no Jira permissions to read them.
async function requestsAsApp(keys) {
  const j = await call(env.app(), route`/rest/api/3/issue/bulkfetch`, {
    method: 'POST',
    json: { issueIdsOrKeys: keys, fields: ['project', 'status'], properties: [JOB_KEY] },
  });
  return new Map(((j && j.issues) || []).map((i) => [i.key, i]));
}

// The portal request as the person sees it (a portal customer or a service desk agent): its service desk, or null when it is not theirs.
async function visibleDesk(key) {
  try {
    const r = await call(env.user(), route`/rest/servicedeskapi/request/${key}`);
    return r && r.serviceDeskId != null ? String(r.serviceDeskId) : null;
  } catch (e) {
    if (e.code === 'not-found' || e.code === 'forbidden') return null;
    throw e;
  }
}

// "Mark done" and "Mark job done" from the portal. desk: {serviceDeskId, names} of the project of the portal.
// Every request must be one the person sees in this portal, of this project, at a firm; the person must be a member
// of that firm's organization — checked on every call. The requests are first read as the person; only those they
// see in this portal are then read as the app.
export async function markDone(projectId, payload, accountId, desk) {
  const keys = sortKeys((payload && payload.issueKeys) || []);
  const problem = keysError(payload && payload.issueKeys);
  if (problem) throw new AppError('bad-input', problem);
  const seen = await Promise.all(keys.map(visibleDesk));
  const visible = keys.filter((_, i) => seen[i] === String(desk.serviceDeskId));
  const issues = visible.length ? await requestsAsApp(visible) : new Map();
  const member = new Map();
  const memberOf = (orgId) => {
    if (!member.has(orgId)) member.set(orgId, isMemberOf(orgId, accountId));
    return member.get(orgId);
  };
  const results = await Promise.all(keys.map(async (key, i) => {
    const issue = issues.get(key);
    const job = issue && readJob((issue.properties || {})[JOB_KEY]);
    const f = (issue && issue.fields) || {};
    if (!issue || !seen[i] || seen[i] !== String(desk.serviceDeskId) || !f.project || String(f.project.id) !== String(projectId)) {
      return { key, ok: false, error: `${key} is not a request of this portal you can see.` };
    }
    if (!job) return { key, ok: false, error: `${key} is not at a firm.` };
    const firm = (desk.names && desk.names[job.orgId]) || 'the firm';
    const r = await stepOne(key, job, 'done', { member: await memberOf(job.orgId) }, { text: doneComment(firm), wiki: wikiDone(firm), public: true });
    return r.refused === 'not-member' ? { key, ok: false, refused: r.refused, error: notMemberText(firm) } : r;
  }));
  return { results };
}

// "Confirm" and "Return" on the plan page; the requests are read as the person (they see them in Jira).
export async function teamStep(projectId, action, payload, orgNames) {
  const keys = sortKeys((payload && payload.issueKeys) || []);
  const problem = keysError(payload && payload.issueKeys);
  if (problem) throw new AppError('bad-input', problem);
  const note = action === 'return' ? cleanNote(payload.note) : null;
  const seen = await requestsForUser(keys);
  const results = await Promise.all(keys.map((key) => {
    const issue = seen.get(key);
    const f = (issue && issue.fields) || {};
    if (!issue || !f.project || String(f.project.id) !== String(projectId)) {
      return { key, ok: false, error: `${key} is not a request of this project you can see.` };
    }
    const job = readJob((issue.properties || {})[JOB_KEY]);
    if (!job) return { key, ok: false, error: `${key} is not at a firm.` };
    const firm = (orgNames && orgNames[job.orgId]) || `organization ${job.orgId}`;
    const comment = action === 'confirm' ? { text: CONFIRM_COMMENT, public: false } : { text: returnComment(firm, note), wiki: wikiReturn(firm, note), public: true };
    return stepOne(key, job, action, { note }, comment);
  }));
  return { results };
}

// ——— "View as <firm>" for a sample firm ———
// The app adds the person who pressed to a contractor organization the sample created (and only those), or takes
// them out again. The account comes from the call and is not kept.
export function sampleFirm(record, orgId) {
  const o = ((record && record.orgs) || []).find((x) => String(x.id) === String(orgId));
  return o && o.role === 'contractor' ? { orgId: String(o.id), name: o.name } : null;
}

// The list of an organization's users shows a change some seconds late (22 Nov: still the old list right after the
// call, the new one 20 s later): the answer waits until the list agrees, at most VIEW_WAIT_MS, so that the portal
// opened next already shows the firm's block. settled: false — the list had not caught up yet.
export const VIEW_WAIT_MS = 15000;
export async function setViewing(record, orgId, accountId, on) {
  const firm = sampleFirm(record, orgId);
  if (!firm) throw new AppError('not-sample', 'Only a firm of the sample building can be viewed this way.');
  if (!accountId) throw new AppError('no-user', 'Open this page as a signed-in user.');
  await call(env.app(), route`/rest/servicedeskapi/organization/${firm.orgId}/user`, { method: on ? 'POST' : 'DELETE', json: { accountIds: [accountId] } });
  const t0 = Date.now();
  let settled = (await isMemberOf(firm.orgId, accountId)) === on;
  for (let waited = 0; !settled && waited < VIEW_WAIT_MS; waited += 1000) {
    await env.sleep(1000);
    settled = (await isMemberOf(firm.orgId, accountId)) === on;
  }
  return { firm, viewing: on, settled, waitedMs: Date.now() - t0 };
}

// The sample firms and which of them the person is in now.
export async function viewingState(record, accountId) {
  const firms = ((record && record.orgs) || []).filter((o) => o.role === 'contractor').map((o) => ({ orgId: String(o.id), name: o.name }));
  const viewing = accountId ? await Promise.all(firms.map((f) => isMemberOf(f.orgId, accountId))) : firms.map(() => false);
  return { firms: firms.map((f, i) => ({ ...f, viewing: viewing[i] })) };
}

// ——— The firm in the portal ———
// The block "Jobs for <firm>" on the portal page: only for a member of a firm of the building's trade table (checked
// by the organization's list of users) that has requests sent to it; anyone else gets {firms: []} before a request is
// read. The requests are read as the app, their keys from three places: a search by the Organizations field, the
// keys of the sample record and the keys of the requests of the last half hour, as on the plan page (the search
// misses requests of JSM on a fresh site for some minutes; the person's own list of their organizations' requests
// missed a new organization for over ten minutes on 22 Nov). A request is shown only while the project shares it
// with the firm: its job is at one of the person's firms, that same organization is in its Organizations field, it
// is open, of this project and not the plans' request; a restricted request (isRestricted in src/hints.js) is not
// shown.
// loadRecord — the sample record sample:<projectId> (or null), loadRecent — the keys of the record
// recent:<projectId> younger than half an hour; both read only for a member.
const fieldOrgs = (value) => (Array.isArray(value) ? value : [])
  .map((o) => (o && typeof o === 'object' ? o.id : o)).filter((id) => id != null).map(String);

export async function firmPortal(projectId, portalId, accountId, building, loadRecord, loadRecent = async () => []) {
  const trades = [...new Set(((building && building.trades) || []).filter((t) => t && t.orgId != null).map((t) => String(t.orgId)))];
  if (!trades.length || !accountId) return { firms: [] };
  const member = await Promise.all(trades.map((id) => isMemberOf(id, accountId)));
  const mine = trades.filter((_, i) => member[i]);
  if (!mine.length) return { firms: [] };
  const field = await organizationsField();
  const [found, record, recent, desk] = await Promise.all([
    firmRequestIds(projectId, mine, field, env.app()), loadRecord(), loadRecent(), deskOrgNames(projectId, env.app()),
  ]);
  const sampleKeys = ((record && record.issues) || []).filter((k) => typeof k === 'string' && KEY_RE.test(k));
  const freshKeys = (recent || []).filter((k) => typeof k === 'string' && KEY_RE.test(k));
  const ids = [...new Set([...found, ...sampleKeys, ...freshKeys])];
  const chunks = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  const seen = new Set(); // a request can come both by id from the search and by key from the records
  const issues = (await Promise.all(chunks.map((c) => issuesByKeys(c, env.app(), ['project', field])))).flat()
    .filter((i) => i && !seen.has(i.key) && seen.add(i.key));
  const searched = new Set(found.map(String));
  const unsearched = new Set(issues.filter((i) => !searched.has(String(i.id))).map((i) => i.key));
  const rows = issues
    .filter((i) => {
      const f = i.fields || {};
      const job = readJob((i.properties || {})[JOB_KEY]);
      return job && mine.includes(job.orgId) && fieldOrgs(f[field]).includes(job.orgId)
        && f.project && String(f.project.id) === String(projectId) && i.key !== building.plansIssue;
    })
    .map(toPlanRow)
    .filter((r) => r.status.group !== 'done' && !r.restricted)
    .map(({ key, summary, status, pin, job }) => ({
      key, summary, status,
      pin: pin && building.floors.some((f) => f.id === pin.floor) ? { floor: pin.floor, x: pin.x, y: pin.y } : null,
      job: { orgId: job.orgId, state: job.state, lead: job.lead || key, at: job.at, returnedAt: job.returnedAt || null, returnNote: job.returnNote || null },
    }));
  const ahead = rows.filter((r) => freshKeys.includes(r.key) && unsearched.has(r.key)).length;
  if (ahead) console.log(`[floorpin] firm: ${ahead} new request(s) read by key ahead of the search`);
  const firms = mine.filter((id) => rows.some((r) => r.job.orgId === id)).map((id) => ({ orgId: id, name: desk.names[id] || '' }));
  return { firms, rows: firms.length ? rows : [], floors: firms.length ? portalFloors(building) : [], portalId };
}
