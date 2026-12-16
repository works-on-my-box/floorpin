// Загрузка и уборка примера целиком — на Jira, хранилище и очереди в памяти (env из src/sample-run.js):
// порядок шагов, повтор без дублей, продолжение следующим сообщением, уборка возвращает состояние «до».
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env, startJob, runJob, currentJob, finishRemoval } from '../src/sample-run.js';
import { sampleKey, lockKey, loadGate } from '../src/sample.js';
import { buildingKey, PIN_KEY } from '../src/logic.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = '10006';

function fakeKvs() {
  const m = new Map();
  const copy = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  return {
    m,
    async get(k) { return copy(m.get(k)); },
    async set(k, v, o) {
      if (o && o.keyPolicy === 'FAIL_IF_EXISTS' && m.has(k)) throw Object.assign(new Error('Key already exists'), { code: 'KEY_ALREADY_EXISTS' });
      m.set(k, copy(v));
    },
    async delete(k) { m.delete(k); },
    transact() {
      const ops = [];
      const tx = {
        set(k, v) { ops.push(['set', k, copy(v)]); return tx; },
        delete(k) { ops.push(['delete', k]); return tx; },
        async execute() { for (const [op, k, v] of ops) (op === 'set' ? m.set(k, v) : m.delete(k)); },
      };
      return tx;
    },
  };
}

