// The check of the requests by the model (src/analysis.js) on the sample building, with the store, the requests and the
// model in memory, and what the page shows of it (src/suggest.js). The replies of the model are those of
// claude-sonnet-4-6 to the same requests (test/fixtures/model-replies.json).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { env, runCheck, checkLines, checkRows } from '../src/analysis.js';
import { makeSpend } from '../src/spend.js';
import { PRICES, callCost } from '../src/limits.js';
import { readReply } from '../src/model.js';
import { readKind, readHint, effectiveKind, kindByWords, KIND_KEY, HINT_KEY, groupHints } from '../src/hints.js';
import { buildingKey } from '../src/logic.js';
import {
  suggestKey, placeStates, checkPlan, needsCheck, pageSuggestions, pausedLine, modelState, readRecord, NEUTRAL_LINE,
} from '../src/suggest.js';

const P = '10006';
const data = JSON.parse(readFileSync(new URL('../sample/marrowby-house.json', import.meta.url), 'utf8'));
const replies = JSON.parse(readFileSync(new URL('./fixtures/model-replies.json', import.meta.url), 'utf8'));
const ORG = Object.fromEntries(data.organizations.map((o, i) => [o.id, String(42 + i)]));
const building = {
  v: 1,
  plansIssue: null,
  floors: data.floors.map((f) => ({ id: f.id, name: f.name, order: f.order, plan: { attachmentId: '1', w: f.plan.w, h: f.plan.h }, labels: f.labels })),
  handover: '2026-01-21',
  warrantyMonths: 12,
  trades: data.organizations.filter((o) => o.trade).map((o) => ({ kind: o.trade, orgId: ORG[o.id] })),
};
const orgNames = Object.fromEntries(data.organizations.map((o) => [ORG[o.id], o.name]));
const G1 = ['MH-01', 'MH-11', 'MH-12', 'MH-20', 'MH-21'];
const G2 = ['MH-22', 'MH-23', 'MH-24'];
const UNSURE = ['MH-05', 'MH-14', 'MH-16', 'MH-17', 'MH-25'];
const T0 = Date.UTC(2026, 10, 21, 1, 30);

// The model: the place of MH-01 and of MH-22 get their recorded replies; a batch of kinds gets the recorded kinds of
// its requests (the two recorded batches held 22 requests, the open ones among them and the lamp MH-13); a request
// that is not in the sample gets plumbing.
const recordedKinds = ['kinds1', 'kinds2'].flatMap((k) => JSON.parse(replies[k].choices[0].message.tool_calls[0].function.arguments).kinds);
function modelReply(prompt) {
  if (prompt.step === 'cluster') return prompt.keys.includes('MH-01') ? replies.G1 : prompt.keys.includes('MH-22') ? replies.G2 : null;
  const kinds = prompt.keys.map((key) => recordedKinds.find((k) => k.key === key) || { key, kind: 'plumbing', unsure: false });
  const args = JSON.stringify({ kinds });
  return { choices: [{ finish_reason: 'tool_use', message: { tool_calls: [{ function: { name: 'submit_kinds', arguments: args } }] } }], usage: { input_tokens: 140 * prompt.keys.length, output_tokens: 27 * prompt.keys.length } };
}

function fakeKvs() {
  const m = new Map();
  const copy = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  return {
    m,
    async get(k) { return copy(m.get(k)); },
    async set(k, v, o) {
      if (o && o.keyPolicy === 'FAIL_IF_EXISTS' && m.has(k)) throw Object.assign(new Error('exists'), { code: 'KEY_CONFLICT' });
      m.set(k, copy(v));
    },
    async delete(k) { m.delete(k); },
    // a key that is not there comes in failedKeys as KEY_NOT_FOUND, as on the platform
    async batchGet(items) {
      return {
        successfulKeys: items.filter((i) => m.has(i.key)).map((i) => ({ key: i.key, value: copy(m.get(i.key)) })),
        failedKeys: items.filter((i) => !m.has(i.key)).map((i) => ({ key: i.key, error: { code: 'KEY_NOT_FOUND', message: 'Provided key does not exist' } })),
      };
    },
  };
}

