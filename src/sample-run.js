// Загрузка и уборка примера в очереди Forge (модуль consumer). Нажатие ставит работу в очередь и сразу отвечает;
// ход лежит в хранилище (job:<id>), страница читает его раз в секунду. Каждый шаг сначала смотрит в запись
// sample:<projectId>, что уже сделано, — повтор события или продолжение следующим сообщением ничего не дублирует.
// Всё создаёт и убирает приложение (asApp); людей пример не создаёт, идентификаторов людей не хранит.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { Queue } from '@forge/events';
import { readFileSync } from 'node:fs';
import { buildingKey, normalizeBuilding } from './logic.js';
import { AppError, call, createPlansIssue, attachPlan } from './jira.js';
import { runCheck, checkLines, NOTE } from './analysis.js';
import {
  sampleKey, lockKey, jobKey, requestTypeChoice, isSimpleRequestType, serviceFieldIds, orgActions, withSample,
  withoutSample, issueUpdate, bulkKeys, bulkErrorText, stepToward, MAX_TRANSITION_STEPS, loadTotal, statefulIssues,
  NOTES, orgRemoval, keptLine, otherRequests, NO_SIMPLE_TYPE, ALREADY_LOADED, ISSUE_BATCH, pendingOrgs, keptNotAdminLine,
  loadCounts, REMOVAL_UNFINISHED,
} from './sample.js';

export const QUEUE_KEY = 'floorpin-sample';
// Платформа — через env: тест подставляет сюда Jira, хранилище и очередь в памяти (test/sample-run.test.mjs).
export const env = {
  app: () => api.asApp(), user: () => api.asUser(), kvs, queue: new Queue({ key: QUEUE_KEY }), readFile: readFileSync, now: () => Date.now(),
  check: (projectId, opts) => runCheck(projectId, opts), // the check of the requests by the model (src/analysis.js)
};
const SLICE_MS = 100000; // одно сообщение работает не дольше ≈100 с (предел функции — 300 с), дальше — следующим сообщением
const LOCK_TTL = { value: 20, unit: 'MINUTES' };

let data;
// Материал примера лежит в пакете приложения (manifest: app.package.extraFiles).
export function sampleData() {
  if (!data) data = JSON.parse(env.readFile('./sample/marrowby-house.json', 'utf8'));
  return data;
}

const app = () => env.app();
const ignore404 = (e) => { if (e.code !== 'not-found') throw e; };

async function saveJob(job, patch) {
  Object.assign(job, patch, { updated: env.now() });
  await env.kvs.set(jobKey(job.id), job);
}

// ——— Постановка в очередь ———
// Одна работа на проект: замок с FAIL_IF_EXISTS; второе нажатие получает ту же работу, а не новую.
// extra goes with the job's messages: site (the platform's context of the person who pressed) and again.
export async function startJob(projectId, op, extra = {}) {
  const id = `${op}-${projectId}-${env.now()}`;
  try {
    await env.kvs.set(lockKey(projectId), { jobId: id, op, at: env.now() }, { keyPolicy: 'FAIL_IF_EXISTS', ttl: LOCK_TTL });
  } catch (e) {
    const lock = await env.kvs.get(lockKey(projectId));
    if (lock && lock.jobId) return { jobId: lock.jobId, op: lock.op, already: true };
    throw e;
  }
  const job = { id, op, projectId: String(projectId), state: 'queued', done: 0, total: 1, note: 'Waiting to start', lines: [], started: env.now(), phases: {} };
  await env.kvs.set(jobKey(id), job);
  try {
    await env.queue.push({ body: { ...extra, op, projectId: String(projectId), jobId: id } });
  } catch (e) {
    await env.kvs.delete(lockKey(projectId));
    await saveJob(job, { state: 'failed', note: 'The job could not be queued.' });
    throw new AppError('queue', 'The sample could not be started. Try again.', String((e && e.message) || e).slice(0, 300));
  }
  return { jobId: id, op };
}

