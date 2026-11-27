import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  kindByWords, adfText, readKind, readJob, makeJob, effectiveKind, placeClusters, groupHints, floorList, joinAnd,
  firmFor, jobsList, warrantyUntil, warrantyNote, addMonths, formatDate, repeatsOf, repeatText, repeatFirm, jobComment,
  withOrg, jobRequestError, jobIssueProblem, floorsLinked, floorGeometry, KINDS, TRADE_WORDS, SOURCE_LINE, isRestricted,
  toPlanRow,
} from '../src/hints.js';
import { PIN_KEY, FORM_PIN_KEY } from '../src/logic.js';

const data = JSON.parse(readFileSync(new URL('../sample/marrowby-house.json', import.meta.url), 'utf8'));
const FLOOR_OF = { L2: 'f2', L3: 'f3', L4: 'f4' };
const ORG = { tarnfield: '37', kellbright: '36', tessmere: '38', quarrow: '39', ferrimond: '40', paneworth: '41' };
const ORG_NAMES = Object.fromEntries(data.organizations.filter((o) => ORG[o.id]).map((o) => [ORG[o.id], o.name]));

// The sample building as the loader stores it (floors f2–f4 after the user's own "Level 3" f1).
function sampleBuilding(names = {}) {
  return {
    v: 1,
    handover: '2026-01-20',
    warrantyMonths: 12,
    trades: data.settings.trades.map((t) => ({ kind: t.kind, orgId: t.org ? ORG[t.org] : null })),
    floors: data.floors.map((f) => ({
      id: FLOOR_OF[f.id], name: names[f.id] || f.name, order: f.order, plan: { attachmentId: '1', w: f.plan.w, h: f.plan.h }, labels: f.labels,
    })),
  };
}

// A sample request as a page row; its kind is set by a person to expectedKind unless words are wanted.
function rowOf(i, { words = false } = {}) {
  const floor = data.floors.find((f) => f.id === i.floor);
  const room = floor.rooms.find((r) => r.id === i.room);
  return {
    key: i.id,
    summary: i.summary,
    status: { name: i.state, group: i.state === 'done' ? 'done' : i.state === 'in_progress' ? 'progress' : 'todo' },
    pin: { v: 1, floor: FLOOR_OF[i.floor], x: i.x, y: i.y, near: room.label },
    kind: words ? null : { v: 1, kind: i.expectedKind, by: 'user', at: null },
    words: kindByWords(i.summary, i.description),
    job: null,
  };
}

const rows = (opts) => data.issues.map((i) => rowOf(i, opts));
const open = (rs) => rs.filter((r) => r.status.group !== 'done');
const closed = (rs) => rs.filter((r) => r.status.group === 'done');
const keysOf = (hints) => hints.map((h) => h.keys);

test('kindByWords: the trade with most distinct words wins; none or a draw gives no kind; other is never guessed', () => {
  assert.deepEqual(kindByWords('Tap dripping in the kitchen', 'The sink tap drips all night'), { kind: 'plumbing', words: ['tap', 'dripping', 'sink', 'drips'] });
  assert.deepEqual(kindByWords('Light flickering', ''), { kind: 'electrical', words: ['light', 'flickering'] });
  assert.deepEqual(kindByWords('Something is wrong', 'Please have a look'), { kind: null, words: [] });
  assert.deepEqual(kindByWords('Window by the door', ''), { kind: null, words: [] }); // glazing 1, joinery 1
  assert.equal(kindByWords('WATER everywhere', null).kind, 'plumbing');
  assert.ok(!('other' in TRADE_WORDS));
  for (const k of Object.keys(TRADE_WORDS)) assert.ok(KINDS.includes(k));
});

test('the trade words are general words, not phrases from the sample texts', () => {
  for (const list of Object.values(TRADE_WORDS)) for (const w of list) assert.match(w, /^[a-z]+$/);
});