// The requests of the sample as Jira holds them: fields and the properties floorpin.kind and floorpin.hint.
let issues;
let calls;
let writes;
let logs;
let clock;
const sampleRequest = (i) => {
  const room = data.floors.find((f) => f.id === i.floor).rooms.find((r) => r.id === i.room);
  return {
    key: i.id, summary: i.summary, description: i.description,
    status: { name: i.state, group: i.state === 'done' ? 'done' : i.state === 'in_progress' ? 'progress' : 'todo' },
    pin: { v: 1, floor: i.floor, x: i.x, y: i.y, near: room.label },
    job: null,
    props: {},
  };
};
const rowOf = (r) => ({ ...r, kind: readKind(r.props[KIND_KEY]), hint: readHint(r.props[HINT_KEY]), words: kindByWords(r.summary, r.description) });
const rows = () => [...issues.values()].filter((r) => r.status.group !== 'done').map(rowOf);

beforeEach(() => {
  issues = new Map(data.issues.map((i) => [i.id, sampleRequest(i)]));
  calls = [];
  writes = [];
  logs = [];
  clock = T0;
  env.kvs = fakeKvs();
  env.kvs.m.set(buildingKey(P), building);
  env.spend = makeSpend(env.kvs, { now: () => clock, sleep: () => Promise.resolve(), log: (l) => logs.push(l) });
  env.readRows = async () => rows();
  env.readKinds = async (keys) => new Map(keys.map((k) => [k, readKind(issues.get(k).props[KIND_KEY])]));
  env.putProp = async (key, prop, value) => { writes.push([key, prop]); issues.get(key).props[prop] = JSON.parse(JSON.stringify(value)); };
  env.deleteProp = async (key, prop) => { writes.push([key, prop, 'delete']); delete issues.get(key).props[prop]; };
  env.pickModel = async () => ({ model: 'claude-sonnet-4-6', price: PRICES['claude-sonnet-4-6'] });
  env.callModel = async (prompt, model, { price }) => {
    calls.push({ step: prompt.step, keys: prompt.keys, model });
    const res = modelReply(prompt);
    return { ...readReply(res), usage: res.usage, cost: callCost(res.usage, price) };
  };
  env.checkFlag = async () => ({ on: true, reason: 'absent' });
  env.guardConfig = { BLOCKED_CLOUD_IDS: [], BUTTON_ENABLED: true, BUTTON_EXPIRES: '2027-02-20T00:00:00Z' };
  env.now = () => clock;
  env.log = (l) => logs.push(l);
});

const SITE = { cloudId: 'site-1', installContext: 'ari:cloud:jira::site/site-1', environmentType: 'DEVELOPMENT' };
const kindOf = (key) => issues.get(key).props[KIND_KEY];
const hintOf = (key) => issues.get(key).props[HINT_KEY];
const dayKey = 'budget:2026-11-21';

test('before the model: two places of three or more, both unchecked; 26 open pinned requests without a kind; G1 is one neutral line, G2 a group by rules', () => {
  const places = placeStates(rows(), building, null);
  assert.deepEqual(places.map((p) => [p.keys, p.state]), [
    [['MH-01', 'MH-11', 'MH-12', 'MH-13', 'MH-20', 'MH-21'], 'unchecked'],
    [['MH-07', 'MH-16', 'MH-18', 'MH-22', 'MH-23', 'MH-24'], 'unchecked'],
  ]);
  assert.equal(checkPlan(rows(), building, null).kinds.length, 26);
  assert.equal(needsCheck(rows(), building, null), true);
  const shown = pageSuggestions(rows(), building, orgNames, null);
  assert.deepEqual(shown.map((s) => s.id), ['place:MH-01', 'group:MH-22']);
  assert.equal(shown[0].neutral, true);
  assert.equal(`${shown[0].title} ${shown[0].line}`, `6 open requests around one spot. ${NEUTRAL_LINE}`);
  assert.equal(shown[1].by, 'rules');
  assert.equal(shown[1].source, 'Suggested by rules: place and kind of work');
});

