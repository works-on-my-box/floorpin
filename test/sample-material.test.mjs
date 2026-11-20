// Тест целостности материала примера Marrowby House: данные, планы, группы, тексты.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sample');
const data = JSON.parse(fs.readFileSync(path.join(DIR, 'marrowby-house.json'), 'utf8'));

const KINDS = ['plumbing', 'electrical', 'hvac', 'joinery', 'decorating', 'glazing', 'cleaning', 'other'];
const STATES = ['open', 'in_progress', 'done'];
const NAMES = [
  'Marrowby House',
  'Orrinwell Partners', 'Caddowe Analytics', 'Halvorne Legal', 'Velmarsh Studio',
  'Kellbright Electrical', 'Tarnfield Plumbing & Heating', 'Tessmere Air', 'Quarrow Joinery', 'Ferrimond Decorating', 'Paneworth Glazing',
];
const PLAN_W = 2000;
const PLAN_H = 1250;
const PIN_INSET = 15 / PLAN_W; // булавка не ближе 15 px к оси стены
const R = data.expect.groupRadius;

const floorById = Object.fromEntries(data.floors.map((f) => [f.id, f]));
const orgById = Object.fromEntries(data.organizations.map((o) => [o.id, o]));
const issues = data.issues;
const inGroup = (g) => issues.filter((x) => x.group === g);
// расстояние в долях ширины плана; y переводится в те же единицы
const dist = (a, b) => Math.hypot(a.x - b.x, (a.y - b.y) * (PLAN_H / PLAN_W));
const riser = (floorId, id) => floorById[floorId].risers.find((r) => r.id === id);
const roomOf = (iss) => floorById[iss.floor].rooms.find((r) => r.id === iss.room);
const texts = (iss) => `${iss.summary} ${iss.description}`;

test('этажи, планы и размеры файлов', () => {
  assert.deepEqual(data.floors.map((f) => f.name), ['Level 2', 'Level 3', 'Level 4']);
  for (const f of data.floors) {
    assert.equal(f.plan.w, PLAN_W);
    assert.equal(f.plan.h, PLAN_H);
    const svg = fs.readFileSync(path.join(DIR, f.plan.svg), 'utf8');
    assert.match(svg, /viewBox="0 0 2000 1250"/);
    const png = fs.readFileSync(path.join(DIR, f.plan.file));
    assert.equal(png.readUInt32BE(16), 2000, `${f.plan.file}: ширина`);
    assert.equal(png.readUInt32BE(20), 1250, `${f.plan.file}: высота`);
    assert.ok(png.length <= 600 * 1024, `${f.plan.file}: ${png.length} байт > 600 КБ`);
    const small = fs.readFileSync(path.join(DIR, f.plan.file.replace('.png', '-312.png')));
    assert.equal(small.readUInt32BE(16), 312, 'копия 312 px');
  }
});

test('в SVG и PNG нет комментариев и метаданных, только элементы рисунка', () => {
  for (const f of data.floors) {
    const svg = fs.readFileSync(path.join(DIR, f.plan.svg), 'utf8');
    assert.ok(!svg.includes('<!--'), 'комментарий в SVG');
    assert.ok(!/<metadata|<desc|<title|generator/i.test(svg), 'метаданные в SVG');
    const tags = new Set([...svg.matchAll(/<([a-z]+)/g)].map((m) => m[1]));
    for (const t of tags) assert.ok(['svg', 'rect', 'g', 'line', 'polyline', 'path', 'text', 'tspan'].includes(t), `элемент <${t}> в SVG`);
    const png = fs.readFileSync(path.join(DIR, f.plan.file));
    const chunks = [];
    for (let p = 8; p < png.length;) {
      const len = png.readUInt32BE(p);
      chunks.push(png.toString('ascii', p + 4, p + 8));
      p += 12 + len;
    }
    for (const c of chunks) assert.ok(['IHDR', 'PLTE', 'IDAT', 'IEND'].includes(c), `${f.plan.file}: фрагмент ${c}`);
  }
});

