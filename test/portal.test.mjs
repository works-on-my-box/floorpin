import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FORM_PIN_KEY, PIN_KEY, formSubmission, readFormPin, readPin, pinOf, nearestLabel, placeName, pinFromForm, migrationStep,
  portalFloors, toIssueRow,
} from '../src/logic.js';
import { readFileSync } from 'node:fs';

const building = {
  v: 1,
  plansIssue: 'FPLAB-9',
  floors: [
    { id: 'f1', name: 'Level 3', order: 0, plan: { attachmentId: '10106', w: 2000, h: 1250 }, labels: [] },
    {
      id: 'f2', name: 'Level 4', order: 1, plan: { attachmentId: '10107', w: 2000, h: 1250 },
      labels: [{ x: 0.695, y: 0.584, text: 'Kitchen 2E' }, { x: 0.695, y: 0.428, text: '2.10 Print room' }, { x: 0.59, y: 0.58, text: 'Electrical room' }],
    },
  ],
};

test('the form property key is the UUID of the app id in the manifest', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  assert.match(manifest, new RegExp(`id: ari:cloud:ecosystem::app/${FORM_PIN_KEY}\\s*$`, 'm'));
});

test('formSubmission: a pin or nothing, and always valid', () => {
  assert.deepEqual(formSubmission({ floor: 'f1', x: 0.3, y: 0.4, extra: 1 }),
    { fields: [{ key: 'pin', value: { v: 1, floor: 'f1', x: 0.3, y: 0.4 } }], isValid: true });
  assert.deepEqual(formSubmission(null), { fields: [], isValid: true });
});

test('readFormPin unwraps the portal form property and rejects anything else', () => {
  const stored = { fields: [{ key: 'other', value: 1 }, { key: 'pin', value: { v: 1, floor: 'f2', x: 0.65, y: 0.52 } }], isValid: true };
  assert.deepEqual(readFormPin(stored), { v: 1, floor: 'f2', x: 0.65, y: 0.52 });
  for (const bad of [null, {}, { fields: [] }, { fields: 'x' }, { fields: [null, { key: 'pin' }] },
    { fields: [{ key: 'pin', value: { v: 1, floor: 'f2', x: 1.2, y: 0.5 } }] },
    // прежняя форма пробника: без v и с названием этажа вместо id
    { fields: [{ key: 'pin', value: { x: 0.619, y: 0.549, floor: 'Level 3', plan: 10100 } }], isValid: true },
    { v: 1, floor: 'f1', x: 0.5, y: 0.5 }]) {
    assert.equal(readFormPin(bad), null, JSON.stringify(bad));
  }
});

test('readPin keeps a short place name and drops a long or empty one', () => {
  assert.deepEqual(readPin({ v: 1, floor: 'f1', x: 0.1, y: 0.2, near: 'Kitchen 2E' }), { v: 1, floor: 'f1', x: 0.1, y: 0.2, near: 'Kitchen 2E' });
  assert.equal('near' in readPin({ v: 1, floor: 'f1', x: 0.1, y: 0.2, near: '' }), false);
  assert.equal('near' in readPin({ v: 1, floor: 'f1', x: 0.1, y: 0.2, near: 'x'.repeat(81) }), false);
  assert.equal('near' in readPin({ v: 1, floor: 'f1', x: 0.1, y: 0.2, near: 5 }), false);
});

test('pinOf prefers floorpin.pin and falls back to the form pin until it is moved over', () => {
  const form = formSubmission({ floor: 'f2', x: 0.65, y: 0.52 });
  assert.deepEqual(pinOf({ [FORM_PIN_KEY]: form }), { v: 1, floor: 'f2', x: 0.65, y: 0.52 });
  assert.deepEqual(pinOf({ [FORM_PIN_KEY]: form, [PIN_KEY]: { v: 1, floor: 'f1', x: 0.1, y: 0.1 } }), { v: 1, floor: 'f1', x: 0.1, y: 0.1 });
  assert.deepEqual(pinOf({ [FORM_PIN_KEY]: form, [PIN_KEY]: { broken: true } }), { v: 1, floor: 'f2', x: 0.65, y: 0.52 });
  assert.equal(pinOf({}), null);
  assert.equal(pinOf(undefined), null);
});

