// The firm's side of a job: states and their steps, progress of a job, the firm's jobs for the portal, returns in the
// last 90 days, comment texts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  jobStep, cleanNote, stateSince, doneComment, CONFIRM_COMMENT, returnComment, notMemberText, jobProgress, progressLine,
  withProgress, firmReturns, returnsLine, firmJobs, isMember, NOTE_MAX, wikiText, wikiDone, wikiReturn, requestJobRows,
  jobPagePath, wikiJob,
} from '../src/firm.js';
import { readJob, makeJob, jobsList } from '../src/hints.js';

const T0 = '2026-11-21T03:06:45.000Z';
const T1 = '2026-11-22T04:00:00.000Z';
const T2 = '2026-11-22T05:00:00.000Z';
const sent = () => makeJob({ orgId: '57', lead: 'FPLAB-156', at: T0 });

test('marking done: the firm only, from sent or returned; again — nothing to write; never over a confirmed one', () => {
  const s = sent();
  assert.deepEqual(jobStep(s, 'done', { now: T1, member: true }), { job: { ...s, state: 'done', doneAt: T1 } });
  assert.deepEqual(jobStep(s, 'done', { now: T1, member: false }), { refused: 'not-member' });
  assert.deepEqual(jobStep(s, 'done', { now: T1 }), { refused: 'not-member' });
  const done = jobStep(s, 'done', { now: T1, member: true }).job;
  assert.deepEqual(jobStep(done, 'done', { now: T2, member: true }), { already: true });
  const confirmed = jobStep(done, 'confirm', { now: T2 }).job;
  assert.deepEqual(jobStep(confirmed, 'done', { now: T2, member: true }), { refused: 'is already confirmed' });
  // a member check is made for every call, also when the request is done already
  assert.deepEqual(jobStep(done, 'done', { now: T2, member: false }), { refused: 'not-member' });
});

test('confirming and returning: only a job marked done; a return counts and keeps the reason as text', () => {
  const s = sent();
  assert.deepEqual(jobStep(s, 'confirm', { now: T1 }), { refused: 'is not marked done yet' });
  assert.deepEqual(jobStep(s, 'return', { now: T1, note: 'x' }), { refused: 'is not marked done yet' });
  const done = { ...s, state: 'done', doneAt: T1 };
  assert.deepEqual(jobStep(done, 'confirm', { now: T2 }), { job: { ...done, state: 'confirmed', confirmedAt: T2 } });
  const back = jobStep(done, 'return', { now: T2, note: '  Still warm\nin the edit suite  ' }).job;
  assert.deepEqual(back, { ...done, state: 'returned', returns: 1, returnedAt: T2, returnNote: 'Still warm in the edit suite' });
  assert.deepEqual(jobStep(back, 'return', { now: T2, note: 'again' }), { already: true });
  assert.deepEqual(jobStep(back, 'confirm', { now: T2 }), { refused: 'is not marked done yet' });
  // back with the firm: it marks it done again, the count stays; the second return has no reason
  const again = jobStep(back, 'done', { now: '2026-11-22T06:00:00.000Z', member: true }).job;
  assert.equal(again.state, 'done');
  assert.equal(again.returns, 1);
  const second = jobStep(again, 'return', { now: '2026-11-22T07:00:00.000Z', note: '   ' }).job;
  assert.equal(second.returns, 2);
  assert.equal('returnNote' in second, false);
  const ok = jobStep(jobStep(second, 'done', { now: T2, member: true }).job, 'confirm', { now: T2 }).job;
  assert.equal(ok.state, 'confirmed');
  assert.deepEqual(jobStep(ok, 'confirm', { now: T2 }), { already: true });
  assert.deepEqual(jobStep(ok, 'return', { now: T2 }), { refused: 'is already confirmed' });
  assert.deepEqual(jobStep(null, 'done', { member: true }), { refused: 'is not at a firm' });
  assert.deepEqual(jobStep(s, 'resolve', {}), { refused: 'cannot be changed this way' });
});

