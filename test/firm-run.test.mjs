// The firm's side on Jira in memory (env of src/jobs.js): marked done by a member only, from the portal it is seen in;
// confirmed (internal comment) or returned (public comment, returns + 1) by the building team; nothing twice on a
// repeated call, a new round gets its own comment; "View as" only for a sample contractor firm; the firm's block in
// the portal shows only the requests the project shares with the person's firm.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { env, markDone, teamStep, setViewing, viewingState, firmPortal, resetFieldCache } from '../src/jobs.js';
import { JOB_KEY, makeJob } from '../src/hints.js';
import { PIN_KEY } from '../src/logic.js';

const P = '10235';
const DESK = { serviceDeskId: '46', names: { 57: 'Tessmere Air', 56: 'Tarnfield Plumbing & Heating', 52: 'Orrinwell Partners' } };
const ME = 'acc-judge';
// The Organizations field of the fake site: found by its type, its name is in another language.
const ORG_FIELD = 'customfield_10002';

function fakeJira() {
  const s = { issues: new Map(), members: { 57: ['acc-tech'], 56: [], 52: [] }, hidden: new Set(), unindexed: new Set(), log: [], jql: [], clock: 0, appFetched: [] };
  const add = (key, {
    project = P, desk = '46', job = makeJob({ orgId: '57', lead: 'FPLAB-156', at: '2026-11-22T03:00:00.000Z' }),
    orgs = job ? [job.orgId] : [], done = false, pin = null, security = null, restriction = null,
  } = {}) => s.issues.set(key, {
    key, id: String(60000 + Number(key.split('-')[1])), project, desk, orgs: orgs.map(String), summary: `Request ${key}`, security, restriction,
    status: done ? { name: 'Done', statusCategory: { key: 'done' } } : { name: 'To Do', statusCategory: { key: 'new' } },
    props: { ...(job ? { [JOB_KEY]: job } : {}), ...(pin ? { [PIN_KEY]: pin } : {}) }, comments: [],
  });
  const byIdOrKey = (k) => (s.issues.has(k) ? k : [...s.issues.keys()].find((key) => s.issues.get(key).id === k));
  const res = (status, body) => ({ ok: status < 300, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  function handle(who, method, url, body) {
    const [p, q = ''] = url.split('?');
    let m;
    if (method === 'POST' && p === '/rest/api/3/issue/bulkfetch') {
      assert.ok(body.issueIdsOrKeys.length <= 100, 'bulk fetch takes at most 100');
      if (who === 'app') s.appFetched.push(...body.issueIdsOrKeys);
      const keys = body.issueIdsOrKeys.map(byIdOrKey).filter((k) => k && (who === 'app' || !s.hidden.has(k)));
      const issues = keys.map((k) => {
        const it = s.issues.get(k);
        // as on a company-managed project: security always comes (null without a level), issuerestriction only when set
        const all = {
          project: { id: it.project }, status: it.status, summary: it.summary, description: null, security: it.security,
          [ORG_FIELD]: it.orgs.map((id) => ({ id, name: `Org ${id}` })), ...(it.restriction ? { issuerestriction: it.restriction } : {}),
        };
        const fields = Object.fromEntries(body.fields.filter((f) => f in all).map((f) => [f, all[f]]));
        const properties = Object.fromEntries(body.properties.filter((pk) => pk in it.props).map((pk) => [pk, it.props[pk]]));
        return { id: it.id, key: k, fields, properties };
      });
      const issueErrors = body.issueIdsOrKeys.filter((k) => !byIdOrKey(k)).map((k) => ({ issueIdsOrKeys: [k], status: 404 }));
      return res(200, { issues, issueErrors });
    }
    if ((m = /^\/rest\/servicedeskapi\/request\/([A-Z]+-\d+)$/.exec(p)) && method === 'GET') {
      assert.equal(who, 'user', 'the portal request is seen as the person');
      const it = s.issues.get(m[1]);
      return it && !s.hidden.has(m[1]) ? res(200, { issueKey: m[1], serviceDeskId: it.desk }) : res(404, { errorMessage: 'no' });
    }
    assert.equal(who, 'app', `${method} ${p} is made as the app`);
    if ((m = /^\/rest\/servicedeskapi\/organization\/(\d+)\/user$/.exec(p))) {
      if (method === 'GET') {
        assert.match(q, /start=\d+&limit=50/);
        return res(200, { values: (s.members[m[1]] || []).map((accountId) => ({ accountId, displayName: 'x' })), isLastPage: true });
      }
      const list = s.members[m[1]] || (s.members[m[1]] = []);
      for (const a of body.accountIds) {
        if (method === 'POST' && !list.includes(a)) list.push(a);
        if (method === 'DELETE' && list.includes(a)) list.splice(list.indexOf(a), 1);
      }
      return res(204);
    }
    if ((m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/comment$/.exec(p)) && method === 'GET') {
      // as Jira reads wiki markup: an escaped character is shown as itself
      return res(200, { comments: s.issues.get(m[1]).comments.map((c) => ({ created: c.created, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: c.body.replace(/\\(.)/g, '$1') }] }] } })) });
    }
    if ((m = /^\/rest\/servicedeskapi\/request\/([A-Z]+-\d+)\/comment$/.exec(p)) && method === 'POST') {
      s.issues.get(m[1]).comments.push({ body: body.body, public: body.public, created: env.now() });
      return res(201, { id: '1' });
    }
    if ((m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/properties\/floorpin\.job$/.exec(p)) && method === 'PUT') {
      if (s.failJob === m[1]) { s.failJob = null; return res(500, { errorMessage: 'boom' }); }
      s.issues.get(m[1]).props[JOB_KEY] = body;
      return res(200, {});
    }
    if (method === 'GET' && p === '/rest/api/3/field') {
      return res(200, [
        { id: 'summary', name: 'Summary', schema: { type: 'string' } },
        { id: ORG_FIELD, name: 'Organisationen', schema: { type: 'array', custom: 'com.atlassian.servicedesk:sd-customer-organizations' } },
      ]);
    }
    if (method === 'POST' && p === '/rest/api/3/search/jql') {
      // only the query of the firm's block: the field by its number, open requests of one project
      s.jql.push(body.jql);
      m = /^project = (\d+) AND cf\[10002\] in \(([\d, ]+)\) AND statusCategory != Done ORDER BY created DESC$/.exec(body.jql);
      assert.ok(m, `fake Jira: unexpected query ${body.jql}`);
      assert.deepEqual(body.fields, ['id']);
      const orgs = m[2].split(', ');
      const hits = [...s.issues.values()].filter((it) => it.project === m[1] && it.status.statusCategory.key !== 'done'
        && it.orgs.some((o) => orgs.includes(o)) && !s.unindexed.has(it.key));
      const from = Number(body.nextPageToken || 0);
      const page = hits.slice(from, from + body.maxResults);
      const more = from + page.length < hits.length;
      return res(200, { issues: page.map((it) => ({ id: it.id })), isLast: !more, ...(more ? { nextPageToken: String(from + page.length) } : {}) });
    }
    if (method === 'GET' && p === `/rest/servicedeskapi/servicedesk/projectId:${P}`) return res(200, { id: '46', projectId: P });
    if (method === 'GET' && p === '/rest/servicedeskapi/servicedesk/46/organization') {
      return res(200, { values: Object.entries(DESK.names).map(([id, name]) => ({ id, name })), isLastPage: true });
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
let minute;
beforeEach(() => {
  j = fakeJira();
  minute = 0;
  env.app = () => j.app;
  env.user = () => j.user;
  // every call of now() is one minute later
  env.now = () => new Date(Date.parse('2026-11-22T04:00:00.000Z') + 60000 * (minute++)).toISOString();
  env.sleep = async () => {};
  resetFieldCache();
  for (const k of ['FPLAB-156', 'FPLAB-157', 'FPLAB-158']) j.add(k);
});

const job = (k) => j.s.issues.get(k).props[JOB_KEY];
const comments = (k) => j.s.issues.get(k).comments.map((c) => [c.body, c.public]);
const G2 = ['FPLAB-158', 'FPLAB-156', 'FPLAB-157'];

test('a person outside the firm cannot mark it done; nothing is written', async () => {
  const r = await markDone(P, { issueKeys: G2 }, ME, DESK);
  assert.deepEqual(r.results.map((x) => [x.key, x.ok, x.error]), [
    ['FPLAB-156', false, 'Only Tessmere Air can mark this done.'],
    ['FPLAB-157', false, 'Only Tessmere Air can mark this done.'],
    ['FPLAB-158', false, 'Only Tessmere Air can mark this done.'],
  ]);
  for (const k of G2) { assert.equal(job(k).state, 'sent'); assert.equal(j.s.issues.get(k).comments.length, 0); }
  // the membership is read once per organization per call
  assert.equal(j.s.log.filter((l) => l.includes('/organization/57/user')).length, 1);
});

test('the full round: view as the firm, done, returned with a reason, done again, confirmed, stop viewing', async () => {
  const record = { orgs: [{ id: '57', name: 'Tessmere Air', role: 'contractor' }, { id: '52', name: 'Orrinwell Partners', role: 'tenant' }] };
  const on = await setViewing(record, '57', ME, true);
  assert.deepEqual([on.firm, on.viewing, on.settled], [{ orgId: '57', name: 'Tessmere Air' }, true, true]);
  assert.deepEqual(j.s.members[57], ['acc-tech', ME]);

  const d1 = await markDone(P, { issueKeys: G2 }, ME, DESK);
  assert.ok(d1.results.every((x) => x.ok && x.job.state === 'done'));
  for (const k of G2) assert.deepEqual(comments(k), [['Tessmere Air marked this done. The building team will check it.', true]]);
  // a repeated call adds nothing
  const again = await markDone(P, { issueKeys: ['FPLAB-156'] }, ME, DESK);
  assert.equal(again.results[0].already, true);
  assert.equal(j.s.issues.get('FPLAB-156').comments.length, 1);

  const back = await teamStep(P, 'return', { issueKeys: G2, note: ' Still warm after 3 pm\n' }, DESK.names);
  assert.ok(back.results.every((x) => x.ok));
  for (const k of G2) {
    assert.equal(job(k).state, 'returned');
    assert.equal(job(k).returns, 1);
    assert.equal(job(k).returnNote, 'Still warm after 3 pm');
    assert.deepEqual(comments(k)[1], ['Returned to Tessmere Air: Still warm after 3 pm', true]);
  }
  const twice = await teamStep(P, 'return', { issueKeys: ['FPLAB-156'] }, DESK.names);
  assert.equal(twice.results[0].already, true);
  assert.equal(job('FPLAB-156').returns, 1);

  // the second round: the same text of "marked done" is a new comment, made after the return
  await markDone(P, { issueKeys: G2 }, ME, DESK);
  for (const k of G2) {
    assert.equal(job(k).state, 'done');
    assert.equal(job(k).returns, 1);
    assert.deepEqual(comments(k).map((c) => c[0]), [
      'Tessmere Air marked this done. The building team will check it.',
      'Returned to Tessmere Air: Still warm after 3 pm',
      'Tessmere Air marked this done. The building team will check it.',
    ]);
  }
  const ok = await teamStep(P, 'confirm', { issueKeys: G2 }, DESK.names);
  assert.ok(ok.results.every((x) => x.ok && x.job.state === 'confirmed' && x.job.confirmedAt));
  for (const k of G2) assert.deepEqual(comments(k)[3], ['Floorpin: confirmed.', false]);
  const late = await markDone(P, { issueKeys: ['FPLAB-157'] }, ME, DESK);
  assert.match(late.results[0].error, /already confirmed/);

  const off = await setViewing(record, '57', ME, false);
  assert.deepEqual([off.firm, off.viewing, off.settled], [{ orgId: '57', name: 'Tessmere Air' }, false, true]);
  assert.deepEqual(j.s.members[57], ['acc-tech']);
  // not a member any more — refused again
  j.add('FPLAB-160');
  assert.match((await markDone(P, { issueKeys: ['FPLAB-160'] }, ME, DESK)).results[0].error, /^Only Tessmere Air/);
});

test('confirming or returning a job not marked done is refused; a return without a reason', async () => {
  const r = await teamStep(P, 'confirm', { issueKeys: ['FPLAB-156'] }, DESK.names);
  assert.equal(r.results[0].ok, false);
  assert.match(r.results[0].error, /FPLAB-156 is not marked done yet/);
  await markDone(P, { issueKeys: ['FPLAB-156'] }, 'acc-tech', DESK);
  await teamStep(P, 'return', { issueKeys: ['FPLAB-156'], note: '   ' }, DESK.names);
  assert.deepEqual(comments('FPLAB-156')[1], ['Returned to Tessmere Air.', true]);
  assert.equal('returnNote' in job('FPLAB-156'), false);
});

test('a reason with wiki markup is posted escaped, and a retry after a failure finds it and adds no second comment', async () => {
  await markDone(P, { issueKeys: ['FPLAB-156'] }, 'acc-tech', DESK);
  j.s.failJob = 'FPLAB-156';
  const note = 'Check the *grille* [vent|https://example.com]';
  assert.equal((await teamStep(P, 'return', { issueKeys: ['FPLAB-156'], note }, DESK.names)).results[0].ok, false);
  assert.equal((await teamStep(P, 'return', { issueKeys: ['FPLAB-156'], note }, DESK.names)).results[0].ok, true);
  assert.deepEqual(comments('FPLAB-156').slice(1), [['Returned to Tessmere Air: Check the \\*grille\\* \\[vent\\|https://example.com\\]', true]]);
  assert.equal(job('FPLAB-156').returnNote, note); // kept as typed; the page shows it as text
});

test('each request is checked: another portal, hidden, another project, not at a firm', async () => {
  j.add('FPLAB-170', { desk: '47' });
  j.add('FPLAB-171');
  j.s.hidden.add('FPLAB-171');
  j.add('FAC-5', { project: '10006' });
  j.add('FPLAB-172', { job: null });
  const r = await markDone(P, { issueKeys: ['FPLAB-170', 'FPLAB-171', 'FAC-5', 'FPLAB-172', 'FPLAB-156'] }, 'acc-tech', DESK);
  const by = Object.fromEntries(r.results.map((x) => [x.key, x]));
  for (const k of ['FPLAB-170', 'FPLAB-171', 'FAC-5']) assert.match(by[k].error, /not a request of this portal you can see/);
  assert.match(by['FPLAB-172'].error, /not at a firm/);
  assert.equal(by['FPLAB-156'].ok, true);
  for (const k of ['FPLAB-170', 'FPLAB-171', 'FAC-5', 'FPLAB-172']) assert.equal(j.s.issues.get(k).comments.length, 0);
  await assert.rejects(markDone(P, { issueKeys: [] }, 'acc-tech', DESK), /Choose the requests/);
  await assert.rejects(markDone(P, { issueKeys: Array.from({ length: 11 }, (_, i) => `FPLAB-${i + 1}`) }, 'acc-tech', DESK), /At most 10/);
  await assert.rejects(teamStep(P, 'confirm', { issueKeys: ['FPLAB-1', 'FPLAB-1'] }, DESK.names), /listed twice/);
  j.s.hidden.add('FPLAB-157');
  assert.match((await teamStep(P, 'confirm', { issueKeys: ['FPLAB-157'] }, DESK.names)).results[0].error, /not a request of this project you can see/);
  j.add('FAC-6', { project: '10006', job: { ...makeJob({ orgId: '57', lead: 'FAC-6', at: '2026-11-22T03:00:00.000Z' }), state: 'done' } });
  assert.match((await teamStep(P, 'confirm', { issueKeys: ['FAC-6'] }, DESK.names)).results[0].error, /not a request of this project you can see/);
  assert.equal(j.s.issues.get('FAC-6').props[JOB_KEY].state, 'done');
});

test('Mark done: every request is first read as the person; only those they see in this portal are read as the app', async () => {
  j.add('FPLAB-170', { desk: '47' });
  j.add('FPLAB-171');
  j.s.hidden.add('FPLAB-171');
  const r = await markDone(P, { issueKeys: ['FPLAB-170', 'FPLAB-171', 'FPLAB-156'] }, 'acc-tech', DESK);
  assert.deepEqual(r.results.map((x) => [x.key, x.ok]), [['FPLAB-156', true], ['FPLAB-170', false], ['FPLAB-171', false]]);
  assert.deepEqual(j.s.appFetched, ['FPLAB-156']);
  const firstApp = j.s.log.findIndex((l) => l.startsWith('app '));
  const lastUser = j.s.log.map((l) => l.startsWith('user ')).lastIndexOf(true);
  assert.ok(lastUser < firstApp, 'no call as the app before the person\'s view of every request');
  // nothing the person sees here: nothing is read as the app at all
  j.s.log.length = 0;
  j.s.appFetched.length = 0;
  const none = await markDone(P, { issueKeys: ['FPLAB-170', 'FPLAB-171'] }, 'acc-tech', DESK);
  assert.ok(none.results.every((x) => /not a request of this portal you can see/.test(x.error)));
  assert.deepEqual(j.s.log, ['user GET /rest/servicedeskapi/request/FPLAB-170', 'user GET /rest/servicedeskapi/request/FPLAB-171']);
});

test('after a failure half way the next call finishes without a second comment', async () => {
  j.s.failJob = 'FPLAB-156';
  const first = await markDone(P, { issueKeys: ['FPLAB-156'] }, 'acc-tech', DESK);
  assert.equal(first.results[0].ok, false);
  assert.equal(job('FPLAB-156').state, 'sent');
  const second = await markDone(P, { issueKeys: ['FPLAB-156'] }, 'acc-tech', DESK);
  assert.equal(second.results[0].ok, true);
  assert.equal(job('FPLAB-156').state, 'done');
  assert.equal(j.s.issues.get('FPLAB-156').comments.length, 1);
});

test('View as waits until the list of the organization shows the change, at most 15 s', async () => {
  const record = { orgs: [{ id: '57', name: 'Tessmere Air', role: 'contractor' }] };
  // the list catches up on the third read
  let reads = 0;
  const realApp = j.app;
  env.app = () => ({
    async requestJira(route, opts = {}) {
      const url = route.value_;
      if ((opts.method || 'GET') === 'GET' && /\/organization\/57\/user/.test(url) && (reads += 1) < 3) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ values: [{ accountId: 'acc-tech' }], isLastPage: true }) };
      }
      return realApp.requestJira(route, opts);
    },
  });
  const slept = [];
  env.sleep = async (ms) => { slept.push(ms); };
  const r = await setViewing(record, '57', ME, true);
  assert.equal(r.settled, true);
  assert.deepEqual(slept, [1000, 1000]);
  // never catches up: gives up after 15 waits and says so
  env.app = () => ({
    async requestJira(route, opts = {}) {
      if ((opts.method || 'GET') === 'GET') return { ok: true, status: 200, text: async () => JSON.stringify({ values: [], isLastPage: true }) };
      return realApp.requestJira(route, opts);
    },
  });
  slept.length = 0;
  const late = await setViewing(record, '57', ME, true);
  assert.deepEqual([late.viewing, late.settled, slept.length], [true, false, 15]);
});