test('the check: one call per place and one batch of the 18 requests left; floorpin.hint on MH-01 and MH-22, kinds of all 26, the record', async () => {
  const progress = [];
  const r = await runCheck(P, { site: SITE, progress: async (i, n) => progress.push(`${i}/${n}`) });
  assert.equal(r.calls, 3);
  assert.deepEqual(calls.map((c) => c.step), ['cluster', 'cluster', 'kinds']);
  assert.equal(calls[2].keys.length, 18, 'the requests of the groups get their kind from the group');
  assert.ok(calls.every((c) => c.model === 'claude-sonnet-4-6'));
  assert.deepEqual(progress.slice(0, 1), ['0/3']);
  assert.equal(progress[progress.length - 1], '3/3');
  // the groups
  const h1 = hintOf('MH-01');
  assert.deepEqual(h1.group, G1);
  assert.equal(h1.kind, 'plumbing');
  assert.equal(h1.by, 'model');
  assert.equal(h1.model, 'claude-sonnet-4-6');
  assert.deepEqual(h1.notIncluded.map((n) => n.key), ['MH-13']);
  assert.deepEqual(h1.basis.map((b) => b.key), G1);
  assert.ok(h1.cause.length <= 160 && h1.cause.endsWith('…') && !/\s…$/.test(h1.cause), h1.cause);
  assert.ok(h1.cause.startsWith('A leak in the kitchen area on Level 3 or above likely causing water damage'));
  assert.deepEqual(hintOf('MH-22').group, G2);
  assert.equal(hintOf('MH-22').kind, 'hvac');
  assert.deepEqual([...issues.values()].filter((i) => i.props[HINT_KEY]).map((i) => i.key), ['MH-01', 'MH-22'], 'hints on the anchors only');
  // the kinds: the groups', then the batch; unsure ones are written with unsure
  for (const k of G1) assert.deepEqual(kindOf(k), { v: 1, kind: 'plumbing', by: 'model', at: new Date(T0).toISOString() });
  for (const k of G2) assert.equal(kindOf(k).kind, 'hvac');
  assert.deepEqual(kindOf('MH-13'), { v: 1, kind: 'electrical', by: 'model', at: new Date(T0).toISOString() });
  assert.deepEqual(kindOf('MH-16'), { v: 1, kind: 'glazing', by: 'model', unsure: true, at: new Date(T0).toISOString() });
  for (const k of UNSURE) assert.equal(kindOf(k).unsure, true, k);
  assert.equal(r.kinds, 26);
  assert.equal(r.hints, 2);
  for (const k of ['MH-02', 'MH-06', 'MH-19', 'MH-27']) assert.equal(kindOf(k), undefined, `${k} is done: not asked`);
  // the record and the money: what the three calls cost, after the reserve
  const rec = readRecord(env.kvs.m.get(suggestKey(P)));
  assert.deepEqual(rec.clusters.map((c) => c.keys), [['MH-01', 'MH-11', 'MH-12', 'MH-13', 'MH-20', 'MH-21'], ['MH-07', 'MH-16', 'MH-18', 'MH-22', 'MH-23', 'MH-24']]);
  const cost = callCost(replies.G1.usage, PRICES['claude-sonnet-4-6']) + callCost(replies.G2.usage, PRICES['claude-sonnet-4-6'])
    + callCost({ input_tokens: 140 * 18, output_tokens: 27 * 18 }, PRICES['claude-sonnet-4-6']);
  assert.equal(r.cost, cost);
  assert.equal(env.kvs.m.get(dayKey).spent, cost, 'the day total is what the calls cost');
  assert.ok(logs.some((l) => l.startsWith('suggest check project=10006 model=claude-sonnet-4-6 places=2 calls=3')));
});

test('what the page shows after the check: G1 and G2 with the cause, a quote of each request, the model\'s reasons, who and when', async () => {
  await runCheck(P, { site: SITE });
  const record = env.kvs.m.get(suggestKey(P));
  assert.equal(needsCheck(rows(), building, record), false, 'nothing left to ask: "Checked"');
  const [g1, g2] = pageSuggestions(rows(), building, orgNames, record);
  assert.equal(g1.title, '5 open plumbing requests around one spot on Levels 2, 3 and 4');
  assert.equal(g1.by, 'model');
  assert.equal(g1.causeLine, `Likely one cause: ${hintOf('MH-01').cause}`);
  assert.equal(g1.line, 'One job for Tarnfield Plumbing & Heating instead of 5 call-outs.');
  assert.deepEqual(g1.keys, G1);
  assert.deepEqual(g1.basis.map((b) => b.quote), [
    'ceiling tiles above the kitchen counter has a brown ring on it, and it looks bigger than it was',
    'wall behind the kitchen units has a dark damp patch near the floor. It feels cold and wet to the touch',
    'carpet tiles just outside the kitchen door are soaked',
    'boxes on the bottom shelf have gone soft',
    'paint low down on the kitchen wall has bubbled up and flakes off when you touch it',
  ]);
  assert.deepEqual(g1.notIncluded.map((x) => x.text), ['Not included: MH-13 Light out above the kitchen counter — Describes a failed light fitting only; no sign of water or damp in its own text.']);
  assert.equal(g1.source, 'Suggested by Claude Sonnet 4.6 from the request texts and where they are pinned · 21 Nov 2026. It does not see the plan image.');
  assert.equal(g1.stale, null);
  assert.deepEqual(g1.firm, { orgId: ORG.tarnfield, name: 'Tarnfield Plumbing & Heating' });
  assert.equal(g2.title, '3 open HVAC requests close together on Level 4');
  assert.equal(hintOf('MH-22').cause, 'Likely a shared cooling failure on Level 4, possibly a single HVAC zone or chiller serving the south-west area of the floor.');
  assert.equal(g2.causeLine, 'Likely one cause: A shared cooling failure on Level 4, possibly a single HVAC zone or chiller serving the south-west area of the floor.', 'one "likely" in the line');
  assert.deepEqual(g2.keys, G2);
  assert.deepEqual(g2.notIncluded.map((x) => x.key).sort(), ['MH-07', 'MH-16', 'MH-18']);
  // a kind the model was not sure of: no kind for groups and firms, the guess for the person
  assert.deepEqual(effectiveKind(rowOf(issues.get('MH-16'))), { kind: null, by: 'model', unsure: true, guess: 'glazing' });
  assert.deepEqual(effectiveKind(rowOf(issues.get('MH-13'))), { kind: 'electrical', by: 'model' });
});

