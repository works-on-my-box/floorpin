// The spend limit of the model suggestions: the counters in the store, the lock, the reserve (src/spend.js), and the
// pure limits and switches (src/limits.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeSpend, BUSY } from '../src/spend.js';
import {
  PRICES, priceOf, callCost, usd, textTokens, callReserve, spendAvailable, refillAfter, spendRefusal, spendDay, pastDays,
  configRefusal, flagRefusal, siteOf, FRESH_LIMIT, FRESH_PER_HOUR, DAY_LIMIT, MONTH_LIMIT,
} from '../src/limits.js';
import * as limits from '../src/limits.js';
import { MODEL_PREFERENCE, clusterPrompt, kindBatchPrompt } from '../src/model.js';
import { placeClusters, GROUP_MIN } from '../src/hints.js';
import { readFileSync } from 'node:fs';

const HOUR = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 10, 20, 3, 0);
const longAgo = T0 - 40 * 24 * HOUR;

// An in-memory Key-Value Store that counts its calls: get, set (keyPolicy FAIL_IF_EXISTS), delete, batchGet (at most
// 25 keys, as KVS). Each call waits a tick, so calls going at the same time interleave.
function fakeKvs({ failBatch = () => null } = {}) {
  const data = new Map();
  const ops = { get: 0, set: 0, delete: 0, batchGet: 0, keysRead: [] };
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return {
    data,
    ops,
    async get(key) {
      ops.get += 1;
      ops.keysRead.push(key);
      await tick();
      return copy(data.get(key));
    },
    async set(key, value, options) {
      ops.set += 1;
      await tick();
      if (options && options.keyPolicy === 'FAIL_IF_EXISTS' && data.has(key)) {
        // what the Forge store answers (seen on a live installation)
        throw Object.assign(new Error('Provided key already exists and cannot be overwritten'), { code: 'KEY_CONFLICT', name: 'ForgeKvsError' });
      }
      data.set(key, copy(value));
    },
    async delete(key) {
      ops.delete += 1;
      await tick();
      data.delete(key);
    },
    async batchGet(items) {
      ops.batchGet += 1;
      assert.ok(items.length <= 25, 'a KVS batch holds at most 25 keys');
      ops.keysRead.push(...items.map((i) => i.key));
      await tick();
      // a key that is not there comes in failedKeys as KEY_NOT_FOUND (seen on development, 26.11.2026); failBatch(key):
      // the code of a key the store fails to give, or null
      const code = (key) => failBatch(key) || (data.has(key) ? null : 'KEY_NOT_FOUND');
      const failedKeys = items.filter(({ key }) => code(key)).map(({ key }) => ({ key, error: { code: code(key), message: 'test' } }));
      const given = items.filter(({ key }) => !code(key));
      return { successfulKeys: given.map(({ key }) => ({ key, value: copy(data.get(key)) })), failedKeys };
    },
  };
}

const setup = (t = T0, kvs = fakeKvs()) => {
  const clock = { t };
  const logs = [];
  const spend = makeSpend(kvs, { now: () => clock.t, sleep: () => new Promise((r) => setTimeout(r, 1)), log: (l) => logs.push(l) });
  return { kvs, clock, logs, spend };
};
const installedLongAgo = (kvs) => kvs.data.set('budget:install', { at: '2026-10-01T00:00:00.000Z', from: 'install event' });

test('the moment of installation: the install event, or the first call when the event did not come; the first wins', async () => {
  const a = setup();
  await a.spend.recordInstall(T0 - HOUR);
  await a.spend.recordInstall(T0); // an event later changes nothing
  assert.equal(a.kvs.data.get('budget:install').at, new Date(T0 - HOUR).toISOString());
  assert.equal(a.kvs.data.get('budget:install').from, 'install event');
  assert.equal((await a.spend.base()).installedAt, T0 - HOUR);

  const b = setup();
  const base = await b.spend.base();
  assert.equal(base.installedAt, T0);
  assert.equal(b.kvs.data.get('budget:install').from, 'first call');
  await b.spend.recordInstall(T0 + HOUR); // the event came after the first call: the first call stays
  assert.equal((await b.spend.base()).installedAt, T0);
});

