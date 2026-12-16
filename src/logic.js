// Чистая логика Floorpin: модель данных (карта сборки, раздел 2), координаты булавок, фильтры, кодирование картинки плана.
// Используется и сервером (src/index.js), и интерфейсом (static/floorpin/src) — без обращений к сети и платформе.

export const PIN_KEY = 'floorpin.pin';
// Панель формы портала (portalRequestCreatePropertyPanel) сохраняет данные view.submit в свойство заявки
// с ключом — UUID из app.id манифеста, в обёртке {fields:[{key, value}], isValid}.
export const FORM_PIN_KEY = '8271e83f-7a5d-4796-9951-f3f2ad5c1500';
export const FORM_PIN_FIELD = 'pin';
export const NEAR_MAX = 80;
export const PLANS_SUMMARY = 'Floorpin: floor plans (do not close)';
export const MAX_PLAN_SIDE = 2000;
// Запрос из интерфейса в функцию Forge — не больше 500 КБ; base64 раздувает байты на треть, плюс поля запроса.
export const UPLOAD_BUDGET = 350000;
export const PLAN_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export const FLOOR_NAME_MAX = 60;
export const PAGE_SIZE = 100;

export const buildingKey = (projectId) => `building:${projectId}`;

export const emptyBuilding = () => ({ v: 1, plansIssue: null, floors: [] });

const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
const finite = (n) => typeof n === 'number' && Number.isFinite(n);

// Здание из хранилища: недостающее — по умолчанию, чужие поля (handover, trades…) — как есть, этажи — по порядку.
export function normalizeBuilding(raw) {
  if (!isObj(raw)) return emptyBuilding();
  const floors = Array.isArray(raw.floors)
    ? raw.floors.filter((f) => isObj(f) && typeof f.id === 'string' && f.id && isObj(f.plan))
    : [];
  floors.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return { ...raw, v: 1, plansIssue: typeof raw.plansIssue === 'string' ? raw.plansIssue : null, floors };
}

// Номер этажа из идентификатора f1, f2…; идентификатор другого вида — 0.
export function floorNo(id) {
  const m = /^f(\d+)$/.exec(id || '');
  return m ? Number(m[1]) : 0;
}

// Идентификатор этажа: f1, f2… — следующий за наибольшим из номеров этажей и last, номера последнего выданного
// (счётчик здания lastFloorNo). Номер убранного этажа так не выдаётся снова: заявка, у которой осталась булавка
// на убранном этаже, не всплывёт на новом. У здания без счётчика номер считается от его этажей.
export function nextFloorId(floors, last = 0) {
  let max = Number.isInteger(last) && last > 0 ? last : 0;
  for (const f of floors || []) max = Math.max(max, floorNo(f.id));
  return `f${max + 1}`;
}

export function cleanFloorName(name) {
  return typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
}

// Проверка данных нового этажа; null — всё в порядке, иначе текст ошибки для человека.
export function floorInputError(building, { name, w, h, mime, bytes }) {
  const n = cleanFloorName(name);
  if (!n) return 'Give the floor a name.';
  if (n.length > FLOOR_NAME_MAX) return `Keep the floor name under ${FLOOR_NAME_MAX} characters.`;
  if ((building.floors || []).some((f) => cleanFloorName(f.name).toLowerCase() === n.toLowerCase())) {
    return `There is already a floor called "${n}".`;
  }
  if (!PLAN_TYPES.includes(mime)) return 'Use a PNG, JPG or WebP image.';
  if (![w, h].every((d) => Number.isInteger(d) && d > 0 && d <= MAX_PLAN_SIDE)) return 'The image size is not valid.';
  if (!Number.isInteger(bytes) || bytes <= 0) return 'The image is empty.';
  if (bytes > UPLOAD_BUDGET) return 'The image is too large to upload.';
  return null;
}

