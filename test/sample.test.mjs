import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  requestTypeChoice, isSimpleRequestType, serviceFieldIds, orgActions, handoverDate, sampleFloorName, withSample,
  withoutSample, issueUpdate, bulkKeys, bulkErrorText, stepToward, loadTotal, statefulIssues, orgRemoval, keptLine,
  otherRequests, mergeRows, sampleSummary, sampleKey, NO_SIMPLE_TYPE, pendingOrgs, keptNotAdminLine, loadCounts,
} from '../src/sample.js';
import { readPin, PIN_KEY, normalizeBuilding, withFloor } from '../src/logic.js';

const data = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sample', 'marrowby-house.json'), 'utf8'));

// Типы заявок двух проектов сайта разработки (REST 20.11): FAC — company-managed «Facilities», FPLAB — свой проект.
const FAC_TYPES = [
  { id: '47', name: 'Questions for facilities', issueTypeId: '10020', groupIds: ['13'] },
  { id: '44', name: 'Report a maintenance issue', issueTypeId: '10017', groupIds: ['13'] },
  { id: '48', name: 'Emailed request', issueTypeId: '10016', groupIds: [] },
];

test('request type: maintenance by name, otherwise the first simple portal type', () => {
  assert.equal(requestTypeChoice(FAC_TYPES).type.id, '44');
  assert.equal(requestTypeChoice([{ ...FAC_TYPES[1], name: ' report a MAINTENANCE issue ' }]).type.id, '44');
  const noMaint = requestTypeChoice([FAC_TYPES[0], FAC_TYPES[2]]);
  assert.equal(noMaint.type, null);
  assert.deepEqual(noMaint.candidates.map((t) => t.id), ['47'], 'only portal types (with a group) are candidates');
  // поля типов — как отдаёт /requesttype/{id}/field
  assert.ok(isSimpleRequestType([{ fieldId: 'summary', required: true }, { fieldId: 'description', required: true }, { fieldId: 'attachment', required: false }]));
  assert.ok(isSimpleRequestType([{ fieldId: 'summary', required: true }]));
  assert.ok(!isSimpleRequestType([{ fieldId: 'summary', required: true }, { fieldId: 'customfield_10867', required: true }]));
  assert.ok(!isSimpleRequestType([]), 'a type without a summary field is not simple');
  assert.ok(!isSimpleRequestType([{ fieldId: 'customfield_10089', required: false }]));
  assert.equal(NO_SIMPLE_TYPE, 'This project has no simple request type');
});

test('service fields are found by their type, not by number', () => {
  const ids = serviceFieldIds([
    { id: 'customfield_10866', schema: { custom: 'com.atlassian.servicedesk.customer-context:sd-csm-organization' } },
    { id: 'customfield_10010', schema: { custom: 'com.atlassian.servicedesk:vp-origin' } },
    { id: 'customfield_10002', schema: { custom: 'com.atlassian.servicedesk:sd-customer-organizations' } },
    { id: 'summary' },
  ]);
  assert.deepEqual(ids, { requestType: 'customfield_10010', organizations: 'customfield_10002' });
  assert.deepEqual(serviceFieldIds([]), { requestType: null, organizations: null });
});

test('organizations with the same name are reused, not duplicated', () => {
  const a = orgActions(data.organizations, [{ id: 4, name: 'Spike Trade Org A' }, { id: 9, name: 'tarnfield plumbing & heating' }]);
  assert.equal(a.length, 10);
  assert.deepEqual(a.filter((x) => x.existingId).map((x) => [x.ref, x.existingId]), [['tarnfield', '9']]);
  assert.equal(a.filter((x) => !x.existingId).length, 9);
  assert.deepEqual(a.filter((x) => x.role === 'tenant').map((x) => x.ref), ['orrinwell', 'caddowe', 'halvorne', 'velmarsh']);
});