test('View as: only a contractor organization the sample created; the state lists the sample firms', async () => {
  const record = { orgs: [{ id: '57', name: 'Tessmere Air', role: 'contractor' }, { id: '52', name: 'Orrinwell Partners', role: 'tenant' }], reusedOrgs: [{ id: '60', name: 'Old Firm', role: 'contractor' }] };
  await assert.rejects(setViewing(record, '52', ME, true), /Only a firm of the sample building/);
  await assert.rejects(setViewing(record, '60', ME, true), /Only a firm of the sample building/);
  await assert.rejects(setViewing(null, '57', ME, true), /Only a firm of the sample building/);
  await assert.rejects(setViewing(record, '57', '', true), /signed-in user/);
  assert.deepEqual(j.s.members[52], []);
  assert.deepEqual(await viewingState(record, ME), { firms: [{ orgId: '57', name: 'Tessmere Air', viewing: false }] });
  await setViewing(record, '57', ME, true);
  assert.deepEqual(await viewingState(record, ME), { firms: [{ orgId: '57', name: 'Tessmere Air', viewing: true }] });
});

// ——— The firm's block in the portal (firmPortal) ———
const BUILDING = {
  v: 1,
  plansIssue: 'FPLAB-9',
  floors: [{ id: 'f4', name: 'Level 4', order: 0, plan: { attachmentId: '10107', w: 2000, h: 1250 }, labels: [] }],
  trades: [{ kind: 'hvac', orgId: '57' }, { kind: 'plumbing', orgId: '56' }],
};
const AT = '2026-11-22T03:00:00.000Z';
const record = (issues) => async () => ({ issues });
const portal = (accountId, loadRecord = record([]), loadRecent) => firmPortal(P, '46', accountId, BUILDING, loadRecord, loadRecent);
// the lines the call writes to the log
async function logged(fn) {
  const lines = [];
  const orig = console.log;
  console.log = (...a) => { lines.push(a.join(' ')); };
  try { return [await fn(), lines]; } finally { console.log = orig; }
}
const shown = (r) => r.rows.map((x) => x.key).sort();
const reads = () => j.s.log.filter((l) => /bulkfetch|search\/jql/.test(l));

