import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildingKey, normalizeBuilding, emptyBuilding, nextFloorId, cleanFloorName, floorInputError, withFloor,
  toFraction, makePin, readPin, statusGroup, toIssueRow, openIssuesJql, splitByPin, filterPins, countByStatus,
  replacePin, isDrag, grabOffset, dragTo, fitWithin, canSendOriginal, encodingLadder, UPLOAD_BUDGET, ISSUE_KEY_RE, PIN_KEY,
} from '../src/logic.js';

const row = (key, group, pin) => ({ key, summary: key, status: { name: group, group }, pin });

test('building key and empty building follow the data model', () => {
  assert.equal(buildingKey('10235'), 'building:10235');
  assert.deepEqual(emptyBuilding(), { v: 1, plansIssue: null, floors: [] });
});

test('normalizeBuilding keeps foreign fields, drops broken floors, sorts by order', () => {
  const b = normalizeBuilding({
    v: 1, plansIssue: 'FPLAB-9', handover: '2026-01-31',
    floors: [
      { id: 'f2', name: 'Level 2', order: 1, plan: { attachmentId: '2', w: 10, h: 10 } },
      { id: 'f1', name: 'Level 1', order: 0, plan: { attachmentId: '1', w: 10, h: 10 } },
      { id: '', name: 'broken' }, null, 'x',
    ],
  });
  assert.deepEqual(b.floors.map((f) => f.id), ['f1', 'f2']);
  assert.equal(b.handover, '2026-01-31');
  assert.equal(b.plansIssue, 'FPLAB-9');
  assert.deepEqual(normalizeBuilding(undefined), emptyBuilding());
  assert.deepEqual(normalizeBuilding({ floors: 'x', plansIssue: 5 }).floors, []);
});

test('nextFloorId continues after the largest id', () => {
  assert.equal(nextFloorId([]), 'f1');
  assert.equal(nextFloorId([{ id: 'f1' }, { id: 'f7' }, { id: 'zz' }]), 'f8');
});

test('floor input is checked before upload', () => {
  const b = { floors: [{ id: 'f1', name: 'Level 3', plan: {} }] };
  const ok = { name: ' Level  4 ', w: 1600, h: 1000, mime: 'image/png', bytes: 1000 };
  assert.equal(cleanFloorName(' Level  4 '), 'Level 4');
  assert.equal(floorInputError(b, ok), null);
  assert.match(floorInputError(b, { ...ok, name: '  ' }), /name/);
  assert.match(floorInputError(b, { ...ok, name: 'level 3' }), /already/);
  assert.match(floorInputError(b, { ...ok, name: 'x'.repeat(61) }), /60/);
  assert.match(floorInputError(b, { ...ok, mime: 'image/gif' }), /PNG/);
  assert.match(floorInputError(b, { ...ok, w: 2001 }), /size/);
  assert.match(floorInputError(b, { ...ok, bytes: UPLOAD_BUDGET + 1 }), /too large/);
  assert.match(floorInputError(b, { ...ok, bytes: 0 }), /empty/);
});

test('withFloor appends a floor with the next id and order and an empty label list', () => {
  const { building, floor } = withFloor({ v: 1, plansIssue: 'FPLAB-9', floors: [] }, { name: 'Level 3', attachmentId: 10200, w: 1600, h: 1000 });
  assert.deepEqual(floor, { id: 'f1', name: 'Level 3', order: 0, plan: { attachmentId: '10200', w: 1600, h: 1000 }, labels: [] });
  const second = withFloor(building, { name: 'Level 4', attachmentId: 10201, w: 10, h: 10 });
  assert.equal(second.floor.id, 'f2');
  assert.equal(second.floor.order, 1);
  assert.equal(second.building.floors.length, 2);
});

test('toFraction converts a click to shares of the image and clamps drags outside it', () => {
  const rect = { left: 100, top: 50, width: 800, height: 500 };
  assert.deepEqual(toFraction(500, 300, rect), { x: 0.5, y: 0.5 });
  assert.deepEqual(toFraction(100, 50, rect), { x: 0, y: 0 });
  assert.deepEqual(toFraction(1000, -20, rect), { x: 1, y: 0 });
  assert.deepEqual(toFraction(339.4, 187.6, rect), { x: 0.299, y: 0.275 });
  assert.equal(toFraction(1, 1, { left: 0, top: 0, width: 0, height: 10 }), null);
});

test('pin shape: makePin rounds and clamps, readPin rejects anything else', () => {
  assert.deepEqual(makePin('f1', 0.12345, 1.2), { v: 1, floor: 'f1', x: 0.123, y: 1 });
  assert.deepEqual(readPin({ v: 1, floor: 'f1', x: 0.5, y: 0.25, extra: 1 }), { v: 1, floor: 'f1', x: 0.5, y: 0.25 });
  for (const bad of [null, {}, { v: 2, floor: 'f1', x: 0, y: 0 }, { v: 1, floor: '', x: 0, y: 0 }, { v: 1, floor: 'f1', x: -0.1, y: 0 },
    { v: 1, floor: 'f1', x: 0.5, y: '0.5' }, { v: 1, floor: 'f1', x: NaN, y: 0 }, { v: 1, floor: 'x'.repeat(41), x: 0, y: 0 },
    // форма свойства из панели портала пробника — не булавка Floorpin
    { fields: [{ key: 'pin', value: { x: 0.6, y: 0.5 } }], isValid: true }]) {
    assert.equal(readPin(bad), null, JSON.stringify(bad));
  }
});