test('a second check asks the model nothing: no call, no money', async () => {
  await runCheck(P, { site: SITE });
  const spent = env.kvs.m.get(dayKey).spent;
  calls = [];
  const r = await runCheck(P, { site: SITE });
  assert.equal(r.nothing, true);
  assert.equal(r.calls, 0);
  assert.equal(calls.length, 0);
  assert.equal(env.kvs.m.get(dayKey).spent, spent);
});

test('a kind a person set is never written over: in the group, in the batch, and one set while the model was reading', async () => {
  issues.get('MH-12').props[KIND_KEY] = { v: 1, kind: 'plumbing', by: 'user', at: 'x' };
  issues.get('MH-08').props[KIND_KEY] = { v: 1, kind: 'electrical', by: 'user', at: 'x' };
  const plainRead = env.readKinds;
  env.readKinds = async (keys) => {
    issues.get('MH-20').props[KIND_KEY] = { v: 1, kind: 'cleaning', by: 'user', at: 'y' }; // set while the model read
    return plainRead(keys);
  };
  await runCheck(P, { site: SITE });
  assert.deepEqual(kindOf('MH-12'), { v: 1, kind: 'plumbing', by: 'user', at: 'x' });
  assert.deepEqual(kindOf('MH-08'), { v: 1, kind: 'electrical', by: 'user', at: 'x' });
  assert.deepEqual(kindOf('MH-20'), { v: 1, kind: 'cleaning', by: 'user', at: 'y' });
  assert.ok(!calls.find((c) => c.step === 'kinds').keys.includes('MH-08'), 'a request with a kind is not asked');
  assert.ok(!writes.some(([k, p]) => p === KIND_KEY && ['MH-08', 'MH-12', 'MH-20'].includes(k)));
});

test('a new request near G1 after the check: the suggestion stays with a line and "Check again"; the plain check asks only its kind', async () => {
  await runCheck(P, { site: SITE });
  const near = sampleRequest(data.issues.find((i) => i.id === 'MH-11'));
  issues.set('MH-31', { ...near, key: 'MH-31', summary: 'Water under the sink', description: 'There is water under the kitchen sink again.', pin: { ...near.pin, x: near.pin.x + 0.01 } });
  let record = env.kvs.m.get(suggestKey(P));
  const g1place = placeStates(rows(), building, record)[0];
  assert.equal(g1place.state, 'stale');
  const [g1] = pageSuggestions(rows(), building, orgNames, record);
  assert.deepEqual(g1.stale, { lines: ['1 new request near this group since this suggestion'], again: 'MH-01' });
  assert.equal(g1.by, 'model', 'the suggestion stays');
  assert.equal(needsCheck(rows(), building, record), true, 'the new request has no kind');
  calls = [];
  await runCheck(P, { site: SITE });
  assert.deepEqual(calls.map((c) => [c.step, c.keys]), [['kinds', ['MH-31']]]);
  assert.deepEqual(hintOf('MH-01').group, G1, 'the suggestion is not judged again by the plain check');
  // "Check again": the place of MH-01 is judged again with the new request, the record follows
  calls = [];
  await runCheck(P, { site: SITE, again: 'MH-01' });
  assert.deepEqual(calls.map((c) => c.step), ['cluster']);
  assert.ok(calls[0].keys.includes('MH-31'));
  record = env.kvs.m.get(suggestKey(P));
  assert.equal(placeStates(rows(), building, record)[0].state, 'current');
  assert.equal(pageSuggestions(rows(), building, orgNames, record)[0].stale, null);
});