test('помещения покрывают этаж без зазоров и наложений, сердцевина и стояки одинаковы на всех этажах', () => {
  const shell = { x0: 90, y0: 80, x1: 1910, y1: 1120 };
  const px = (r) => [r.x0 * PLAN_W, r.y0 * PLAN_H, r.x1 * PLAN_W, r.y1 * PLAN_H].map((v) => Math.round(v));
  const core = (f) => JSON.stringify(f.rooms.filter((r) => ['wc', 'awc', 'r1', 'lifts', 'lobby', 'stair', 'elec', 'r2'].includes(r.id)));
  for (const f of data.floors) {
    let area = 0;
    const rects = f.rooms.map(px);
    for (const [x0, y0, x1, y1] of rects) {
      assert.ok(x0 >= shell.x0 && y0 >= shell.y0 && x1 <= shell.x1 && y1 <= shell.y1);
      area += (x1 - x0) * (y1 - y0);
    }
    assert.equal(area, (shell.x1 - shell.x0) * (shell.y1 - shell.y0), `${f.id}: площадь`);
    for (let a = 0; a < rects.length; a++) {
      for (let b = a + 1; b < rects.length; b++) {
        const [p, q] = [rects[a], rects[b]];
        const ov = Math.min(p[2], q[2]) > Math.max(p[0], q[0]) && Math.min(p[3], q[3]) > Math.max(p[1], q[1]);
        assert.ok(!ov, `${f.id}: ${f.rooms[a].id} и ${f.rooms[b].id} наложились`);
      }
    }
    assert.equal(new Set(f.rooms.map((r) => r.id)).size, f.rooms.length, `${f.id}: id помещений`);
    assert.equal(core(f), core(data.floors[0]), `${f.id}: сердцевина отличается`);
    assert.deepEqual(f.risers, data.floors[0].risers, `${f.id}: стояки не на месте`);
    for (const t of f.tenants) assert.equal(orgById[t]?.role, 'tenant');
  }
  assert.deepEqual(data.floors.map((f) => f.tenants), [['caddowe', 'orrinwell'], ['halvorne'], ['velmarsh']]);
});

test('подписи: у каждого помещения — в его центре, стояки — в центре шахты, номера по этажу', () => {
  for (const f of data.floors) {
    assert.equal(f.labels.length, f.rooms.length);
    const prefix = f.name.replace('Level ', '');
    for (const l of f.labels) {
      assert.ok(l.x > 0 && l.x < 1 && l.y > 0 && l.y < 1);
      assert.ok(l.text.length > 1);
    }
    for (const r of f.rooms) {
      const numbered = /^\d\.\d\d$/.test(r.id);
      if (numbered) assert.ok(r.id.startsWith(`${prefix}.`), `${r.id} на ${f.id}`);
      const l = f.labels.find((q) => q.text === r.label);
      assert.ok(l, `нет подписи ${r.label}`);
      if (r.id === 'r1' || r.id === 'r2') {
        const p = f.risers.find((q) => q.id === r.id.toUpperCase());
        assert.deepEqual([l.x, l.y], [p.x, p.y]);
      } else {
        assert.ok(Math.abs(l.x - (r.x0 + r.x1) / 2) < 1e-4 && Math.abs(l.y - (r.y0 + r.y1) / 2) < 1e-4);
      }
    }
    assert.ok(f.labels.some((l) => l.text === `Kitchen ${prefix}E`));
    assert.ok(f.labels.some((l) => l.text === 'Riser R1') && f.labels.some((l) => l.text === 'Riser R2'));
  }
});

test('организации — только из списка задания; настройки здания', () => {
  assert.deepEqual([data.building.name, ...data.organizations.map((o) => o.name)].sort(), [...NAMES].sort());
  assert.equal(data.settings.handoverMonthsAgo, 10);
  assert.equal(data.settings.warrantyMonths, 12);
  assert.deepEqual(data.settings.trades.map((t) => t.kind), KINDS);
  for (const t of data.settings.trades) {
    if (t.kind === 'cleaning' || t.kind === 'other') assert.equal(t.org, null);
    else assert.equal(orgById[t.org].trade, t.kind, t.kind);
  }
  assert.equal(new Set(data.settings.trades.filter((t) => t.org).map((t) => t.org)).size, 6);
});

