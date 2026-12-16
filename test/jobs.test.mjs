// Sending requests to a firm ("one job per cause") on Jira in memory (env of src/jobs.js): the tenant stays in
// Organizations, one internal comment each, floorpin.job, nothing twice on a repeated call, status untouched.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { env, sendJob, resetFieldCache } from '../src/jobs.js';
import { PIN_KEY } from '../src/logic.js';
import { JOB_KEY } from '../src/hints.js';

const P = '10235';
const FIELD = 'customfield_10002';
const building = {
  v: 1, plansIssue: 'FPLAB-9',
  floors: [{ id: 'f2', name: 'Level 2', order: 1, plan: { attachmentId: '1', w: 2000, h: 1250 }, labels: [] }],
  trades: [{ kind: 'plumbing', orgId: '37' }, { kind: 'electrical', orgId: '36' }, { kind: 'cleaning', orgId: null }],
};
const ORGS = { 32: 'Orrinwell Partners', 36: 'Kellbright Electrical', 37: 'Tarnfield Plumbing & Heating' };
const pin = { v: 1, floor: 'f2', x: 0.5, y: 0.5 };

function fakeJira() {
  const s = {
    issues: new Map(),
    log: [],
    failComment: null,
    hidden: new Set(), // requests the person cannot see
  };
  const add = (key, { project = P, cat = 'new', orgs = ['32'], props = { [PIN_KEY]: pin } } = {}) => s.issues.set(key, {
    project, status: { name: cat === 'done' ? 'Done' : 'To Do', statusCategory: { key: cat } }, orgs: [...orgs], props: { ...props }, comments: [],
  });
  const res = (status, body) => ({ ok: status < 300, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  function handle(who, method, url, body) {
    const [p, q = ''] = url.split('?');
    let m;
    if (method === 'POST' && p === '/rest/api/3/issue/bulkfetch') {
      assert.equal(who, 'user', 'requests are fetched as the person');
      const issues = body.issueIdsOrKeys.filter((k) => s.issues.has(k) && !s.hidden.has(k)).map((k) => {
        const it = s.issues.get(k);
        const properties = Object.fromEntries(body.properties.filter((pk) => pk in it.props).map((pk) => [pk, it.props[pk]]));
        return { key: k, fields: { project: { id: it.project }, status: it.status }, properties };
      });
      return res(200, { issues, issueErrors: [] });
    }
    if (method === 'GET' && p === '/rest/api/3/field') {
      return res(200, [{ id: 'summary', schema: {} }, { id: FIELD, schema: { custom: 'com.atlassian.servicedesk:sd-customer-organizations' } }]);
    }
    assert.equal(who, 'app', `${method} ${p} is made as the app`);
    if ((m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/comment$/.exec(p)) && method === 'GET') {
      // as Jira reads wiki markup: an escaped character is shown as itself
      return res(200, { comments: s.issues.get(m[1]).comments.map((c) => ({ body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: c.body.replace(/\\(.)/g, '$1') }] }] } })) });
    }
    if ((m = /^\/rest\/servicedeskapi\/request\/([A-Z]+-\d+)\/comment$/.exec(p)) && method === 'POST') {
      if (s.failComment === m[1]) return res(500, { errorMessage: 'boom' });
      s.issues.get(m[1]).comments.push({ body: body.body, public: body.public });
      return res(201, { id: '1' });
    }
    if ((m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)$/.exec(p)) && method === 'GET') {
      assert.equal(q, `fields=${FIELD}`);
      return res(200, { fields: { [FIELD]: s.issues.get(m[1]).orgs.map((id) => ({ id, name: ORGS[id] })) } });
    }
    if ((m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)$/.exec(p)) && method === 'PUT') {
      s.issues.get(m[1]).orgs = body.fields[FIELD].map(String); // PUT replaces the whole list
      return res(204);
    }
    if ((m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/properties\/floorpin\.job$/.exec(p)) && method === 'PUT') {
      s.issues.get(m[1]).props[JOB_KEY] = body;
      return res(200, {});
    }
    throw new Error(`fake Jira: no route ${who} ${method} ${url}`);
  }
  const as = (who) => ({
    async requestJira(route, opts = {}) {
      const url = route.value_;
      const method = opts.method || 'GET';
      s.log.push(`${who} ${method} ${url.split('?')[0]}`);
      return handle(who, method, url, opts.body === undefined ? undefined : JSON.parse(opts.body));
    },
  });
  return { s, add, app: as('app'), user: as('user') };
}

