// Функции страницы «Floor plan». Проект берётся из контекста модуля, а не из запроса; права проверяются здесь же
// (смотреть — BROWSE_PROJECTS, менять — EDIT_ISSUES и то право, которое Jira спросила бы за то же действие руками:
// CREATE_ISSUES, CREATE_ATTACHMENTS, ADD_COMMENTS), заявки читаются от имени пользователя.
// Ошибки возвращаются ответом {error, message, detail}, а не исключением: интерфейс их показывает, журнал Forge опаздывает.
import Resolver from '@forge/resolver';
import { NeedsAuthenticationError } from '@forge/api';
import { kvs } from '@forge/kvs';
import {
  buildingKey, normalizeBuilding, floorInputError, isPlanImage, withFloor, makePin, readPin, ISSUE_KEY_RE,
  pinOf, placeName, migrationStep, portalFloors, recentKey, recentKeys, withRecent,
} from './logic';
import {
  AppError, myProjectPermissions, accessError, searchOpenIssues, issueInProject, putPin, createPlansIssue, attachPlan,
  planBytes, portalProjectForUser, portalRequestScope, issuePinState, putPinAsApp, isServiceProject, issuesByKeys,
  closedIssues, putKind, deskOrgNames,
} from './jira';
import { toPlanRow, KINDS, makeKind, readJob, JOB_KEY, tradesChange, tradesRefusal } from './hints';
import { sendJob, markDone, teamStep, setViewing, viewingState, isMemberOf, firmPortal } from './jobs';
import { sampleKey, sampleSummary, mergeRows, ALREADY_LOADED, REMOVAL_UNFINISHED, loadGate } from './sample';
import { startJob, currentJob, runJob, finishRemoval } from './sample-run';
import { env as checkEnv } from './analysis';
import { suggestKey, readRecord, modelState } from './suggest';
import { configRefusal, flagRefusal, siteOf } from './limits';
import { checkModelFlag } from './flags';
import { pickModel, callModel } from './llm';
import { makeSpend } from './spend';
import * as guardConfig from './guard-config';

// Модули портала (manifest.yml).
const PORTAL_CREATE = 'floorpin-portal-create';
const PORTAL_REQUEST = 'floorpin-portal-request';
const PORTAL_JOBS = 'floorpin-portal-jobs';

const resolver = new Resolver();

// The model and the feature flag of the check of the requests (src/analysis.js).
Object.assign(checkEnv, { pickModel, callModel, checkFlag: checkModelFlag });

// The site of the call from the platform's data: for the switches of the model suggestions and the log.
function siteOfContext(context) {
  const c = context || {};
  return { cloudId: c.cloudId || siteOf(c.installContext), installContext: c.installContext, environmentId: c.environmentId, environmentType: c.environmentType };
}

function projectOf(req) {
  const id = req.context && req.context.extension && req.context.extension.project && req.context.extension.project.id;
  if (!id) throw new AppError('bad-context', 'Open Floorpin from a project.');
  return String(id);
}

async function loadBuilding(projectId) {
  return normalizeBuilding(await kvs.get(buildingKey(projectId)));
}

// also — what the action needs besides editing requests, as Jira asks for the same thing done by hand ('attach',
// 'comment'; accessError in src/jira.js).
async function requireAccess(projectId, needEdit, also = []) {
  const perms = await myProjectPermissions(projectId);
  const problem = accessError(perms, [...(needEdit ? ['edit'] : []), ...also]);
  if (problem) throw problem;
  return perms;
}

// Пример здания ставит и убирает администратор проекта (он создаёт организации сайта) — только в проекте JSM.
async function requireSampleRights(projectId) {
  const [perms, service] = await Promise.all([myProjectPermissions(projectId), isServiceProject(projectId)]);
  if (!perms.browse) throw new AppError('no-access', 'You do not have access to this project.');
  if (!perms.admin) throw new AppError('no-admin', 'Only a project administrator can load or remove the sample building.');
  if (!service) throw new AppError('not-service', 'The sample building needs a Jira Service Management project.');
}

const define = (name, fn) => resolver.define(name, async (req) => {
  const t0 = Date.now();
  try {
    return { ...(await fn(req)), ms: Date.now() - t0 };
  } catch (e) {
    if (e instanceof NeedsAuthenticationError) throw e; // платформа сама покажет пользователю окно согласия
    if (e instanceof AppError) return { error: e.code, message: e.message, detail: e.detail, ms: Date.now() - t0 };
    return { error: 'internal', message: 'Something went wrong. Try again.', detail: String(e && e.stack || e).slice(0, 400), ms: Date.now() - t0 };
  }
});