test('the coordinator page reads a pin that so far is only in the form property', () => {
  const r = toIssueRow({ key: 'FPLAB-10', fields: { summary: 'Leak', status: { name: 'Open' } }, properties: { [FORM_PIN_KEY]: formSubmission({ floor: 'f1', x: 0.2, y: 0.3 }) } });
  assert.deepEqual(r.pin, { v: 1, floor: 'f1', x: 0.2, y: 0.3 });
});

test('nearestLabel measures in image pixels, not in raw shares', () => {
  const labels = [{ x: 0.5, y: 0.1, text: 'North' }, { x: 0.62, y: 0.5, text: 'East' }];
  // в долях ближе East (0,12 против 0,4); на картинке 4000×500 — North (200 px против 480 px)
  assert.equal(nearestLabel(labels, 0.5, 0.5, 1, 1), 'East');
  assert.equal(nearestLabel(labels, 0.5, 0.5, 4000, 500), 'North');
  assert.equal(nearestLabel(building.floors[1].labels, 0.65, 0.52, 2000, 1250), 'Kitchen 2E');
  assert.equal(nearestLabel([], 0.5, 0.5), null);
  assert.equal(nearestLabel([{ x: 0.5, y: 0.5, text: '  ' }, { x: 'a', y: 0, text: 'bad' }, null], 0.5, 0.5), null);
  assert.equal(nearestLabel([{ x: 0.5, y: 0.5, text: ` ${'y'.repeat(90)} ` }], 0.5, 0.5).length, 80);
});

test('pinFromForm checks the floor and coordinates and adds the nearest place name when there are labels', () => {
  assert.deepEqual(pinFromForm({ v: 1, floor: 'f2', x: 0.65, y: 0.52 }, building), { v: 1, floor: 'f2', x: 0.65, y: 0.52, near: 'Kitchen 2E' });
  assert.deepEqual(pinFromForm({ v: 1, floor: 'f1', x: 0.12345, y: 0.5 }, building), { v: 1, floor: 'f1', x: 0.123, y: 0.5 });
  assert.equal(pinFromForm({ v: 1, floor: 'f9', x: 0.5, y: 0.5 }, building), null);
  assert.equal(pinFromForm(null, building), null);
  assert.equal(pinFromForm({ v: 1, floor: 'f1', x: 0.5, y: 0.5 }, { floors: [] }), null);
});

test('migrationStep: write once, never over an existing pin, wait only while the form property is missing', () => {
  const form = formSubmission({ floor: 'f2', x: 0.65, y: 0.52 });
  assert.deepEqual(migrationStep({ [FORM_PIN_KEY]: form }, building), { action: 'write', pin: { v: 1, floor: 'f2', x: 0.65, y: 0.52, near: 'Kitchen 2E' } });
  // повтор после переноса (или после того, как координатор переставил булавку) — ничего не трогает
  assert.deepEqual(migrationStep({ [FORM_PIN_KEY]: form, [PIN_KEY]: { v: 1, floor: 'f2', x: 0.9, y: 0.9 } }, building), { action: 'skip', reason: 'has-pin' });
  assert.deepEqual(migrationStep({}, building), { action: 'wait', reason: 'no-form-property' });
  assert.deepEqual(migrationStep(undefined, building), { action: 'wait', reason: 'no-form-property' });
  assert.deepEqual(migrationStep({ [FORM_PIN_KEY]: formSubmission(null) }, building), { action: 'skip', reason: 'no-pin-in-form' });
  assert.deepEqual(migrationStep({ [FORM_PIN_KEY]: { garbage: 1 } }, building), { action: 'skip', reason: 'no-pin-in-form' });
  assert.deepEqual(migrationStep({ [FORM_PIN_KEY]: formSubmission({ floor: 'f9', x: 0.1, y: 0.1 }) }, building), { action: 'skip', reason: 'unknown-floor' });
});