test('a fresh installation can reserve $0.60 at once, $0.70 after an hour, the day limit of $1.00 after four hours', async () => {
  const { spend, clock } = setup();
  assert.deepEqual(await spend.reserve(600001), { refusal: { reason: 'budget', refill: { hours: 1 } } });
  assert.deepEqual(await spend.reserve(600000), { day: '2026-11-20', reserved: 600000 });
  assert.equal((await spend.reserve(1)).refusal.reason, 'budget');
  clock.t = T0 + HOUR;
  assert.deepEqual(await spend.reserve(100000), { day: '2026-11-20', reserved: 100000 });
  assert.equal((await spend.reserve(1)).refusal.reason, 'budget');
  clock.t = T0 + 4 * HOUR;
  assert.ok((await spend.reserve(300000)).reserved, 'up to $1.00 by four hours');
  clock.t = T0 + 9 * HOUR;
  assert.equal((await spend.reserve(1)).refusal.reason, 'budget', 'and no more that UTC day');
});

test('settle replaces a reserve by what was spent; a retry above the reserve is counted too', async () => {
  const { spend, kvs } = setup();
  const held = await spend.reserve(100000);
  await spend.settle(held.day, 60000, 20000);
  assert.equal(kvs.data.get('budget:2026-11-20').spent, 60000);
  await spend.settle(held.day, 40000, 45000);
  assert.equal(kvs.data.get('budget:2026-11-20').spent, 65000);
  await spend.settle(held.day, 0, 0);
  assert.equal(kvs.data.get('budget:2026-11-20').spent, 65000);
});

test('the 30-day sum comes from the 29 days before, read once a UTC day in two batches; a reserve reads two keys, a settle one', async () => {
  const kvs = fakeKvs();
  installedLongAgo(kvs);
  for (const [day, spent] of [['2026-11-19', 900000], ['2026-11-05', 900000], ['2026-10-22', 900000], ['2026-10-21', 900000]]) kvs.data.set(`budget:${day}`, { spent });
  const { spend, clock } = setup(T0, kvs);
  // 2026-10-21 is 30 days before today: outside. $3.00 - $2.70 = $0.30 left.
  assert.equal((await spend.reserve(300001)).refusal.reason, 'budget');
  assert.equal(kvs.ops.batchGet, 2);
  assert.deepEqual(kvs.data.get('budget:install').past.days.filter(Boolean), [900000, 900000, 900000]);
  kvs.ops.keysRead = [];
  assert.ok((await spend.reserve(300000)).reserved);
  assert.equal(kvs.ops.batchGet, 2, 'the same day: no new batch');
  assert.deepEqual(kvs.ops.keysRead, ['budget:install', 'budget:2026-11-20'], 'a reserve reads two keys');
  kvs.ops.keysRead = [];
  await spend.settle('2026-11-20', 300000, 5000);
  assert.deepEqual(kvs.ops.keysRead, ['budget:2026-11-20'], 'a settle reads one');
  clock.t = T0 + 24 * HOUR;
  await spend.reserve(1);
  assert.equal(kvs.ops.batchGet, 4, 'the next UTC day: the 29 days are read again');
});

test('reserves at the same time: the lock lets each read the total the one before wrote', async () => {
  const kvs = fakeKvs();
  installedLongAgo(kvs);
  const { spend, logs } = setup(T0, kvs);
  const results = await Promise.all(Array.from({ length: 12 }, () => spend.reserve(100000)));
  assert.equal(results.filter((r) => r.reserved).length, 10, '$1.00 holds ten reserves of $0.10');
  assert.equal(kvs.data.get('budget:2026-11-20').spent, 1000000);
  assert.equal(kvs.data.has('budget:lock'), false);
  assert.ok(logs.includes('spend lock held, waiting: KEY_CONFLICT'), 'a check that waited says so, with the code of the store');
  assert.equal(logs.filter((l) => l.startsWith('spend lock held')).length, 11, 'once per waiting check');
});