test('the portal: a member of the firm sees the requests sent to it, not those of another firm', async () => {
  j.s.members[57].push(ME);
  j.s.members[56].push('acc-plumber');
  j.add('FPLAB-156', { pin: { v: 1, floor: 'f4', x: 0.5, y: 0.25 } });
  j.add('FPLAB-160', { job: makeJob({ orgId: '56', lead: 'FPLAB-160', at: AT }) }); // another firm, in the sample record
  j.add('FPLAB-161', { job: makeJob({ orgId: '56', lead: 'FPLAB-161', at: AT }), orgs: ['56', '57'] }); // another firm's, shared with both
  j.add('FPLAB-9', { orgs: ['57'] }); // the plans' request
  const r = await portal(ME, record(['FPLAB-160', 'FPLAB-9']));
  assert.deepEqual(r.firms, [{ orgId: '57', name: 'Tessmere Air' }]);
  assert.deepEqual(shown(r), ['FPLAB-156', 'FPLAB-157', 'FPLAB-158']);
  assert.deepEqual(r.rows.find((x) => x.key === 'FPLAB-156'), {
    key: 'FPLAB-156', summary: 'Request FPLAB-156', status: { name: 'To Do', group: 'todo' }, pin: { floor: 'f4', x: 0.5, y: 0.25 },
    job: { orgId: '57', state: 'sent', lead: 'FPLAB-156', at: AT, returnedAt: null, returnNote: null },
  });
  assert.deepEqual([r.floors, r.portalId], [[{ id: 'f4', name: 'Level 4', w: 2000, h: 1250 }], '46']);
  // the search: the field by its number, the person's firm only; every request read as the app
  assert.deepEqual(j.s.jql, [`project = ${P} AND cf[10002] in (57) AND statusCategory != Done ORDER BY created DESC`]);
  assert.ok(reads().length && reads().every((l) => l.startsWith('app ')));
  // the other firm sees its own
  const other = await portal('acc-plumber', record(['FPLAB-160']));
  assert.deepEqual(other.firms, [{ orgId: '56', name: 'Tarnfield Plumbing & Heating' }]);
  assert.deepEqual(shown(other), ['FPLAB-160', 'FPLAB-161']);
});

