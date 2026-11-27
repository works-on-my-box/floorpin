// The check of the requests by the model: one server job in the queue of the sample building (src/sample-run.js),
// its progress in job:<id>. It starts as the last step of "Load sample building" and from "Check for shared causes"
// (or "Check again" under a suggestion whose place changed). Never when a request is created.
//   1. The open requests of the project, as the app; the places that need the model and the pinned requests with no
//      kind of work (checkPlan in src/suggest.js). Nothing to ask — no call.
//   2. The switches (src/guard-config.js, the feature flag), the model and its price, then the spend limit: the reserve
//      of every call is counted before the first call; a check that does not fit calls no model.
//   3. One call per place (side by side), then the kinds of work of the requests left, in batches of up to 20.
//   4. As the app: floorpin.hint on the anchor request of each group, floorpin.kind of the requests of a group and of
//      the batches ({by:'model'}, unsure: true when the model was not sure). A kind a person set is never written over.
//   5. The record suggest:<projectId> (which places were judged with which requests); the reserve is replaced by what
//      the calls cost.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { buildingKey, normalizeBuilding } from './logic.js';
import { call, searchOpenIssues, issuesByKeys } from './jira.js';
import { toPlanRow, KIND_KEY, HINT_KEY, readKind, adfText, TEXT_MAX } from './hints.js';
import { clusterPrompt, checkClusterReply, kindBatches, kindBatchPrompt, readKindReply, modelKind } from './model.js';
import { callReserve, configRefusal, flagRefusal, newInstallRefusal, siteOf, usd } from './limits.js';
import { makeSpend } from './spend.js';
import * as guardConfig from './guard-config.js';
import { suggestKey, checkPlan, nextRecord, readRecord } from './suggest.js';
import { sampleKey, mergeRows } from './sample.js';

const HOUR_MS = 60 * 60 * 1000;
const SEARCH_PAGES = 5; // up to 500 open requests
const WRITE_AT_ONCE = 5;
// A failed call is made once more only this soon after the check began.
const RETRY_WITHIN_MS = 60000;

export const NOTE = (i, n) => `Reading the requests: ${i} of ${n}`;

// The rows of the check from the requests read (found by the search, read by key): rows of the plan page with the
// plain text of their description, without the plans' request. A restricted request (isRestricted in src/hints.js)
// is left out as soon as it is read: the model does not read it, and no suggestion or kind of work is written on it.
export function checkRows(found, byKey, plansIssue) {
  const rows = (list) => list.map((i) => ({ ...toPlanRow(i), description: adfText(i.fields && i.fields.description, TEXT_MAX) }))
    .filter((r) => !r.restricted);
  return mergeRows(rows(found), rows(byKey).filter((r) => r.status.group !== 'done')).filter((r) => r.key !== plansIssue);
}

// The open requests of the project as rows of the plan page (checkRows); the sample's requests are read by key too
// (the search of a fresh site does not see them for the first minutes).
async function readRows(projectId, building) {
  const app = api.asApp();
  const found = [];
  let token;
  for (let i = 0; i < SEARCH_PAGES; i += 1) {
    const page = await searchOpenIssues(projectId, token, app);
    found.push(...((page && page.issues) || []));
    if (!page || page.isLast !== false || !page.nextPageToken) break;
    token = page.nextPageToken;
  }
  const record = await kvs.get(sampleKey(projectId));
  const keys = ((record && record.issues) || []).filter(Boolean);
  const byKey = keys.length ? await issuesByKeys(keys, app) : [];
  return checkRows(found, byKey, building.plansIssue);
}

// The kinds of work in floorpin.kind of some requests, read again just before they are written.
async function readKinds(keys) {
  const out = new Map();
  for (let i = 0; i < keys.length; i += 100) {
    const j = await call(api.asApp(), route`/rest/api/3/issue/bulkfetch`, {
      method: 'POST',
      json: { issueIdsOrKeys: keys.slice(i, i + 100), fields: ['status'], properties: [KIND_KEY] },
    });
    for (const issue of (j && j.issues) || []) out.set(issue.key, readKind((issue.properties || {})[KIND_KEY]));
  }
  return out;
}

const putProp = (key, prop, value) => call(api.asApp(), route`/rest/api/3/issue/${key}/properties/${prop}`, { method: 'PUT', json: value });
const deleteProp = (key, prop) => call(api.asApp(), route`/rest/api/3/issue/${key}/properties/${prop}`, { method: 'DELETE' })
  .catch((e) => { if (e.code !== 'not-found') throw e; });