test('a lock left by a holder that broke off is taken over; a lock that stays held gives BUSY', async () => {
  const kvs = fakeKvs();
  installedLongAgo(kvs);
  kvs.data.set('budget:lock', { until: T0 - 1 });
  const { spend, logs } = setup(T0, kvs);
  assert.ok((await spend.reserve(10000)).reserved);
  kvs.data.set('budget:lock', { until: T0 + 60000 });
  assert.equal(await spend.reserve(10000), BUSY);
  assert.equal(kvs.data.get('budget:2026-11-20').spent, 10000, 'nothing reserved while busy');
  assert.ok(logs.includes('spend lock not taken: KEY_CONFLICT'));
});

test('a lock freed between a refused write and the read, more than three times while one check waits: it still waits for the lock, both reserves are counted', async () => {
  const kvs = fakeKvs();
  installedLongAgo(kvs);
  const day = 'budget:2026-11-20';
  const plainGet = kvs.get;
  const plainSet = kvs.set;
  let gone = 0; // times the waiting check read "no lock" after its write of the lock was refused
  let reads = 0;
  let inside = 0;
  let most = 0;
  kvs.get = async (key) => {
    if (key === 'budget:lock') {
      await plainGet(key);
      gone += 1;
      return undefined;
    }
    if (key === day) {
      reads += 1;
      inside += 1;
      most = Math.max(most, inside);
      // the first reserve stays inside until the other check has read "no lock" more than three times
      if (reads === 1) while (gone <= 3 && reads < 2) await new Promise((r) => setTimeout(r, 0));
    }
    return plainGet(key);
  };
  kvs.set = async (key, value, options) => {
    await plainSet(key, value, options);
    if (key === day) inside -= 1;
  };
  const { spend, logs } = setup(T0, kvs);
  const results = await Promise.all([spend.reserve(10000), spend.reserve(10000)]);
  assert.equal(most, 1, 'the second reserve reads the day only after the first has written it');
  assert.equal(kvs.data.get(day).spent, 20000, 'both reserves counted');
  assert.equal(results.filter((r) => r.reserved).length, 2);
  assert.ok(gone > 3, 'the waiting check read "no lock" more than three times');
  assert.equal(kvs.data.has('budget:lock'), false);
  assert.ok(logs.includes('spend lock held, waiting: KEY_CONFLICT'));
  assert.ok(!logs.some((l) => l.startsWith('spend lock not taken')));
});

test('a store that refuses every write of the lock: the reserve gives BUSY and the day is not written; a settle leaves the reserve counted', async () => {
  const kvs = fakeKvs();
  installedLongAgo(kvs);
  const plainSet = kvs.set;
  kvs.set = async (key, value, options) => {
    if (options && options.keyPolicy === 'FAIL_IF_EXISTS') throw Object.assign(new Error('Bad request'), { code: 'INVALID_OPTION' });
    return plainSet(key, value, options);
  };
  const { spend, logs } = setup(T0, kvs);
  assert.equal(await spend.reserve(10000), BUSY);
  assert.equal(kvs.data.has('budget:2026-11-20'), false, 'the day is not written');
  assert.ok(logs.includes('spend lock not taken: INVALID_OPTION'));
  kvs.data.set('budget:2026-11-20', { spent: 10000 }); // a reserve counted before
  await spend.settle('2026-11-20', 10000, 0);
  assert.deepEqual(kvs.data.get('budget:2026-11-20'), { spent: 10000 }, 'the reserve stays counted');
  assert.ok(logs.includes('spend settle busy day=2026-11-20 reserved=10000 spent=0'));
  assert.equal(logs.filter((l) => l.startsWith('spend lock not taken')).length, 2, 'once per call');
});