// The first bytes of the image of a new floor: those of a PNG, a JPEG or a WebP file — any of the three, not
// necessarily the type given: a small file goes as it is with the type of its name, and a JPEG named .png is shown
// all the same. bytes — Buffer or Uint8Array.
export function isPlanImage(bytes) {
  const b = bytes || [];
  const at = (i, list) => b.length >= i + list.length && list.every((v, k) => b[i + k] === v);
  return at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) || at(0, [0xff, 0xd8, 0xff])
    || (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50]));
}

export function withFloor(building, { name, attachmentId, w, h }) {
  const floors = building.floors || [];
  const floor = {
    id: nextFloorId(floors, building.lastFloorNo),
    name: cleanFloorName(name),
    order: floors.reduce((m, f) => Math.max(m, (f.order ?? 0) + 1), 0),
    plan: { attachmentId: String(attachmentId), w, h },
    labels: [],
  };
  return { building: { ...building, floors: [...floors, floor], lastFloorNo: floorNo(floor.id) }, floor };
}

export const round3 = (n) => Math.round(n * 1000) / 1000;
export const clamp01 = (n) => Math.min(1, Math.max(0, n));

// Точка экрана → доли ширины и высоты картинки плана (rect — её getBoundingClientRect()).
export function toFraction(clientX, clientY, rect) {
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
  return {
    x: round3(clamp01((clientX - rect.left) / rect.width)),
    y: round3(clamp01((clientY - rect.top) / rect.height)),
  };
}

// Перетаскивание: булавка сохраняет смещение от точки, за которую её взяли.
export const grabOffset = (pin, pointer) => ({ dx: pin.x - pointer.x, dy: pin.y - pointer.y });
export const dragTo = (pointer, off) => ({ x: round3(clamp01(pointer.x + off.dx)), y: round3(clamp01(pointer.y + off.dy)) });

export const makePin = (floor, x, y) => ({ v: 1, floor, x: round3(clamp01(x)), y: round3(clamp01(y)) });

// Свойство floorpin.pin заявки: {v:1, floor, x, y, near?}; всё, что не по форме, — null.
export function readPin(value) {
  if (!isObj(value) || value.v !== 1) return null;
  if (typeof value.floor !== 'string' || !value.floor || value.floor.length > 40) return null;
  if (!finite(value.x) || !finite(value.y) || value.x < 0 || value.x > 1 || value.y < 0 || value.y > 1) return null;
  const pin = { v: 1, floor: value.floor, x: value.x, y: value.y };
  if (typeof value.near === 'string' && value.near && value.near.length <= NEAR_MAX) pin.near = value.near;
  return pin;
}

// Что панель формы отдаёт в view.submit: булавка или ничего; isValid — всегда true (булавка необязательна).
export const formSubmission = (pin) => ({
  fields: pin ? [{ key: FORM_PIN_FIELD, value: { v: 1, floor: pin.floor, x: pin.x, y: pin.y } }] : [],
  isValid: true,
});

// Свойство формы портала → {v:1, floor, x, y} или null (обёртки нет, булавки в ней нет или она не по форме).
export function readFormPin(value) {
  if (!isObj(value) || !Array.isArray(value.fields)) return null;
  const f = value.fields.find((x) => isObj(x) && x.key === FORM_PIN_FIELD);
  if (!f) return null;
  const pin = readPin(f.value);
  return pin && { v: 1, floor: pin.floor, x: pin.x, y: pin.y };
}

// Булавка заявки по её свойствам: floorpin.pin, а пока перенос не случился — булавка формы портала.
export function pinOf(properties) {
  const p = properties || {};
  return readPin(p[PIN_KEY]) || readFormPin(p[FORM_PIN_KEY]);
}