test('adfText: plain text of a description, blocks apart, at most 600 characters', () => {
  const doc = { type: 'doc', version: 1, content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'First line.' }, { type: 'hardBreak' }, { type: 'text', text: 'Second' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Next paragraph.' }] },
  ] };
  assert.equal(adfText(doc), 'First line. Second Next paragraph.');
  assert.equal(adfText({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(900) }] }] }).length, 600);
  assert.equal(adfText(null), '');
  assert.equal(adfText('  plain  text '), 'plain text');
});

test('floorpin.kind and floorpin.job are read strictly', () => {
  assert.deepEqual(readKind({ v: 1, kind: 'hvac', by: 'user', at: '2026-11-20T12:00:00Z' }), { v: 1, kind: 'hvac', by: 'user', at: '2026-11-20T12:00:00Z' });
  for (const bad of [null, {}, { v: 1, kind: 'roofing', by: 'user' }, { v: 2, kind: 'hvac', by: 'user' }, { v: 1, kind: 'hvac', by: 'someone' }]) assert.equal(readKind(bad), null);
  const job = makeJob({ orgId: 37, lead: 'FPLAB-44', at: 'now' });
  assert.deepEqual(job, { v: 1, orgId: '37', state: 'sent', returns: 0, at: 'now', lead: 'FPLAB-44' });
  assert.deepEqual(readJob(job), job);
  assert.deepEqual(readJob(makeJob({ orgId: '39', lead: 'FPLAB-46', repeatOf: 'FPLAB-45', at: 'now' })).repeatOf, 'FPLAB-45');
  for (const bad of [null, { v: 1, orgId: 37, state: 'sent' }, { v: 1, orgId: '37', state: 'lost' }, { v: 1, orgId: 'x', state: 'sent' }]) assert.equal(readJob(bad), null);
  // the lead request and the earlier one of a repeat are taken only as request keys (the lead goes into a portal path)
  for (const odd of ['../../../secure/admin', 'FPLAB-44/../x', 'https://example.com', 'fplab-44', 'FPLAB-01', 'FPLAB-', ' FPLAB-44', 7]) {
    const read = readJob({ ...job, lead: odd, repeatOf: odd });
    assert.equal('lead' in read || 'repeatOf' in read, false, String(odd));
    assert.equal(read.orgId, '37');
  }
});

test('a restricted request: an issue security level, or an issue restriction with a role in it; any other form is not', () => {
  // as Jira answers on a company-managed service project with no levels (27 Nov): security null, no issuerestriction
  assert.equal(isRestricted({ summary: 'x', security: null }), false);
  assert.equal(isRestricted({ security: { id: '10000', name: 'Staff only' } }), true);
  assert.equal(isRestricted({ issuerestriction: { issuerestrictions: {}, shouldDisplay: true } }), false);
  assert.equal(isRestricted({ issuerestriction: { issuerestrictions: { projectrole: [{ id: '10002' }] } } }), true);
  assert.equal(isRestricted({ issuerestriction: { issuerestrictions: { projectrole: [] }, shouldDisplay: false } }), false);
  for (const odd of [undefined, null, {}, { summary: 'x' }, { security: 'Staff only' }, { security: [] }, { issuerestriction: null },
    { issuerestriction: { issuerestrictions: null } }, { issuerestriction: { issuerestrictions: [{ id: '1' }] } }, { issuerestriction: 'x' }]) {
    assert.equal(isRestricted(odd), false, JSON.stringify(odd));
  }
  const issue = (fields) => ({ key: 'MH-01', fields: { summary: 'Leak', status: { name: 'Open', statusCategory: { key: 'new' } }, ...fields }, properties: {} });
  assert.equal(toPlanRow(issue({ security: null })).restricted, false);
  assert.equal(toPlanRow(issue({})).restricted, false);
  assert.equal(toPlanRow(issue({ security: { id: '10000' } })).restricted, true);
});

test('effectiveKind: the property first, then keywords, else none', () => {
  assert.deepEqual(effectiveKind({ kind: { kind: 'glazing', by: 'user' }, words: { kind: 'plumbing', words: ['wet'] } }), { kind: 'glazing', by: 'user' });
  assert.deepEqual(effectiveKind({ kind: null, words: { kind: 'plumbing', words: ['wet'] } }), { kind: 'plumbing', by: 'words', words: ['wet'] });
  assert.deepEqual(effectiveKind({ kind: null, words: { kind: null, words: [] } }), { kind: null, by: null });
});