test('the reason of a return: text on one line, at most 200 characters', () => {
  assert.equal(cleanNote('a\u0000b\u202ec\td\r\ne'), 'a b c d e');
  assert.equal(cleanNote('<b>hot</b> & [x](y)'), '<b>hot</b> & [x](y)'); // kept as text; the page shows it as text
  assert.equal(cleanNote('y'.repeat(300)).length, NOTE_MAX);
  for (const empty of ['', '   ', '\n\t', null, undefined, 5, {}]) assert.equal(cleanNote(empty), null);
});

test('stateSince: the moment of the present state, so a new round gets its own comment', () => {
  assert.equal(stateSince(sent()), T0);
  assert.equal(stateSince({ ...sent(), state: 'done', doneAt: T1 }), T1);
  assert.equal(stateSince({ ...sent(), state: 'returned', doneAt: T1, returnedAt: T2 }), T2);
  assert.equal(stateSince({ ...sent(), state: 'confirmed', confirmedAt: T2 }), T2);
  assert.equal(stateSince({ ...sent(), state: 'done' }), T0); // no time — from the sending
});

test('wiki markup in a firm name or a reason is posted escaped; a backslash goes in as a slash', () => {
  assert.equal(wikiText('Check the *supply grille* and {noformat} [the vent|https://example.com] _again_ 3-4 pm (y) a!b #5'),
    'Check the \\*supply grille\\* and \\{noformat\\} \\[the vent\\|https://example.com\\] \\_again\\_ 3\\-4 pm \\(y\\) a\\!b \\#5');
  assert.equal(wikiText('C:\\temp ^x^ ~y~ +z+ ??c??'), 'C:/temp \\^x\\^ \\~y\\~ \\+z\\+ \\?\\?c\\?\\?');
  assert.equal(wikiText('Tarnfield Plumbing & Heating'), 'Tarnfield Plumbing & Heating');
  assert.equal(wikiReturn('A*B Air', 'too *hot*'), 'Returned to A\\*B Air: too \\*hot\\*');
  assert.equal(wikiReturn('Tessmere Air', null), 'Returned to Tessmere Air.');
  assert.equal(wikiDone('A_B'), 'A\\_B marked this done. The building team will check it.');
  // the internal comment of a request sent to a firm: only the firm's name is escaped
  assert.equal(wikiJob('FPLAB-51', ['FPLAB-51'], 'A*B [Air|https://example.com]'), 'Floorpin: sent to A\\*B \\[Air\\|https://example.com\\].');
  assert.equal(wikiJob('FPLAB-54', ['FPLAB-44', 'FPLAB-54'], 'A_B', 'FPLAB-44'), 'Floorpin: one job for A\\_B together with FPLAB-44. Lead request: FPLAB-44.');
  assert.equal(wikiJob('FPLAB-44', ['FPLAB-44'], 'Tarnfield Plumbing & Heating', 'FPLAB-44', 'FPLAB-45'),
    'Floorpin: sent to Tarnfield Plumbing & Heating. Possible repeat of FPLAB-45 (done).');
});

test('comment texts', () => {
  assert.equal(doneComment('Tessmere Air'), 'Tessmere Air marked this done. The building team will check it.');
  assert.equal(CONFIRM_COMMENT, 'Floorpin: confirmed.');
  assert.equal(returnComment('Tessmere Air', 'Still warm after 3 pm'), 'Returned to Tessmere Air: Still warm after 3 pm');
  assert.equal(returnComment('Tessmere Air', null), 'Returned to Tessmere Air.');
  assert.equal(notMemberText('Tessmere Air'), 'Only Tessmere Air can mark this done.');
});

test('readJob keeps the times and the reason of the firm side, and drops what is not text', () => {
  const v = { ...sent(), state: 'returned', returns: 1, doneAt: T1, returnedAt: T2, returnNote: 'Still warm', confirmedAt: 5 };
  assert.deepEqual(readJob(v), { ...sent(), state: 'returned', returns: 1, doneAt: T1, returnedAt: T2, returnNote: 'Still warm' });
  assert.equal(readJob({ ...v, returnNote: 'z'.repeat(250) }).returnNote.length, 200);
  assert.equal('returnNote' in readJob({ ...v, returnNote: { html: '<b>' } }), false);
});