// Сайт с проектом FAC: процесс «To Do → Start → In Progress → Resolved (резолюция) → Done», организации сайта.
function fakeJira() {
  const s = {
    orgs: new Map([['2', 'Campbell Lake Freight Inc'], ['9', 'Tessmere Air']]),
    linked: new Set(['2']),
    issues: new Map([
      ['FAC-1', { fields: { summary: 'Their request', status: 'To Do' }, orgs: [], properties: {} }],
      ['FAC-278', { fields: { summary: 'Floorpin: floor plans (do not close)', status: 'To Do' }, orgs: [], properties: {} }],
    ]),
    attachments: new Map([['10107', 'FAC-278']]),
    nextIssue: 279,
    nextOrg: 30,
    nextAtt: 20000,
    log: [],
    failBulkOnce: 0,
    userIsJiraAdmin: true,
    orgDeleteAnswer: null, // подменить ответ на удаление организации от имени пользователя (например, 500)
  };
  const STATUS = { 'To Do': 'new', 'In Progress': 'indeterminate', Pending: 'indeterminate', Done: 'done' };
  const tr = (id, name, to, fields) => ({ id, name, to: { name: to, statusCategory: { key: STATUS[to] } }, fields: fields || {} });
  const RES = { resolution: { required: true, allowedValues: [{ id: '10000', name: 'Done' }] } };
  const FLOW = {
    'To Do': [tr('91', 'In review', 'Pending'), tr('81', 'Start', 'In Progress')],
    'In Progress': [tr('111', 'In review', 'Pending'), tr('121', 'Resolved', 'Done', RES)],
    Pending: [tr('131', 'Back to work', 'In Progress')],
    Done: [],
  };
  const res = (status, body) => ({
    ok: status < 300, status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
    headers: { get: () => 'application/json' },
  });
  const issueKey = () => `FAC-${s.nextIssue++}`;
  function handle(method, url, body, as) {
    const [p, q = ''] = url.split('?');
    const m = (re) => re.exec(p);
    let r;
    if (method === 'GET' && p === `/rest/servicedeskapi/servicedesk/projectId:${P}`) return res(200, { id: '5', projectId: P });
    if (method === 'GET' && p === '/rest/servicedeskapi/servicedesk/5/requesttype') {
      return res(200, { isLastPage: true, values: [
        { id: '47', name: 'Questions for facilities', issueTypeId: '10020', groupIds: ['13'] },
        { id: '44', name: 'Report a maintenance issue', issueTypeId: '10017', groupIds: ['13'] },
      ] });
    }
    if (method === 'GET' && p === '/rest/api/3/field') {
      return res(200, [
        { id: 'customfield_10010', schema: { custom: 'com.atlassian.servicedesk:vp-origin' } },
        { id: 'customfield_10002', schema: { custom: 'com.atlassian.servicedesk:sd-customer-organizations' } },
      ]);
    }
    if (method === 'GET' && p === '/rest/servicedeskapi/organization') return res(200, { isLastPage: true, values: [...s.orgs].map(([id, name]) => ({ id, name })) });
    if (method === 'GET' && p === '/rest/servicedeskapi/servicedesk/5/organization') return res(200, { isLastPage: true, values: [...s.linked].map((id) => ({ id, name: s.orgs.get(id) })) });
    if (method === 'POST' && p === '/rest/servicedeskapi/organization') {
      const same = [...s.orgs].find(([, n]) => n === body.name); // как Jira: то же имя — тот же id
      if (same) return res(201, { id: same[0], name: body.name });
      const id = String(s.nextOrg++);
      s.orgs.set(id, body.name);
      return res(201, { id, name: body.name });
    }
    if (p === '/rest/servicedeskapi/servicedesk/5/organization') {
      const id = String(body.organizationId);
      if (!s.orgs.has(id)) return res(404, { errorMessage: 'no org' });
      if (method === 'POST') s.linked.add(id); else s.linked.delete(id);
      return res(204);
    }
    if ((r = m(/^\/rest\/servicedeskapi\/organization\/(\d+)$/)) && method === 'DELETE') {
      if (body === undefined) return res(415, { message: "Content-Type 'null' is not supported." });
      // как Jira: удалить организацию может только администратор Jira; приложение им не является
      if (as === 'app' || !s.userIsJiraAdmin) return res(403, { errorMessage: "You'll need additional permission to delete organizations" });
      if (s.orgDeleteAnswer) return res(s.orgDeleteAnswer, { errorMessage: 'boom' });
      if (!s.orgs.delete(r[1])) return res(404, {});
      s.linked.delete(r[1]);
      return res(204);
    }
    if (method === 'GET' && p === `/rest/api/3/project/${P}`) return res(200, { issueTypes: [{ id: '10002', name: 'Task' }, { id: '10003', name: 'Sub-task', subtask: true }] });
    if (method === 'POST' && p === '/rest/api/3/issue') {
      const key = issueKey();
      s.issues.set(key, { fields: { summary: body.fields.summary, status: 'To Do' }, orgs: [], properties: {} });
      return res(201, { key });
    }
    if ((r = m(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/attachments$/)) && method === 'POST') {
      if (!s.issues.has(r[1])) return res(404, {});
      const id = String(s.nextAtt++);
      s.attachments.set(id, r[1]);
      return res(200, [{ id }]);
    }
    if (method === 'POST' && p === '/rest/api/3/issue/bulk') {
      if (s.failBulkOnce > 0 && --s.failBulkOnce === 0) throw new Error('socket hang up');
      const issues = [];
      const errors = [];
      body.issueUpdates.forEach((u, i) => {
        const orgs = u.fields.customfield_10002 || [];
        if (orgs.some((o) => !s.linked.has(String(o)))) { errors.push({ failedElementNumber: i, elementErrors: { errors: { customfield_10002: 'Organization is not in this service project' } } }); return; }
        const key = issueKey();
        s.issues.set(key, {
          fields: { summary: u.fields.summary, status: 'To Do', requestType: u.fields.customfield_10010 },
          orgs: orgs.map(String),
          properties: Object.fromEntries((u.properties || []).map((x) => [x.key, x.value])),
        });
        issues.push({ key });
      });
      return res(issues.length ? 201 : 400, { issues, errors });
    }
    if ((r = m(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)$/))) {
      const it = s.issues.get(r[1]);
      if (!it) return res(404, {});
      if (method === 'DELETE') { s.issues.delete(r[1]); return res(204); }
      return res(200, { key: r[1], fields: { status: { name: it.fields.status, statusCategory: { key: STATUS[it.fields.status] } } } });
    }
    if ((r = m(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/transitions$/))) {
      const it = s.issues.get(r[1]);
      if (method === 'GET') return res(200, { transitions: FLOW[it.fields.status] });
      const t = FLOW[it.fields.status].find((x) => x.id === body.transition.id);
      if (!t) return res(400, { errorMessages: ['bad transition'] });
      if (t.fields.resolution && !(body.fields && body.fields.resolution)) return res(400, { errors: { resolution: 'required' } });
      it.fields.status = t.to.name;
      return res(204);
    }
    if (method === 'POST' && p === '/rest/api/3/search/jql') {
      const id = /Organizations = (\d+)/.exec(body.jql)[1];
      return res(200, { issues: [...s.issues].filter(([, it]) => it.orgs.includes(id)).map(([key]) => ({ key })) });
    }
    if ((r = m(/^\/rest\/api\/3\/attachment\/(\d+)$/)) && method === 'DELETE') return res(s.attachments.delete(r[1]) ? 204 : 404, {});
    throw new Error(`fake Jira: no route ${method} ${url}${q}`);
  }
  const as = (name) => ({
    async requestJira(route, opts = {}) {
      const url = route.value_;
      const method = opts.method || 'GET';
      s.log.push(`${name} ${method} ${url.split('?')[0]}`);
      const body = opts.body === undefined ? undefined : (Buffer.isBuffer(opts.body) ? opts.body : JSON.parse(opts.body));
      return handle(method, url, body, name);
    },
  });
  return { s, who: as('app'), user: as('user') };
}