test('sample: exactly two groups — G1 by riser R2 on three floors, G2 in the south-west corner of Level 4', () => {
  const b = sampleBuilding();
  const hints = groupHints(open(rows()), b, ORG_NAMES);
  assert.deepEqual(keysOf(hints), [['MH-01', 'MH-11', 'MH-12', 'MH-20', 'MH-21'], ['MH-22', 'MH-23', 'MH-24']]);
  const [g1, g2] = hints;
  assert.equal(g1.kind, 'plumbing');
  assert.deepEqual(g1.floors, ['f2', 'f3', 'f4']);
  assert.equal(g1.anchor, 'MH-01');
  assert.equal(g1.title, '5 open plumbing requests around one spot on Levels 2, 3 and 4');
  assert.equal(g1.line, 'They may share one cause. One job for Tarnfield Plumbing & Heating instead of 5 call-outs.');
  assert.deepEqual(g1.firm, { orgId: '37', name: 'Tarnfield Plumbing & Heating' });
  assert.ok(g1.basis.some((x) => x.text === 'MH-11 · Level 3 · Kitchen 3E · Damp patch on kitchen wall'), JSON.stringify(g1.basis));
  assert.equal(g1.notIncluded[0].text, 'Not included: MH-13 Light out above the kitchen counter — electrical');
  assert.ok(!g1.notIncluded.some((x) => x.key === 'MH-14'));
  assert.equal(g1.source, SOURCE_LINE);
  assert.equal(g2.kind, 'hvac');
  assert.deepEqual(g2.floors, ['f4']);
  assert.equal(g2.title, '3 open HVAC requests close together on Level 4');
  assert.equal(g2.firm.name, 'Tessmere Air');
  assert.ok(g2.notIncluded.length <= 3);
});

test('sample by keywords only: G2 is found by the rules at once, G1 is not (two of five texts name water)', () => {
  const hints = groupHints(open(rows({ words: true })), sampleBuilding(), ORG_NAMES);
  assert.deepEqual(keysOf(hints), [['MH-22', 'MH-23', 'MH-24']]);
});

test('floor names in the title: one first word — said once in the plural; otherwise names in full', () => {
  assert.equal(floorList(['Level 2', 'Level 3', 'Level 4']), 'Levels 2, 3 and 4');
  assert.equal(floorList(['Level 2', 'Level 3 (sample)', 'Level 4']), 'Levels 2, 3 (sample) and 4');
  assert.equal(floorList(['Ground floor', 'Level 2', 'Roof']), 'Ground floor, Level 2 and Roof');
  assert.equal(floorList(['Floor 1', 'Floor 2']), 'Floors 1 and 2');
  assert.equal(joinAnd(['A']), 'A');
  const hints = groupHints(open(rows()), sampleBuilding({ L3: 'Level 3 (sample)' }), ORG_NAMES);
  assert.equal(hints[0].title, '5 open plumbing requests around one spot on Levels 2, 3 (sample) and 4');
  assert.ok(hints[0].basis.some((x) => x.text.startsWith('MH-11 · Level 3 (sample) · Kitchen 3E')));
});