test('progress of a job: N of M done, check when all are done, back with the firm while one is returned', () => {
  assert.deepEqual(jobProgress(['sent', 'sent', 'sent']), {
    state: 'sent', done: 0, total: 3, counts: { sent: 3, done: 0, confirmed: 0, returned: 0 }, canCheck: false, canMarkDone: true,
  });
  const some = jobProgress(['done', 'done', 'done', 'sent', 'sent']);
  assert.equal(progressLine(some), '3 of 5 done');
  assert.equal(some.canCheck, false);
  const all = jobProgress(['done', 'done', 'done']);
  assert.equal(all.state, 'done');
  assert.equal(all.canCheck, true);
  assert.equal(all.canMarkDone, false);
  assert.equal(progressLine(all), '3 of 3 done');
  assert.equal(jobProgress(['confirmed', 'done']).canCheck, true); // one confirmed from its pin card, one to check
  assert.equal(jobProgress(['confirmed', 'confirmed']).state, 'confirmed');
  assert.equal(progressLine(jobProgress(['confirmed', 'confirmed'])), 'Confirmed');
  const back = jobProgress(['returned', 'done', 'done']);
  assert.equal(back.state, 'returned');
  assert.equal(back.canCheck, false);
  assert.equal(back.canMarkDone, true);
  assert.equal(progressLine(back), 'Returned · 2 of 3 done');
  assert.equal(jobProgress([]).state, 'sent');
});

const row = (key, job, extra = {}) => ({ key, summary: `Request ${key}`, status: { name: 'To Do', group: 'todo' }, pin: null, job, ...extra });

test('jobs of the plan page carry their progress', () => {
  const rows = [
    row('FPLAB-156', { ...sent(), state: 'done' }), row('FPLAB-157', { ...sent(), state: 'done' }), row('FPLAB-158', sent()),
    row('FPLAB-150', makeJob({ orgId: '53', lead: 'FPLAB-150', at: T0 })),
  ];
  const list = withProgress(jobsList(rows, { 57: 'Tessmere Air', 53: 'Kellbright Electrical' }), rows);
  assert.deepEqual(list.map((j) => [j.text, j.status]), [
    ['Job sent to Kellbright Electrical · 1 request', '0 of 1 done'],
    ['Job sent to Tessmere Air · 3 requests', '2 of 3 done'],
  ]);
});

test('returns of a firm are counted by job: one return of a job of three requests is one return', () => {
  const now = Date.parse('2026-11-22T06:00:00.000Z');
  const step = (rs, action, at) => rs.map((r) => row(r.key, jobStep(r.job, action, { now: at, member: true }).job));
  const g2 = ['FPLAB-216', 'FPLAB-217', 'FPLAB-218'].map((k) => row(k, makeJob({ orgId: '88', lead: 'FPLAB-216', at: T0 })));
  const once = step(step(g2, 'done', T1), 'return', T1);
  assert.deepEqual(once.map((r) => r.job.returns), [1, 1, 1]);
  assert.equal(firmReturns(once, '88', now), 1);
  assert.equal(returnsLine(firmReturns(once, '88', now)), '1 return in the last 90 days');
  // the same job returned again
  const twice = step(step(once, 'done', T2), 'return', T2);
  assert.equal(firmReturns(twice, '88', now), 2);
  // after the first return one request of the job is returned again from its pin: the job's most, not the first or least
  const again = step(once, 'done', T2).map((r) => (r.key === 'FPLAB-217' ? row(r.key, jobStep(r.job, 'return', { now: T2 }).job) : r));
  assert.deepEqual(again.map((r) => r.job.returns), [1, 2, 1]);
  assert.equal(firmReturns(again, '88', now), 2);
  // one request of another job returned once — one more
  const other = step(step([row('FPLAB-220', makeJob({ orgId: '88', lead: 'FPLAB-220', at: T0 }))], 'done', T1), 'return', T1);
  assert.equal(firmReturns([...twice, ...other], '88', now), 3);
  // open and finished rows of the same requests: each request once, the job once
  assert.equal(firmReturns([...twice, ...other, ...twice], '88', now), 3);
  // requests without a lead are jobs of their own
  const solo = (key) => row(key, { ...readJob({ v: 1, orgId: '88', state: 'returned', returns: 1, at: T0 }), returnedAt: T2 });
  assert.equal(firmReturns([solo('FPLAB-230'), solo('FPLAB-231')], '88', now), 2);
  // a return older than 90 days is not counted, also inside a job with a recent one
  const old = '2026-08-23T05:00:00.000Z';
  const aged = (key, returns, returnedAt) => row(key, { ...makeJob({ orgId: '88', lead: 'FPLAB-240', at: T0 }), state: 'returned', returns, returnedAt });
  assert.equal(firmReturns([aged('FPLAB-240', 2, old), aged('FPLAB-241', 2, old)], '88', now), 0);
  assert.equal(firmReturns([aged('FPLAB-240', 3, old), aged('FPLAB-241', 1, T2)], '88', now), 1);
});