test('handover date is today minus N months, the day clamped to the month', () => {
  assert.equal(handoverDate(new Date(Date.UTC(2026, 10, 20)), 10), '2026-01-20');
  assert.equal(handoverDate(new Date(Date.UTC(2026, 11, 31)), 10), '2026-02-28');
  assert.equal(handoverDate(new Date(Date.UTC(2026, 2, 5)), 10), '2025-05-05');
});

test('sample floors get free names next to the user floors', () => {
  assert.equal(sampleFloorName('Level 2', ['Level 3']), 'Level 2');
  assert.equal(sampleFloorName('Level 3', ['level 3']), 'Level 3 (sample)');
  assert.equal(sampleFloorName('Level 3', ['Level 3', 'Level 3 (sample)']), 'Level 3 (sample 2)');
});

const ATT = { L2: '20001', L3: '20002', L4: '20003' };
const ORG_IDS = Object.fromEntries(data.organizations.map((o, i) => [o.id, String(100 + i)]));
const NOW = new Date(Date.UTC(2026, 10, 20));
const userBuilding = () => normalizeBuilding({
  v: 1, plansIssue: 'FAC-278', floors: [{ id: 'f1', name: 'Level 4', order: 0, plan: { attachmentId: '10107', w: 1600, h: 1000 }, labels: [] }],
});

test('withSample adds three floors with labels and rooms after the user floor, and the building settings', () => {
  const { building, floorIds, settingsBefore } = withSample(userBuilding(), data, { attachments: ATT, orgIds: ORG_IDS, now: NOW });
  assert.deepEqual(floorIds, { L2: 'f2', L3: 'f3', L4: 'f4' });
  assert.deepEqual(building.floors.map((f) => [f.id, f.name, f.order]), [
    ['f1', 'Level 4', 0], ['f2', 'Level 2', 1], ['f3', 'Level 3', 2], ['f4', 'Level 4 (sample)', 3],
  ]);
  const f3 = building.floors[2];
  assert.deepEqual(f3.plan, { attachmentId: '20002', w: 2000, h: 1250 });
  assert.equal(f3.labels.length, data.floors[1].labels.length);
  assert.equal(f3.rooms.length, data.floors[1].rooms.length);
  assert.ok(f3.rooms.every((r) => ['id', 'label', 'x0', 'y0', 'x1', 'y1'].every((k) => k in r) && !('tenant' in r)));
  assert.equal(building.plansIssue, 'FAC-278');
  assert.equal(building.handover, '2026-01-20');
  assert.equal(building.warrantyMonths, 12);
  assert.deepEqual(building.trades.find((t) => t.kind === 'plumbing'), { kind: 'plumbing', orgId: ORG_IDS.tarnfield });
  assert.deepEqual(building.trades.find((t) => t.kind === 'cleaning'), { kind: 'cleaning', orgId: null });
  assert.equal(building.trades.length, 8);
  assert.deepEqual(settingsBefore, {});
});

test('withoutSample keeps the user floor and restores the settings that were there before', () => {
  const before = { ...userBuilding(), handover: '2025-03-01', warrantyMonths: 6 };
  const loaded = withSample(before, data, { attachments: ATT, orgIds: ORG_IDS, now: NOW });
  assert.deepEqual(loaded.settingsBefore, { handover: '2025-03-01', warrantyMonths: 6 });
  const record = { floorIds: loaded.floorIds, settingsBefore: loaded.settingsBefore, plansIssueCreated: null };
  const { building, dropPlansIssue } = withoutSample(loaded.building, record);
  assert.deepEqual(building, { ...before, lastFloorNo: 4 }, 'and the numbers of the sample floors stay given');
  assert.equal(dropPlansIssue, false);
});