export async function currentJob(projectId, jobId) {
  const lock = await env.kvs.get(lockKey(projectId));
  const id = jobId || (lock && lock.jobId);
  if (!id) return null;
  const job = await env.kvs.get(jobKey(id));
  if (!job || job.projectId !== String(projectId)) return null;
  const { id: jid, op, state, done, total, note, lines, ms, error, phases, userStep, counts, checked } = job;
  return { id: jid, op, state, done, total, note, lines, ms, error, phases, userStep: !!userStep, counts: counts || null, checked: checked || null };
}

// ——— Потребитель очереди ———
const DONE_NOTE = { remove: 'Sample removed', load: 'Sample loaded', check: 'Checked' };

export async function runJob(body) {
  const { op, projectId, jobId } = body || {};
  if (!jobId || !projectId) return;
  const job = await env.kvs.get(jobKey(jobId));
  if (!job || job.state === 'done' || job.state === 'failed') return; // повтор события после конца работы
  const deadline = env.now() + SLICE_MS;
  let finished = false;
  try {
    if (job.state === 'queued') await saveJob(job, { state: 'running' });
    if (op === 'check') finished = await checkStep(String(projectId), job, body, 0);
    else if (op === 'remove') finished = await removeSample(String(projectId), job, deadline);
    else {
      finished = await loadSample(String(projectId), job, deadline);
      // the last step of a load: the model reads the requests (a failed check does not fail the load)
      if (finished && job.loadedNow && !job.checked) await checkStep(String(projectId), job, body, job.total);
    }
    if (finished) {
      await saveJob(job, { state: 'done', done: job.total, note: DONE_NOTE[op] || DONE_NOTE.load, ms: env.now() - job.started });
    } else {
      await saveJob(job, {});
      await env.queue.push({ body: { ...body, op, projectId: String(projectId), jobId } }); // продолжение
    }
  } catch (e) {
    finished = true;
    const detail = e instanceof AppError ? e.detail : String((e && e.stack) || e).slice(0, 400);
    console.error(`[floorpin] sample ${op} ${projectId}: ${e && e.message}`, detail ? JSON.stringify(detail).slice(0, 600) : '');
    await saveJob(job, {
      state: 'failed',
      note: e instanceof AppError ? e.message : 'Something went wrong.',
      error: detail ? JSON.stringify(detail).slice(0, 600) : null,
      ms: env.now() - job.started,
    });
  } finally {
    if (finished) {
      const lock = await env.kvs.get(lockKey(projectId));
      if (lock && lock.jobId === jobId) await env.kvs.delete(lockKey(projectId));
    }
  }
}

// The check of the requests by the model, as a job of its own or as the last step of a load (base: the steps of the
// load before it). It runs whole in one message: a check takes seconds.
async function checkStep(projectId, job, body, base) {
  const progress = (i, n) => saveJob(job, { total: base + n, done: base + i, note: NOTE(i, n) });
  let result;
  try {
    result = await timed(job, 'check', () => env.check(projectId, { site: body.site || {}, again: body.again || null, progress }));
  } catch (e) {
    console.error(`[floorpin] check ${projectId}: ${e && e.message}`, e && e.detail ? JSON.stringify(e.detail).slice(0, 600) : '');
    result = { errors: 1, failed: true };
  }
  job.checked = { calls: result.calls || 0, hints: result.hints || 0, kinds: result.kinds || 0, refused: result.refused || null, nothing: !!result.nothing };
  job.lines.push(...(result.failed ? ['The model suggestions could not be checked. Try again later.'] : checkLines(result)));
  return true;
}

// Время шага складывается в job.phases (мс) — для отчёта о том, что сколько длится.
async function timed(job, phase, fn) {
  const t = env.now();
  try {
    return await fn();
  } finally {
    job.phases[phase] = (job.phases[phase] || 0) + (env.now() - t);
  }
}

async function pages(pathAt, pick) {
  const out = [];
  for (let start = 0; start < 5000;) {
    const j = await call(app(), pathAt(start));
    const vals = pick(j);
    out.push(...vals);
    if (!j || j.isLastPage !== false || !vals.length) break;
    start += vals.length;
  }
  return out;
}