test('a restricted request near G1 after the check: no place for the model and no request without a kind, so nothing to check; the rules still group it', async () => {
  await runCheck(P, { site: SITE });
  const near = sampleRequest(data.issues.find((i) => i.id === 'MH-11'));
  issues.set('MH-31', { ...near, key: 'MH-31', summary: 'Water under the sink', description: 'There is water under the kitchen sink again.', pin: { ...near.pin, x: near.pin.x + 0.01 }, restricted: true });
  const record = env.kvs.m.get(suggestKey(P));
  const plan = checkPlan(rows(), building, record);
  assert.ok(!plan.kinds.some((r) => r.key === 'MH-31'), 'not a request without a kind');
  assert.ok(!plan.places.some((p) => p.keys.includes('MH-31')), 'in no place for the model');
  assert.deepEqual(plan.places.map((p) => p.state), ['current', 'current']);
  assert.equal(needsCheck(rows(), building, record), false, 'the page does not offer the check');
  assert.ok(groupHints(rows(), building, orgNames).find((g) => g.anchor === 'MH-01').keys.includes('MH-31'), 'the rules see what the person sees');
  // the same request without a restriction: the page offers the check again
  issues.get('MH-31').restricted = false;
  assert.equal(needsCheck(rows(), building, record), true);
});

test('the rows of the check: a restricted request is left out as soon as it is read, by the search and by key; the plans\' request and finished ones too', () => {
  const open = { name: 'To Do', statusCategory: { key: 'new' } };
  const issue = (key, fields = {}) => ({ key, fields: { summary: `Request ${key}`, status: open, description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `Text of ${key}` }] }] }, security: null, ...fields }, properties: {} });
  const found = [issue('FP-4'), issue('FP-3', { security: { id: '10000', name: 'Staff only' } }), issue('FP-9')];
  const byKey = [
    issue('FP-3', { security: { id: '10000' } }), issue('FP-7'), issue('FP-6', { issuerestriction: { issuerestrictions: { projectrole: [{ id: '10002' }] } } }),
    issue('FP-5', { status: { name: 'Done', statusCategory: { key: 'done' } } }),
  ];
  const rows = checkRows(found, byKey, 'FP-9');
  assert.deepEqual(rows.map((r) => r.key), ['FP-7', 'FP-4']);
  assert.deepEqual(rows.map((r) => [r.description, r.restricted]), [['Text of FP-7', false], ['Text of FP-4', false]]);
  assert.deepEqual(checkRows([], [], null), []);
});

test('a request of G1 closed after the check: it leaves the group the page shows, and the line says so', async () => {
  await runCheck(P, { site: SITE });
  issues.get('MH-20').status = { name: 'Done', group: 'done' };
  const record = env.kvs.m.get(suggestKey(P));
  const [g1] = pageSuggestions(rows(), building, orgNames, record);
  assert.deepEqual(g1.keys, ['MH-01', 'MH-11', 'MH-12', 'MH-21']);
  assert.equal(g1.title, '4 open plumbing requests around one spot on Levels 2, 3 and 4');
  assert.deepEqual(g1.basis.map((b) => b.key), ['MH-01', 'MH-11', 'MH-12', 'MH-21']);
  assert.deepEqual(g1.stale.lines, ['1 request of this place closed or sent to a firm since this suggestion']);
});

test('the spend limit: a check that does not fit calls no model, and the page says until when', async () => {
  env.kvs.m.set('budget:install', { at: new Date(T0).toISOString(), from: 'install event' });
  env.kvs.m.set(dayKey, { spent: 590000 });
  const r = await runCheck(P, { site: SITE });
  assert.equal(r.refused.reason, 'budget');
  assert.equal(calls.length, 0);
  assert.equal(r.refused.until, new Date(T0 + 60 * 60 * 1000).toISOString(), 'an hour later $0.10 more is there');
  assert.equal(env.kvs.m.get(dayKey).spent, 590000, 'nothing reserved');
  const record = env.kvs.m.get(suggestKey(P));
  const state = modelState({ off: null, model: { model: 'm' }, record, now: T0 });
  assert.deepEqual(state, { reason: 'budget', until: r.refused.until });
  assert.equal(pausedLine(state, () => '21 Nov, 09:30'), 'Suggestions from the model are paused for this site until 21 Nov, 09:30. Rules still work.');
  assert.equal(modelState({ off: null, model: { model: 'm' }, record, now: T0 + 2 * 60 * 60 * 1000 }), null, 'and not after that');
  assert.equal(checkLines(r).length, 0);
});