let world;
let pushed;
let clock;
let runs;
let checks; // calls of the check of the requests by the model (src/analysis.js is tested on its own)
beforeEach(() => {
  world = fakeJira();
  pushed = [];
  runs = 0;
  checks = [];
  clock = 1_800_000_000_000;
  env.check = async (projectId, opts) => {
    checks.push({ projectId, site: opts.site, again: opts.again });
    await opts.progress(0, 3);
    await opts.progress(3, 3);
    return { calls: 3, cost: 35000, places: 2, requests: 18, hints: 2, kinds: 26, errors: 0, writeErrors: [] };
  };
  env.app = () => world.who;
  env.user = () => world.user;
  env.kvs = fakeKvs();
  env.queue = { push: async (ev) => { pushed.push(ev.body); return { jobId: 'q' }; } };
  env.readFile = (f, enc) => fs.readFileSync(path.join(ROOT, f), enc);
  env.now = () => clock;
  env.kvs.m.set(buildingKey(P), { v: 1, plansIssue: 'FAC-278', floors: [{ id: 'f1', name: 'Level 4', order: 0, plan: { attachmentId: '10107', w: 1600, h: 1000 }, labels: [] }] });
});

async function drain() {
  for (let i = 0; i < 50 && pushed.length; i += 1) { runs += 1; await runJob(pushed.shift()); }
  assert.equal(pushed.length, 0, 'the queue drained');
}

const snapshot = () => ({
  issues: [...world.s.issues.keys()].sort(),
  orgs: [...world.s.orgs.keys()].sort(),
  linked: [...world.s.linked].sort(),
  attachments: [...world.s.attachments.keys()].sort(),
  building: env.kvs.m.get(buildingKey(P)),
});

const SITE = { cloudId: 'site-1', installContext: 'ari:cloud:jira::site/site-1', environmentId: 'env-1', environmentType: 'DEVELOPMENT' };

async function load() {
  const { jobId } = await startJob(P, 'load', { site: SITE });
  await drain();
  return currentJob(P, jobId);
}