test('withoutSample drops the plans request the sample created, unless a user floor is on it', () => {
  const fresh = normalizeBuilding(null);
  const loaded = withSample({ ...fresh, plansIssue: 'FAC-300' }, data, { attachments: ATT, orgIds: ORG_IDS, now: NOW });
  const record = { floorIds: loaded.floorIds, settingsBefore: loaded.settingsBefore, plansIssueCreated: 'FAC-300' };
  const gone = withoutSample(loaded.building, record);
  assert.equal(gone.dropPlansIssue, true);
  assert.deepEqual(gone.building, { v: 1, plansIssue: null, floors: [], lastFloorNo: 3 });
  // пользователь добавил этаж на ту же служебную заявку после примера — она остаётся
  const withUser = { ...loaded.building, floors: [...loaded.building.floors, { id: 'f4', name: 'Roof', order: 9, plan: { attachmentId: '1', w: 10, h: 10 }, labels: [] }] };
  const kept = withoutSample(withUser, record);
  assert.equal(kept.dropPlansIssue, false);
  assert.equal(kept.building.plansIssue, 'FAC-300');
  assert.deepEqual(kept.building.floors.map((f) => f.name), ['Roof']);
});

test('the sample loaded and removed: a new floor does not get the number of a sample floor', () => {
  const fresh = normalizeBuilding(null);
  const loaded = withSample(fresh, data, { attachments: ATT, orgIds: ORG_IDS, now: NOW });
  assert.deepEqual(loaded.floorIds, { L2: 'f1', L3: 'f2', L4: 'f3' });
  assert.equal(loaded.building.lastFloorNo, 3);
  const record = { floorIds: loaded.floorIds, settingsBefore: loaded.settingsBefore, plansIssueCreated: null };
  const removed = withoutSample(loaded.building, record).building;
  assert.deepEqual(removed.floors, []);
  const own = withFloor(removed, { name: 'Level 5', attachmentId: 1, w: 10, h: 10 });
  assert.equal(own.floor.id, 'f4', 'a request still pinned to f2 does not turn up on the new floor');
  // the sample again: its floors come after every number given before
  assert.deepEqual(withSample(own.building, data, { attachments: ATT, orgIds: ORG_IDS, now: NOW }).floorIds, { L2: 'f5', L3: 'f6', L4: 'f7' });
  // a user floor first, then the sample: the next floor after the removal is not f2
  const userFirst = withSample(userBuilding(), data, { attachments: ATT, orgIds: ORG_IDS, now: NOW });
  const back = withoutSample(userFirst.building, { floorIds: userFirst.floorIds, settingsBefore: userFirst.settingsBefore }).building;
  assert.deepEqual(back.floors.map((f) => f.id), ['f1']);
  assert.equal(withFloor(back, { name: 'Roof', attachmentId: 2, w: 10, h: 10 }).floor.id, 'f5');
});

test('a sample loaded before the counter: the removal counts the given numbers from the floors it had', () => {
  const loaded = withSample(userBuilding(), data, { attachments: ATT, orgIds: ORG_IDS, now: NOW });
  const { lastFloorNo, ...saved } = loaded.building; // stored by a version without the counter
  assert.equal(lastFloorNo, 4);
  const back = withoutSample(saved, { floorIds: loaded.floorIds, settingsBefore: loaded.settingsBefore }).building;
  assert.equal(back.lastFloorNo, 4);
  assert.equal(withFloor(back, { name: 'Roof', attachmentId: 2, w: 10, h: 10 }).floor.id, 'f5');
});