test('switched off by the feature flag, by src/guard-config.js, or no model on the site: no call, rules still work', async () => {
  env.checkFlag = async () => ({ on: false, reason: 'rule_match', rule: 'block a site' });
  assert.deepEqual((await runCheck(P, { site: SITE })).refused, { reason: 'off' });
  env.checkFlag = async () => ({ on: false, reason: 'default' }); // no rule for the environment: on
  env.guardConfig = { ...env.guardConfig, BLOCKED_CLOUD_IDS: ['site-1'] };
  assert.deepEqual((await runCheck(P, { site: SITE })).refused, { reason: 'off' });
  env.guardConfig = { ...env.guardConfig, BLOCKED_CLOUD_IDS: [], BUTTON_ENABLED: false };
  assert.deepEqual((await runCheck(P, { site: SITE })).refused, { reason: 'off' });
  env.guardConfig = { ...env.guardConfig, BUTTON_ENABLED: true };
  env.pickModel = async () => null;
  assert.deepEqual((await runCheck(P, { site: SITE })).refused, { reason: 'unavailable' });
  assert.equal(calls.length, 0);
  assert.equal(env.kvs.m.has(dayKey), false, 'no money');
  assert.ok(logs.includes('guard deny reason=blocked site=site-1') && logs.includes('guard deny reason=disabled site=site-1'));
  assert.equal(pausedLine({ reason: 'off' }), 'Suggestions from the model are paused for this site. Rules still work.');
  assert.equal(pausedLine({ reason: 'unavailable' }), 'Suggestions from the model are not available right now. Rules still work.');
  assert.equal(pausedLine(null), null);
  assert.deepEqual(modelState({ off: 'blocked', model: {}, record: null, now: T0 }), { reason: 'off' });
  assert.deepEqual(modelState({ off: null, model: null, record: null, now: T0 }), { reason: 'unavailable' });
  // the page with the model off: the same groups by rules as without a model
  assert.deepEqual(pageSuggestions(rows(), building, orgNames, null).map((s) => s.id), ['place:MH-01', 'group:MH-22']);
});

test('a place the model did not answer for stays unchecked (after one retry); the rest is written', async () => {
  const plain = env.callModel;
  env.callModel = async (prompt, model, opts) => {
    if (prompt.step === 'cluster' && prompt.keys.includes('MH-22')) { calls.push({ step: 'cluster', keys: prompt.keys, model, failed: true }); return { error: 'The model call failed.', usage: {}, cost: 0 }; }
    return plain(prompt, model, opts);
  };
  const r = await runCheck(P, { site: SITE });
  assert.equal(r.errors, 1);
  assert.equal(calls.filter((c) => c.failed).length, 2, 'one retry');
  assert.deepEqual(hintOf('MH-01').group, G1);
  assert.equal(hintOf('MH-22'), undefined);
  const record = env.kvs.m.get(suggestKey(P));
  assert.deepEqual(placeStates(rows(), building, record).map((p) => p.state), ['current', 'unchecked']);
  assert.deepEqual(checkLines(r), ['The model did not answer for 1 of the checks. Try again later.']);
});

test('a write the site refuses is named with its answer; the other writes go on', async () => {
  const plain = env.putProp;
  env.putProp = async (key, prop, value) => {
    if (key === 'MH-13') throw Object.assign(new Error('Jira answered 403.'), { detail: { status: 403, body: '{"errorMessages":["no"]}' } });
    return plain(key, prop, value);
  };
  const r = await runCheck(P, { site: SITE });
  assert.deepEqual(r.writeErrors, [{ key: 'MH-13', prop: KIND_KEY, status: 403, body: '{"errorMessages":["no"]}' }]);
  assert.equal(r.kinds, 25);
  assert.ok(logs.some((l) => l.startsWith('suggest write floorpin.kind MH-13 refused: {"status":403')));
  assert.deepEqual(checkLines(r), ['1 suggestions could not be saved.']);
});