test('load: steps in order, three floors, ten organizations, 30 pinned requests, statuses', async () => {
  const job = await load();
  assert.equal(job.state, 'done', JSON.stringify(job));
  assert.equal(job.done, job.total);
  const rec = env.kvs.m.get(sampleKey(P));
  assert.equal(rec.state, 'loaded');
  assert.equal(env.kvs.m.has(lockKey(P)), false, 'the lock is released');
  // порядок: проект → организации → планы → заявки → статусы
  const first = (re) => world.s.log.findIndex((l) => re.test(l));
  assert.ok(world.s.log.every((l) => l.startsWith('app ')), 'loading is done by the app only');
  const order = [/servicedesk\/projectId/, /POST \/rest\/servicedeskapi\/organization$/, /attachments$/, /issue\/bulk$/, /transitions$/].map(first);
  assert.ok(order.every((x) => x >= 0) && order.every((x, i) => i === 0 || x > order[i - 1]), `order ${order}`);
  // организации: Tessmere Air уже была — переиспользована; остальные девять созданы и привязаны к сервис-деску
  assert.deepEqual(rec.reusedOrgs.map((o) => o.name), ['Tessmere Air']);
  assert.equal(rec.orgs.length, 9);
  assert.ok([...rec.orgs, ...rec.reusedOrgs].every((o) => world.s.linked.has(o.id)));
  // планы — на той же служебной заявке FAC-278, этаж пользователя на месте
  assert.equal(Object.values(rec.attachments).filter((id) => world.s.attachments.get(id) === 'FAC-278').length, 3);
  const b = env.kvs.m.get(buildingKey(P));
  assert.deepEqual(b.floors.map((f) => f.name), ['Level 4', 'Level 2', 'Level 3', 'Level 4 (sample)']);
  assert.equal(b.trades.find((t) => t.kind === 'hvac').orgId, '9');
  // заявки: 30, у каждой тип заявки, организация арендатора, булавка на этаже примера
  assert.equal(rec.issues.length, 30);
  const sampleFloors = new Set(Object.values(rec.floorIds));
  for (const key of rec.issues) {
    const it = world.s.issues.get(key);
    assert.equal(it.fields.requestType, '44');
    assert.equal(it.orgs.length, 1);
    assert.ok(sampleFloors.has(it.properties[PIN_KEY].floor));
  }
  const states = rec.issues.map((k) => world.s.issues.get(k).fields.status);
  assert.equal(states.filter((x) => x === 'In Progress').length, 4);
  assert.equal(states.filter((x) => x === 'Done').length, 4);
  assert.equal(world.s.issues.get(rec.issues[1]).fields.status, 'Done', 'MH-02 is done');
  assert.equal(world.s.issues.get(rec.issues[6]).fields.status, 'In Progress', 'MH-07 is in progress');
  assert.deepEqual(job.lines, []);
  assert.deepEqual(job.counts, { requests: 30, open: 26, done: 4 }, 'the page says: 30 requests, 26 open, 4 already done');
  assert.ok(['setup', 'orgs', 'floors', 'requests', 'states', 'check'].every((k) => k in job.phases));
  // the last step: the model reads the requests, with the site of the person who pressed; its calls count in the bar
  assert.deepEqual(checks, [{ projectId: P, site: SITE, again: null }]);
  assert.equal(job.total, 1 + 10 + 3 + 30 + 8 + 3);
  assert.deepEqual(job.checked, { calls: 3, hints: 2, kinds: 26, refused: null, nothing: false });
});

test('the check at the end of a load: a failure does not fail the load, and its line says so', async () => {
  env.check = async () => { throw new Error('boom'); };
  const job = await load();
  assert.equal(job.state, 'done');
  assert.equal(env.kvs.m.get(sampleKey(P)).state, 'loaded');
  assert.deepEqual(job.lines, ['The model suggestions could not be checked. Try again later.']);
});

test('"Check for shared causes" is a job of its own in the same queue; "Check again" passes its request', async () => {
  const { jobId } = await startJob(P, 'check', { site: SITE, again: 'FAC-301' });
  await drain();
  const job = await currentJob(P, jobId);
  assert.equal(job.state, 'done');
  assert.equal(job.note, 'Checked');
  assert.deepEqual(checks, [{ projectId: P, site: SITE, again: 'FAC-301' }]);
  assert.equal(env.kvs.m.get(sampleKey(P)), undefined, 'no sample is loaded by a check');
  assert.equal(env.kvs.m.has(lockKey(P)), false);
});

test('a second press while the job runs gets the same job; nothing doubles', async () => {
  const a = await startJob(P, 'load');
  const b = await startJob(P, 'load');
  assert.equal(b.jobId, a.jobId);
  assert.equal(pushed.length, 1);
  await drain();
  assert.equal(env.kvs.m.get(sampleKey(P)).issues.length, 30);
  assert.equal(world.s.issues.size, 2 + 30);
});

test('loading again after a full load creates nothing and says so', async () => {
  await load();
  const before = snapshot();
  const again = await load();
  assert.deepEqual(again.lines, ['Sample is already loaded']);
  assert.deepEqual(snapshot(), before);
  assert.equal(checks.length, 1, 'and asks the model nothing more');
});