test('a day the store fails to give in the batch read: BUSY, nothing reserved, the days not kept; read again by the next call', async () => {
  const failing = new Set(['budget:2026-11-17', 'budget:2026-11-10']);
  let fail = true;
  const kvs = fakeKvs({ failBatch: (key) => (fail && failing.has(key) ? 'INTERNAL_SERVER_ERROR' : null) });
  installedLongAgo(kvs);
  for (const day of ['2026-11-17', '2026-11-10', '2026-10-30']) kvs.data.set(`budget:${day}`, { spent: 900000 });
  const { spend, logs } = setup(T0, kvs);
  // $2.70 spent in the 29 days before: $0.30 left. Counted as $0 the two days that failed would let $0.90 through.
  assert.equal(await spend.reserve(900000), BUSY);
  assert.equal(kvs.data.has('budget:2026-11-20'), false, 'nothing reserved');
  assert.equal(kvs.data.get('budget:install').past, undefined, 'the days are not kept');
  assert.ok(logs.includes('spend past days not read: 2 INTERNAL_SERVER_ERROR'), logs.join('\n'));
  fail = false;
  assert.equal((await spend.reserve(900000)).refusal.reason, 'budget', 'read again: $2.70 counted');
  assert.ok((await spend.reserve(300000)).reserved);
});

test('a key the batch read reports as not there (KEY_NOT_FOUND) is a day with no spend; another code of the same key is not', async () => {
  const kvs = fakeKvs();
  installedLongAgo(kvs);
  const { spend } = setup(T0, kvs);
  assert.ok((await spend.reserve(1000000)).reserved, 'all 29 days not there');
  assert.equal(kvs.data.get('budget:install').past.days.length, 29);
  const other = fakeKvs({ failBatch: (key) => (key === 'budget:2026-11-18' ? 'NOT_FOUND_ENTITY' : null) });
  installedLongAgo(other);
  assert.equal(await setup(T0, other).spend.reserve(10000), BUSY);
});

// ——— src/limits.js ———
test('the price of a call: from the list in credits, else the table, an unknown model at the dearest row; rounded up', () => {
  const listed = { models: [{ model: 'claude-sonnet-5', status: 'active', pricing: { inputCreditsPerMillionTokens: 20, outputCreditsPerMillionTokens: 20 } }] };
  // 20 credits per million tokens: $0.10 an input credit, $0.50 an output credit -> $2 and $10 per million tokens.
  assert.deepEqual(priceOf('claude-sonnet-5', listed), { in: 2, out: 10 });
  assert.deepEqual(priceOf('claude-sonnet-4-6', { models: [{ model: 'claude-sonnet-4-6', pricing: { inputCreditsPerMillionTokens: 30, outputCreditsPerMillionTokens: 30 } }] }), { in: 3, out: 15 });
  assert.deepEqual(priceOf('claude-sonnet-4-6', { models: [{ model: 'claude-sonnet-4-6', status: 'active' }] }), PRICES['claude-sonnet-4-6'], 'a list without prices: the table');
  assert.deepEqual(priceOf('claude-haiku-4-5-20251001', undefined), { in: 1, out: 5 });
  assert.deepEqual(priceOf('claude-new-model', undefined), { in: 5, out: 25 }, 'not in the table: the dearest row');
  for (const m of MODEL_PREFERENCE) assert.ok(PRICES[m], `the table prices ${m}`);
  // The place G1 measured on 21.11.2026 with Sonnet 4.6: 1987 in, 315 out.
  assert.equal(callCost({ input_tokens: 1987, output_tokens: 315 }, PRICES['claude-sonnet-4-6']), 10686);
  assert.equal(usd(10686), '0.010686');
  assert.equal(callCost({ input_tokens: 3, output_tokens: 0 }, { in: 2.5, out: 12.5 }), 8, 'rounded up to a micro-dollar');
  assert.equal(callCost({}, PRICES['claude-sonnet-5']), 0, 'a call that gave no usage costs nothing');
});

