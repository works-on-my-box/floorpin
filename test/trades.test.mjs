// The "Firms" window of an own building (setTrades in src/index.js → tradesChange in src/hints.js): who may save
// the trade table, when the sample holds it, which organizations are accepted, and what the suggestions of an own
// floor get from it. The sample loaded and removed brings the own table back (withSample / withoutSample).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  tradesChange, tradesInputError, groupHints, jobRequestError, firmFor, KINDS, FIRMS_NOT_ADMIN, FIRMS_SAMPLE,
  FIRMS_NOT_SERVICE, tradesRefusal,
} from '../src/hints.js';
import { withSample, withoutSample } from '../src/sample.js';
import { withFloor } from '../src/logic.js';

const data = JSON.parse(readFileSync(new URL('../sample/marrowby-house.json', import.meta.url), 'utf8'));

const ADMIN = { browse: true, edit: true, admin: true };
const AGENT = { browse: true, edit: true, admin: false }; // edits requests, not a project administrator
const NAMES = { 51: 'Brightline Plumbing', 52: 'Copperfield Electric', 53: 'Northgate Cleaning' };

// An own building: one floor of the user's, no sample, no trade table yet.
const own = () => withFloor({ v: 1, plansIssue: 'FAC-1', floors: [] }, { name: 'Level 5', attachmentId: '900', w: 2000, h: 1250 }).building;
const all = (pick) => KINDS.map((kind) => ({ kind, orgId: pick[kind] || '' }));
const save = (over = {}) => tradesChange({ perms: ADMIN, service: true, sample: null, building: own(), orgNames: NAMES, rows: all({ plumbing: '51', electrical: '52' }), ...over });

test('a project administrator of a service project saves the firms: only kinds with a firm, in the order of the kinds', () => {
  const b = own();
  const r = tradesChange({
    perms: ADMIN, service: true, sample: undefined, building: b, orgNames: NAMES,
    rows: [{ kind: 'cleaning', orgId: '53' }, { kind: 'plumbing', orgId: '51' }, { kind: 'hvac', orgId: '' }, { kind: 'other', orgId: null }, { kind: 'glazing' }],
  });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.building.trades, [{ kind: 'plumbing', orgId: '51' }, { kind: 'cleaning', orgId: '53' }]);
  assert.deepEqual(r.building.floors, b.floors, 'the floors stay');
  assert.equal(r.building.plansIssue, 'FAC-1');
  assert.equal(r.building.lastFloorNo, b.lastFloorNo);
  // saved again with "No firm" everywhere — the table is empty, not the old one
  const cleared = tradesChange({ perms: ADMIN, service: true, sample: null, building: r.building, orgNames: NAMES, rows: all({}) });
  assert.deepEqual(cleared.building.trades, []);
});

test('someone who is not a project administrator is refused, as are someone without access and a project that is not a service project', () => {
  const agent = save({ perms: AGENT });
  assert.deepEqual(agent, { error: { code: 'no-admin', message: FIRMS_NOT_ADMIN } });
  assert.equal(FIRMS_NOT_ADMIN, 'Only a project administrator can choose the firms.');
  assert.equal(save({ perms: { browse: false, edit: false, admin: true } }).error.code, 'no-access');
  assert.equal(save({ perms: null }).error.code, 'no-access');
  assert.deepEqual(save({ service: false }), { error: { code: 'not-service', message: FIRMS_NOT_SERVICE } });
  // the refusal comes before the rows are read: a bad table gets the same answer
  assert.equal(save({ perms: AGENT, rows: 'nonsense' }).error.code, 'no-admin');
});

test('who may save is decided from the person\'s permissions and the project alone, before the organizations are read', () => {
  assert.equal(tradesRefusal({ perms: ADMIN, service: true }), null);
  assert.deepEqual(tradesRefusal({ perms: AGENT, service: true }), { error: { code: 'no-admin', message: FIRMS_NOT_ADMIN } });
  assert.equal(tradesRefusal({ perms: { browse: false, admin: true }, service: true }).error.code, 'no-access');
  assert.equal(tradesRefusal({ perms: null, service: true }).error.code, 'no-access');
  assert.deepEqual(tradesRefusal({ perms: ADMIN, service: false }), { error: { code: 'not-service', message: FIRMS_NOT_SERVICE } });
  // the same refusals as saving gives with everything read
  for (const over of [{ perms: AGENT }, { perms: null }, { service: false }]) {
    assert.deepEqual(tradesRefusal({ perms: ADMIN, service: true, ...over }), save(over));
  }
});

test('while the sample is loaded — its record in any state — the firms are not changed', () => {
  for (const state of ['loading', 'loaded', 'removing']) {
    const r = save({ sample: { v: 1, state, issues: [] } });
    assert.deepEqual(r, { error: { code: 'sample-loaded', message: FIRMS_SAMPLE } }, state);
  }
  assert.equal(FIRMS_SAMPLE, 'The sample building sets the firms while it is loaded. Remove the sample to choose your own.');
  assert.equal(save({ sample: null }).error, undefined, 'no record — the table is saved');
});