test('mutations: a closed, re-kinded, already sent or moved request drops out of G1', () => {
  const b = sampleBuilding();
  const g1 = (rs) => groupHints(open(rs), b, ORG_NAMES).find((h) => h.kind === 'plumbing');
  const edit = (fn) => rows().map((r) => (r.key === 'MH-12' ? fn(r) : r));
  const four = ['MH-01', 'MH-11', 'MH-20', 'MH-21'];
  assert.deepEqual(g1(edit((r) => ({ ...r, status: { name: 'Done', group: 'done' } }))).keys, four);
  const other = g1(edit((r) => ({ ...r, kind: { v: 1, kind: 'joinery', by: 'user' } })));
  assert.deepEqual(other.keys, four);
  assert.ok(other.notIncluded.some((x) => x.text.endsWith('— joinery') && x.key === 'MH-12'));
  const unset = g1(edit((r) => ({ ...r, kind: null, words: { kind: null, words: [] } })));
  assert.ok(unset.notIncluded.some((x) => x.key === 'MH-12' && x.reason === 'kind not set'));
  assert.deepEqual(g1(edit((r) => ({ ...r, job: makeJob({ orgId: '37', lead: 'MH-12', at: 'x' }) }))).keys, four);
  assert.deepEqual(g1(edit((r) => ({ ...r, pin: { ...r.pin, x: 0.9, y: 0.2 } }))).keys, four);
  // two left — no group at all
  const two = rows().map((r) => (['MH-12', 'MH-11', 'MH-01'].includes(r.key) ? { ...r, status: { name: 'Done', group: 'done' } } : r));
  assert.equal(g1(two), undefined, 'MH-20 and MH-21 alone are not a group');
});

test('mutations: no link across floors with plans of other proportions, or across floors that are not next to each other', () => {
  const b = sampleBuilding();
  const odd = { ...b, floors: b.floors.map((f) => (f.id === 'f3' ? { ...f, plan: { ...f.plan, h: 1400 } } : f)) };
  const geo = floorGeometry(odd.floors);
  assert.equal(floorsLinked('f2', 'f3', geo), false);
  assert.equal(floorsLinked('f2', 'f4', floorGeometry(b.floors)), false);
  assert.equal(floorsLinked('f2', 'f3', floorGeometry(b.floors)), true);
  const plumbing = (bb) => groupHints(open(rows()), bb, ORG_NAMES).filter((h) => h.kind === 'plumbing').map((h) => h.keys);
  // Level 3 of other proportions: L2 and L4 are no longer next to a floor of the same plan, MH-11/12 alone on L3
  assert.deepEqual(plumbing(odd), []);
  // Level 3 removed from the building: Level 2 and Level 4 are next to each other by order, still one group of three
  const noL3 = { ...b, floors: b.floors.filter((f) => f.id !== 'f3') };
  assert.deepEqual(plumbing(noL3), [['MH-01', 'MH-20', 'MH-21']]);
  // a floor without requests between Level 3 and Level 4: they are not next to each other any more
  const gap = { ...b, floors: [...b.floors, { id: 'f9', name: 'Mezzanine', order: 3.5, plan: { attachmentId: '9', w: 2000, h: 1250 }, labels: [] }] };
  assert.equal(floorsLinked('f3', 'f4', floorGeometry(gap.floors)), false);
  assert.deepEqual(plumbing(gap), [['MH-01', 'MH-11', 'MH-12']]);
});

test('placeClusters: connected sets of two or more around one spot, ordered by key', () => {
  const b = sampleBuilding();
  const clusters = placeClusters(open(rows()), b.floors);
  const withG1 = clusters.find((c) => c.some((r) => r.key === 'MH-11'));
  assert.deepEqual(withG1.map((r) => r.key), ['MH-01', 'MH-11', 'MH-12', 'MH-13', 'MH-20', 'MH-21']);
  assert.ok(clusters.every((c) => c.length > 1));
  assert.ok(!clusters.flat().some((r) => r.key === 'MH-02'), 'closed requests are not passed in');
  assert.deepEqual(placeClusters([{ key: 'X-1', pin: { floor: 'nope', x: 0, y: 0 } }], b.floors), []);
});

test('firm by the trade table; names from the organizations of the service project', () => {
  const b = sampleBuilding();
  assert.deepEqual(firmFor('electrical', b, ORG_NAMES), { orgId: '36', name: 'Kellbright Electrical' });
  assert.equal(firmFor('cleaning', b, ORG_NAMES), null);
  assert.equal(firmFor('plumbing', { trades: [] }, ORG_NAMES), null);
  assert.equal(firmFor('plumbing', b, {}), null, 'organization gone from the project — no firm');
});