test('returns of a firm: the sum over its jobs, open and finished, returned in the last 90 days', () => {
  const now = Date.parse('2026-11-22T05:00:00.000Z');
  const ret = (key, returns, returnedAt, orgId = '57') => row(key, { ...makeJob({ orgId, lead: key, at: T0 }), state: 'returned', returns, returnedAt });
  const open = [ret('FPLAB-156', 2, T2), ret('FPLAB-157', 1, '2026-08-25T05:00:00.000Z'), row('FPLAB-158', sent()), ret('FPLAB-160', 3, T2, '53')];
  const closed = [ret('FPLAB-140', 1, '2026-08-24T06:00:00.000Z'), ret('FPLAB-141', 1, '2026-08-24T04:00:00.000Z'), ret('FPLAB-156', 2, T2)];
  // 2 (FPLAB-156, counted once) + 1 (FPLAB-157, 89 days) + 1 (FPLAB-140, just inside 90 days); FPLAB-141 is older
  assert.equal(firmReturns([...open, ...closed], '57', now), 4);
  assert.equal(firmReturns([...open, ...closed], '53', now), 3);
  assert.equal(firmReturns([...open, ...closed], '99', now), 0);
  assert.equal(firmReturns([ret('FPLAB-1', 1, 'not a date')], '57', now), 0);
  assert.equal(returnsLine(0), null);
  assert.equal(returnsLine(1), '1 return in the last 90 days');
  assert.equal(returnsLine(4), '4 returns in the last 90 days');
});

const floors = [
  { id: 'f2', name: 'Level 2', order: 1, plan: { w: 2000, h: 1250 } },
  { id: 'f3', name: 'Level 3', order: 2, plan: { w: 2000, h: 1250 } },
  { id: 'f4', name: 'Level 4', order: 3, plan: { w: 2000, h: 1250 } },
];
const pin = (floor) => ({ v: 1, floor, x: 0.5, y: 0.5 });

test('the firm\'s jobs in the portal: one per lead request, its floors and the day it was sent, others left out', () => {
  const j1 = (state, extra = {}) => ({ ...makeJob({ orgId: '56', lead: 'FPLAB-135', at: T0 }), state, ...extra });
  const rows = [
    row('FPLAB-155', j1('sent'), { pin: pin('f4') }), row('FPLAB-135', j1('sent'), { pin: pin('f2') }),
    row('FPLAB-145', j1('done'), { pin: pin('f3') }), row('FPLAB-146', j1('sent'), { pin: pin('f3') }), row('FPLAB-154', j1('sent'), { pin: pin('f4') }),
    row('FPLAB-150', makeJob({ orgId: '56', lead: 'FPLAB-150', at: '2026-11-22T01:00:00.000Z' }), { pin: pin('f3') }),
    row('FPLAB-156', sent(), { pin: pin('f4') }), // another firm
    row('FPLAB-160', null, { pin: pin('f4') }), // not sent
  ];
  const jobs = firmJobs(rows, '56', floors);
  assert.deepEqual(jobs.map((j) => j.lead), ['FPLAB-135', 'FPLAB-150']);
  const [g1, single] = jobs;
  assert.deepEqual(g1.keys, ['FPLAB-135', 'FPLAB-145', 'FPLAB-146', 'FPLAB-154', 'FPLAB-155']);
  assert.deepEqual(g1.floors, ['f2', 'f3', 'f4']);
  assert.equal(g1.line, '5 requests · Levels 2, 3 and 4 · sent 21 Nov');
  assert.equal(g1.status, '1 of 5 done');
  assert.deepEqual(g1.markKeys, ['FPLAB-135', 'FPLAB-146', 'FPLAB-154', 'FPLAB-155']);
  assert.equal(single.line, '1 request · Level 3 · sent 22 Nov');
  assert.equal(firmJobs(rows, '57', floors)[0].line, '1 request · Level 4 · sent 21 Nov');
  assert.deepEqual(firmJobs(rows, '99', floors), []);
});