// The platform through env: the tests swap in requests, a model, a flag and a store in memory (test/analysis.test.mjs).
// The model and the flag (src/llm.js, src/flags.js) are set by src/index.js: the model SDK needs the Forge runtime as
// soon as it is loaded. Without them no model is called.
export const env = {
  kvs, readRows, readKinds, putProp, deleteProp, spend: makeSpend(kvs), pickModel: async () => null, callModel: null,
  checkFlag: async () => null, guardConfig, now: () => Date.now(), log: (line) => console.log(line),
};

async function inTurns(list, size, fn) {
  for (let i = 0; i < list.length; i += size) await Promise.all(list.slice(i, i + size).map(fn));
}

// Promise.all that waits for every call before it fails: the spend is settled only after the last call.
async function allDone(list) {
  const done = await Promise.allSettled(list);
  const failed = done.find((d) => d.status === 'rejected');
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

// site: {cloudId, installContext, environmentId, environmentType} of the person who started it; again: a request key
// of a suggestion whose place changed ("Check again"); progress(done, total) — the job record.
// Returns {calls, cost, places, requests, hints, kinds, errors, writeErrors, refused?, nothing?}; refused: {reason:
// 'off' | 'unavailable' | 'busy' | 'budget', until?}.
export async function runCheck(projectId, { site = {}, again = null, progress = async () => {} } = {}) {
  const t0 = env.now();
  const at = new Date(t0).toISOString();
  const [building, record] = await Promise.all([
    env.kvs.get(buildingKey(projectId)).then(normalizeBuilding), env.kvs.get(suggestKey(projectId)),
  ]);
  const rows = await env.readRows(projectId, building);
  const plan = checkPlan(rows, building, record, { again });
  const result = { calls: 0, cost: 0, places: plan.judge.length, requests: plan.kinds.length, hints: 0, kinds: 0, errors: 0, writeErrors: [] };
  if (!plan.judge.length && !plan.kinds.length) return { ...result, nothing: true };

  const cloudId = site.cloudId || siteOf(site.installContext);
  let off = configRefusal(env.guardConfig, cloudId, t0) ?? flagRefusal(await env.checkFlag(site));
  // New installations paused (src/guard-config.js): the moment of this installation, before any reserve or call.
  if (!off && env.guardConfig.NEW_INSTALLS_PAUSED_FROM != null) {
    const b = await env.spend.base();
    if (b.busy) return { ...result, refused: { reason: 'busy' } };
    off = newInstallRefusal(env.guardConfig, b.installedAt);
  }
  if (off) {
    env.log(`guard deny reason=${off} site=${cloudId}`);
    return { ...result, refused: { reason: 'off' } };
  }
  const picked = await env.pickModel(t0);
  if (!picked) return { ...result, refused: { reason: 'unavailable' } };
  const { model, price } = picked;

  // The reserve: every place call, and the kinds of every request without one (more than will be asked: the requests
  // of a group get their kind from the group).
  const placeCalls = plan.judge.map((place) => ({ place, prompt: clusterPrompt(place.rows, building) }));
  const need = placeCalls.reduce((s, c) => s + callReserve(c.prompt, price), 0)
    + kindBatches(plan.kinds).reduce((s, b) => s + callReserve(kindBatchPrompt(b), price), 0);
  const held = await env.spend.reserve(need);
  if (held.busy) return { ...result, refused: { reason: 'busy' } };
  if (held.refusal) {
    // A check no day of the limit has room for is paused with no end ("for now" on the page).
    const { refill } = held.refusal;
    const paused = refill ? { reason: 'budget', until: new Date(env.now() + refill.hours * HOUR_MS).toISOString() } : { reason: 'budget' };
    env.log(`guard deny reason=budget site=${cloudId} need=${usd(need)}`);
    await env.kvs.set(suggestKey(projectId), { ...readRecord(record), paused });
    return { ...result, refused: paused };
  }

  // The batches of kinds, as far as can be told before the places: the requests outside them.
  const inPlaces = new Set(plan.judge.flatMap((p) => p.keys));
  let total = placeCalls.length + kindBatches(plan.kinds.filter((r) => !inPlaces.has(r.key))).length;
  let done = 0;
  // A record of the progress that could not be written does not stop the calls under way.
  const step = () => { done += 1; return progress(done, total).catch((e) => env.log(`suggest progress not saved: ${(e && (e.code || e.name)) || 'error'}`)); };
  // One call, and once more if it failed and cost nothing: a reply that was paid for (cut off at the output limit, or
  // unreadable) is not asked again, as the reserve holds one call.
  const ask = async (prompt) => {
    let reply;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (attempt === 2 && env.now() - t0 > RETRY_WITHIN_MS) break;
      reply = await env.callModel(prompt, model, { price, site: cloudId });
      result.calls += 1;
      result.cost += Number(reply.cost) || 0;
      if (!reply.error) break;
      env.log(`suggest step=${prompt.step} attempt=${attempt} failed: ${reply.error}`);
      if (Number(reply.cost) > 0) break;
    }
    return reply;
  };

  try {
    await progress(0, total);
    const judged = await allDone(placeCalls.map(async ({ place, prompt }) => {
      const reply = await ask(prompt);
      await step();
      return reply.error ? { place, error: reply.error } : { place, checked: checkClusterReply(reply.data, place.rows, { at, model }) };
    }));
    const hints = [];
    const judgedKeys = [];
    for (const j of judged) {
      if (j.error) { result.errors += 1; continue; }
      judgedKeys.push(j.place.keys);
      hints.push(...j.checked.hints);
      if (j.checked.log.length) env.log(`suggest place ${j.place.keys[0]}: ${j.checked.log.join('; ')}`);
    }

    const kinds = new Map(); // key -> floorpin.kind to write
    for (const h of hints) for (const k of h.value.group) kinds.set(k, modelKind(h.value.kind, at));
    const left = plan.kinds.filter((r) => !kinds.has(r.key));
    const batches = left.length ? kindBatches(left) : [];
    total = placeCalls.length + batches.length;
    const read = await allDone(batches.map(async (b) => {
      const reply = await ask(kindBatchPrompt(b));
      await step();
      return reply.error ? { error: reply.error } : readKindReply(reply.data, b, { at });
    }));
    for (const r of read) {
      if (r.error) { result.errors += 1; continue; }
      for (const k of r.kinds) kinds.set(k.key, k.unsure ? { ...modelKind(k.kind, at), unsure: true } : modelKind(k.kind, at));
      if (r.log.length) env.log(`suggest kinds: ${r.log.join('; ')}`);
    }

    // A kind a person set is never written over, also one set while the model was reading.
    if (kinds.size) for (const [k, v] of await env.readKinds([...kinds.keys()])) if (v && v.by === 'user') kinds.delete(k);
    // Earlier suggestions of the places judged now that no new suggestion takes the place of.
    const anchors = new Set(hints.map((h) => h.anchor));
    const places = judged.filter((j) => !j.error).map((j) => j.place);
    const old = rows.filter((r) => r.hint && !anchors.has(r.key)
      && places.some((p) => p.keys.includes(r.key) || r.hint.group.some((k) => p.keys.includes(k))));
    const writes = [
      ...hints.map((h) => ({ key: h.anchor, prop: HINT_KEY, value: h.value })),
      ...old.map((r) => ({ key: r.key, prop: HINT_KEY, value: null })),
      ...[...kinds].map(([key, value]) => ({ key, prop: KIND_KEY, value })),
    ];
    await inTurns(writes, WRITE_AT_ONCE, async (w) => {
      try {
        if (w.value === null) await env.deleteProp(w.key, w.prop);
        else await env.putProp(w.key, w.prop, w.value);
        if (w.value && w.prop === HINT_KEY) result.hints += 1;
        if (w.prop === KIND_KEY) result.kinds += 1;
      } catch (e) {
        const detail = (e && e.detail) || { message: String((e && e.message) || e) };
        result.writeErrors.push({ key: w.key, prop: w.prop, ...detail });
        env.log(`suggest write ${w.prop} ${w.key} refused: ${JSON.stringify(detail).slice(0, 300)}`);
      }
    });
    await env.kvs.set(suggestKey(projectId), nextRecord(plan.places, judgedKeys, at));
  } finally {
    await env.spend.settle(held.day, held.reserved, result.cost);
  }
  env.log(`suggest check project=${projectId} model=${model} places=${placeCalls.length} calls=${result.calls} cost_usd=${usd(result.cost)} reserved_usd=${usd(need)} hints=${result.hints} kinds=${result.kinds} errors=${result.errors} write_errors=${result.writeErrors.length} ms=${env.now() - t0}`);
  return result;
}

// The line a person reads when a check could not ask the model (null — it could, or there was nothing to ask).
export function checkLines(result) {
  if (!result) return [];
  const lines = [];
  if (result.refused && result.refused.reason === 'busy') lines.push('Suggestions are being checked on this site right now. Try again in a minute.');
  if (result.errors) lines.push(`The model did not answer for ${result.errors} of the checks. Try again later.`);
  if (result.writeErrors && result.writeErrors.length) lines.push(`${result.writeErrors.length} suggestions could not be saved.`);
  return lines;
}