// Здание проекта, права и состояние примера.
define('getBuilding', async (req) => {
  const projectId = projectOf(req);
  const [perms, building, service, record, job] = await Promise.all([
    requireAccess(projectId, false), loadBuilding(projectId), isServiceProject(projectId),
    kvs.get(sampleKey(projectId)), currentJob(projectId),
  ]);
  return {
    building,
    canEdit: perms.edit,
    canSample: perms.admin && service,
    canFirms: perms.admin && service,
    sample: sampleSummary(record),
    job: job && (job.state === 'queued' || job.state === 'running') ? job : null,
  };
});

// Новый этаж: картинка (base64, уже уменьшенная в браузере) — вложением служебной заявки, запись этажа — в здание.
// The person needs to add attachments, and to create requests when the plans' request is created now.
define('addFloor', async (req) => {
  const projectId = projectOf(req);
  const perms = await requireAccess(projectId, true, ['attach']);
  const { name, fileName, mime, w, h, data } = req.payload || {};
  const bytes = Buffer.from(typeof data === 'string' ? data : '', 'base64');
  let building = await loadBuilding(projectId);
  const problem = floorInputError(building, { name, w, h, mime, bytes: bytes.length });
  if (problem) throw new AppError('bad-input', problem);
  if (!isPlanImage(bytes)) throw new AppError('bad-input', 'Use a PNG, JPG or WebP image.');

  const file = { fileName: typeof fileName === 'string' && fileName ? fileName : 'floor-plan', mime, bytes };
  let attachmentId;
  if (building.plansIssue) {
    try {
      attachmentId = await attachPlan(building.plansIssue, file);
    } catch (e) {
      if (e.code !== 'not-found') throw e;
      building = { ...building, plansIssue: null }; // служебную заявку удалили — заводим новую
    }
  }
  if (!attachmentId) {
    const problem = accessError(perms, ['create']);
    if (problem) throw problem;
    building = { ...building, plansIssue: await createPlansIssue(projectId) };
    attachmentId = await attachPlan(building.plansIssue, file);
  }
  const next = withFloor(building, { name, attachmentId, w, h });
  await kvs.set(buildingKey(projectId), next.building);
  return { building: next.building, floor: next.floor };
});

// Картинка плана этажа — байтами через сервер (как увидит её и клиент портала без прав на служебную заявку).
define('planImage', async (req) => {
  const projectId = projectOf(req);
  await requireAccess(projectId, false);
  const building = await loadBuilding(projectId);
  const floor = building.floors.find((f) => f.id === (req.payload && req.payload.floorId));
  if (!floor) throw new AppError('not-found', 'This floor no longer exists.');
  const { mime, buf } = await planBytes(floor.plan.attachmentId);
  return { mime, bytes: buf.length, data: buf.toString('base64') };
});

// Открытые заявки проекта (страница до 100) с булавками — от имени пользователя. На первой странице к поиску
// добавляются заявки, прочитанные по ключам, — только что созданные (запись recent:<projectId>, полчаса) и заявки
// примера: поиск на свежем сайте их первые минуты не видит. Заявка, которой человек не видит или которой уже нет,
// в ответ чтения по ключам не попадает.
define('listIssues', async (req) => {
  const projectId = projectOf(req);
  const token = req.payload && typeof req.payload.nextPageToken === 'string' ? req.payload.nextPageToken : undefined;
  const [building, page, record, recent] = await Promise.all([
    loadBuilding(projectId), searchOpenIssues(projectId, token), token ? null : kvs.get(sampleKey(projectId)),
    token ? null : kvs.get(recentKey(projectId)),
  ]);
  const fresh = token ? [] : recentKeys(recent, Date.now());
  const keys = [...new Set([...fresh, ...((record && record.issues) || []).filter(Boolean)])];
  const byKey = keys.length ? (await issuesByKeys(keys)).map(toPlanRow).filter((r) => r.status.group !== 'done') : [];
  const found = (page.issues || []).map(toPlanRow);
  const seen = new Set(found.map((r) => r.key));
  const ahead = byKey.filter((r) => fresh.includes(r.key) && !seen.has(r.key) && r.key !== building.plansIssue).length;
  if (ahead) console.log(`[floorpin] plan: ${ahead} new request(s) read by key ahead of the search`);
  const issues = mergeRows(found, byKey).filter((r) => r.key !== building.plansIssue);
  return { issues, nextPageToken: page.isLast === false && page.nextPageToken ? page.nextPageToken : null };
});