test('warranty: handover + months; only fit-out kinds while it runs; no dates — no note', () => {
  const b = sampleBuilding();
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(warrantyUntil(b), '2027-01-20');
  assert.equal(formatDate('2027-01-20'), '20 Jan 2027');
  assert.equal(warrantyNote('joinery', b, '2026-11-20'), 'Fit-out warranty runs until 20 Jan 2027. This may be covered: check before ordering paid work.');
  assert.equal(warrantyNote('glazing', b, '2027-01-20') !== null, true);
  assert.equal(warrantyNote('decorating', b, '2027-01-21'), null);
  assert.equal(warrantyNote('plumbing', b, '2026-11-20'), null);
  assert.equal(warrantyNote('joinery', { ...b, handover: undefined }, '2026-11-20'), null);
  assert.equal(warrantyNote('joinery', { ...b, warrantyMonths: 0 }, '2026-11-20'), null);
});

test('sample: one possible repeat — MH-03 at the spot of MH-02; MH-10 is not a repeat of MH-27 on another floor', () => {
  const b = sampleBuilding();
  const all = rows();
  const reps = repeatsOf(open(all), closed(all), b);
  assert.deepEqual(reps, { 'MH-03': { of: 'MH-02', orgId: null } });
  const firm = repeatFirm(reps['MH-03'], 'joinery', b, ORG_NAMES);
  assert.equal(repeatText('MH-02', firm), 'Possible repeat of MH-02 (done) at the same spot. Consider returning it to Quarrow Joinery.');
  // by keywords alone the repeat is found too
  const w = rows({ words: true });
  assert.deepEqual(Object.keys(repeatsOf(open(w), closed(w), b)), ['MH-03']);
  // another kind, another floor, farther than 0.03 — no repeat
  const far = all.map((r) => (r.key === 'MH-03' ? { ...r, pin: { ...r.pin, x: r.pin.x + 0.04 } } : r));
  assert.deepEqual(repeatsOf(open(far), closed(far), b), {});
  const kind = all.map((r) => (r.key === 'MH-03' ? { ...r, kind: { v: 1, kind: 'glazing', by: 'user' } } : r));
  assert.deepEqual(repeatsOf(open(kind), closed(kind), b), {});
  // a finished job sent through Floorpin returns to the same firm
  const sent = closed(all).map((r) => (r.key === 'MH-02' ? { ...r, job: makeJob({ orgId: '39', lead: 'MH-02', at: 'x' }) } : r));
  assert.deepEqual(repeatsOf(open(all), sent, b)['MH-03'], { of: 'MH-02', orgId: '39' });
});

test('jobs list: one line per job, the lead first; done requests leave it', () => {
  const job = (lead) => makeJob({ orgId: '37', lead, at: 'x' });
  const rs = [
    { key: 'MH-11', status: { group: 'todo' }, job: job('MH-01') },
    { key: 'MH-01', status: { group: 'todo' }, job: job('MH-01') },
    { key: 'MH-08', status: { group: 'todo' }, job: { ...makeJob({ orgId: '36', lead: 'MH-08', at: 'x' }) } },
    { key: 'MH-20', status: { group: 'done' }, job: job('MH-01') },
    { key: 'MH-30', status: { group: 'todo' }, job: null },
  ];
  const list = jobsList(rs, ORG_NAMES);
  assert.deepEqual(list.map((j) => j.text), ['Job sent to Tarnfield Plumbing & Heating · 2 requests', 'Job sent to Kellbright Electrical · 1 request']);
  assert.deepEqual(list[0].keys, ['MH-01', 'MH-11']);
});

test('sending a job: the tenant stays in Organizations, the comment names the others and the lead', () => {
  assert.deepEqual(withOrg([{ id: '32', name: 'Orrinwell Partners' }], '37'), { changed: true, ids: [32, 37] });
  assert.deepEqual(withOrg([{ id: '32' }, { id: '37' }], '37'), { changed: false, ids: [32, 37] });
  assert.deepEqual(withOrg(null, '37'), { changed: true, ids: [37] });
  const keys = ['MH-01', 'MH-11', 'MH-12'];
  assert.equal(jobComment('MH-11', keys, 'Tarnfield Plumbing & Heating', 'MH-01'),
    'Floorpin: one job for Tarnfield Plumbing & Heating together with MH-01, MH-12. Lead request: MH-01.');
  assert.equal(jobComment('MH-08', ['MH-08'], 'Kellbright Electrical', 'MH-08'), 'Floorpin: sent to Kellbright Electrical.');
  assert.equal(jobComment('MH-03', ['MH-03'], 'Quarrow Joinery', 'MH-03', 'MH-02'), 'Floorpin: sent to Quarrow Joinery. Possible repeat of MH-02 (done).');
});

