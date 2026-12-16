// Пример «Marrowby House»: чистые функции загрузки и уборки — без сети и платформы.
// Данные примера — sample/marrowby-house.json (три этажа, десять организаций, 30 заявок с булавками).
// Сервер (src/sample-run.js) делает вызовы Jira по этим планам и складывает результат в запись sample:<projectId>.
import { PIN_KEY, nextFloorId, floorNo, cleanFloorName } from './logic.js';

export const sampleKey = (projectId) => `sample:${projectId}`;
export const lockKey = (projectId) => `samplejob:${projectId}`;
export const jobKey = (jobId) => `job:${jobId}`;

export const MAINTENANCE_TYPE = 'Report a maintenance issue';
export const NO_SIMPLE_TYPE = 'This project has no simple request type';
export const ALREADY_LOADED = 'Sample is already loaded';
export const REMOVAL_UNFINISHED = 'Sample removal is not finished';
export const ISSUE_BATCH = 10;

const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
const lower = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// ——— Тип заявки ———
// «Report a maintenance issue», если он есть в проекте; иначе — типы портала (у них есть группа) по порядку:
// годится первый, у которого обязательны только название и описание (сервер читает их поля по одному).
export function requestTypeChoice(types) {
  const list = (types || []).filter((t) => isObj(t) && t.id && t.issueTypeId);
  const maintenance = list.find((t) => lower(t.name) === lower(MAINTENANCE_TYPE));
  if (maintenance) return { type: maintenance, candidates: [] };
  return { type: null, candidates: list.filter((t) => Array.isArray(t.groupIds) && t.groupIds.length > 0) };
}

// Поля типа заявки (requestTypeFields): название есть, обязательны только название и описание.
export function isSimpleRequestType(fields) {
  const list = (fields || []).filter(isObj);
  if (!list.some((f) => f.fieldId === 'summary')) return false;
  return list.filter((f) => f.required).every((f) => f.fieldId === 'summary' || f.fieldId === 'description');
}

// Поля Jira, которые нужны примеру: «Request Type» и «Organizations» (у каждого сайта свои номера).
export function serviceFieldIds(fields) {
  const byType = (t) => ((fields || []).find((f) => isObj(f) && f.schema && f.schema.custom === t) || {}).id || null;
  return {
    requestType: byType('com.atlassian.servicedesk:vp-origin'),
    organizations: byType('com.atlassian.servicedesk:sd-customer-organizations'),
  };
}

// ——— Организации ———
// Организация примера с тем же именем, что уже есть на сайте, переиспользуется (без учёта регистра).
export function orgActions(sampleOrgs, siteOrgs) {
  const byName = new Map();
  for (const o of siteOrgs || []) if (isObj(o) && o.id != null && !byName.has(lower(o.name))) byName.set(lower(o.name), String(o.id));
  return (sampleOrgs || []).map((o) => ({ ref: o.id, name: o.name, role: o.role, existingId: byName.get(lower(o.name)) || null }));
}

// ——— Этажи и настройки здания ———
// Дата сдачи — «сегодня минус N месяцев» (день месяца прижимается к последнему дню, если его нет).
export function handoverDate(now, monthsAgo) {
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(now.getUTCDate(), last))).toISOString().slice(0, 10);
}

// Имя этажа примера не совпадает с этажами пользователя: «Level 3» → «Level 3 (sample)», если «Level 3» уже есть.
export function sampleFloorName(name, taken) {
  const used = new Set((taken || []).map(lower));
  const base = cleanFloorName(name);
  if (!used.has(lower(base))) return base;
  for (let i = 1; ; i += 1) {
    const n = i === 1 ? `${base} (sample)` : `${base} (sample ${i})`;
    if (!used.has(lower(n))) return n;
  }
}

const SETTINGS = ['handover', 'warrantyMonths', 'trades'];

// Здание с этажами и настройками примера. attachments: {L2: '10110', …} — вложения планов на служебной заявке;
// orgIds: {tarnfield: '12', …} — организации на сайте. Возвращает здание, номера этажей и прежние настройки.
export function withSample(building, data, { attachments, orgIds, now }) {
  const floors = [...(building.floors || [])];
  let order = floors.reduce((m, f) => Math.max(m, (f.order ?? 0) + 1), 0);
  let last = building.lastFloorNo;
  const floorIds = {};
  for (const df of [...data.floors].sort((a, b) => a.order - b.order)) {
    const id = nextFloorId(floors, last);
    last = floorNo(id);
    floorIds[df.id] = id;
    floors.push({
      id,
      name: sampleFloorName(df.name, floors.map((f) => f.name)),
      order: order++,
      plan: { attachmentId: String(attachments[df.id]), w: df.plan.w, h: df.plan.h },
      labels: df.labels.map((l) => ({ x: l.x, y: l.y, text: l.text })),
      rooms: df.rooms.map((r) => ({ id: r.id, label: r.label, x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 })),
    });
  }
  const settingsBefore = {};
  for (const k of SETTINGS) if (k in building) settingsBefore[k] = building[k];
  const s = data.settings;
  return {
    building: {
      ...building,
      floors,
      lastFloorNo: last,
      handover: handoverDate(now, s.handoverMonthsAgo),
      warrantyMonths: s.warrantyMonths,
      trades: s.trades.map((t) => ({ kind: t.kind, orgId: t.org ? String(orgIds[t.org]) : null })),
    },
    floorIds,
    settingsBefore,
  };
}