test('the portal: not a member of a firm — nothing, and no request is read', async () => {
  let loaded = 0;
  let recentLoaded = 0;
  const rec = async () => { loaded += 1; return { issues: ['FPLAB-156'] }; };
  const fresh = async () => { recentLoaded += 1; return ['FPLAB-157']; };
  assert.deepEqual(await portal(ME, rec, fresh), { firms: [] });
  assert.deepEqual(await portal('', rec, fresh), { firms: [] });
  assert.deepEqual(await firmPortal(P, '46', 'acc-tech', { ...BUILDING, trades: [] }, rec, fresh), { firms: [] });
  assert.deepEqual([reads(), loaded, recentLoaded], [[], 0, 0]);
  // a member of a firm with nothing sent to it: no block either
  j.s.members[56].push(ME);
  assert.deepEqual((await portal(ME, rec)).firms, []);
});

test('the portal: a request whose Organizations field no longer holds the firm is not shown, even from the sample record', async () => {
  j.s.members[57].push(ME);
  const g2 = record(['FPLAB-156', 'FPLAB-157', 'FPLAB-158']);
  j.s.issues.get('FPLAB-157').orgs = ['65']; // the building team took the firm out of the request
  assert.deepEqual(shown(await portal(ME, g2)), ['FPLAB-156', 'FPLAB-158']);
  j.s.issues.get('FPLAB-156').orgs = [];
  j.s.issues.get('FPLAB-158').orgs = ['56'];
  assert.deepEqual((await portal(ME, g2)).firms, []);
});