test('issueUpdate: request type, tenant organization, pin property with the room name', () => {
  const ctx = {
    projectId: '10006', issueTypeId: '10017', requestTypeId: '44',
    fields: { requestType: 'customfield_10010', organizations: 'customfield_10002' },
    orgIds: ORG_IDS, floorIds: { L2: 'f2', L3: 'f3', L4: 'f4' },
  };
  const x = data.issues.find((i) => i.id === 'MH-11');
  const u = issueUpdate(x, data, ctx);
  assert.deepEqual(u.fields.project, { id: '10006' });
  assert.deepEqual(u.fields.issuetype, { id: '10017' });
  assert.equal(u.fields.summary, 'Damp patch on kitchen wall');
  assert.equal(u.fields.description.content[0].content[0].text, x.description);
  assert.equal(u.fields.customfield_10010, '44');
  assert.deepEqual(u.fields.customfield_10002, [Number(ORG_IDS.halvorne)]);
  assert.equal(u.properties[0].key, PIN_KEY);
  const pin = u.properties[0].value;
  assert.deepEqual(readPin(pin), pin, 'the pin passes the page reader as is');
  assert.deepEqual(pin, { v: 1, floor: 'f3', x: x.x, y: x.y, near: 'Kitchen 3E' });
  // ни одного служебного поля данных в заявке: вид работ, группа, гарантия не пишутся
  const all = JSON.stringify(data.issues.map((i) => issueUpdate(i, data, ctx)));
  for (const k of ['expectedKind', 'group', 'warrantyDefect', 'kindNotObvious', 'floorpin.kind']) assert.ok(!all.includes(k), k);
  // нет поля организаций на сайте — заявка без него
  const bare = issueUpdate(x, data, { ...ctx, fields: { requestType: 'customfield_10010', organizations: null } });
  assert.ok(!('customfield_10002' in bare.fields));
});

test('bulk answer → a key per element, failures by element number', () => {
  assert.deepEqual(bulkKeys({ issues: [{ key: 'FAC-1' }, { key: 'FAC-2' }], errors: [] }, 2), ['FAC-1', 'FAC-2']);
  const partial = { issues: [{ key: 'FAC-1' }, { key: 'FAC-3' }], errors: [{ failedElementNumber: 1, elementErrors: { errors: { customfield_10002: 'Organization not found' } } }] };
  assert.deepEqual(bulkKeys(partial, 3), ['FAC-1', null, 'FAC-3']);
  assert.equal(bulkErrorText(partial), 'customfield_10002: Organization not found');
  assert.deepEqual(bulkKeys({ errors: [{}], issues: [] }, 2).filter(Boolean), []);
});

// Переходы процесса «Default ESM workflow» (REST 20.11): из To Do — Start и In review; из In Progress — Resolved с резолюцией.
const T = (id, name, to, cat, fields) => ({ id, name, to: { name: to, statusCategory: { key: cat } }, fields: fields || {} });
const RES = { resolution: { required: true, allowedValues: [{ id: '10001', name: "Won't Do" }, { id: '10000', name: 'Done' }] } };
const FROM_TODO = [T('91', 'In review', 'Pending', 'indeterminate'), T('81', 'Start', 'In Progress', 'indeterminate')];
const FROM_PROGRESS = [T('111', 'In review', 'Pending', 'indeterminate'), T('121', 'Resolved', 'Done', 'done', RES)];

test('status steps: in progress directly, done through In Progress, resolution Done', () => {
  assert.deepEqual(stepToward(FROM_TODO, 'in_progress'), { id: '81', fields: {}, final: true });
  assert.deepEqual(stepToward(FROM_TODO, 'done'), { id: '81', fields: {}, final: false });
  assert.deepEqual(stepToward(FROM_PROGRESS, 'done'), { id: '121', fields: { resolution: { id: '10000' } }, final: true });
  // «Cancel request» в done не годится, «Resolve this issue» — да
  const sd = [T('901', 'Cancel request', 'Canceled', 'done', RES), T('761', 'Resolve this issue', 'Resolved', 'done', RES)];
  assert.equal(stepToward(sd, 'done').id, '761');
  assert.equal(stepToward([T('901', 'Cancel request', 'Canceled', 'done', RES)], 'done'), null);
  // переход с обязательным полем, которое пример не заполняет, пропускается
  assert.equal(stepToward([T('5', 'Start', 'In Progress', 'indeterminate', { customfield_1: { required: true } })], 'in_progress'), null);
  assert.equal(stepToward([], 'done'), null);
  assert.equal(stepToward(FROM_TODO, 'open'), null);
});

test('progress totals: setup, ten organizations, three floors, 30 requests, eight statuses', () => {
  assert.equal(statefulIssues(data).length, 8);
  assert.equal(loadTotal(data), 1 + 10 + 3 + 30 + 8);
});