test('заявки: 30, координаты в пределах, булавка внутри своего помещения, арендатор совпадает', () => {
  assert.equal(issues.length, 30);
  assert.equal(new Set(issues.map((x) => x.id)).size, 30);
  for (const x of issues) {
    assert.ok(floorById[x.floor], x.id);
    assert.ok(x.x >= 0 && x.x <= 1 && x.y >= 0 && x.y <= 1, `${x.id}: вне плана`);
    const r = roomOf(x);
    assert.ok(r, `${x.id}: нет помещения ${x.room}`);
    const insetY = PIN_INSET * (PLAN_W / PLAN_H);
    assert.ok(x.x > r.x0 + PIN_INSET && x.x < r.x1 - PIN_INSET && x.y > r.y0 + insetY && x.y < r.y1 - insetY, `${x.id}: булавка вне ${x.room}`);
    assert.equal(orgById[x.tenant]?.role, 'tenant', x.id);
    assert.ok(floorById[x.floor].tenants.includes(x.tenant), `${x.id}: арендатор не с этого этажа`);
    assert.ok(r.tenant === null || r.tenant === x.tenant, `${x.id}: помещение другого арендатора`);
    assert.ok(KINDS.includes(x.expectedKind), `${x.id}: вид работ ${x.expectedKind}`);
    assert.ok(STATES.includes(x.state), `${x.id}: состояние ${x.state}`);
    if (x.group) assert.ok(['G1', 'G2', 'G3'].includes(x.group));
  }
});

test('тексты: коротко, без цифр и дат, без почты, телефонов и имён людей', () => {
  const dateWords = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|yesterday|today|tomorrow|tonight|weekend|last week|next week|ago)\b/i;
  for (const x of issues) {
    const t = texts(x);
    assert.ok(x.summary.length >= 10 && x.summary.length <= 60, `${x.id}: длина названия`);
    assert.ok(!/[.!?]$/.test(x.summary), `${x.id}: точка в названии`);
    const sentences = x.description.split(/(?<=[.!?])\s+/).filter(Boolean);
    assert.ok(sentences.length >= 1 && sentences.length <= 2, `${x.id}: ${sentences.length} предложений`);
    assert.ok(/[.!?]$/.test(x.description), `${x.id}: описание без конца предложения`);
    assert.ok(!/\d/.test(t), `${x.id}: цифры в тексте`);
    assert.ok(!dateWords.test(t), `${x.id}: дата в тексте`);
    assert.ok(!/@|https?:|www\./i.test(t), `${x.id}: почта или ссылка`);
    assert.ok(!/\b(tap|taps|sink|faucet|handover)\b/i.test(t), `${x.id}: запрещённое слово`);
    for (const n of NAMES) assert.ok(!t.includes(n.split(' ')[0]), `${x.id}: название организации в тексте`);
    // имена людей: слово с заглавной не в начале предложения допускается только из списка
    for (const s of [x.summary, ...sentences]) {
      const words = s.split(/\s+/).slice(1);
      for (const w of words) if (/^[A-Z]/.test(w)) assert.ok(['WC'].includes(w.replace(/[^A-Za-z]/g, '')), `${x.id}: «${w}»`);
    }
  }
});

test('G1 «стояк R2»: пять заявок, три этажа, три арендатора, все у R2; в круге — одна приманка другого вида', () => {
  const g = inGroup('G1');
  assert.equal(g.length, 5);
  assert.deepEqual([...new Set(g.map((x) => x.floor))].sort(), ['L2', 'L3', 'L4']);
  assert.equal(new Set(g.map((x) => x.tenant)).size, 3);
  assert.deepEqual(g.map((x) => x.floor).sort(), ['L2', 'L3', 'L3', 'L4', 'L4']);
  for (const x of g) {
    assert.equal(x.expectedKind, 'plumbing');
    assert.equal(x.state, 'open');
    assert.ok(dist(x, riser(x.floor, 'R2')) <= R, `${x.id}: ${dist(x, riser(x.floor, 'R2')).toFixed(3)} > ${R}`);
    assert.ok(!/riser/i.test(texts(x)), `${x.id}: слово riser`);
  }
  assert.ok(g.filter((x) => /leak/i.test(texts(x))).length <= 1, 'leak больше чем в одной');
  assert.equal(new Set(g.map((x) => x.summary.split(' ').slice(0, 2).join(' '))).size, 5, 'одинаковые начала названий');
  const inR2 = (x) => dist(x, riser(x.floor, 'R2')) <= R;
  // вид plumbing в радиусе R2 по трём этажам — ровно пять, и это G1
  const plumbingIn = issues.filter((x) => x.expectedKind === 'plumbing' && inR2(x));
  assert.equal(plumbingIn.length, 5);
  assert.ok(plumbingIn.every((x) => x.group === 'G1'));
  // в радиусе G1 на Level 3 — ровно одна открытая заявка другого вида работ, на Level 2 и 4 — ни одной чужой
  const foreignIn = issues.filter((x) => x.group !== 'G1' && inR2(x));
  assert.equal(foreignIn.length, 1, `чужие в круге: ${foreignIn.map((x) => x.id)}`);
  const [decoy] = foreignIn;
  assert.equal(decoy.floor, 'L3');
  assert.equal(decoy.state, 'open');
  assert.notEqual(decoy.expectedKind, 'plumbing');
  assert.ok(!decoy.group);
  assert.ok(!/water|wet|damp|leak|drip|stain|soak|moist|mou?ld|musty|humid|puddle|pool|condensation|bubbl|spill|flood|tile/i.test(texts(decoy)), `${decoy.id}: слово о воде или сырости`);
  assert.ok(data.expect.groups.G1.notInGroup.some((n) => n.issue === decoy.id && /electrical|kind of work/i.test(n.reason)), 'в expect нет пояснения о приманке');
  // вторая приманка на Level 3 — дальше радиуса и ближе 1,6 радиуса от группы, другого вида
  const g3 = g.filter((m) => m.floor === 'L3');
  const outer = issues.filter((x) => x.floor === 'L3' && !x.group && !inR2(x)
    && Math.min(...g3.map((m) => dist(x, m))) > R && Math.min(...g3.map((m) => dist(x, m))) <= 1.6 * R);
  assert.ok(outer.length >= 1, 'нет второй приманки');
  for (const x of outer) assert.notEqual(x.expectedKind, 'plumbing');
});