// Finished requests with a pin (newest 300 and the sample's by key) — for possible repeats; the page asks after
// the plan is shown and does not wait for them.
define('listClosed', async (req) => {
  const projectId = projectOf(req);
  const [building, record] = await Promise.all([loadBuilding(projectId), kvs.get(sampleKey(projectId))]);
  const sampleKeys = ((record && record.issues) || []).filter(Boolean);
  const rows = (await closedIssues(projectId, sampleKeys)).map(toPlanRow)
    .filter((r) => r.status.group === 'done' && r.pin && r.key !== building.plansIssue);
  return { issues: rows.map(({ key, summary, status, pin, kind, job, words }) => ({ key, summary, status, pin, kind, job, words })) };
});

// Firms: the organizations of the service project by id, as the app (names for the trade table and the jobs).
define('listFirms', async (req) => {
  const projectId = projectOf(req);
  await requireAccess(projectId, false);
  const { names } = await deskOrgNames(projectId);
  return { orgs: names };
});

// "Firms": the trade table of the building — the organization of this service project each kind of work goes to.
// The rules are those of the sample: a project administrator of a service project; while the sample is loaded (its
// record is there, in any state) the sample's table is used and this refuses (tradesChange in src/hints.js).
// Organizations — as linked to the service project at the moment of saving, read as the app only after the person's
// permissions are checked (tradesRefusal). The page takes the building and the organizations from the answer.
define('setTrades', async (req) => {
  const projectId = projectOf(req);
  const [perms, service] = await Promise.all([myProjectPermissions(projectId), isServiceProject(projectId)]);
  const denied = tradesRefusal({ perms, service });
  if (denied) throw new AppError(denied.error.code, denied.error.message);
  const [record, building, desk] = await Promise.all([kvs.get(sampleKey(projectId)), loadBuilding(projectId), deskOrgNames(projectId)]);
  const r = tradesChange({ perms, service, sample: record, building, orgNames: desk.names, rows: req.payload && req.payload.trades });
  if (r.error) throw new AppError(r.error.code, r.error.message);
  await kvs.set(buildingKey(projectId), r.building);
  return { building: r.building, orgs: desk.names };
});

// The kind of work of a request, set by the person (floorpin.kind, by: user).
define('setKind', async (req) => {
  const projectId = projectOf(req);
  const { issueKey, kind } = req.payload || {};
  if (typeof issueKey !== 'string' || !ISSUE_KEY_RE.test(issueKey)) throw new AppError('bad-input', 'Unknown request.');
  if (!KINDS.includes(kind)) throw new AppError('bad-input', 'Unknown kind of work.');
  await requireAccess(projectId, true);
  const building = await loadBuilding(projectId);
  if (issueKey === building.plansIssue || !(await issueInProject(issueKey, projectId))) {
    throw new AppError('not-found', `${issueKey} is not a request of this project you can see.`);
  }
  const value = makeKind(kind, new Date().toISOString());
  await putKind(issueKey, value);
  return { issueKey, kind: value };
});

// One job per cause: send requests (at most 10) to a firm of the trade table.
define('sendJob', async (req) => {
  const projectId = projectOf(req);
  await requireAccess(projectId, true, ['comment']);
  const [building, firms] = await Promise.all([loadBuilding(projectId), deskOrgNames(projectId)]);
  return sendJob(projectId, req.payload, building, firms.names);
});

// The building team checks the firm's work: Confirm, or Return with a reason (optional, text).
for (const [name, action] of [['confirmJob', 'confirm'], ['returnJob', 'return']]) {
  define(name, async (req) => {
    const projectId = projectOf(req);
    await requireAccess(projectId, true, ['comment']);
    const firms = await deskOrgNames(projectId);
    return teamStep(projectId, action, req.payload, firms.names);
  });
}