// Ближайшая подпись помещения к точке; расстояние — в пикселях картинки (доли x и y не равны по длине).
export function nearestLabel(labels, x, y, w = 1, h = 1) {
  let best = null;
  let bestD = Infinity;
  for (const l of labels || []) {
    if (!isObj(l) || typeof l.text !== 'string' || !l.text.trim() || !finite(l.x) || !finite(l.y)) continue;
    const d = ((l.x - x) * w) ** 2 + ((l.y - y) * h) ** 2;
    if (d < bestD) { bestD = d; best = l.text.trim().slice(0, NEAR_MAX); }
  }
  return best;
}

// The name of the place of a point on a floor: the room whose outline holds it (the smallest one when outlines
// overlap); no outlines on the floor, or the point is outside all of them — the nearest label.
export function placeName(floor, x, y) {
  let best = null;
  let bestArea = Infinity;
  for (const r of (floor && Array.isArray(floor.rooms) ? floor.rooms : [])) {
    if (!isObj(r) || typeof r.label !== 'string' || !r.label.trim() || ![r.x0, r.y0, r.x1, r.y1].every(finite)) continue;
    const [x0, x1] = r.x0 <= r.x1 ? [r.x0, r.x1] : [r.x1, r.x0];
    const [y0, y1] = r.y0 <= r.y1 ? [r.y0, r.y1] : [r.y1, r.y0];
    if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    const area = (x1 - x0) * (y1 - y0);
    if (area < bestArea) { bestArea = area; best = r.label.trim().slice(0, NEAR_MAX); }
  }
  if (best) return best;
  const plan = (floor && floor.plan) || {};
  return nearestLabel(floor && floor.labels, x, y, plan.w, plan.h);
}

// Булавка формы в модели floorpin.pin: этаж есть в здании, доли в пределах 0…1, near — помещение или ближайшая подпись.
export function pinFromForm(formPin, building) {
  if (!formPin) return null;
  const floor = ((building && building.floors) || []).find((f) => f.id === formPin.floor);
  if (!floor) return null;
  const pin = makePin(floor.id, formPin.x, formPin.y);
  const near = placeName(floor, pin.x, pin.y);
  if (near) pin.near = near;
  return pin;
}

// Обработчик создания заявки: что делать со свойствами заявки. Повтор ничего не ломает —
// булавку, которая уже есть в floorpin.pin (в том числе перенесённую координатором), он не трогает.
export function migrationStep(properties, building) {
  const p = properties || {};
  if (readPin(p[PIN_KEY])) return { action: 'skip', reason: 'has-pin' };
  if (!(FORM_PIN_KEY in p)) return { action: 'wait', reason: 'no-form-property' };
  const form = readFormPin(p[FORM_PIN_KEY]);
  if (!form) return { action: 'skip', reason: 'no-pin-in-form' };
  const pin = pinFromForm(form, building);
  if (!pin) return { action: 'skip', reason: 'unknown-floor' };
  return { action: 'write', pin };
}

// Этажи для портала: без идентификаторов вложений и служебной заявки.
export const portalFloors = (building) => ((building && building.floors) || [])
  .map((f) => ({ id: f.id, name: f.name, w: f.plan.w, h: f.plan.h }));

// Только что созданные заявки проекта: запись хранилища recent:<projectId> = {keys: [{key, at}]}, at — миллисекунды.
// Поиск Jira видит новую заявку не сразу (на свежем сайте — до минуты), поэтому страница плана первые полчаса
// читает такие заявки ещё и по ключам. Новейшие первыми, не больше RECENT_MAX.
export const recentKey = (projectId) => `recent:${projectId}`;
export const RECENT_MAX = 20;
export const RECENT_MS = 30 * 60 * 1000;

// Записи моложе получаса, по одной на ключ, новейшие первыми; всё не по форме пропускается.
function recentEntries(record, now) {
  const list = isObj(record) && Array.isArray(record.keys) ? record.keys : [];
  const seen = new Set();
  const out = [];
  for (const e of [...list].filter((x) => isObj(x) && finite(x.at)).sort((a, b) => b.at - a.at)) {
    if (typeof e.key !== 'string' || !ISSUE_KEY_RE.test(e.key) || seen.has(e.key) || !(now - e.at <= RECENT_MS)) continue;
    seen.add(e.key);
    out.push({ key: e.key, at: e.at });
  }
  return out.slice(0, RECENT_MAX);
}

