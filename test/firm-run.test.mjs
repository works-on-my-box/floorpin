// The firm's side on Jira in memory (env of src/jobs.js): marked done by a member only, from the portal it is seen in;
// confirmed (internal comment) or returned (public comment, returns + 1) by the building team; nothing twice on a
// repeated call, a new round gets its own comment; "View as" only for a sample contractor firm.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { env, markDone, teamStep, setViewing, viewingState } from '../src/jobs.js';
import { JOB_KEY, makeJob } from '../src/hints.js';

const P = '10235';
const DESK = { serviceDeskId: '46', names: { 57: 'Tessmere Air', 56: 'Tarnfield Plumbing & Heating', 52: 'Orrinwell Partners' } };
const ME = 'acc-judge';

function fakeJira() {
  const s = { issues: new Map(), members: { 57: ['acc-tech'], 56: [], 52: [] }, hidden: new Set(), log: [], clock: 0 };
  const add = (key, { project = P, desk = '46', job = makeJob({ orgId: '57', lead: 'FPLAB-156', at: '2026-11-22T03:00:00.000Z' }) } = {}) => s.issues.set(key, {
    project, desk, status: { name: 'To Do', statusCategory: { key: 'new' } }, props: job ? { [JOB_KEY]: job } : {}, comments: [],
  });
  const res = (status, body) => ({ ok: status < 300, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  function handle(who, method, url, body) {
    const [p, q = ''] = url.split('?');
    let m;
    if (method === 'POST' && p === '/rest/api/3/issue/bulkfetch') {
      const issues = body.issueIdsOrKeys.filter((k) => s.issues.has(k) && (who === 'app' || !s.hidden.has(k))).map((k) => {
        const it = s.issues.get(k);
        const properties = Object.fromEntries(body.properties.filter((pk) => pk in it.props).map((pk) => [pk, it.props[pk]]));
        return { key: k, fields: { project: { id: it.project }, status: it.status }, properties };
      });
      return res(200, { issues, issueErrors: [] });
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
