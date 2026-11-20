// Вызовы Jira REST для Floorpin. asUser — от имени того, кто открыл страницу (права Jira работают как обычно);
// asApp — только для служебной заявки с планами (создать, приложить картинку, отдать её байты).
import api, { route } from '@forge/api';
import { PIN_KEY, FORM_PIN_KEY, PLANS_SUMMARY, PAGE_SIZE, openIssuesJql } from './logic.js';

// Ошибка с кодом для интерфейса и коротким ответом Jira для отладки (журнал Forge опаздывает).
export class AppError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

export async function call(who, path, opts = {}) {
  const res = await who.requestJira(path, {
    ...opts,
    headers: { Accept: 'application/json', ...(opts.json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
    body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body,
  });
  if (res.ok) {
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  const text = (await res.text()).slice(0, 300);
  throw new AppError(res.status === 404 ? 'not-found' : res.status === 403 || res.status === 401 ? 'forbidden' : 'jira',
    `Jira answered ${res.status}.`, { status: res.status, body: text });
}

// Права пользователя в проекте: смотреть, править заявки, администрировать проект (пример здания).
export async function myProjectPermissions(projectId) {
  const j = await call(api.asUser(),
    route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=BROWSE_PROJECTS,EDIT_ISSUES,ADMINISTER_PROJECTS`);
  const has = (p) => !!(j && j.permissions && j.permissions[p] && j.permissions[p].havePermission);
  return { browse: has('BROWSE_PROJECTS'), edit: has('EDIT_ISSUES'), admin: has('ADMINISTER_PROJECTS') };
}

// Проект Jira Service Management? (кнопка примера есть только там)
export async function isServiceProject(projectId) {
  const p = await call(api.asUser(), route`/rest/api/3/project/${projectId}`);
  return !!p && p.projectTypeKey === 'service_desk';
}

// Заявки по ключам, без поиска (на свежем сайте поиск первые минуты не видит заявок JSM) — от имени пользователя.
export async function issuesByKeys(keys) {
  if (!keys.length) return [];
  const j = await call(api.asUser(), route`/rest/api/3/issue/bulkfetch`, {
    method: 'POST',
    json: { issueIdsOrKeys: keys.slice(0, 100), fields: ['summary', 'status'], properties: [PIN_KEY, FORM_PIN_KEY] },
  });
  return (j && j.issues) || [];
}

// Страница открытых заявок проекта от имени пользователя, с булавками.
export async function searchOpenIssues(projectId, nextPageToken) {
  return call(api.asUser(), route`/rest/api/3/search/jql`, {
    method: 'POST',
    json: {
      jql: openIssuesJql(projectId),
      maxResults: PAGE_SIZE,
      fields: ['summary', 'status'],
      properties: [PIN_KEY, FORM_PIN_KEY],
      ...(nextPageToken ? { nextPageToken } : {}),
    },
  });
}

// Заявка видна пользователю и лежит в этом проекте?
export async function issueInProject(issueKey, projectId) {
  try {
    const j = await call(api.asUser(), route`/rest/api/3/issue/${issueKey}?fields=project`);
    return !!(j && j.fields && j.fields.project && String(j.fields.project.id) === String(projectId));
  } catch (e) {
    if (e.code === 'not-found' || e.code === 'forbidden') return false;
    throw e;
  }
}

export async function putPin(issueKey, pin) {
  await call(api.asUser(), route`/rest/api/3/issue/${issueKey}/properties/${PIN_KEY}`, { method: 'PUT', json: pin });
}

// Служебная заявка для картинок планов: тип «Task», если он есть в проекте, иначе первый не-подзадачный тип.
export async function createPlansIssue(projectId, who = api.asApp()) {
  const p = await call(who, route`/rest/api/3/project/${projectId}`);
  const types = (p.issueTypes || []).filter((t) => !t.subtask);
  const type = types.find((t) => t.name === 'Task') || types[0];
  if (!type) throw new AppError('jira', 'This project has no issue type for the floor plans.');
  const created = await call(who, route`/rest/api/3/issue`, {
    method: 'POST',
    json: {
      fields: {
        project: { id: String(projectId) },
        issuetype: { id: type.id },
        summary: PLANS_SUMMARY,
        description: {
          type: 'doc',
          version: 1,
          content: [{
            type: 'paragraph',
            content: [{ type: 'text', text: 'The floor plan images of the Floor plan page are attached here. Closing or deleting this work item removes the plans from that page.' }],
          }],
        },
      },
    },
  });
  return created.key;
}

export async function attachPlan(issueKey, { fileName, mime, bytes }, who = api.asApp()) {
  const boundary = `----floorpin${Date.now()}`;
  const safeName = fileName.replace(/[^\w.\- ]/g, '_');
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${mime}\r\n\r\n`),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const j = await call(who, route`/rest/api/3/issue/${issueKey}/attachments`, {
    method: 'POST',
    body,
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'X-Atlassian-Token': 'no-check' },
  });
  const att = Array.isArray(j) ? j[0] : null;
  if (!att || !att.id) throw new AppError('jira', 'Jira did not return the attachment.', { body: JSON.stringify(j).slice(0, 300) });
  return att.id;
}

export async function planBytes(attachmentId) {
  const res = await api.asApp().requestJira(route`/rest/api/3/attachment/content/${attachmentId}?redirect=false`);
  if (!res.ok) {
    throw new AppError(res.status === 404 ? 'not-found' : 'jira', `Jira answered ${res.status} for the plan image.`,
      { status: res.status, body: (await res.text()).slice(0, 300) });
  }
  return { mime: (res.headers.get('content-type') || 'image/png').split(';')[0], buf: Buffer.from(await res.arrayBuffer()) };
}

// Портал. Доступ — запросом от имени того, кто открыл портал (клиент видит свой портал и свои заявки);
// всё остальное — от имени приложения: у клиента нет прав ни на поиск Jira, ни на свойства, ни на вложения.
const noAccess = (e) => e.code === 'not-found' || e.code === 'forbidden';

// Сервис-деск портала, если пользователь его видит: проект — из ответа Jira.
export async function portalProjectForUser(serviceDeskId) {
  try {
    const sd = await call(api.asUser(), route`/rest/servicedeskapi/servicedesk/${serviceDeskId}`);
    if (!sd || !sd.projectId) throw new AppError('no-access', 'This portal is not available.');
    return String(sd.projectId);
  } catch (e) {
    if (noAccess(e)) throw new AppError('no-access', 'This portal is not available.', e.detail);
    throw e;
  }
}

// Заявка портала, если пользователь её видит: номер сервис-деска — из ответа Jira.
export async function requestForUser(issueKey) {
  try {
    const r = await call(api.asUser(), route`/rest/servicedeskapi/request/${issueKey}`);
    if (!r || !r.serviceDeskId) throw new AppError('no-access', 'This request is not available.');
    return { serviceDeskId: String(r.serviceDeskId) };
  } catch (e) {
    if (noAccess(e)) throw new AppError('no-access', 'This request is not available.', e.detail);
    throw e;
  }
}

// Проект и свойства-булавки заявки — от имени приложения.
export async function issuePinState(issueKey) {
  const props = [PIN_KEY, FORM_PIN_KEY].join(',');
  const j = await call(api.asApp(), route`/rest/api/3/issue/${issueKey}?fields=project&properties=${props}`);
  return {
    projectId: String(j && j.fields && j.fields.project && j.fields.project.id || ''),
    properties: (j && j.properties) || {},
  };
}

export async function putPinAsApp(issueKey, pin) {
  await call(api.asApp(), route`/rest/api/3/issue/${issueKey}/properties/${PIN_KEY}`, { method: 'PUT', json: pin });
}