let j;
beforeEach(() => {
  j = fakeJira();
  env.app = () => j.app;
  env.user = () => j.user;
  env.now = () => '2026-11-20T12:00:00.000Z';
  resetFieldCache();
  for (const k of ['FPLAB-44', 'FPLAB-54', 'FPLAB-55', 'FPLAB-51']) j.add(k);
});

test('a group goes to the firm: tenant kept, firm added, one internal comment each, the lead is the lowest key', async () => {
  const r = await sendJob(P, { issueKeys: ['FPLAB-55', 'FPLAB-44', 'FPLAB-54'], orgId: '37' }, building, ORGS);
  assert.equal(r.lead, 'FPLAB-44');
  assert.deepEqual(r.results.map((x) => [x.key, x.ok]), [['FPLAB-44', true], ['FPLAB-54', true], ['FPLAB-55', true]]);
  for (const k of ['FPLAB-44', 'FPLAB-54', 'FPLAB-55']) {
    const it = j.s.issues.get(k);
    assert.deepEqual(it.orgs, ['32', '37']);
    assert.deepEqual(it.props[JOB_KEY], { v: 1, orgId: '37', state: 'sent', returns: 0, at: '2026-11-20T12:00:00.000Z', lead: 'FPLAB-44' });
    assert.equal(it.comments.length, 1);
    assert.equal(it.comments[0].public, false);
    assert.equal(it.status.name, 'To Do');
  }
  assert.equal(j.s.issues.get('FPLAB-54').comments[0].body,
    'Floorpin: one job for Tarnfield Plumbing & Heating together with FPLAB-44, FPLAB-55. Lead request: FPLAB-44.');
});

test('a repeated call adds nothing: no second comment, no second organization', async () => {
  await sendJob(P, { issueKeys: ['FPLAB-51'], orgId: '36' }, building, ORGS);
  const writes = j.s.log.filter((l) => !l.includes(' GET ') && !l.includes('bulkfetch')).length;
  const again = await sendJob(P, { issueKeys: ['FPLAB-51'], orgId: '36' }, building, ORGS);
  assert.deepEqual(again.results, [{ key: 'FPLAB-51', ok: true, already: true, job: j.s.issues.get('FPLAB-51').props[JOB_KEY] }]);
  assert.equal(j.s.log.filter((l) => !l.includes(' GET ') && !l.includes('bulkfetch')).length, writes);
  const it = j.s.issues.get('FPLAB-51');
  assert.deepEqual(it.comments.map((c) => c.body), ['Floorpin: sent to Kellbright Electrical.']);
  assert.deepEqual(it.orgs, ['32', '36']);
});

test('after a failure half way, the next call finishes without a second comment', async () => {
  // the job write fails once: the comment and the organization are there, the job is not
  const realApp = j.app;
  let failed = false;
  env.app = () => ({
    async requestJira(route, opts) {
      if (!failed && route.value_.endsWith('/properties/floorpin.job')) { failed = true; return { ok: false, status: 500, text: async () => 'x' }; }
      return realApp.requestJira(route, opts);
    },
  });
  const first = await sendJob(P, { issueKeys: ['FPLAB-51'], orgId: '36' }, building, ORGS);
  assert.equal(first.results[0].ok, false);
  assert.match(first.results[0].error, /FPLAB-51 was not sent/);
  env.app = () => realApp;
  const second = await sendJob(P, { issueKeys: ['FPLAB-51'], orgId: '36' }, building, ORGS);
  assert.equal(second.results[0].ok, true);
  const it = j.s.issues.get('FPLAB-51');
  assert.equal(it.comments.length, 1);
  assert.deepEqual(it.orgs, ['32', '36']);
  assert.equal(it.props[JOB_KEY].orgId, '36');
});