test('G2 «жарко в углу»: три заявки на Level 4 в соседних помещениях юго-западного угла', () => {
  const g = inGroup('G2');
  assert.equal(g.length, 3);
  const rooms = g.map(roomOf);
  assert.equal(new Set(g.map((x) => x.room)).size, 3);
  for (const x of g) {
    assert.equal(x.floor, 'L4');
    assert.equal(x.expectedKind, 'hvac');
    assert.equal(x.state, 'open');
    assert.ok(x.x < 0.3 && x.y > 0.55, `${x.id}: не юго-запад`);
  }
  const touch = (p, q) => {
    const sx = Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0); const sy = Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0);
    return (Math.abs(sx) < 1e-6 && sy > 0) || (Math.abs(sy) < 1e-6 && sx > 0);
  };
  // помещения группы связаны общими стенами
  const seen = new Set([0]);
  for (let k = 0; k < 3; k++) for (const a of [...seen]) for (let b = 0; b < 3; b++) if (touch(rooms[a], rooms[b])) seen.add(b);
  assert.equal(seen.size, 3, 'помещения G2 не соседние');
  for (const x of issues.filter((q) => q.floor === 'L4' && q.expectedKind === 'hvac' && q.group !== 'G2')) {
    for (const m of g) assert.ok(dist(x, m) > R, `${x.id} рядом с G2`);
  }
});

test('G3 «повтор»: закрытая и открытая заявка о той же двери в той же точке на Level 2', () => {
  const g = inGroup('G3');
  assert.equal(g.length, 2);
  assert.ok(g.every((x) => x.floor === 'L2' && x.expectedKind === 'joinery' && x.room === g[0].room));
  assert.deepEqual(g.map((x) => x.state).sort(), ['done', 'open']);
  assert.ok(dist(g[0], g[1]) <= 0.01, 'не в одной точке');
  assert.ok(g.every((x) => /door/i.test(texts(x))));
});

test('одиночные: 20, все виды работ и все арендаторы, четыре гарантийных по отделке, не меньше двух неочевидных', () => {
  const singles = issues.filter((x) => !x.group);
  assert.equal(singles.length, 20);
  assert.deepEqual([...new Set(singles.map((x) => x.expectedKind))].sort(), [...KINDS].sort());
  assert.equal(new Set(singles.map((x) => x.tenant)).size, 4);
  assert.deepEqual([...new Set(singles.map((x) => x.floor))].sort(), ['L2', 'L3', 'L4']);
  const w = issues.filter((x) => x.warrantyDefect);
  assert.equal(w.length, 4);
  for (const x of w) {
    assert.ok(!x.group);
    assert.ok(['decorating', 'joinery'].includes(x.expectedKind), x.id);
  }
  assert.ok(issues.filter((x) => x.kindNotObvious && !x.group).length >= 2);
});