// "View as <firm> in the portal": the person joins a contractor organization of the sample (and leaves it again),
// so the portal shows them what the firm sees. Only firms the sample created; the account is not kept.
async function viewAs(req, on) {
  const projectId = projectOf(req);
  await requireAccess(projectId, true);
  const [record, desk] = await Promise.all([kvs.get(sampleKey(projectId)), deskOrgNames(projectId)]);
  const orgId = req.payload && typeof req.payload.orgId === 'string' ? req.payload.orgId : '';
  const r = await setViewing(record, orgId, req.context && req.context.accountId, on);
  return { ...r, portalPath: desk.serviceDeskId ? `/servicedesk/customer/portal/${desk.serviceDeskId}` : null };
}
define('viewAs', (req) => viewAs(req, true));
define('stopViewAs', (req) => viewAs(req, false));

define('viewAsState', async (req) => {
  const projectId = projectOf(req);
  await requireAccess(projectId, false);
  const [record, desk] = await Promise.all([kvs.get(sampleKey(projectId)), deskOrgNames(projectId)]);
  const state = await viewingState(record, req.context && req.context.accountId);
  return { ...state, portalPath: desk.serviceDeskId ? `/servicedesk/customer/portal/${desk.serviceDeskId}` : null };
});

// ——— Пример здания «Marrowby House» ———
// Нажатие ставит работу в очередь и сразу отвечает; повторное нажатие во время работы отдаёт ту же работу.
define('loadSample', async (req) => {
  const projectId = projectOf(req);
  await requireSampleRights(projectId);
  const record = await kvs.get(sampleKey(projectId));
  const gate = loadGate(record);
  if (gate === 'already') return { already: true, message: ALREADY_LOADED, sample: sampleSummary(record) };
  if (gate === 'unfinished') {
    const job = await currentJob(projectId);
    return job ? { job } : { unfinished: true, message: REMOVAL_UNFINISHED, sample: sampleSummary(record) };
  }
  const started = await startJob(projectId, 'load', { site: siteOfContext(req.context) });
  return { job: await currentJob(projectId, started.jobId) };
});

// "Check for shared causes" (and "Check again" under a suggestion whose place changed: again — a request key of it):
// the model reads the requests in the queue, as the last step of a sample load does.
define('checkSuggestions', async (req) => {
  const projectId = projectOf(req);
  await requireAccess(projectId, true);
  const again = req.payload && typeof req.payload.again === 'string' && ISSUE_KEY_RE.test(req.payload.again) ? req.payload.again : null;
  const started = await startJob(projectId, 'check', { site: siteOfContext(req.context), again });
  return { job: await currentJob(projectId, started.jobId) };
});

// What the page needs about the model suggestions: which places were judged, and whether the model can be asked now
// (switched off, no model on the site, or the spend limit paused it until a moment).
define('suggestState', async (req) => {
  const projectId = projectOf(req);
  await requireAccess(projectId, false);
  const site = siteOfContext(req.context);
  const now = Date.now();
  const [record, off, model] = await Promise.all([
    kvs.get(suggestKey(projectId)),
    configRefusal(guardConfig, site.cloudId, now) || checkModelFlag(site).then(flagRefusal),
    pickModel(now).catch(() => null),
  ]);
  const rec = readRecord(record);
  return { record: { at: rec.at, clusters: rec.clusters }, model: modelState({ off, model, record: rec, now }) };
});

define('removeSample', async (req) => {
  const projectId = projectOf(req);
  await requireSampleRights(projectId);
  const record = await kvs.get(sampleKey(projectId));
  if (!record) return { none: true, message: 'There is no sample to remove.' };
  if (record.state === 'removing' && record.floorsRemoved && !(await currentJob(projectId))) return { userStep: true };
  const started = await startJob(projectId, 'remove');
  return { job: await currentJob(projectId, started.jobId) };
});

// Последний шаг уборки — от имени нажавшего: организации примера (удалить их может только администратор Jira).
// Вызывает страница сразу после работы очереди или кнопкой «Finish removal»; без нажатия ничего не удаляется.
define('finishSampleRemoval', async (req) => {
  const projectId = projectOf(req);
  await requireSampleRights(projectId);
  return finishRemoval(projectId);
});

// Ход работы примера (страница спрашивает раз в секунду).
define('sampleStatus', async (req) => {
  const projectId = projectOf(req);
  await requireAccess(projectId, false);
  const jobId = req.payload && typeof req.payload.jobId === 'string' ? req.payload.jobId : undefined;
  const [job, record] = await Promise.all([currentJob(projectId, jobId), kvs.get(sampleKey(projectId))]);
  return { job, sample: sampleSummary(record) };
});