test('a fresh installation: $0.60 at once, $0.10 more each hour, the day limit from 4 hours on', () => {
  const at = (hours, spent = 0) => spendAvailable({ installedAt: T0, today: spent, past: [] }, T0 + hours * HOUR);
  assert.equal(FRESH_LIMIT, 600000);
  assert.equal(FRESH_PER_HOUR, 100000);
  assert.equal(at(0), 600000);
  assert.equal(at(0.5), 650000);
  assert.equal(at(1), 700000);
  assert.equal(at(4), 1000000);
  assert.equal(at(8), DAY_LIMIT, 'then the day limit');
  assert.equal(at(1, 120000), 580000, 'what was spent since the installation counts');
  assert.equal(at(0, 600000), 0);
  // The fresh limit holds what was spent since the installation, also across a UTC midnight.
  const lateInstall = Date.UTC(2026, 10, 19, 23, 30);
  assert.equal(spendAvailable({ installedAt: lateInstall, today: 0, past: [600000] }, lateInstall + HOUR), 100000);
  // No moment of installation known: as if installed now.
  assert.equal(spendAvailable({ today: 0, past: [] }, T0), 600000);
});

test('the day and the 30-day limit: $1.00 a UTC day, $3.00 in today and the 29 days before', () => {
  assert.equal(DAY_LIMIT, 1000000);
  assert.equal(MONTH_LIMIT, 3000000);
  assert.equal(spendDay(Date.UTC(2026, 10, 19, 23, 59)), '2026-11-19');
  assert.equal(spendDay(Date.UTC(2026, 10, 20, 0, 0)), '2026-11-20', 'the day is UTC');
  const days = pastDays(T0);
  assert.equal(days.length, 29);
  assert.equal(days[0], '2026-11-19');
  assert.equal(days[28], '2026-10-22');
  assert.equal(spendAvailable({ installedAt: longAgo, today: 0, past: [] }, T0), 1000000);
  assert.equal(spendAvailable({ installedAt: longAgo, today: 990000, past: [] }, T0), 10000);
  assert.equal(spendAvailable({ installedAt: longAgo, today: 1050000, past: [] }, T0), 0, 'never below nothing');
  const past = Array(29).fill(0);
  past[3] = 900000;
  past[10] = 900000;
  past[20] = 900000;
  assert.equal(spendAvailable({ installedAt: longAgo, today: 200000, past }, T0), 100000, '$3.00 - $2.90');
  assert.equal(spendAvailable({ installedAt: longAgo, today: 300000, past }, T0), 0);
});

test('spendRefusal and refillAfter: the reserve must fit; when a refused check could start', () => {
  const spend = { installedAt: longAgo, today: 950000, past: [] };
  assert.equal(spendRefusal(spend, 50000, T0), null, 'exactly what is left');
  const refused = spendRefusal(spend, 50001, T0);
  assert.equal(refused.reason, 'budget');
  assert.deepEqual(refused.refill, { hours: 21 }, 'at 00:00 UTC, 21 hours on, the day starts again');
  // Fresh: $0.60 spent at once; a check needing $0.04 fits an hour later ($0.70 - $0.60).
  assert.deepEqual(refillAfter({ installedAt: T0, today: 600000, past: [] }, 40000, T0), { hours: 1 });
  // 30 days used up: tomorrow the oldest day drops out (29 days ago) -> 22 hours from 02:00 UTC.
  const past = Array(29).fill(0);
  past[28] = 1000000;
  past[10] = 1000000;
  past[0] = 900000;
  const now = Date.UTC(2026, 10, 20, 2, 0);
  assert.equal(spendAvailable({ installedAt: longAgo, today: 100000, past }, now), 0);
  assert.deepEqual(refillAfter({ installedAt: longAgo, today: 100000, past }, 50000, now), { hours: 22 });
  assert.equal(refillAfter({ installedAt: longAgo, today: 0, past: [] }, DAY_LIMIT + 1, now), null, 'more than a day can ever give');
});