// ——— Загрузка ———
async function projectSetup(projectId) {
  let sd;
  try {
    sd = await call(app(), route`/rest/servicedeskapi/servicedesk/projectId:${projectId}`);
  } catch (e) {
    if (e.code === 'not-found') throw new AppError('not-service', 'The sample needs a Jira Service Management project.');
    throw e;
  }
  const sdId = String(sd.id);
  const types = await pages((s) => route`/rest/servicedeskapi/servicedesk/${sdId}/requesttype?start=${s}&limit=100`, (j) => (j && j.values) || []);
  const choice = requestTypeChoice(types);
  let type = choice.type;
  for (const t of choice.candidates) {
    if (type) break;
    const f = await call(app(), route`/rest/servicedeskapi/servicedesk/${sdId}/requesttype/${t.id}/field`);
    if (isSimpleRequestType(f && f.requestTypeFields)) type = t;
  }
  if (!type) throw new AppError('no-type', NO_SIMPLE_TYPE);
  const fields = serviceFieldIds(await call(app(), route`/rest/api/3/field`));
  return { serviceDeskId: sdId, requestTypeId: String(type.id), requestTypeName: type.name, issueTypeId: String(type.issueTypeId), fields };
}

async function loadSample(projectId, job, deadline) {
  const d = sampleData();
  const timeUp = () => env.now() > deadline;
  const rec = (await env.kvs.get(sampleKey(projectId))) || { v: 1, state: 'loading', name: d.building.name, issues: [], states: {} };
  if (rec.state === 'loaded') {
    job.lines.push(ALREADY_LOADED);
    return true;
  }
  if (rec.state === 'removing') throw new AppError('unfinished', `${REMOVAL_UNFINISHED}.`);
  rec.state = 'loading';
  const save = () => env.kvs.set(sampleKey(projectId), rec);
  const total = loadTotal(d);
  const orgCount = d.organizations.length;
  const progress = (done, note) => saveJob(job, { total, done, note });

  // 1. Проект: сервис-деск, тип заявки, номера полей
  if (!rec.ctx) {
    await progress(0, NOTES.setup());
    rec.ctx = await timed(job, 'setup', () => projectSetup(projectId));
    await save();
  }
  const { serviceDeskId: sdId } = rec.ctx;

  // 2. Организации: переиспользовать существующие с тем же именем, остальные создать; привязать к сервис-деску
  if (!rec.orgsDone) {
    const ok = await timed(job, 'orgs', async () => {
      if (!rec.orgPlan) {
        const site = await pages((s) => route`/rest/servicedeskapi/organization?start=${s}&limit=50`, (j) => (j && j.values) || []);
        const linked = await pages((s) => route`/rest/servicedeskapi/servicedesk/${sdId}/organization?start=${s}&limit=50`, (j) => (j && j.values) || []);
        rec.orgPlan = orgActions(d.organizations, site);
        rec.linkedBefore = linked.map((o) => String(o.id));
        rec.orgs = [];
        rec.reusedOrgs = [];
        rec.linked = [];
        await save();
      }
      for (const a of rec.orgPlan) {
        if ([...rec.orgs, ...rec.reusedOrgs].some((o) => o.ref === a.ref)) continue;
        if (timeUp()) return false;
        let id = a.existingId;
        if (!id) {
          const o = await call(app(), route`/rest/servicedeskapi/organization`, { method: 'POST', json: { name: a.name } });
          id = String(o.id);
        }
        if (!rec.linkedBefore.includes(id) && !rec.linked.includes(id)) {
          await call(app(), route`/rest/servicedeskapi/servicedesk/${sdId}/organization`, { method: 'POST', json: { organizationId: Number(id) } });
          rec.linked.push(id);
        }
        (a.existingId ? rec.reusedOrgs : rec.orgs).push({ ref: a.ref, id, name: a.name, role: a.role });
        await save();
        await progress(1 + rec.orgs.length + rec.reusedOrgs.length, NOTES.orgs(rec.orgs.length + rec.reusedOrgs.length, orgCount));
      }
      return true;
    });
    if (!ok) return false;
    rec.orgsDone = true;
    await save();
  }
  const orgIds = Object.fromEntries([...rec.orgs, ...rec.reusedOrgs].map((o) => [o.ref, o.id]));

  // 3. Этажи: планы — вложениями той же служебной заявки, что и у этажей пользователя; затем здание одной записью
  if (!rec.floorIds) {
    const ok = await timed(job, 'floors', async () => {
      rec.attachments = rec.attachments || {};
      const before = normalizeBuilding(await env.kvs.get(buildingKey(projectId)));
      let plansIssue = rec.plansIssueCreated || before.plansIssue;
      for (const f of d.floors) {
        if (rec.attachments[f.id]) continue;
        if (timeUp()) return false;
        const file = { fileName: `marrowby-house-${f.plan.file}`, mime: 'image/png', bytes: env.readFile(`./sample/${f.plan.file}`) };
        let att = null;
        if (plansIssue) {
          try { att = await attachPlan(plansIssue, file, app()); } catch (e) { ignore404(e); }
        }
        if (!att) {
          rec.plansIssueCreated = await createPlansIssue(projectId, app());
          plansIssue = rec.plansIssueCreated;
          await save();
          att = await attachPlan(plansIssue, file, app());
        }
        rec.attachments[f.id] = att;
        await save();
        await progress(1 + orgCount + Object.keys(rec.attachments).length, NOTES.floors(Object.keys(rec.attachments).length, d.floors.length));
      }
      // здание читается заново прямо перед записью — этаж пользователя, добавленный за это время, не теряется
      const b = normalizeBuilding(await env.kvs.get(buildingKey(projectId)));
      const next = withSample({ ...b, plansIssue }, d, { attachments: rec.attachments, orgIds, now: new Date() });
      rec.floorIds = next.floorIds;
      rec.settingsBefore = next.settingsBefore;
      rec.plansIssue = plansIssue;
      await env.kvs.transact().set(buildingKey(projectId), next.building).set(sampleKey(projectId), rec).execute();
      return true;
    });
    if (!ok) return false;
  }

  // 4. Заявки: пачками по десять одним вызовом API задач — тип заявки, организация арендатора, булавка
  const ok4 = await timed(job, 'requests', async () => {
    const ctx = { projectId, issueTypeId: rec.ctx.issueTypeId, requestTypeId: rec.ctx.requestTypeId, fields: rec.ctx.fields, orgIds, floorIds: rec.floorIds };
    rec.issues = d.issues.map((_, i) => rec.issues[i] || null);
    for (;;) {
      const todo = d.issues.map((_, i) => i).filter((i) => !rec.issues[i]).slice(0, ISSUE_BATCH);
      if (!todo.length) return true;
      if (timeUp()) return false;
      const res = await app().requestJira(route`/rest/api/3/issue/bulk`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueUpdates: todo.map((i) => issueUpdate(d.issues[i], d, ctx)) }),
      });
      const text = await res.text();
      let j = null;
      try { j = JSON.parse(text); } catch (e) { /* не JSON */ }
      const keys = bulkKeys(res.ok ? j : { errors: (j && j.errors) || [{}], issues: [] }, todo.length);
      todo.forEach((i, k) => { if (keys[k]) rec.issues[i] = keys[k]; });
      await save();
      if (keys.some((k) => !k)) {
        throw new AppError('create', `Jira did not create ${keys.filter((k) => !k).length} of the sample requests. ${bulkErrorText(j) || `Jira answered ${res.status}.`}`,
          { status: res.status, body: text.slice(0, 500) });
      }
      const made = rec.issues.filter(Boolean).length;
      await progress(1 + orgCount + d.floors.length + made, NOTES.requests(made, d.issues.length));
    }
  });
  if (!ok4) return false;

  // 5. Состояния «в работе» и «сделано» — переходами процесса проекта (до двух шагов)
  const stateful = statefulIssues(d);
  const ok5 = await timed(job, 'states', async () => {
    for (const x of stateful) {
      if (rec.states[x.id]) continue;
      if (timeUp()) return false;
      const key = rec.issues[d.issues.indexOf(x)];
      rec.states[x.id] = await reachState(key, x.state);
      if (rec.states[x.id] !== x.state) {
        job.lines.push(`${key} ${x.summary}: the workflow has no way to ${x.state === 'done' ? 'Done' : 'In Progress'}; it stays ${rec.states[x.id]}.`);
      }
      await save();
      const n = Object.keys(rec.states).length;
      await progress(1 + orgCount + d.floors.length + d.issues.length + n, NOTES.states(n, stateful.length));
    }
    return true;
  });
  if (!ok5) return false;

  rec.state = 'loaded';
  rec.at = new Date().toISOString();
  await save();
  job.counts = loadCounts(d, rec);
  job.loadedNow = true;
  return true;
}