test('removal: an organization used by another request is kept and named; reused ones are only unlinked', () => {
  const record = {
    issues: ['FAC-280', 'FAC-281', null],
    orgs: [{ id: '20', name: 'Tarnfield Plumbing & Heating' }, { id: '21', name: 'Tessmere Air' }],
    reusedOrgs: [{ id: '4', name: 'Velmarsh Studio' }, { id: '5', name: 'Halvorne Legal' }],
    linked: ['20', '21', '4'],
  };
  assert.equal(otherRequests(['FAC-280', 'FAC-12'], record), 1);
  assert.equal(otherRequests(['FAC-280', 'FAC-281'], record), 0);
  const plan = orgRemoval(record, { 20: 1, 21: 0 });
  assert.deepEqual(plan.remove.map((o) => o.id), ['21']);
  assert.deepEqual(plan.kept.map((o) => [o.id, o.used]), [['20', 1]]);
  assert.deepEqual(plan.unlink.map((o) => o.id), ['4']);
  assert.equal(keptLine(plan.kept[0]), 'Kept: Tarnfield Plumbing & Heating — used by 1 other request');
  assert.equal(keptLine({ name: 'X', used: 3 }), 'Kept: X — used by 3 other requests');
});

test('page rows: search and read-by-key are merged without repeats, sample rows first', () => {
  const row = (key) => ({ key });
  const merged = mergeRows([row('FAC-279'), row('FAC-285')], [row('FAC-285'), row('FAC-281'), row('FAC-290')]);
  assert.deepEqual(merged.map((r) => r.key), ['FAC-290', 'FAC-281', 'FAC-279', 'FAC-285']);
  assert.deepEqual(mergeRows([], [row('A-1'), row('A-1')]).map((r) => r.key), ['A-1']);
  assert.deepEqual(mergeRows([row('A-1')], []).map((r) => r.key), ['A-1']);
});

test('sample summary hides ids and the storage key follows the data model', () => {
  assert.equal(sampleKey('10235'), 'sample:10235');
  assert.equal(sampleSummary(undefined), null);
  const s = sampleSummary({ state: 'loaded', name: 'Marrowby House', at: 'x', issues: ['A-1', null, 'A-3'], floorIds: { L2: 'f2', L3: 'f3' }, orgs: [{ id: '1' }] });
  assert.deepEqual(s, { state: 'loaded', name: 'Marrowby House', at: 'x', requests: 2, floors: 2, firstFloor: 'f2', userStep: false });
  assert.equal(sampleSummary({ state: 'removing', userStep: true }).userStep, true);
});

test('organizations left for the step of the person who pressed; the line for someone who is not a Jira administrator', () => {
  const record = {
    issues: [], orgs: [{ id: '20', name: 'A' }, { id: '21', name: 'B' }, { id: '22', name: 'C' }], reusedOrgs: [{ id: '4', name: 'D' }],
    usage: { 20: 0, 21: 2, 22: 0 }, removedOrgs: ['20'],
  };
  assert.deepEqual(pendingOrgs(record).map((o) => o.id), ['22'], 'removed and used ones are not pending; reused ones never are');
  assert.equal(keptNotAdminLine(10), 'Kept: 10 organizations — only a Jira administrator can delete organizations. They are no longer linked to this project.');
  assert.equal(keptNotAdminLine(1), 'Kept: 1 organization — only a Jira administrator can delete organizations. They are no longer linked to this project.');
});

test('load counts come from the data and the statuses reached', () => {
  const issues = data.issues.map((x, i) => `FAC-${300 + i}`);
  const states = Object.fromEntries(statefulIssues(data).map((x) => [x.id, x.state]));
  assert.deepEqual(loadCounts(data, { issues, states }), { requests: 30, open: 26, done: 4 });
  // заявка, которую процесс не довёл до Done, считается открытой
  assert.deepEqual(loadCounts(data, { issues, states: { ...states, 'MH-27': 'In Progress' } }), { requests: 30, open: 27, done: 3 });
});