test('the portal: a sample request the search does not see yet is shown; a key gone from the site is skipped; closed or moved — not shown', async () => {
  j.s.members[57].push(ME);
  for (const k of ['FPLAB-156', 'FPLAB-157', 'FPLAB-158']) j.s.unindexed.add(k);
  j.add('FPLAB-159', { done: true });
  j.add('FAC-7', { project: '10006' });
  const rec = record(['FPLAB-156', 'FPLAB-157', 'FPLAB-158', 'FPLAB-999', 'FPLAB-159', 'FAC-7']);
  assert.deepEqual(shown(await portal(ME, rec)), ['FPLAB-156', 'FPLAB-157', 'FPLAB-158']);
  // the search alone does not see them yet
  assert.deepEqual((await portal(ME, async () => null)).firms, []);
  // found both ways — each request once
  j.s.unindexed.clear();
  assert.deepEqual(shown(await portal(ME, rec)), ['FPLAB-156', 'FPLAB-157', 'FPLAB-158']);
});

test('the portal: a request of the last half hour the search does not see yet is shown by its key, and the log counts it', async () => {
  j.s.members[57].push(ME);
  j.add('FPLAB-163', { job: makeJob({ orgId: '57', lead: 'FPLAB-163', at: AT }) });
  j.s.unindexed.add('FPLAB-163');
  const [r, lines] = await logged(() => portal(ME, record([]), async () => ['FPLAB-163']));
  assert.deepEqual(shown(r), ['FPLAB-156', 'FPLAB-157', 'FPLAB-158', 'FPLAB-163']);
  assert.deepEqual(lines, ['[floorpin] firm: 1 new request(s) read by key ahead of the search']);
  // without the recent keys the block does not have it: the test tells the two apart
  assert.deepEqual(shown(await portal(ME, record([]))), ['FPLAB-156', 'FPLAB-157', 'FPLAB-158']);
});