// Здание без примера: его этажи убраны, настройки — как были до него; служебная заявка, которую завёл пример,
// уходит вместе с ним, если этажей пользователя на ней нет. Счётчик номеров этажей помнит и этажи примера (у здания,
// где пример загружен до счётчика, он считается здесь от этажей до уборки).
export function withoutSample(building, record) {
  const own = new Set(Object.values(record.floorIds || {}));
  const floors = (building.floors || []).filter((f) => !own.has(f.id));
  const given = Number.isInteger(building.lastFloorNo) ? building.lastFloorNo : 0;
  const last = (building.floors || []).reduce((m, f) => Math.max(m, floorNo(f.id)), given);
  const next = { ...building, floors, lastFloorNo: last };
  for (const k of SETTINGS) delete next[k];
  Object.assign(next, record.settingsBefore || {});
  const dropPlansIssue = !!record.plansIssueCreated && floors.length === 0 && building.plansIssue === record.plansIssueCreated;
  if (dropPlansIssue) next.plansIssue = null;
  return { building: next, dropPlansIssue };
}

// ——— Заявки ———
const adf = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

// Тело одной заявки для POST /rest/api/3/issue/bulk: тип заявки, организация арендатора, булавка-свойство.
export function issueUpdate(issue, data, ctx) {
  const floor = data.floors.find((f) => f.id === issue.floor);
  const room = floor.rooms.find((r) => r.id === issue.room);
  const fields = {
    project: { id: String(ctx.projectId) },
    issuetype: { id: String(ctx.issueTypeId) },
    summary: issue.summary,
    description: adf(issue.description),
  };
  if (ctx.fields.requestType) fields[ctx.fields.requestType] = String(ctx.requestTypeId);
  if (ctx.fields.organizations && ctx.orgIds[issue.tenant]) fields[ctx.fields.organizations] = [Number(ctx.orgIds[issue.tenant])];
  const pin = { v: 1, floor: ctx.floorIds[issue.floor], x: issue.x, y: issue.y };
  if (room && room.label) pin.near = room.label;
  return { fields, properties: [{ key: PIN_KEY, value: pin }] };
}

// Ответ bulk → ключ каждой заявки пачки по порядку (null — элемент не создан). Jira отдаёт созданные по порядку,
// а несозданные — в errors с номером элемента.
export function bulkKeys(response, count) {
  const failed = new Set(((response && response.errors) || []).map((e) => e.failedElementNumber));
  const made = [...((response && response.issues) || [])];
  const keys = [];
  for (let i = 0; i < count; i += 1) keys.push(failed.has(i) ? null : (made.shift() || {}).key || null);
  return keys;
}

export const bulkErrorText = (response) => ((response && response.errors) || [])
  .map((e) => {
    const errs = (e.elementErrors && e.elementErrors.errors) || {};
    const msgs = (e.elementErrors && e.elementErrors.errorMessages) || [];
    return [...msgs, ...Object.entries(errs).map(([k, v]) => `${k}: ${v}`)].join('; ');
  })
  .filter(Boolean)
  .slice(0, 3)
  .join(' | ');

// ——— Состояния заявок ———
const TARGET = { in_progress: 'indeterminate', done: 'done' };
const AVOID_DONE = /cancel|declin|reject|won.?t|duplicate|withdraw/i;
const PREFER = { indeterminate: /progress|start/i, done: /done|resolv|complet|close/i };

const catOf = (t) => t && t.to && t.to.statusCategory && t.to.statusCategory.key;

// Обязательные поля перехода: заполнить можно только резолюцию («Done», если есть).
function transitionFields(t) {
  const out = {};
  for (const [id, f] of Object.entries((t && t.fields) || {})) {
    if (!f || !f.required) continue;
    if (id !== 'resolution') return null;
    const vals = Array.isArray(f.allowedValues) ? f.allowedValues : [];
    const v = vals.find((a) => lower(a.name) === 'done') || vals[0];
    if (!v) return null;
    out.resolution = v.id ? { id: String(v.id) } : { name: v.name };
  }
  return out;
}

function best(list, re) {
  return list.find((t) => re.test(`${t.name} ${t.to && t.to.name}`)) || list[0] || null;
}