test('a suggestion judged again replaces the earlier one; an earlier suggestion on another request of the place is removed', async () => {
  await runCheck(P, { site: SITE });
  // an earlier suggestion of the same place, kept on MH-11
  issues.get('MH-11').props[HINT_KEY] = { ...hintOf('MH-01'), group: ['MH-11', 'MH-12', 'MH-21'] };
  const near = sampleRequest(data.issues.find((i) => i.id === 'MH-12'));
  issues.set('MH-32', { ...near, key: 'MH-32', summary: 'Door sticks', description: 'The kitchen door sticks.', pin: { ...near.pin, x: near.pin.x + 0.01 } });
  writes = [];
  await runCheck(P, { site: SITE, again: 'MH-01' });
  assert.ok(writes.some(([k, p, op]) => k === 'MH-11' && p === HINT_KEY && op === 'delete'));
  assert.equal(hintOf('MH-11'), undefined);
  assert.deepEqual(hintOf('MH-01').group, G1);
});

test('groups by rules stay as they were without a model (groupHints)', () => {
  const plain = groupHints(rows(), building, orgNames);
  assert.deepEqual(plain.map((g) => g.id), ['group:MH-22']);
  assert.equal(plain[0].source, 'Suggested by rules: place and kind of work');
});

// ——— The money of a check (B8n) ———
const reservedOf = (line) => Math.round(Number(/reserved_usd=([\d.]+)/.exec(line)[1]) * 1e6);
const lastCheckLine = () => logs.filter((l) => l.startsWith('suggest check')).pop();

test('a paid reply that cannot be used (cut off at the output limit) is not asked again: the check costs no more than its reserve', async () => {
  const plain = env.callModel;
  const cut = { input_tokens: 2400, output_tokens: 900 };
  env.callModel = async (prompt, model, opts) => {
    if (prompt.step === 'cluster' && prompt.keys.includes('MH-22')) {
      calls.push({ step: 'cluster', keys: prompt.keys, model, cut: true });
      return { error: 'The model reply was cut off.', usage: cut, cost: callCost(cut, opts.price) };
    }
    return plain(prompt, model, opts);
  };
  const r = await runCheck(P, { site: SITE });
  assert.equal(calls.filter((c) => c.cut).length, 1, 'one paid call, no second');
  assert.equal(r.errors, 1);
  assert.equal(env.kvs.m.get(dayKey).spent, r.cost, 'the day total is what the calls cost');
  assert.ok(r.cost <= reservedOf(lastCheckLine()), `cost ${r.cost} within the reserve ${lastCheckLine()}`);
  // a call that failed without a cost is still made once more
  env.callModel = async (prompt, model, opts) => {
    if (prompt.step === 'cluster') { calls.push({ step: 'cluster', failed: true }); return { error: 'The model call failed.', usage: {}, cost: 0 }; }
    return plain(prompt, model, opts);
  };
  calls = [];
  env.kvs.m.delete(suggestKey(P));
  await runCheck(P, { site: SITE, again: 'MH-01' });
  assert.equal(calls.filter((c) => c.failed).length, 4, 'two places, two calls each');
});

test('a record of the progress that the store refuses while calls are under way: the check goes on, every call is counted', async () => {
  const plain = env.callModel;
  const costs = [];
  env.callModel = async (prompt, model, opts) => {
    if (prompt.step === 'cluster' && prompt.keys.includes('MH-22')) await new Promise((r) => setTimeout(r, 20));
    const reply = await plain(prompt, model, opts);
    costs.push(reply.cost);
    return reply;
  };
  let writes = 0;
  const progress = async () => {
    writes += 1;
    if (writes === 2) throw Object.assign(new Error('Too many requests'), { code: 'RATE_LIMIT_EXCEEDED' });
  };
  const r = await runCheck(P, { site: SITE, progress });
  assert.equal(r.calls, 3);
  assert.equal(costs.length, 3);
  assert.equal(env.kvs.m.get(dayKey).spent, costs.reduce((a, b) => a + b, 0), 'all three calls in the day total');
  assert.ok(logs.includes('suggest progress not saved: RATE_LIMIT_EXCEEDED'));
  assert.deepEqual(hintOf('MH-22').group, G2, 'the replies are written');
});