// Поставить или перенести булавку заявки.
define('setPin', async (req) => {
  const projectId = projectOf(req);
  const { issueKey, floorId, x, y } = req.payload || {};
  if (typeof issueKey !== 'string' || !ISSUE_KEY_RE.test(issueKey)) throw new AppError('bad-input', 'Unknown request.');
  if (![x, y].every((n) => typeof n === 'number' && Number.isFinite(n))) throw new AppError('bad-input', 'The spot on the plan is not valid.');
  await requireAccess(projectId, true);
  const building = await loadBuilding(projectId);
  if (!building.floors.some((f) => f.id === floorId)) throw new AppError('not-found', 'This floor no longer exists.');
  if (issueKey === building.plansIssue || !(await issueInProject(issueKey, projectId))) {
    throw new AppError('not-found', `${issueKey} is not a request of this project you can see.`);
  }
  const pin = readPin(makePin(floorId, x, y));
  await putPin(issueKey, pin);
  return { issueKey, pin };
});

// ——— Портал JSM ———
// Проект узнаётся по контексту модуля (его подписывает платформа), не по данным из интерфейса:
// форма создания — по сервис-деску портала, блок заявки — по самой заявке. Доступ — тем, что пользователь
// видит этот портал или эту заявку (запрос от его имени). Идентификатор пользователя нигде не сохраняется.
async function portalScope(req) {
  const ctx = req.context || {};
  const ext = ctx.extension || {};
  const portalId = ext.portal && ext.portal.id != null ? String(ext.portal.id) : '';
  if (ctx.moduleKey === PORTAL_REQUEST) {
    const key = ext.request && ext.request.key;
    if (typeof key !== 'string' || !ISSUE_KEY_RE.test(key)) throw new AppError('bad-context', 'Open this from a request.');
    return { ...(await portalRequestScope(key, portalId)), key };
  }
  if (ctx.moduleKey === PORTAL_CREATE || ctx.moduleKey === PORTAL_JOBS) {
    if (!/^[1-9][0-9]*$/.test(portalId)) throw new AppError('bad-context', 'Open this from a portal.');
    return { projectId: await portalProjectForUser(portalId), portalId };
  }
  throw new AppError('bad-context', 'Open this from a portal.');
}

async function planPayload(floor) {
  const { mime, buf } = await planBytes(floor.plan.attachmentId);
  return { floorId: floor.id, mime, bytes: buf.length, data: buf.toString('base64') };
}

// Форма создания заявки: этажи здания и сразу план первого (на один запрос меньше).
define('portalForm', async (req) => {
  const { projectId } = await portalScope(req);
  const building = await loadBuilding(projectId);
  const floors = portalFloors(building);
  return { floors, plan: floors.length ? await planPayload(building.floors[0]) : null };
});

// План другого этажа здания этого портала.
define('portalPlan', async (req) => {
  const { projectId } = await portalScope(req);
  const building = await loadBuilding(projectId);
  const floor = building.floors.find((f) => f.id === (req.payload && req.payload.floorId));
  if (!floor) throw new AppError('not-found', 'This floor no longer exists.');
  return { plan: await planPayload(floor) };
});

// Блок «Where on the floor» в заявке: план с булавкой только этой заявки.
define('portalRequest', async (req) => {
  const { projectId, properties, key } = await portalScope(req);
  const [building, job] = await Promise.all([loadBuilding(projectId), firmJobOf(projectId, key, properties, req.context)]);
  const pin = pinOf(properties);
  const floor = pin && building.floors.find((f) => f.id === pin.floor);
  if (!floor) return { pin: null, hasFloors: building.floors.length > 0, job };
  const near = pin.near || placeName(floor, pin.x, pin.y);
  return {
    pin: { x: pin.x, y: pin.y },
    near: near || null,
    floor: { id: floor.id, name: floor.name, w: floor.plan.w, h: floor.plan.h },
    plan: await planPayload(floor),
    job,
  };
});