// Следующий переход к состоянию примера: сразу в нужную категорию статуса, а для «done» без прямого перехода —
// сначала в «в работе» (цепочка до двух шагов ведёт сервер). null — дороги нет.
export function stepToward(transitions, state) {
  const target = TARGET[state];
  if (!target) return null;
  const usable = (transitions || []).filter((t) => isObj(t) && t.id && transitionFields(t) !== null);
  const direct = usable.filter((t) => catOf(t) === target && !(target === 'done' && AVOID_DONE.test(`${t.name} ${t.to && t.to.name}`)));
  const pick = best(direct, PREFER[target]);
  if (pick) return { id: String(pick.id), fields: transitionFields(pick), final: true };
  if (target === 'done') {
    const via = best(usable.filter((t) => catOf(t) === 'indeterminate'), PREFER.indeterminate);
    if (via) return { id: String(via.id), fields: transitionFields(via), final: false };
  }
  return null;
}

export const MAX_TRANSITION_STEPS = 2;

// ——— Ход работы ———
// Сколько шагов у загрузки и уборки — для полосы хода («Requests 17 of 30»).
export function loadTotal(data) {
  return 1 + data.organizations.length + data.floors.length + data.issues.length + statefulIssues(data).length;
}
export const statefulIssues = (data) => data.issues.filter((i) => i.state === 'in_progress' || i.state === 'done');

export const NOTES = {
  setup: () => 'Checking the project',
  orgs: (i, n) => `Creating organizations ${i} of ${n}`,
  floors: (i, n) => `Adding floors ${i} of ${n}`,
  requests: (i, n) => `Requests ${i} of ${n}`,
  states: (i, n) => `Setting request status ${i} of ${n}`,
  removeRequests: (i, n) => `Removing requests ${i} of ${n}`,
  removeFloors: () => 'Removing sample floors',
};

// ——— Уборка организаций ———
// usage: {orgId: число заявок не из примера с этой организацией}. Созданная примером и не занятая — удалить;
// занятая — оставить и сказать; переиспользованная — не удалять, но отвязать от сервис-деска, если привязал пример.
export function orgRemoval(record, usage) {
  const remove = [];
  const kept = [];
  for (const o of record.orgs || []) {
    const n = (usage && usage[o.id]) || 0;
    if (n > 0) kept.push({ ...o, used: n });
    else remove.push(o);
  }
  const unlink = (record.reusedOrgs || []).filter((o) => (record.linked || []).includes(o.id));
  return { remove, kept, unlink };
}

export const keptLine = (o) => `Kept: ${o.name} — used by ${plural(o.used, 'other request', 'other requests')}`;

// Организации удаляет нажавший (удалить организацию JSM может только администратор Jira, приложение — нет).
// Нажавший не администратор — одна строка на все оставленные.
export const keptNotAdminLine = (n) => `Kept: ${plural(n, 'organization', 'organizations')} — only a Jira administrator can delete organizations. They are no longer linked to this project.`;

// Какие организации ещё ждут шага от имени пользователя: созданные примером, не занятые чужими заявками, не убранные.
export function pendingOrgs(record) {
  const done = new Set(record.removedOrgs || []);
  return orgRemoval(record, record.usage).remove.filter((o) => !done.has(o.id));
}

// Что делает «Load sample building» по записи примера: загрузить, сказать «уже загружен» или «уборка не закончена».
export function loadGate(record) {
  if (!isObj(record)) return 'start';
  if (record.state === 'loaded') return 'already';
  if (record.state === 'removing') return 'unfinished';
  return 'start'; // загрузка, оборванная сбоем, продолжается
}

// Заявки, которые занимают организацию: ключи из поиска минус заявки примера.
export function otherRequests(keys, record) {
  const own = new Set((record.issues || []).filter(Boolean));
  return (keys || []).filter((k) => !own.has(k)).length;
}

// ——— Страница плана ———
// Заявки примера читаются ещё и по ключам (поиск на свежем сайте их первые минуты не видит): строки по ключам,
// которых нет в результате поиска, — впереди (заявки примера новее), без повторов.
export function mergeRows(searchRows, keyRows) {
  const seen = new Set((searchRows || []).map((r) => r.key));
  const extra = [];
  for (const r of keyRows || []) {
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    extra.push(r);
  }
  const num = (k) => Number(String(k).split('-').pop()) || 0;
  extra.sort((a, b) => num(b.key) - num(a.key));
  return [...extra, ...(searchRows || [])];
}

// Сводка записи примера для интерфейса: без номеров вложений и организаций.
export function sampleSummary(record) {
  if (!isObj(record)) return null;
  return {
    state: record.state,
    name: record.name || null,
    at: record.at || null,
    requests: (record.issues || []).filter(Boolean).length,
    floors: Object.keys(record.floorIds || {}).length,
    firstFloor: (record.floorIds || {})[Object.keys(record.floorIds || {})[0]] || null,
    userStep: record.state === 'removing' && !!record.userStep,
  };
}

// Итог загрузки для строки «30 requests pinned where they are: 26 open, 4 already done.» — по данным и достигнутым статусам.
export function loadCounts(data, record) {
  const requests = (record.issues || []).filter(Boolean).length;
  const done = data.issues.filter((x) => (record.states || {})[x.id] === 'done').length;
  return { requests, open: requests - done, done };
}