test('sending a job: what the page may ask for, and which requests can go', () => {
  const b = sampleBuilding();
  assert.equal(jobRequestError({ issueKeys: ['FPLAB-51'], orgId: '36' }, b), null);
  assert.match(jobRequestError({ issueKeys: [], orgId: '36' }, b), /Choose/);
  assert.match(jobRequestError({ issueKeys: Array.from({ length: 11 }, (_, i) => `FPLAB-${i + 1}`), orgId: '36' }, b), /at most 10/);
  assert.match(jobRequestError({ issueKeys: ['FPLAB-51', 'FPLAB-51'], orgId: '36' }, b), /twice/);
  assert.match(jobRequestError({ issueKeys: ['fplab-1'], orgId: '36' }, b), /Unknown/);
  assert.match(jobRequestError({ issueKeys: ['FPLAB-51'], orgId: '32' }, b), /trade table/);
  assert.match(jobRequestError({ issueKeys: ['FPLAB-51', 'FPLAB-52'], orgId: '36', repeatOf: 'FPLAB-45' }, b), /one request/);
  const issue = (over = {}) => ({
    key: 'FPLAB-51',
    fields: { project: { id: '10235' }, status: { statusCategory: { key: 'new' } }, ...over.fields },
    properties: over.properties || { [PIN_KEY]: { v: 1, floor: 'f2', x: 0.5, y: 0.5 } },
  });
  assert.equal(jobIssueProblem(issue(), '10235', 'FPLAB-9'), null);
  assert.equal(jobIssueProblem(issue({ properties: { [FORM_PIN_KEY]: { fields: [{ key: 'pin', value: { v: 1, floor: 'f2', x: 0.5, y: 0.5 } }], isValid: true } } }), '10235', 'FPLAB-9'), null);
  assert.match(jobIssueProblem(issue({ properties: {} }), '10235', 'FPLAB-9'), /no pin/);
  assert.match(jobIssueProblem(issue({ fields: { status: { statusCategory: { key: 'done' } } } }), '10235', 'FPLAB-9'), /done/);
  assert.match(jobIssueProblem(issue({ fields: { project: { id: '10006' } } }), '10235', 'FPLAB-9'), /not a request/);
  assert.match(jobIssueProblem({ ...issue(), key: 'FPLAB-9' }, '10235', 'FPLAB-9'), /not a request/);
});

test('basis: a pin without a place name is named by the room it is in; a stored place name stays as it is', () => {
  const b = sampleBuilding();
  b.floors = b.floors.map((f) => ({ ...f, rooms: data.floors.find((d) => FLOOR_OF[d.id] === f.id).rooms }));
  // three plumbing requests in 3.07 Open plan on Level 3, by the WC wall: the nearest label is the WC's
  const at = (key, x, y, near) => ({
    key, summary: `Leak ${key}`, status: { name: 'To Do', group: 'todo' }, pin: { v: 1, floor: 'f3', x, y, ...(near ? { near } : {}) },
    kind: { v: 1, kind: 'plumbing', by: 'user', at: null }, words: { kind: null, words: [] }, job: null,
  });
  const [g] = groupHints([at('FPLAB-1', 0.298, 0.399), at('FPLAB-2', 0.31, 0.41), at('FPLAB-3', 0.3, 0.42, 'WC')], b, ORG_NAMES);
  assert.deepEqual(g.basis.map((x) => x.text), [
    'FPLAB-1 · Level 3 · 3.07 Open plan · Leak FPLAB-1',
    'FPLAB-2 · Level 3 · 3.07 Open plan · Leak FPLAB-2',
    'FPLAB-3 · Level 3 · WC · Leak FPLAB-3',
  ]);
});