test('a call that throws while another is under way: the spend is settled after the last call', async () => {
  const plain = env.callModel;
  let late = 0;
  env.callModel = async (prompt, model, opts) => {
    if (prompt.step === 'cluster' && prompt.keys.includes('MH-01')) throw new Error('broken');
    await new Promise((r) => setTimeout(r, 20));
    const reply = await plain(prompt, model, opts);
    late += reply.cost;
    return reply;
  };
  await assert.rejects(runCheck(P, { site: SITE }), /broken/);
  assert.ok(late > 0);
  assert.equal(env.kvs.m.get(dayKey).spent, late, 'the call that ended after the failure is counted');
});

test('a check that needs more than any day of the limit gives: paused with no end, the page says "for now"', async () => {
  env.kvs.m.set('budget:install', { at: '2026-10-01T00:00:00.000Z', from: 'install event' });
  env.pickModel = async () => ({ model: 'claude-sonnet-4-6', price: { in: 300, out: 1500 } }); // each reserve above $1.00
  const r = await runCheck(P, { site: SITE });
  assert.deepEqual(r.refused, { reason: 'budget' });
  assert.equal(calls.length, 0);
  const record = env.kvs.m.get(suggestKey(P));
  assert.deepEqual(record.paused, { reason: 'budget' });
  const state = modelState({ off: null, model: { model: 'm' }, record, now: T0 + 3 * 24 * 60 * 60 * 1000 });
  assert.deepEqual(state, { reason: 'budget', until: null });
  assert.equal(pausedLine(state), 'Suggestions from the model are paused for this site for now. Rules still work.');
});

test('new installations paused: one installed at the moment or later is refused as a blocked site, before any reserve or call; one installed before works', async () => {
  env.guardConfig = { ...env.guardConfig, NEW_INSTALLS_PAUSED_FROM: new Date(T0 - 60 * 60 * 1000).toISOString() };
  env.kvs.m.set('budget:install', { at: new Date(T0 - 30 * 60 * 1000).toISOString(), from: 'install event' });
  const r = await runCheck(P, { site: SITE });
  assert.deepEqual(r.refused, { reason: 'off' });
  assert.equal(calls.length, 0);
  assert.equal(env.kvs.m.has(dayKey), false, 'nothing reserved');
  assert.ok(logs.includes('guard deny reason=new_install site=site-1'));
  // no install event yet: the first call is the moment of the installation — paused too
  env.kvs.m.delete('budget:install');
  assert.deepEqual((await runCheck(P, { site: SITE })).refused, { reason: 'off' });
  assert.equal(calls.length, 0);
  // installed before the moment
  env.kvs.m.set('budget:install', { at: new Date(T0 - 2 * 60 * 60 * 1000).toISOString(), from: 'install event' });
  const before = await runCheck(P, { site: SITE });
  assert.equal(before.refused, undefined);
  assert.equal(before.calls, 3);
});

test('the judge on a fresh installation: three loads of the sample and ten checks in a row, none refused', async (t) => {
  env.kvs.m.set('budget:install', { at: new Date(T0).toISOString(), from: 'install event' });
  const needs = [];
  const check = async (label, opts) => {
    const r = await runCheck(P, { site: SITE, ...opts });
    const line = lastCheckLine();
    needs.push(`${label}: reserve ${line ? reservedOf(line) / 1e6 : '-'} cost ${r.cost / 1e6} refused ${r.refused ? r.refused.reason : '-'}`);
    return r;
  };
  for (let load = 1; load <= 3; load += 1) {
    issues = new Map(data.issues.map((i) => [i.id, sampleRequest(i)])); // the requests of a fresh load
    env.kvs.m.delete(suggestKey(P));
    const r = await check(`load ${load}`, {});
    assert.equal(r.refused, undefined, needs.join('\n'));
    assert.equal(r.calls, 3);
  }
  // a check: a new request near a group (the words of a request of the sample), then "Check again" on its place
  for (let i = 1; i <= 10; i += 1) {
    const like = sampleRequest(data.issues.find((x) => x.id === (i % 2 ? 'MH-11' : 'MH-23')));
    const key = `MH-${40 + i}`;
    issues.set(key, { ...like, key, pin: { ...like.pin, x: like.pin.x + 0.002 * i } });
    const r = await check(`check ${i}`, { again: i % 2 ? 'MH-01' : 'MH-22' });
    assert.equal(r.refused, undefined, needs.join('\n'));
    assert.equal(r.calls, 2, 'the place and the kind of the new request');
  }
  const spent = env.kvs.m.get(dayKey).spent;
  t.diagnostic(needs.join(' | '));
  t.diagnostic(`spent ${spent / 1e6} of 0.6`);
  assert.ok(spent < 600000);
});