test('an organization that is not linked to this service project is refused', () => {
  const msg = 'This organization is not linked to this service project.';
  for (const orgId of ['99', '0', '051', ' 51', 'abc', '51; 52', 51, true, {}]) {
    const r = save({ rows: [{ kind: 'plumbing', orgId }] });
    assert.deepEqual(r.error, { code: 'bad-input', message: msg }, String(orgId));
  }
  assert.equal(tradesInputError([{ kind: 'plumbing', orgId: '51' }], {}), msg, 'no organizations at the moment of saving');
  assert.equal(tradesInputError([{ kind: 'plumbing', orgId: '51' }], null), msg);
  assert.equal(tradesInputError([{ kind: 'plumbing', orgId: 'constructor' }], NAMES), msg);
  assert.equal(tradesInputError([{ kind: 'plumbing', orgId: '51' }], NAMES), null);
});

test('a kind of work listed twice, an unknown kind, more than eight rows or not a list are refused', () => {
  const err = (rows) => save({ rows }).error;
  assert.deepEqual(err([{ kind: 'plumbing', orgId: '51' }, { kind: 'plumbing', orgId: '52' }]), { code: 'bad-input', message: 'A kind of work is listed twice.' });
  assert.deepEqual(err([{ kind: 'plumbing', orgId: '' }, { kind: 'plumbing', orgId: '' }]), { code: 'bad-input', message: 'A kind of work is listed twice.' });
  assert.deepEqual(err([{ kind: 'roofing', orgId: '51' }]), { code: 'bad-input', message: 'Unknown kind of work.' });
  assert.equal(err([...all({}), { kind: 'plumbing', orgId: '' }]).message, 'Choose firms for at most 8 kinds of work.');
  for (const rows of [undefined, null, 'plumbing', { kind: 'plumbing', orgId: '51' }, [null], ['plumbing']]) {
    assert.deepEqual(err(rows), { code: 'bad-input', message: 'The firms are not valid.' }, JSON.stringify(rows));
  }
});

test('own table → sample → removal → own table', () => {
  const mine = save().building;
  assert.deepEqual(mine.trades, [{ kind: 'plumbing', orgId: '51' }, { kind: 'electrical', orgId: '52' }]);
  const orgIds = { tarnfield: '37', kellbright: '36', tessmere: '38', quarrow: '39', ferrimond: '40', paneworth: '41' };
  const loaded = withSample(mine, data, { attachments: { L2: '1', L3: '2', L4: '3' }, orgIds, now: new Date('2026-11-27T05:00:00Z') });
  assert.equal(loaded.building.trades.find((t) => t.kind === 'plumbing').orgId, '37', 'the sample table while it is loaded');
  assert.deepEqual(loaded.settingsBefore.trades, mine.trades);
  const record = { state: 'loaded', floorIds: loaded.floorIds, settingsBefore: loaded.settingsBefore };
  // while it is loaded the window does not change the table
  assert.equal(tradesChange({ perms: ADMIN, service: true, sample: record, building: loaded.building, orgNames: NAMES, rows: all({}) }).error.code, 'sample-loaded');
  const back = withoutSample(loaded.building, record).building;
  assert.deepEqual(back.trades, mine.trades, 'the own table is back after the removal');
  assert.deepEqual(back.floors.map((f) => f.id), mine.floors.map((f) => f.id));
  // the record is gone after the removal: the table can be changed again
  const again = tradesChange({ perms: ADMIN, service: true, sample: null, building: back, orgNames: NAMES, rows: all({ plumbing: '53' }) });
  assert.deepEqual(again.building.trades, [{ kind: 'plumbing', orgId: '53' }]);
});

test('a building without a table before the sample has none after the removal', () => {
  const b = own();
  const orgIds = { tarnfield: '37', kellbright: '36', tessmere: '38', quarrow: '39', ferrimond: '40', paneworth: '41' };
  const loaded = withSample(b, data, { attachments: { L2: '1', L3: '2', L4: '3' }, orgIds, now: new Date('2026-11-27T05:00:00Z') });
  const back = withoutSample(loaded.building, { floorIds: loaded.floorIds, settingsBefore: loaded.settingsBefore }).building;
  assert.equal('trades' in back, false);
});

test('after saving, three plumbing requests close together on an own floor name the firm and can go as one job', () => {
  const pins = [[0.40, 0.40], [0.42, 0.41], [0.41, 0.43]];
  const rows = pins.map(([x, y], i) => ({
    key: `FAC-${600 + i}`, summary: `Leak ${i + 1}`, status: { name: 'Open', group: 'todo' },
    pin: { v: 1, floor: 'f1', x, y }, kind: { v: 1, kind: 'plumbing', by: 'user', at: null }, job: null,
  }));
  const [before] = groupHints(rows, own(), NAMES);
  assert.equal(before.firm, null);
  assert.equal(before.noFirm, 'No firm is set for plumbing');
  assert.equal(before.line, 'They may share one cause. One job instead of 3 call-outs.');
  const b = save().building;
  const [after] = groupHints(rows, b, NAMES);
  assert.deepEqual(after.firm, { orgId: '51', name: 'Brightline Plumbing' });
  assert.equal(after.noFirm, null);
  assert.equal(after.line, 'They may share one cause. One job for Brightline Plumbing instead of 3 call-outs.');
  assert.equal(jobRequestError({ issueKeys: after.keys, orgId: after.firm.orgId }, b), null, 'sendJob takes the firm of the table');
  assert.equal(firmFor('cleaning', b, NAMES), null, 'a kind left at "No firm" has no firm');
});
