// Who may do what on the plan page (myProjectPermissions, accessError in src/jira.js) and the order of the calls of the
// request block in the portal (portalRequestScope): first as the person, then as the app — never the app when the
// person does not see the request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { myProjectPermissions, accessError, portalRequestScope } from '../src/jira.js';

const res = (status, body) => ({ ok: status < 300, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });

// One side of the calls (the person or the app): each call is logged, the answer comes from reply(url).
function side(who, log, reply) {
  return {
    async requestJira(route, opts = {}) {
      const url = route.value_;
      log.push(`${who} ${opts.method || 'GET'} ${url.split('?')[0]}`);
      return reply(url);
    },
  };
}

test('the permissions asked for: the three of before and the three Jira asks for the same thing done by hand', async () => {
  const log = [];
  let asked = '';
  const have = { BROWSE_PROJECTS: true, EDIT_ISSUES: true, ADMINISTER_PROJECTS: false, CREATE_ISSUES: true, CREATE_ATTACHMENTS: false, ADD_COMMENTS: true };
  const user = side('user', log, (url) => {
    asked = url;
    return res(200, { permissions: Object.fromEntries(Object.entries(have).map(([k, v]) => [k, { key: k, havePermission: v }])) });
  });
  const perms = await myProjectPermissions('10235', user);
  assert.equal(asked, '/rest/api/3/mypermissions?projectId=10235&permissions=BROWSE_PROJECTS,EDIT_ISSUES,ADMINISTER_PROJECTS,CREATE_ISSUES,CREATE_ATTACHMENTS,ADD_COMMENTS');
  assert.deepEqual(perms, { browse: true, edit: true, admin: false, create: true, attach: false, comment: true });
  assert.deepEqual(log, ['user GET /rest/api/3/mypermissions']);
});

test('each refusal: no access first, then the permission the action lacks; the text is for the person', () => {
  const all = { browse: true, edit: true, admin: true, create: true, attach: true, comment: true };
  const refusal = (perms, need) => { const e = accessError(perms, need); return e && [e.code, e.message]; };
  assert.equal(accessError(all, ['edit', 'create', 'attach', 'comment']), null);
  assert.equal(accessError(all), null);
  assert.deepEqual(refusal({ ...all, browse: false }, ['edit']), ['no-access', 'You do not have access to this project.']);
  assert.deepEqual(refusal(null, []), ['no-access', 'You do not have access to this project.']);
  assert.deepEqual(refusal({ ...all, edit: false }, ['edit', 'attach']), ['no-edit', 'You need permission to edit requests in this project.']);
  // "Add floor": attachments always, creating a request only when the plans' request is created
  assert.deepEqual(refusal({ ...all, attach: false }, ['edit', 'attach']), ['no-attach', 'You need permission to add attachments in this project.']);
  assert.equal(accessError({ ...all, create: false }, ['edit', 'attach']), null);
  assert.deepEqual(refusal({ ...all, create: false }, ['create']), ['no-create', 'You need permission to create requests in this project.']);
  // "Send", "Confirm", "Return"
  assert.deepEqual(refusal({ ...all, comment: false }, ['edit', 'comment']), ['no-comment', 'You need permission to add comments in this project.']);
  // "View as" and the other actions that edit: as before, editing is enough
  assert.equal(accessError({ ...all, create: false, attach: false, comment: false }, ['edit']), null);
});

test('the request block in the portal: the person first; a request they do not see, or of another portal, is never read as the app', async () => {
  const run = async ({ seen, desk = '46', portalId = '46' }) => {
    const log = [];
    const user = side('user', log, () => (seen ? res(200, { issueKey: 'FPLAB-156', serviceDeskId: desk }) : res(404, { errorMessage: 'no' })));
    const app = side('app', log, () => res(200, { fields: { project: { id: '10235' } }, properties: { 'floorpin.pin': { v: 1 } } }));
    try {
      return { log, scope: await portalRequestScope('FPLAB-156', portalId, user, app) };
    } catch (e) {
      return { log, error: [e.code, e.message] };
    }
  };
  const ok = await run({ seen: true });
  assert.deepEqual(ok.log, ['user GET /rest/servicedeskapi/request/FPLAB-156', 'app GET /rest/api/3/issue/FPLAB-156']);
  assert.deepEqual(ok.scope, { projectId: '10235', properties: { 'floorpin.pin': { v: 1 } }, portalId: '46' });
  const hidden = await run({ seen: false });
  assert.deepEqual(hidden.error, ['no-access', 'This request is not available.']);
  assert.deepEqual(hidden.log, ['user GET /rest/servicedeskapi/request/FPLAB-156']);
  const other = await run({ seen: true, desk: '47' });
  assert.deepEqual(other.error, ['no-access', 'This request is not available.']);
  assert.deepEqual(other.log, ['user GET /rest/servicedeskapi/request/FPLAB-156']);
  // no portal in the context: the person's view of the request is enough
  const noPortal = await run({ seen: true, desk: '47', portalId: '' });
  assert.equal(noPortal.scope.portalId, '47');
  assert.equal(noPortal.log.length, 2);
});