test('the portal: a recent key is not shown without a job, at another firm, without the firm in the field, of another project, closed or the plans\' request', async () => {
  j.s.members[57].push(ME);
  j.add('FPLAB-170', { job: null, orgs: ['57'] });
  j.add('FPLAB-171', { job: makeJob({ orgId: '56', lead: 'FPLAB-171', at: AT }), orgs: ['56', '57'] });
  j.add('FPLAB-172', { orgs: ['52'] });
  j.add('FAC-7', { project: '10006' });
  j.add('FPLAB-173', { done: true });
  j.add('FPLAB-9', { orgs: ['57'] }); // the plans' request
  const keys = ['FPLAB-170', 'FPLAB-171', 'FPLAB-172', 'FAC-7', 'FPLAB-173', 'FPLAB-9'];
  for (const k of keys) j.s.unindexed.add(k);
  const [r, lines] = await logged(() => portal(ME, record([]), async () => [...keys, 'not a key', null]));
  assert.deepEqual(shown(r), ['FPLAB-156', 'FPLAB-157', 'FPLAB-158']);
  assert.deepEqual(lines, []);
  // each was read, and only the well-formed keys
  assert.ok(keys.every((k) => j.s.appFetched.includes(k)));
  assert.ok(!j.s.appFetched.includes('not a key'));
});