test('portalFloors gives names and sizes only, no attachment ids', () => {
  assert.deepEqual(portalFloors(building), [{ id: 'f1', name: 'Level 3', w: 2000, h: 1250 }, { id: 'f2', name: 'Level 4', w: 2000, h: 1250 }]);
  assert.equal(JSON.stringify(portalFloors(building)).includes('10106'), false);
  assert.deepEqual(portalFloors({ floors: [] }), []);
  assert.deepEqual(portalFloors(null), []);
});

// The sample's Level 3, with its room outlines and labels (sample/marrowby-house.json).
const sampleL3 = (() => {
  const d = JSON.parse(readFileSync(new URL('../sample/marrowby-house.json', import.meta.url), 'utf8'));
  const f = d.floors.find((x) => x.id === 'L3');
  return { id: 'f3', name: 'Level 3', order: 2, plan: { attachmentId: '1', w: f.plan.w, h: f.plan.h }, labels: f.labels, rooms: f.rooms };
})();

test('placeName: the room the pin is in, not the nearest label of a room next to it', () => {
  // the spot of FAC-308 (21 Nov): inside 3.07 Open plan, but nearer to the label of the WC next door
  assert.equal(nearestLabel(sampleL3.labels, 0.298, 0.399, 2000, 1250), 'WC');
  assert.equal(placeName(sampleL3, 0.298, 0.399), '3.07 Open plan');
  assert.equal(placeName(sampleL3, 0.65, 0.52), 'Kitchen 3E');
  // no outlines on the floor, or the point is outside all of them — the nearest label, as before
  assert.equal(placeName({ ...sampleL3, rooms: undefined }, 0.298, 0.399), 'WC');
  assert.equal(placeName({ ...sampleL3, rooms: [] }, 0.298, 0.399), 'WC');
  assert.equal(placeName(sampleL3, 0.02, 0.02), '3.01 Partner office');
  assert.equal(placeName(building.floors[1], 0.65, 0.52), 'Kitchen 2E');
  assert.equal(placeName(building.floors[0], 0.5, 0.5), null);
  assert.equal(placeName(null, 0.5, 0.5), null);
});

test('placeName: overlapping outlines give the smallest room; a broken outline is skipped', () => {
  const floor = {
    plan: { w: 1000, h: 1000 }, labels: [{ x: 0.9, y: 0.9, text: 'Far' }],
    rooms: [
      { label: 'Booth', x0: 0.4, y0: 0.6, x1: 0.2, y1: 0.4 }, // corners in any order
      { label: 'Hall', x0: 0, y0: 0, x1: 1, y1: 1 },
      { label: 'Broken', x0: 'a', y0: 0, x1: 1, y1: 1 },
      { label: '  ', x0: 0.25, y0: 0.45, x1: 0.35, y1: 0.55 },
    ],
  };
  assert.equal(placeName(floor, 0.3, 0.5), 'Booth');
  assert.equal(placeName(floor, 0.8, 0.2), 'Hall');
});

test('pinFromForm names the room the tenant tapped', () => {
  const b = { v: 1, floors: [sampleL3] };
  assert.deepEqual(pinFromForm({ v: 1, floor: 'f3', x: 0.298, y: 0.399 }, b), { v: 1, floor: 'f3', x: 0.298, y: 0.399, near: '3.07 Open plan' });
  // a pin that already has its place name keeps it (the migration does not touch an existing floorpin.pin)
  assert.deepEqual(migrationStep({ [FORM_PIN_KEY]: formSubmission({ floor: 'f3', x: 0.298, y: 0.399 }), [PIN_KEY]: { v: 1, floor: 'f3', x: 0.298, y: 0.399, near: 'WC' } }, b),
    { action: 'skip', reason: 'has-pin' });
});