test('status category maps to pin colour group', () => {
  assert.equal(statusGroup('new'), 'todo');
  assert.equal(statusGroup('indeterminate'), 'progress');
  assert.equal(statusGroup('done'), 'done');
  assert.equal(statusGroup(undefined), 'todo');
});

test('toIssueRow reads summary, status and the pin property from a search result', () => {
  const r = toIssueRow({
    key: 'FPLAB-2',
    fields: { summary: 'Socket not fixed', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } },
    properties: { [PIN_KEY]: { v: 1, floor: 'f1', x: 0.3, y: 0.4 } },
  });
  assert.deepEqual(r, { key: 'FPLAB-2', summary: 'Socket not fixed', status: { name: 'In Progress', group: 'progress' }, pin: { v: 1, floor: 'f1', x: 0.3, y: 0.4 } });
  assert.equal(toIssueRow({ key: 'FPLAB-3', fields: {} }).pin, null);
});

test('JQL takes only a numeric project id', () => {
  assert.equal(openIssuesJql('10235'), 'project = 10235 AND statusCategory != Done ORDER BY created DESC');
  assert.throws(() => openIssuesJql('10235 OR 1=1'));
});

test('splitByPin: a pin on an unknown floor goes to "Without a pin"; done requests are dropped', () => {
  const floors = [{ id: 'f1' }];
  const rows = [
    row('A-1', 'todo', { v: 1, floor: 'f1', x: 0.1, y: 0.1 }),
    row('A-2', 'progress', { v: 1, floor: 'f9', x: 0.1, y: 0.1 }),
    row('A-3', 'todo', null),
    row('A-4', 'done', { v: 1, floor: 'f1', x: 0.1, y: 0.1 }),
  ];
  const { pinned, unpinned } = splitByPin(rows, floors);
  assert.deepEqual(pinned.map((r) => r.key), ['A-1']);
  assert.deepEqual(unpinned.map((r) => r.key), ['A-2', 'A-3']);
});

test('filterPins selects the floor and the status group', () => {
  const pinned = [
    row('A-1', 'todo', { v: 1, floor: 'f1', x: 0, y: 0 }),
    row('A-2', 'progress', { v: 1, floor: 'f1', x: 0, y: 0 }),
    row('A-3', 'todo', { v: 1, floor: 'f2', x: 0, y: 0 }),
  ];
  assert.deepEqual(filterPins(pinned, { floorId: 'f1', status: 'all' }).map((r) => r.key), ['A-1', 'A-2']);
  assert.deepEqual(filterPins(pinned, { floorId: 'f1', status: 'progress' }).map((r) => r.key), ['A-2']);
  assert.deepEqual(filterPins(pinned, { floorId: 'f2', status: 'todo' }).map((r) => r.key), ['A-3']);
  assert.deepEqual(countByStatus(pinned), { all: 3, todo: 2, progress: 1 });
});

test('replacePin changes one row only', () => {
  const rows = [row('A-1', 'todo', null), row('A-2', 'todo', null)];
  const pin = makePin('f1', 0.5, 0.5);
  const out = replacePin(rows, 'A-2', pin);
  assert.equal(out[0].pin, null);
  assert.deepEqual(out[1].pin, pin);
  assert.equal(rows[1].pin, null);
});

test('isDrag ignores a few pixels of jitter', () => {
  assert.equal(isDrag(2, 2), false);
  assert.equal(isDrag(3, 3), true);
  assert.equal(isDrag(0, -5), true);
});

test('fitWithin scales the long side to 2000 px and never up', () => {
  assert.deepEqual(fitWithin(4000, 2500), { w: 2000, h: 1250, scale: 0.5 });
  assert.deepEqual(fitWithin(1000, 3000), { w: 667, h: 2000, scale: 2000 / 3000 });
  assert.deepEqual(fitWithin(1600, 1000), { w: 1600, h: 1000, scale: 1 });
});

test('a small PNG goes as is; a large or odd file is re-encoded by the ladder', () => {
  assert.equal(canSendOriginal({ w: 1600, h: 1000, type: 'image/png', size: 30000 }), true);
  assert.equal(canSendOriginal({ w: 2400, h: 1000, type: 'image/png', size: 30000 }), false);
  assert.equal(canSendOriginal({ w: 1600, h: 1000, type: 'image/png', size: UPLOAD_BUDGET + 1 }), false);
  assert.equal(canSendOriginal({ w: 1600, h: 1000, type: 'image/gif', size: 3000 }), false);
  const ladder = encodingLadder(4000, 2500);
  assert.deepEqual(ladder[0], { w: 2000, h: 1250, scale: 0.5, type: 'image/png', quality: undefined });
  assert.ok(ladder.every((s) => Math.max(s.w, s.h) <= 2000));
  assert.equal(ladder.at(-1).w, 1280);
});

test('issue keys are checked before they reach a URL', () => {
  assert.ok(ISSUE_KEY_RE.test('FPLAB-12'));
  assert.ok(!ISSUE_KEY_RE.test('FPLAB-0'));
  assert.ok(!ISSUE_KEY_RE.test('fplab-1'));
  assert.ok(!ISSUE_KEY_RE.test('FPLAB-1/../x'));
});

test('a dragged pin keeps the offset from the point it was grabbed by, and stays on the plan', () => {
  const off = grabOffset({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.47 });
  assert.deepEqual(dragTo({ x: 0.6, y: 0.27 }, off), { x: 0.6, y: 0.3 });
  assert.deepEqual(dragTo({ x: 1, y: 0.99 }, off), { x: 1, y: 1 });
});