test('the firm\'s job when it is back with the firm, marked done, and confirmed', () => {
  const j = (state, extra = {}) => ({ ...sent(), state, ...extra });
  const back = firmJobs([
    row('FPLAB-156', j('returned', { returns: 1, returnedAt: T1, returnNote: 'Older reason' }), { pin: pin('f4') }),
    row('FPLAB-157', j('returned', { returns: 1, returnedAt: T2, returnNote: 'Still warm after 3 pm' }), { pin: pin('f4') }),
    row('FPLAB-158', j('done', { doneAt: T1 }), { pin: pin('f4') }),
  ], '57', floors)[0];
  assert.equal(back.status, 'Returned by the building team · 1 of 3 done');
  assert.equal(back.returnNote, 'Still warm after 3 pm');
  assert.deepEqual(back.markKeys, ['FPLAB-156', 'FPLAB-157']);
  const done = firmJobs(['FPLAB-156', 'FPLAB-157'].map((k) => row(k, j('done'), { pin: pin('f4') })), '57', floors)[0];
  assert.equal(done.status, 'Marked done · the building team will check it');
  assert.deepEqual(done.markKeys, []);
  assert.equal(done.returnNote, null);
  const ok = firmJobs(['FPLAB-156'].map((k) => row(k, j('confirmed'), { pin: pin('f4') })), '57', floors)[0];
  assert.equal(ok.status, 'Confirmed by the building team');
  // a job of more than 10 requests is marked 10 at a time
  const many = Array.from({ length: 12 }, (_, i) => row(`FPLAB-${200 + i}`, sent(), { pin: pin('f2') }));
  assert.equal(firmJobs(many, '57', floors)[0].markKeys.length, 10);
});

test('the job of a request in the portal: the rows of its firm and its lead request only; a job of one request — none', () => {
  const g2 = (lead = 'FPLAB-186') => makeJob({ orgId: '57', lead, at: T0 });
  const rows = [
    row('FPLAB-186', g2(), { pin: pin('f4') }), row('FPLAB-187', { ...g2(), state: 'done' }, { pin: pin('f4') }),
    row('FPLAB-188', g2(), { pin: pin('f3') }),
    row('FPLAB-190', g2('FPLAB-190'), { pin: pin('f4') }), // another job of the same firm, of one request
    row('FPLAB-191', makeJob({ orgId: '56', lead: 'FPLAB-186', at: T0 }), { pin: pin('f4') }), // another firm
    row('FPLAB-192', null, { pin: pin('f4') }), // not sent
  ];
  for (const key of ['FPLAB-186', 'FPLAB-187', 'FPLAB-188']) {
    assert.deepEqual(requestJobRows(rows, key).map((r) => r.key), ['FPLAB-186', 'FPLAB-187', 'FPLAB-188'], key);
  }
  assert.equal(requestJobRows(rows, 'FPLAB-190'), null); // its job is this request alone
  assert.equal(requestJobRows(rows, 'FPLAB-191'), null); // the only request of its firm's job
  assert.equal(requestJobRows(rows, 'FPLAB-192'), null); // not at a firm
  assert.equal(requestJobRows(rows, 'FPLAB-999'), null); // not among the rows
  assert.equal(requestJobRows(undefined, 'FPLAB-186'), null); // portalJobs without rows: not in the firm
  assert.equal(requestJobRows([], 'FPLAB-186'), null);
  // a request with no lead is the lead of its own job
  const own = [row('FPLAB-200', { ...g2(), lead: undefined }), row('FPLAB-201', g2('FPLAB-200')), row('FPLAB-202', g2())];
  assert.deepEqual(requestJobRows(own, 'FPLAB-201').map((r) => r.key), ['FPLAB-200', 'FPLAB-201']);
});