test('a failed run resumes without duplicates', async () => {
  world.s.failBulkOnce = 2; // вторая пачка заявок обрывается
  const failed = await load();
  assert.equal(failed.state, 'failed');
  assert.equal(env.kvs.m.get(sampleKey(P)).issues.filter(Boolean).length, 10);
  assert.equal(env.kvs.m.has(lockKey(P)), false);
  const resumed = await load();
  assert.equal(resumed.state, 'done');
  const rec = env.kvs.m.get(sampleKey(P));
  assert.equal(new Set(rec.issues).size, 30);
  assert.equal(world.s.issues.size, 2 + 30);
  assert.equal(world.s.orgs.size, 2 + 9);
  assert.equal(world.s.attachments.size, 1 + 3);
});

test('a long run continues in the next message', async () => {
  const realApp = env.app;
  env.app = () => { clock += 3000; return realApp(); }; // каждый вызов Jira — 3 с: одно сообщение не успевает всё
  const job = await load();
  assert.equal(job.state, 'done');
  assert.ok(runs >= 2, `messages: ${runs}`);
  assert.equal(world.s.issues.size, 2 + 30);
  assert.equal(world.s.orgs.size, 2 + 9);
  assert.equal(world.s.attachments.size, 1 + 3);
});

test('a request with an organization outside the service project fails the job with the Jira answer', async () => {
  const realLink = world.who.requestJira;
  world.who.requestJira = async (route, opts = {}) => (route.value_ === '/rest/servicedeskapi/servicedesk/5/organization' && opts.method === 'POST'
    ? { ok: true, status: 204, text: async () => '', headers: { get: () => '' } } // привязка «прошла», но не записалась
    : realLink(route, opts));
  const job = await load();
  assert.equal(job.state, 'failed');
  assert.match(job.note, /Organization is not in this service project/);
});

test('remove: back to the state before the sample; an organization used elsewhere is kept and named', async () => {
  const before = snapshot();
  await load();
  const rec = env.kvs.m.get(sampleKey(P));
  const tarn = rec.orgs.find((o) => o.name === 'Tarnfield Plumbing & Heating');
  world.s.issues.get('FAC-1').orgs.push(tarn.id); // пользователь отдал свою заявку фирме примера
  const { jobId } = await startJob(P, 'remove');
  await drain();
  const job = await currentJob(P, jobId);
  assert.equal(job.state, 'done', JSON.stringify(job));
  assert.equal(job.userStep, true, 'the queue part ends asking for the step of the person who pressed');
  assert.equal(env.kvs.m.get(sampleKey(P)).state, 'removing');
  assert.equal(world.s.orgs.size, 2 + 9, 'the queue deletes no organization');
  const fin = await finishRemoval(P);
  assert.equal(fin.done, true);
  assert.deepEqual(fin.lines, ['Kept: Tarnfield Plumbing & Heating — used by 1 other request']);
  assert.equal(fin.refused, null);
  const after = snapshot();
  assert.deepEqual(after.issues, before.issues);
  assert.deepEqual(after.attachments, before.attachments);
  assert.deepEqual(after.orgs, [...before.orgs, tarn.id].sort());
  assert.deepEqual(after.linked, [...before.linked, tarn.id].sort());
  assert.deepEqual(after.building, { ...before.building, lastFloorNo: 4 }, 'the numbers of the sample floors stay given');
  assert.equal(env.kvs.m.has(sampleKey(P)), false, 'the sample record is erased');
  // организации удалены от имени пользователя и с телом {} (без тела поддельная Jira, как настоящая, отвечает 415);
  // от имени приложения удаление организации не вызывается нигде
  const orgDeletes = world.s.log.filter((l) => /DELETE \/rest\/servicedeskapi\/organization\/\d+$/.test(l));
  assert.equal(orgDeletes.length, 8);
  assert.ok(orgDeletes.every((l) => l.startsWith('user ')), orgDeletes.join(','));
  // переиспользованная Tessmere Air (id 9) осталась на сайте и отвязана
  assert.ok(world.s.orgs.has('9') && !world.s.linked.has('9'));
});