test('textTokens and the reserve of a call: above what the calls of the sample took, two ASCII characters a token, any other character at its UTF-8 bytes', () => {
  assert.equal(textTokens('abcd'), 2);
  assert.equal(textTokens('abc'), 2);
  assert.equal(textTokens('漢字'), 6);
  assert.equal(textTokens(`${'a'.repeat(2000)}${'漢'.repeat(2000)}`), 1000 + 6000);
  // Every script outside ASCII: not below the bytes of its UTF-8 form (a token holds at least one byte).
  const scripts = {
    russian: 'Батарея под окном громко стучит',
    korean_nfd: '회의실 창문 아래 라디에이터'.normalize('NFD'),
    cjk_ext_b: '𠀀𠀁𠀂𠀃𠀄𠀅',
    emoji: '🔥💧🚿🛠️🧯',
    thai: 'หม้อน้ำใต้หน้าต่าง',
    hindi: 'बैठक कक्ष की खिड़की',
    lone_surrogate: 'a\ud800b',
  };
  for (const [name, text] of Object.entries(scripts)) {
    const outside = [...text].filter((c) => c.codePointAt(0) > 0x7f).join('');
    assert.ok(textTokens(text) >= Buffer.byteLength(outside, 'utf8'), `${name}: ${textTokens(text)} tokens`);
  }
  assert.equal(textTokens('Батарея'), 14, 'Cyrillic: two bytes a letter');
  assert.equal(textTokens('𠀀'), 4, 'outside the BMP: four bytes');
  assert.equal(Object.keys(limits).some((k) => /DENSE/.test(k)), false);
  const data = JSON.parse(readFileSync(new URL('../sample/marrowby-house.json', import.meta.url), 'utf8'));
  const building = { floors: data.floors.map((f) => ({ id: f.id, name: f.name, order: f.order, plan: { w: f.plan.w, h: f.plan.h }, labels: f.labels })) };
  const rows = data.issues.filter((i) => i.state !== 'done').map((i) => ({ key: i.id, summary: i.summary, description: i.description, pin: { floor: i.floor, x: i.x, y: i.y } }));
  const places = placeClusters(rows, building.floors).filter((c) => c.length >= GROUP_MIN);
  const price = PRICES['claude-sonnet-4-6'];
  const g1 = callReserve(clusterPrompt(places[0], building), price);
  // measured on 21.11.2026: G1 1987 in / 316 out at most = $0.010701; G2 2027 / 276
  assert.ok(g1 > callCost({ input_tokens: 1987, output_tokens: 900 }, price), `G1 reserve ${g1}`);
  assert.ok(g1 < 40000, 'and not far above: under $0.04');
  const batch = callReserve(kindBatchPrompt(rows.slice(0, 18)), price);
  assert.ok(batch > callCost({ input_tokens: 1521 * 18 / 11, output_tokens: 60 * 18 }, price), `batch reserve ${batch}`);
});

// ——— Switching the model suggestions off ———
const CONFIG = { BLOCKED_CLOUD_IDS: [], BUTTON_ENABLED: true, BUTTON_EXPIRES: '2027-02-20T00:00:00Z' };