test('a firm name with wiki markup goes into the internal comment escaped, and a retry after a failure finds it and adds no second comment', async () => {
  const names = { ...ORGS, 36: 'Kell*bright* [Electrical|https://example.com]' };
  const realApp = j.app;
  let failed = false;
  env.app = () => ({
    async requestJira(route, opts) {
      if (!failed && route.value_.endsWith('/properties/floorpin.job')) { failed = true; return { ok: false, status: 500, text: async () => 'x' }; }
      return realApp.requestJira(route, opts);
    },
  });
  assert.equal((await sendJob(P, { issueKeys: ['FPLAB-51'], orgId: '36' }, building, names)).results[0].ok, false);
  env.app = () => realApp;
  assert.equal((await sendJob(P, { issueKeys: ['FPLAB-51'], orgId: '36' }, building, names)).results[0].ok, true);
  assert.deepEqual(j.s.issues.get('FPLAB-51').comments.map((c) => [c.body, c.public]),
    [['Floorpin: sent to Kell\\*bright\\* \\[Electrical\\|https://example.com\\].', false]]);
});

test('each request is checked: hidden, other project, done, no pin, the plans request — reported, the rest goes', async () => {
  j.add('FPLAB-60', { cat: 'done' });
  j.add('FPLAB-61', { props: {} });
  j.add('FAC-1', { project: '10006' });
  j.add('FPLAB-62');
  j.s.hidden.add('FPLAB-62');
  j.add('FPLAB-9');
  const r = await sendJob(P, { issueKeys: ['FPLAB-60', 'FPLAB-61', 'FAC-1', 'FPLAB-62', 'FPLAB-9', 'FPLAB-51'], orgId: '36' }, building, ORGS);
  const by = Object.fromEntries(r.results.map((x) => [x.key, x]));
  assert.match(by['FPLAB-60'].error, /already done/);
  assert.match(by['FPLAB-61'].error, /no pin/);
  assert.match(by['FAC-1'].error, /not a request of this project/);
  assert.match(by['FPLAB-62'].error, /not a request of this project/);
  assert.match(by['FPLAB-9'].error, /not a request of this project/);
  assert.equal(by['FPLAB-51'].ok, true);
  for (const k of ['FPLAB-60', 'FPLAB-61', 'FAC-1', 'FPLAB-62', 'FPLAB-9']) {
    assert.equal(j.s.issues.get(k).comments.length, 0);
    assert.equal(j.s.issues.get(k).props[JOB_KEY], undefined);
  }
});

test('the firm must be in the trade table and linked to the project; at most 10 requests; a repeat names the earlier request', async () => {
  await assert.rejects(sendJob(P, { issueKeys: ['FPLAB-51'], orgId: '32' }, building, ORGS), /trade table/);
  await assert.rejects(sendJob(P, { issueKeys: ['FPLAB-51'], orgId: '37' }, building, { 32: 'Orrinwell Partners' }), /not linked/);
  await assert.rejects(sendJob(P, { issueKeys: Array.from({ length: 11 }, (_, i) => `FPLAB-${i + 1}`), orgId: '37' }, building, ORGS), /at most 10/);
  j.add('FPLAB-45', { cat: 'done' });
  const r = await sendJob(P, { issueKeys: ['FPLAB-44'], orgId: '37', repeatOf: 'FPLAB-45' }, building, ORGS);
  assert.equal(r.results[0].ok, true);
  assert.equal(j.s.issues.get('FPLAB-44').props[JOB_KEY].repeatOf, 'FPLAB-45');
  assert.equal(j.s.issues.get('FPLAB-44').comments[0].body, 'Floorpin: sent to Tarnfield Plumbing & Heating. Possible repeat of FPLAB-45 (done).');
  j.add('FAC-9', { project: '10006', cat: 'done' });
  await assert.rejects(sendJob(P, { issueKeys: ['FPLAB-54'], orgId: '37', repeatOf: 'FAC-9' }, building, ORGS), /not a request of this project/);
});