test('"View as" and "Open the portal" open the portal page of the lead request of the job at the button', () => {
  const g2 = makeJob({ orgId: '57', lead: 'FPLAB-187', at: T0 });
  const rows = ['FPLAB-186', 'FPLAB-187', 'FPLAB-188'].map((k) => row(k, g2));
  const [job] = jobsList(rows, { 57: 'Tessmere Air' });
  assert.equal(jobPagePath('/servicedesk/customer/portal/46', job), '/servicedesk/customer/portal/46/FPLAB-187');
  assert.equal(jobPagePath('/servicedesk/customer/portal/5', { lead: 'FAC-331' }), '/servicedesk/customer/portal/5/FAC-331');
  assert.equal(jobPagePath('/servicedesk/customer/portal/46', null), '/servicedesk/customer/portal/46');
});

test('a job whose lead request is not among its requests (it did not go to the firm, or is closed): the link goes to the first request of the job; the job stays one', () => {
  const g2 = makeJob({ orgId: '57', lead: 'FPLAB-187', at: T0 });
  // FPLAB-187 was not sent (Jira refused it), its two neighbours went with it as the lead
  const rows = ['FPLAB-189', 'FPLAB-188'].map((k) => row(k, g2));
  const [job] = jobsList(rows, { 57: 'Tessmere Air' });
  assert.deepEqual([job.lead, job.keys, job.page], ['FPLAB-187', ['FPLAB-188', 'FPLAB-189'], 'FPLAB-188']);
  assert.equal(jobPagePath('/servicedesk/customer/portal/46', job), '/servicedesk/customer/portal/46/FPLAB-188');
  // the lead request is closed: the plan page no longer lists it, the link goes to an open one
  const closed = { ...row('FPLAB-187', g2), status: { name: 'Done', group: 'done' } };
  const [open] = jobsList([closed, ...rows], { 57: 'Tessmere Air' });
  assert.deepEqual([open.keys, open.page], [['FPLAB-188', 'FPLAB-189'], 'FPLAB-188']);
  // an ordinary job: the lead request
  const [plain] = jobsList(['FPLAB-188', 'FPLAB-187'].map((k) => row(k, g2)), { 57: 'Tessmere Air' });
  assert.equal(plain.page, 'FPLAB-187');
  assert.equal(jobPagePath('/servicedesk/customer/portal/46', plain), '/servicedesk/customer/portal/46/FPLAB-187');
  // the firm's view in the portal: the same job, the same page
  const [firm] = firmJobs(rows.map((r) => ({ ...r, pin: pin('f4') })), '57', floors);
  assert.deepEqual([firm.lead, firm.keys, firm.page], ['FPLAB-187', ['FPLAB-188', 'FPLAB-189'], 'FPLAB-188']);
  assert.equal(firmJobs(['FPLAB-187', 'FPLAB-188'].map((k) => row(k, g2, { pin: pin('f4') })), '57', floors)[0].page, 'FPLAB-187');
});

test('isMember: the account of the call among the users of the organization', () => {
  const users = [{ accountId: 'a1' }, null, { accountId: 'b2' }];
  assert.equal(isMember(users, 'b2'), true);
  assert.equal(isMember(users, 'c3'), false);
  assert.equal(isMember(users, ''), false);
  assert.equal(isMember(null, 'a1'), false);
  assert.equal(isMember([{ name: 'no account id' }], undefined), false); // a call without an account is nobody
});