const CATEGORY = { in_progress: 'indeterminate', done: 'done' };

// Довести заявку до состояния примера; ответ — достигнутое состояние или имя статуса, где она осталась.
async function reachState(key, state) {
  for (let step = 0; step <= MAX_TRANSITION_STEPS; step += 1) {
    const issue = await call(app(), route`/rest/api/3/issue/${key}?fields=status`);
    const status = issue.fields.status;
    if (status.statusCategory.key === CATEGORY[state]) return state;
    if (step === MAX_TRANSITION_STEPS) return status.name;
    const tr = await call(app(), route`/rest/api/3/issue/${key}/transitions?expand=transitions.fields`);
    const next = stepToward(tr.transitions, state);
    if (!next) return status.name;
    try {
      await call(app(), route`/rest/api/3/issue/${key}/transitions`, {
        method: 'POST',
        json: { transition: { id: next.id }, ...(next.fields && Object.keys(next.fields).length ? { fields: next.fields } : {}) },
      });
    } catch (e) {
      console.warn(`[floorpin] ${key}: transition ${next.id} refused`, JSON.stringify(e.detail || e.message).slice(0, 300));
      return status.name;
    }
  }
  return state;
}

// ——— Уборка ———
async function removeSample(projectId, job, deadline) {
  const timeUp = () => env.now() > deadline;
  const rec = await env.kvs.get(sampleKey(projectId));
  if (!rec) {
    job.lines.push('There is no sample to remove.');
    return true;
  }
  if (rec.state === 'removing' && rec.floorsRemoved) { // остался только шаг от имени пользователя
    job.userStep = true;
    return true;
  }
  rec.state = 'removing';
  rec.removedOrgs = rec.removedOrgs || [];
  rec.unlinked = rec.unlinked || [];
  const save = () => env.kvs.set(sampleKey(projectId), rec);
  const issueCount = (rec.issues || []).filter(Boolean).length + (rec.issuesRemoved || 0);
  const total = issueCount + 1 + (rec.orgs || []).length;
  const progress = (done, note) => saveJob(job, { total, done, note });
  await save();

  // 0. Кто ещё занимает организации примера — до удаления заявок, ключи примера вычитаются
  if (!rec.usage) {
    rec.usage = {};
    for (const o of rec.orgs || []) {
      const r = await call(app(), route`/rest/api/3/search/jql`, { method: 'POST', json: { jql: `Organizations = ${Number(o.id)}`, maxResults: 100, fields: ['summary'] } });
      rec.usage[o.id] = otherRequests(((r && r.issues) || []).map((i) => i.key), rec);
    }
    await save();
  }

  // 1. Заявки примера (по пять за раз)
  const ok1 = await timed(job, 'removeRequests', async () => {
    rec.issuesRemoved = rec.issuesRemoved || 0;
    for (;;) {
      const idx = (rec.issues || []).map((k, i) => (k ? i : -1)).filter((i) => i >= 0).slice(0, 5);
      if (!idx.length) return true;
      if (timeUp()) return false;
      await Promise.all(idx.map((i) => call(app(), route`/rest/api/3/issue/${rec.issues[i]}`, { method: 'DELETE' }).catch(ignore404)));
      for (const i of idx) rec.issues[i] = null;
      rec.issuesRemoved += idx.length;
      await save();
      await progress(rec.issuesRemoved, NOTES.removeRequests(rec.issuesRemoved, issueCount));
    }
  });
  if (!ok1) return false;

  // 2. Этажи и вложения примера; настройки здания — как были до примера
  if (!rec.floorsRemoved) {
    await timed(job, 'removeFloors', async () => {
      await progress(issueCount, NOTES.removeFloors());
      for (const id of Object.values(rec.attachments || {})) {
        await call(app(), route`/rest/api/3/attachment/${id}`, { method: 'DELETE' }).catch(ignore404);
      }
      const b = normalizeBuilding(await env.kvs.get(buildingKey(projectId)));
      const { building, dropPlansIssue } = withoutSample(b, rec);
      if (dropPlansIssue) await call(app(), route`/rest/api/3/issue/${rec.plansIssueCreated}`, { method: 'DELETE' }).catch(ignore404);
      rec.floorsRemoved = true;
      const tx = env.kvs.transact().set(sampleKey(projectId), rec);
      // the record stays while it holds the floor numbers given: a request pinned to a sample floor does not turn up on a new floor
      const empty = !building.floors.length && !building.plansIssue && !building.lastFloorNo && !['handover', 'warrantyMonths', 'trades'].some((k) => k in building);
      (empty ? tx.delete(buildingKey(projectId)) : tx.set(buildingKey(projectId), building));
      await tx.execute();
    });
  }

  // 3. Переиспользованные организации, которые привязал пример, — отвязать от сервис-деска.
  // Созданные примером удаляет нажавший (шаг finishRemoval): удалить организацию JSM может только администратор Jira.
  await timed(job, 'removeOrgs', () => unlinkReused(rec, save));
  rec.lines = orgRemoval(rec, rec.usage).kept.map(keptLine);
  rec.userStep = true;
  await save();
  job.userStep = true;
  return true;
}

