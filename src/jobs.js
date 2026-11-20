// "One job per cause": send one or more requests to a firm of the building's trade table. The person who presses
// must be able to edit requests and see every request; the changes themselves are made as the app: the firm's
// organization is added to the request's Organizations (the ones there stay), an internal comment is left
// (customers get no message) and floorpin.job is written. The status of the request is not changed.
// Each step first checks what is already done, so a repeated call adds nothing twice.
import api, { route } from '@forge/api';
import { AppError, call } from './jira.js';
import { PIN_KEY, FORM_PIN_KEY } from './logic.js';
import {
  JOB_KEY, readJob, makeJob, jobComment, withOrg, jobRequestError, jobIssueProblem, sortKeys, adfText, isTradeOrg,
} from './hints.js';
import { serviceFieldIds } from './sample.js';

// The platform through env: the test swaps in Jira in memory (test/jobs.test.mjs).
export const env = { app: () => api.asApp(), user: () => api.asUser(), now: () => new Date().toISOString() };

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
    // 1. internal comment, once
    const text = jobComment(key, ctx.keys, ctx.firm.name, ctx.lead, ctx.repeatOf);
    if (!(await hasComment(key, text))) {
      await call(env.app(), route`/rest/servicedeskapi/request/${key}/comment`, { method: 'POST', json: { body: text, public: false } });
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