// Ключи, которые страница плана читает к поиску.
export const recentKeys = (record, now) => recentEntries(record, now).map((e) => e.key);

// Запись после новой заявки: она первой, тот же ключ — один раз, старше получаса и сверх RECENT_MAX — выброшены.
export const withRecent = (record, key, now) => ({
  keys: [{ key, at: now }, ...recentEntries(record, now).filter((e) => e.key !== key)].slice(0, RECENT_MAX),
});

// Категория статуса Jira → группа булавки.
export function statusGroup(categoryKey) {
  if (categoryKey === 'indeterminate') return 'progress';
  if (categoryKey === 'done') return 'done';
  return 'todo';
}

export const STATUS_LABELS = { todo: 'To do', progress: 'In progress' };

// Заявка из ответа поиска Jira → строка интерфейса.
export function toIssueRow(issue) {
  const f = (issue && issue.fields) || {};
  const status = f.status || {};
  return {
    key: issue.key,
    summary: typeof f.summary === 'string' ? f.summary : '',
    status: { name: status.name || '', group: statusGroup(status.statusCategory && status.statusCategory.key) },
    pin: pinOf(issue.properties),
  };
}

export function openIssuesJql(projectId) {
  const id = Number(projectId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('bad project id');
  return `project = ${id} AND statusCategory != Done ORDER BY created DESC`;
}

// Булавка «на плане», если её этаж есть в здании; остальные — в списке «Without a pin».
export function splitByPin(rows, floors) {
  const ids = new Set((floors || []).map((f) => f.id));
  const pinned = [];
  const unpinned = [];
  for (const r of rows || []) {
    if (r.status.group === 'done') continue;
    (r.pin && ids.has(r.pin.floor) ? pinned : unpinned).push(r);
  }
  return { pinned, unpinned };
}

// Фильтры экрана: этаж и статус ('all' | 'todo' | 'progress').
export function filterPins(pinned, { floorId, status }) {
  return (pinned || []).filter((r) => r.pin.floor === floorId && (status === 'all' || !status || r.status.group === status));
}

export function countByStatus(rows) {
  const c = { all: 0, todo: 0, progress: 0 };
  for (const r of rows || []) {
    if (r.status.group === 'done') continue;
    c.all += 1;
    c[r.status.group] += 1;
  }
  return c;
}

export const replacePin = (rows, key, pin) => (rows || []).map((r) => (r.key === key ? { ...r, pin } : r));

export const isDrag = (dx, dy, threshold = 4) => dx * dx + dy * dy > threshold * threshold;

export function fitWithin(w, h, max = MAX_PLAN_SIDE) {
  const scale = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)), scale };
}

// Можно ли отправить файл как есть, без перекодирования.
export const canSendOriginal = ({ w, h, type, size }) =>
  PLAN_TYPES.includes(type) && Math.max(w, h) <= MAX_PLAN_SIDE && size > 0 && size <= UPLOAD_BUDGET;

// Порядок попыток кодирования в браузере: PNG (чертёж остаётся чётким), затем WebP с потерями, затем меньший размер.
export function encodingLadder(w, h) {
  const steps = [];
  const at = (max, type, quality) => ({ ...fitWithin(w, h, max), type, quality });
  steps.push(at(MAX_PLAN_SIDE, 'image/png'));
  for (const q of [0.9, 0.8, 0.7]) steps.push(at(MAX_PLAN_SIDE, 'image/webp', q));
  for (const q of [0.8, 0.7]) steps.push(at(1600, 'image/webp', q));
  steps.push(at(1280, 'image/webp', 0.7));
  return steps;
}

export const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/;