// The job of a request for the person who opened it, only when they are in the firm it was sent to
// (others see nothing of it here): the firm, the state and the reason of a return.
async function firmJobOf(projectId, key, properties, context) {
  const job = readJob((properties || {})[JOB_KEY]);
  const accountId = context && context.accountId;
  if (!job || !accountId || !(await isMemberOf(job.orgId, accountId))) return null;
  const { names } = await deskOrgNames(projectId);
  return { key, firm: names[job.orgId] || '', state: job.state, returnNote: job.state === 'returned' ? job.returnNote || null : null };
}

// ——— The firm in the portal ———
// The block "Jobs for <firm>" on the portal page (firmPortal in src/jobs.js): only for a member of a firm of the
// building's trade table that has requests sent to it; for anyone else — nothing (the page draws no block). The
// firm's requests are read as the app — by the Organizations field, the keys of the sample record and the keys of
// the requests of the last half hour (recent:<projectId>, as on the plan page) — and shown only while the project
// shares them with the firm's organization.
define('portalJobs', async (req) => {
  const { projectId, portalId } = await portalScope(req);
  return firmPortal(projectId, portalId, req.context && req.context.accountId, await loadBuilding(projectId),
    () => kvs.get(sampleKey(projectId)), async () => recentKeys(await kvs.get(recentKey(projectId)), Date.now()));
});

// "Mark done" (a request) and "Mark job done" (the requests of a job) from the portal.
define('markDone', async (req) => {
  const { projectId } = await portalScope(req);
  const desk = await deskOrgNames(projectId);
  return markDone(projectId, req.payload, req.context && req.context.accountId, desk);
});

export const handler = resolver.getDefinitions();

// The install event (avi:forge:installed:app): the moment the spend limit of the model suggestions starts from.
export async function onInstalled() {
  await makeSpend(kvs).recordInstall();
  console.log('spend install recorded');
}

// Потребитель очереди примера (manifest: consumer floorpin-sample-consumer).
export async function sampleWorker(event) {
  await runJob((event && (event.body || (event.payload && event.payload.body))) || event);
}

// ——— Событие «заявка создана» ———
// Булавка с формы портала лежит в свойстве с ключом-UUID приложения; переносим её в floorpin.pin.
// Свойство формы может записаться чуть позже события — несколько коротких повторов.
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const TRIES = 4;

// Новая заявка проекта с этажами — в запись recent:<projectId> (страница плана прочтёт её по ключу, пока её не видит
// поиск). Запись читается и пишется целиком: два события в одну долю секунды могут потерять один ключ — такую
// заявку минутой позже покажет поиск; защиты от этого нет намеренно. Сбой записи перенос булавки не останавливает.
async function rememberCreated(projectId, key) {
  try {
    const k = recentKey(projectId);
    await kvs.set(k, withRecent(await kvs.get(k), key, Date.now()));
  } catch (e) {
    console.error(`[floorpin] ${key}: not kept as a new request (${e && e.message})`);
  }
}

export async function onIssueCreated(event) {
  const key = event && event.issue && event.issue.key;
  if (typeof key !== 'string' || !ISSUE_KEY_RE.test(key)) return;
  const t0 = Date.now();
  try {
    const fromEvent = event.issue.fields && event.issue.fields.project && event.issue.fields.project.id;
    let building = fromEvent ? await loadBuilding(String(fromEvent)) : null;
    if (building && !building.floors.length) return; // у проекта нет здания — булавки быть не может
    if (building) await rememberCreated(String(fromEvent), key);
    for (let attempt = 1; attempt <= TRIES; attempt += 1) {
      const state = await issuePinState(key);
      if (!building) {
        building = await loadBuilding(state.projectId);
        if (!building.floors.length) return;
        await rememberCreated(state.projectId, key);
      }
      const step = migrationStep(state.properties, building);
      if (step.action === 'write') {
        await putPinAsApp(key, step.pin);
        console.log(`[floorpin] ${key}: pin from the portal form saved (try ${attempt}, ${Date.now() - t0} ms)`);
        return;
      }
      if (step.action === 'skip') {
        console.log(`[floorpin] ${key}: ${step.reason} (try ${attempt}, ${Date.now() - t0} ms)`);
        return;
      }
      if (attempt < TRIES) await sleep(2000);
    }
    console.log(`[floorpin] ${key}: no portal form property (${Date.now() - t0} ms)`);
  } catch (e) {
    console.error(`[floorpin] ${key}: ${e && e.message}`, e && e.detail ? JSON.stringify(e.detail) : '');
  }
}
