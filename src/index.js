// Функции страницы «Floor plan». Проект берётся из контекста модуля, а не из запроса; права проверяются здесь же
// (смотреть — BROWSE_PROJECTS, менять — EDIT_ISSUES), заявки читаются от имени пользователя.
// Ошибки возвращаются ответом {error, message, detail}, а не исключением: интерфейс их показывает, журнал Forge опаздывает.
import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import {
  buildingKey, normalizeBuilding, floorInputError, withFloor, toIssueRow, makePin, readPin, ISSUE_KEY_RE,
} from './logic';
import {
  AppError, myProjectPermissions, searchOpenIssues, issueInProject, putPin, createPlansIssue, attachPlan, planBytes,
} from './jira';

const resolver = new Resolver();

function projectOf(req) {
  const id = req.context && req.context.extension && req.context.extension.project && req.context.extension.project.id;
  if (!id) throw new AppError('bad-context', 'Open Floorpin from a project.');
  return String(id);
}

async function loadBuilding(projectId) {
  return normalizeBuilding(await kvs.get(buildingKey(projectId)));
}

async function requireAccess(projectId, needEdit) {
  const perms = await myProjectPermissions(projectId);
  if (!perms.browse) throw new AppError('no-access', 'You do not have access to this project.');
  if (needEdit && !perms.edit) throw new AppError('no-edit', 'You need permission to edit requests in this project.');
  return perms;
}

const define = (name, fn) => resolver.define(name, async (req) => {
  const t0 = Date.now();
  try {
    return { ...(await fn(req)), ms: Date.now() - t0 };
  } catch (e) {
    if (e instanceof AppError) return { error: e.code, message: e.message, detail: e.detail, ms: Date.now() - t0 };
    return { error: 'internal', message: 'Something went wrong. Try again.', detail: String(e && e.stack || e).slice(0, 400), ms: Date.now() - t0 };
  }
});

// Здание проекта и право менять его.
define('getBuilding', async (req) => {
  const projectId = projectOf(req);
  const [perms, building] = await Promise.all([requireAccess(projectId, false), loadBuilding(projectId)]);
  return { building, canEdit: perms.edit };
});

// Новый этаж: картинка (base64, уже уменьшенная в браузере) — вложением служебной заявки, запись этажа — в здание.
define('addFloor', async (req) => {
  const projectId = projectOf(req);
  await requireAccess(projectId, true);
  const { name, fileName, mime, w, h, data } = req.payload || {};
  const bytes = Buffer.from(typeof data === 'string' ? data : '', 'base64');
  let building = await loadBuilding(projectId);
  const problem = floorInputError(building, { name, w, h, mime, bytes: bytes.length });
  if (problem) throw new AppError('bad-input', problem);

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

// Открытые заявки проекта (страница до 100) с булавками — от имени пользователя.
define('listIssues', async (req) => {
  const projectId = projectOf(req);
  const token = req.payload && typeof req.payload.nextPageToken === 'string' ? req.payload.nextPageToken : undefined;
  const [building, page] = await Promise.all([loadBuilding(projectId), searchOpenIssues(projectId, token)]);
  const issues = (page.issues || []).filter((i) => i.key !== building.plansIssue).map(toIssueRow);
  return { issues, nextPageToken: page.isLast === false && page.nextPageToken ? page.nextPageToken : null };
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

export const handler = resolver.getDefinitions();