async function unlinkReused(rec, save) {
  rec.unlinked = rec.unlinked || [];
  for (const o of orgRemoval(rec, rec.usage).unlink) {
    if (rec.unlinked.includes(o.id)) continue;
    await unlink(rec, o.id);
    rec.unlinked.push(o.id);
    await save();
  }
}

const unlink = (rec, id) => call(app(), route`/rest/servicedeskapi/servicedesk/${rec.ctx.serviceDeskId}/organization`,
  { method: 'DELETE', json: { organizationId: Number(id) } }).catch(ignore404);

const STEP_MS = 15000; // шаг от имени пользователя укладывается в ≈20 с одного вызова (предел — 25 с)

// Шаг от имени нажавшего: удалить организации, созданные примером. 204/404 — убрана; 403 — нажавший не администратор
// Jira: остальные от его имени не пробовать, все оставшиеся отвязать от сервис-деска (от имени приложения) и оставить.
// Другой ответ — ошибка шага, запись остаётся (страница предложит повтор). В конце запись примера стирается.
export async function finishRemoval(projectId) {
  const t0 = env.now();
  const lock = await env.kvs.get(lockKey(projectId));
  if (lock && lock.jobId) throw new AppError('busy', 'The sample job is still running. Wait until it finishes.');
  const rec = await env.kvs.get(sampleKey(projectId));
  if (!rec) return { done: true, lines: [] };
  if (rec.state !== 'removing' || !rec.floorsRemoved) throw new AppError('not-ready', 'Remove the sample first.');
  const save = () => env.kvs.set(sampleKey(projectId), rec);
  rec.removedOrgs = rec.removedOrgs || [];
  await unlinkReused(rec, save);
  const lines = [...(rec.lines || [])];
  let refused = null;
  for (const o of pendingOrgs(rec)) {
    if (env.now() - t0 > STEP_MS) return { more: true, left: pendingOrgs(rec).length };
    try {
      await call(env.user(), route`/rest/servicedeskapi/organization/${o.id}`, { method: 'DELETE', json: {} });
    } catch (e) {
      const status = e.detail && e.detail.status;
      if (status === 404) { /* уже убрана */ } else if (status === 403) { refused = e; break; } else throw e;
    }
    rec.removedOrgs.push(o.id);
    await save();
  }
  if (refused) {
    const left = pendingOrgs(rec);
    for (const o of left) {
      await unlink(rec, o.id);
      rec.unlinked = [...new Set([...(rec.unlinked || []), o.id])];
      await save();
    }
    lines.push(keptNotAdminLine(left.length));
  }
  await env.kvs.delete(sampleKey(projectId));
  return { done: true, lines, removed: rec.removedOrgs, refused: refused ? { status: 403, body: (refused.detail && refused.detail.body) || '' } : null };
}

