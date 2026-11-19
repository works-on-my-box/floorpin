// Вызовы Jira REST для Floorpin. asUser — от имени того, кто открыл страницу (права Jira работают как обычно);
// asApp — только для служебной заявки с планами (создать, приложить картинку, отдать её байты).
import api, { route } from '@forge/api';
import { PIN_KEY, PLANS_SUMMARY, PAGE_SIZE, openIssuesJql } from './logic';

// Ошибка с кодом для интерфейса и коротким ответом Jira для отладки (журнал Forge опаздывает).
export class AppError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

async function call(who, path, opts = {}) {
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

// Права пользователя в проекте: смотреть, править заявки, прикладывать файлы.
export async function myProjectPermissions(projectId) {
  const j = await call(api.asUser(),
    route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=BROWSE_PROJECTS,EDIT_ISSUES`);
  const has = (p) => !!(j && j.permissions && j.permissions[p] && j.permissions[p].havePermission);
  return { browse: has('BROWSE_PROJECTS'), edit: has('EDIT_ISSUES') };
}

// Страница открытых заявок проекта от имени пользователя, с булавками.
export async function searchOpenIssues(projectId, nextPageToken) {
  return call(api.asUser(), route`/rest/api/3/search/jql`, {
    method: 'POST',
    json: {
      jql: openIssuesJql(projectId),
      maxResults: PAGE_SIZE,
      fields: ['summary', 'status'],
      properties: [PIN_KEY],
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
export async function createPlansIssue(projectId) {
  const p = await call(api.asApp(), route`/rest/api/3/project/${projectId}`);
  const types = (p.issueTypes || []).filter((t) => !t.subtask);
  const type = types.find((t) => t.name === 'Task') || types[0];
  if (!type) throw new AppError('jira', 'This project has no issue type for the floor plans.');
  const created = await call(api.asApp(), route`/rest/api/3/issue`, {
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

export async function attachPlan(issueKey, { fileName, mime, bytes }) {
  const boundary = `----floorpin${Date.now()}`;
  const safeName = fileName.replace(/[^\w.\- ]/g, '_');
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${mime}\r\n\r\n`),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const j = await call(api.asApp(), route`/rest/api/3/issue/${issueKey}/attachments`, {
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
