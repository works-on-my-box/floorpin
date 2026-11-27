// Вызовы Jira REST для Floorpin. asUser — от имени того, кто открыл страницу (права Jira работают как обычно);
// asApp — только для служебной заявки с планами (создать, приложить картинку, отдать её байты).
import api, { route } from '@forge/api';
import { PIN_KEY, FORM_PIN_KEY, PLANS_SUMMARY, PAGE_SIZE, openIssuesJql } from './logic.js';
import { KIND_KEY, JOB_KEY, HINT_KEY, CLOSED_MAX } from './hints.js';

// Fields and properties of a request on the plan page: its pin, kind of work, job and suggestion, the text for
// trade words, and whether Jira keeps it from some people (an issue security level or an issue restriction —
// isRestricted in src/hints.js).
const ROW_FIELDS = ['summary', 'status', 'description', 'security', 'issuerestriction'];
const ROW_PROPS = [PIN_KEY, FORM_PIN_KEY, KIND_KEY, JOB_KEY, HINT_KEY];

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

// Права пользователя в проекте: смотреть, править заявки, администрировать проект (пример здания), and the ones Jira
// asks for the same thing done by hand where the app does it for the person: create a request and add an attachment
// ("Add floor"), add a comment ("Send", "Confirm", "Return"). Every key is known on any Jira site: an unknown one
// makes Jira refuse the whole query.
export async function myProjectPermissions(projectId, who = api.asUser()) {
  const j = await call(who,
    route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=BROWSE_PROJECTS,EDIT_ISSUES,ADMINISTER_PROJECTS,CREATE_ISSUES,CREATE_ATTACHMENTS,ADD_COMMENTS`);
  const has = (p) => !!(j && j.permissions && j.permissions[p] && j.permissions[p].havePermission);
  return {
    browse: has('BROWSE_PROJECTS'), edit: has('EDIT_ISSUES'), admin: has('ADMINISTER_PROJECTS'),
    create: has('CREATE_ISSUES'), attach: has('CREATE_ATTACHMENTS'), comment: has('ADD_COMMENTS'),
  };
}

// The refusal for a person without what an action of the plan page needs (need: 'edit', 'create', 'attach',
// 'comment' — of myProjectPermissions), or null. Seeing the project comes first.
const NEEDS = {
  edit: ['no-edit', 'You need permission to edit requests in this project.'],
  create: ['no-create', 'You need permission to create requests in this project.'],
  attach: ['no-attach', 'You need permission to add attachments in this project.'],
  comment: ['no-comment', 'You need permission to add comments in this project.'],
};
export function accessError(perms, need = []) {
  if (!perms || !perms.browse) return new AppError('no-access', 'You do not have access to this project.');
  const missing = need.find((p) => !perms[p]);
  return missing ? new AppError(...NEEDS[missing]) : null;
}

// Проект Jira Service Management? (кнопка примера есть только там)
export async function isServiceProject(projectId) {
  const p = await call(api.asUser(), route`/rest/api/3/project/${projectId}`);
  return !!p && p.projectTypeKey === 'service_desk';
}

// Заявки по ключам, без поиска (на свежем сайте поиск первые минуты не видит заявок JSM) — от имени пользователя.
// The check of the requests reads them as the app (who); the firm's block in the portal also asks for more fields.
// A key that is no longer on the site is left out of the answer.
export async function issuesByKeys(keys, who = api.asUser(), extraFields = []) {
  if (!keys.length) return [];
  const j = await call(who, route`/rest/api/3/issue/bulkfetch`, {
    method: 'POST',
    json: { issueIdsOrKeys: keys.slice(0, 100), fields: [...ROW_FIELDS, ...extraFields], properties: ROW_PROPS },
  });
  return (j && j.issues) || [];
}

// The ids of the open requests of the project whose Organizations field holds one of these organizations — as the
// app. The field goes into the query by its number (cf[…]): its name differs between sites and languages.
// Pages of PAGE_SIZE, at most FIRM_MAX ids.
export const FIRM_MAX = 500;
export async function firmRequestIds(projectId, orgIds, fieldId, who = api.asApp()) {
  const id = Number(projectId);
  const num = /^customfield_([1-9][0-9]*)$/.exec(String(fieldId || ''));
  if (!Number.isInteger(id) || id <= 0 || !num) throw new Error('bad project id or field');
  const orgs = [...new Set((orgIds || []).map(String).filter((o) => /^[1-9][0-9]*$/.test(o)))];
  if (!orgs.length) return [];
  const jql = `project = ${id} AND cf[${num[1]}] in (${orgs.join(', ')}) AND statusCategory != Done ORDER BY created DESC`;
  const ids = [];
  let token = null;
  do {
    const page = await call(who, route`/rest/api/3/search/jql`, {
      method: 'POST',
      json: { jql, maxResults: PAGE_SIZE, fields: ['id'], ...(token ? { nextPageToken: token } : {}) },
    });
    ids.push(...((page && page.issues) || []).map((i) => String(i.id)));
    token = page && page.isLast === false && page.nextPageToken ? page.nextPageToken : null;
  } while (token && ids.length < FIRM_MAX);
  return ids.slice(0, FIRM_MAX);
}

// Finished requests of the project, newest first, at most 300, with the same fields — as the person.
// The search asks for ids only (one call for all 300), the requests come in parallel chunks of 100:
// paging the search with fields and properties takes three calls one after another.
export async function closedIssues(projectId, extraKeys = []) {
  const id = Number(projectId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('bad project id');
  const j = await call(api.asUser(), route`/rest/api/3/search/jql`, {
    method: 'POST',
    json: { jql: `project = ${id} AND statusCategory = Done ORDER BY created DESC`, maxResults: CLOSED_MAX, fields: ['id'] },
  });
  const ids = [...new Set([...((j && j.issues) || []).slice(0, CLOSED_MAX).map((i) => String(i.id)), ...extraKeys])];
  const chunks = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  const pages = await Promise.all(chunks.map((c) => issuesByKeys(c)));
  const seen = new Set(); // a sample request can come both by id and by key
  return pages.flat().filter((i) => i && !seen.has(i.key) && seen.add(i.key));
}

// Set the kind of work of a request — as the person (their Jira permissions apply).
export async function putKind(issueKey, value) {
  await call(api.asUser(), route`/rest/api/3/issue/${issueKey}/properties/${KIND_KEY}`, { method: 'PUT', json: value });
}

// Organizations of the service project of a Jira project: {id: name}; not a service project — {}.
export async function deskOrgNames(projectId, who = api.asApp()) {
  let sd;
  try {
    sd = await call(who, route`/rest/servicedeskapi/servicedesk/projectId:${projectId}`);
  } catch (e) {
    if (e.code === 'not-found') return { serviceDeskId: null, names: {} };
    throw e;
  }
  const names = {};
  for (let start = 0; start < 1000;) {
    const page = await call(who, route`/rest/servicedeskapi/servicedesk/${String(sd.id)}/organization?start=${start}&limit=50`);
    const vals = (page && page.values) || [];
    for (const o of vals) names[String(o.id)] = String(o.name || '');
    if (!page || page.isLastPage !== false || !vals.length) break;
    start += vals.length;
  }
  return { serviceDeskId: String(sd.id), names };
}

// Страница открытых заявок проекта от имени пользователя, с булавками.
// The check of the requests reads it as the app (who).
export async function searchOpenIssues(projectId, nextPageToken, who = api.asUser()) {
  return call(who, route`/rest/api/3/search/jql`, {
    method: 'POST',
    json: {
      jql: openIssuesJql(projectId),
      maxResults: PAGE_SIZE,
      fields: ROW_FIELDS,
      properties: ROW_PROPS,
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
export async function requestForUser(issueKey, who = api.asUser()) {
  try {
    const r = await call(who, route`/rest/servicedeskapi/request/${issueKey}`);
    if (!r || !r.serviceDeskId) throw new AppError('no-access', 'This request is not available.');
    return { serviceDeskId: String(r.serviceDeskId) };
  } catch (e) {
    if (noAccess(e)) throw new AppError('no-access', 'This request is not available.', e.detail);
    throw e;
  }
}

// Проект и свойства-булавки заявки — от имени приложения (and its job at a firm, for the portal block).
export async function issuePinState(issueKey, who = api.asApp()) {
  const props = [PIN_KEY, FORM_PIN_KEY, JOB_KEY].join(',');
  const j = await call(who, route`/rest/api/3/issue/${issueKey}?fields=project&properties=${props}`);
  return {
    projectId: String(j && j.fields && j.fields.project && j.fields.project.id || ''),
    properties: (j && j.properties) || {},
  };
}

// The request block of the portal: first the request as the person sees it, in the portal it is open in (portalId,
// when the context has one), and only then its project and properties as the app.
export async function portalRequestScope(issueKey, portalId, user = api.asUser(), app = api.asApp()) {
  const seen = await requestForUser(issueKey, user);
  if (portalId && portalId !== seen.serviceDeskId) throw new AppError('no-access', 'This request is not available.');
  const state = await issuePinState(issueKey, app);
  return { projectId: state.projectId, properties: state.properties, portalId: seen.serviceDeskId };
}

export async function putPinAsApp(issueKey, pin) {
  await call(api.asApp(), route`/rest/api/3/issue/${issueKey}/properties/${PIN_KEY}`, { method: 'PUT', json: pin });
}