test('remove by someone who is not a Jira administrator: organizations unlinked and kept, one line, record erased', async () => {
  const before = snapshot();
  await load();
  await startJob(P, 'remove');
  await drain();
  world.s.userIsJiraAdmin = false;
  const fin = await finishRemoval(P);
  assert.deepEqual(fin.lines, ['Kept: 9 organizations — only a Jira administrator can delete organizations. They are no longer linked to this project.']);
  assert.equal(fin.refused.status, 403);
  assert.match(fin.refused.body, /additional permission to delete organizations/);
  assert.equal(world.s.log.filter((l) => /^user DELETE \/rest\/servicedeskapi\/organization\/\d+$/.test(l)).length, 1, 'no more tries after 403');
  const after = snapshot();
  assert.deepEqual(after.issues, before.issues);
  assert.deepEqual(after.linked, before.linked, 'nothing of the sample stays linked to the service project');
  assert.equal(after.orgs.length, before.orgs.length + 9);
  assert.equal(env.kvs.m.has(sampleKey(P)), false);
});

test('page closed after the queue: removal waits, loading does not start, the next step finishes it', async () => {
  await load();
  await startJob(P, 'remove');
  await drain();
  const rec = env.kvs.m.get(sampleKey(P));
  assert.equal(loadGate(rec), 'unfinished');
  assert.equal(loadGate({ state: 'loaded' }), 'already');
  assert.equal(loadGate(undefined), 'start');
  assert.equal(loadGate({ state: 'loading' }), 'start', 'a load cut by a failure continues');
  // даже если загрузка всё же попала в очередь — она ничего не создаёт
  const issuesBefore = world.s.issues.size;
  const { jobId } = await startJob(P, 'load');
  await drain();
  const j = await currentJob(P, jobId);
  assert.equal(j.state, 'failed');
  assert.equal(j.note, 'Sample removal is not finished.');
  assert.equal(world.s.issues.size, issuesBefore);
  // второй «Remove sample» сразу просит шаг пользователя, ничего не повторяя
  const again = await startJob(P, 'remove');
  await drain();
  assert.equal((await currentJob(P, again.jobId)).userStep, true);
  // шаг пользователя: сбой Jira — запись остаётся; повтор доводит до конца
  world.s.orgDeleteAnswer = 500;
  await assert.rejects(finishRemoval(P), /Jira answered 500/);
  assert.equal(env.kvs.m.get(sampleKey(P)).state, 'removing');
  world.s.orgDeleteAnswer = null;
  const fin = await finishRemoval(P);
  assert.equal(fin.done, true);
  assert.equal(world.s.orgs.size, 2, 'only the organizations from before the sample are left');
  assert.equal(env.kvs.m.has(sampleKey(P)), false);
});

test('the step of the person who pressed stays within one call and continues in the next', async () => {
  await load();
  await startJob(P, 'remove');
  await drain();
  const realUser = env.user;
  env.user = () => { clock += 6000; return realUser(); }; // каждое удаление — 6 с
  const first = await finishRemoval(P);
  assert.equal(first.more, true);
  assert.ok(first.left > 0 && first.left < 9, `left ${first.left}`);
  let r = first;
  for (let i = 0; i < 5 && r.more; i += 1) r = await finishRemoval(P);
  assert.equal(r.done, true);
  assert.equal(world.s.orgs.size, 2);
});

test('remove on a fresh project: the plans request the sample made goes too; the building keeps only the floor numbers given', async () => {
  env.kvs.m.delete(buildingKey(P));
  world.s.issues.delete('FAC-278');
  world.s.attachments.clear();
  const before = snapshot();
  await load();
  const rec = env.kvs.m.get(sampleKey(P));
  assert.ok(rec.plansIssueCreated);
  assert.deepEqual(env.kvs.m.get(buildingKey(P)).floors.map((f) => f.name), ['Level 2', 'Level 3', 'Level 4']);
  await startJob(P, 'remove');
  await drain();
  await finishRemoval(P);
  const after = snapshot();
  assert.deepEqual({ ...after, building: null }, { ...before, building: null });
  assert.deepEqual(after.building, { v: 1, plansIssue: null, floors: [], lastFloorNo: 3 });
});