test('the code switches: the end date 20.02.2027, the switch for all, the list of blocked sites', async () => {
  const guard = await import('../src/guard-config.js');
  assert.deepEqual(guard.BLOCKED_CLOUD_IDS, [], 'no site is blocked in the code');
  assert.equal(guard.BUTTON_ENABLED, true);
  assert.equal(guard.BUTTON_EXPIRES, '2027-02-20T00:00:00Z');
  const src = readFileSync(new URL('../src/guard-config.js', import.meta.url), 'utf8');
  assert.match(src, /^export const BLOCKED_CLOUD_IDS = \[(.*)\];$/m, 'the line the spend guard rewrites');
  assert.match(src, /^export const BUTTON_ENABLED = (true|false);$/m, 'the line the spend guard rewrites');
  assert.equal(guard.NEW_INSTALLS_PAUSED_FROM, null, 'no new installation is paused in the code');
  assert.match(src, /^export const NEW_INSTALLS_PAUSED_FROM = null;$/m, 'the line the spend guard rewrites');
  assert.equal(configRefusal(CONFIG, 'site-1', Date.UTC(2027, 1, 19, 23, 59)), null);
  assert.equal(configRefusal(CONFIG, 'site-1', Date.UTC(2027, 1, 20, 0, 0)), 'expired');
  assert.equal(configRefusal({ ...CONFIG, BUTTON_EXPIRES: 'not a date' }, 'site-1', T0), 'expired', 'an unreadable date stops the model');
  assert.equal(configRefusal({ ...CONFIG, BUTTON_ENABLED: false }, 'site-1', T0), 'disabled');
  assert.equal(configRefusal({ ...CONFIG, BLOCKED_CLOUD_IDS: ['site-1'] }, 'site-1', T0), 'blocked');
  assert.equal(configRefusal({ ...CONFIG, BLOCKED_CLOUD_IDS: ['site-1'] }, 'site-2', T0), null);
  assert.equal(configRefusal({ ...CONFIG, BLOCKED_CLOUD_IDS: ['SITE-1'] }, 'site-1', T0), 'blocked', 'in any case');
  assert.equal(configRefusal({ ...CONFIG, BLOCKED_CLOUD_IDS: ['site-1'] }, 'Site-1', T0), 'blocked');
  assert.equal(siteOf('ari:cloud:jira::site/da91c35f-1234-4abc-9def-0123456789ab'), 'da91c35f-1234-4abc-9def-0123456789ab');
  assert.equal(siteOf(undefined), 'unknown');
});

test('new installations paused: from the moment on, an installation made then or later is refused; before it, not; an unreadable date or moment, refused', () => {
  const at = '2026-12-01T00:00:00Z';
  const from = Date.parse(at);
  const paused = { ...CONFIG, NEW_INSTALLS_PAUSED_FROM: at };
  assert.equal(limits.newInstallRefusal(CONFIG, from), null, 'no constant: nothing paused');
  assert.equal(limits.newInstallRefusal({ ...CONFIG, NEW_INSTALLS_PAUSED_FROM: null }, from), null);
  assert.equal(limits.newInstallRefusal(paused, from - 1), null, 'installed before');
  assert.equal(limits.newInstallRefusal(paused, from), 'new_install');
  assert.equal(limits.newInstallRefusal(paused, from + 1), 'new_install');
  assert.equal(limits.newInstallRefusal({ ...CONFIG, NEW_INSTALLS_PAUSED_FROM: 'not a date' }, from - 1), 'new_install');
  assert.equal(limits.newInstallRefusal(paused, NaN), 'new_install');
});

test('the feature flag: off by a rule - blocked; off for all - disabled; no rule for the environment, absent or unread - on', () => {
  const states = [
    [{ on: true, reason: 'absent' }, null],
    [{ on: false, reason: 'default' }, null],
    [{ on: true, reason: 'rule_match', rule: 'Everyone' }, null],
    [{ on: false, reason: 'rule_match', rule: 'Rule 2' }, 'blocked'],
    [{ on: false, reason: 'override' }, 'blocked'],
    [{ on: false, reason: 'disabled' }, 'disabled'],
    [{ on: false, reason: 'something new' }, 'disabled'],
    [{ on: true, reason: 'unavailable' }, null],
    [null, null],
  ];
  for (const [flag, refusal] of states) assert.equal(flagRefusal(flag), refusal, JSON.stringify(flag));
});