test('the portal: a request from both the search and the recent keys is one row, and the log is silent', async () => {
  j.s.members[57].push(ME);
  const [r, lines] = await logged(() => portal(ME, record(['FPLAB-157']), async () => ['FPLAB-156', 'FPLAB-157']));
  assert.deepEqual(r.rows.map((x) => x.key).sort(), ['FPLAB-156', 'FPLAB-157', 'FPLAB-158']);
  assert.deepEqual(lines, []);
});

test('the portal: a request at the firm with an issue security level or an issue restriction is not shown', async () => {
  j.s.members[57].push(ME);
  j.add('FPLAB-160', { security: { id: '10000', name: 'Staff only' } });
  j.add('FPLAB-161', { restriction: { issuerestrictions: { projectrole: [{ id: '10002' }] }, shouldDisplay: true } });
  j.add('FPLAB-162', { restriction: { issuerestrictions: {}, shouldDisplay: true } });
  // the fake site returns only the fields the bulk fetch names: security and issuerestriction are asked for
  const r = await portal(ME, record(['FPLAB-160', 'FPLAB-161']));
  assert.deepEqual(shown(r), ['FPLAB-156', 'FPLAB-157', 'FPLAB-158', 'FPLAB-162']);
  assert.deepEqual(r.firms, [{ orgId: '57', name: 'Tessmere Air' }]);
  // only restricted requests at the firm — no block
  for (const k of ['FPLAB-156', 'FPLAB-157', 'FPLAB-158', 'FPLAB-162']) j.s.issues.get(k).security = { id: '10000' };
  assert.deepEqual((await portal(ME, record(['FPLAB-160', 'FPLAB-161']))).firms, []);
});

test('the portal: the search is read page by page, at most 500 requests, read in chunks of 100', async () => {
  j.s.members[57].push(ME);
  for (let n = 200; n < 320; n += 1) j.add(`FPLAB-${n}`);
  assert.equal((await portal(ME, async () => null)).rows.length, 123);
  for (let n = 320; n < 720; n += 1) j.add(`FPLAB-${n}`);
  assert.equal((await portal(ME, async () => null)).rows.length, 500);
});
