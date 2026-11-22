// Вызовы функций приложения и родные действия Jira (переход к заявке, сообщение-флаг).
import { invoke, router, showFlag } from '@forge/bridge';

export async function call(name, payload) {
  const r = await invoke(name, payload);
  if (r && r.error) {
    if (r.detail) console.warn(`[floorpin] ${name}: ${r.error}`, r.detail);
    const e = new Error(r.message || 'Something went wrong. Try again.');
    e.code = r.error;
    throw e;
  }
  return r;
}

export function openIssue(issueKey) {
  router.open({ target: 'issue', issueKey }).catch(() => router.open(`/browse/${issueKey}`));
}

// A page of this site in a new tab (the portal for "View as"), or in the same tab (a request in the portal).
export const openPage = (path) => router.open(path);
export const goTo = (path) => router.navigate(path).catch(() => router.open(path));

let flagId = 0;
export function flag(type, title, description) {
  try {
    showFlag({ id: `floorpin-${++flagId}`, title, description, type, isAutoDismiss: type !== 'error' });
  } catch (e) {
    console.warn('[floorpin] flag', title, e);
  }
}

// Байты картинки (base64 с сервера) → адрес blob: для <img>.
export function blobUrl(mime, data) {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}

// Картинка плана с сервера → адрес blob: для <img>; один раз на этаж за время открытой страницы.
const planCache = new Map();
export function planUrl(floorId, attachmentId) {
  const key = `${floorId}:${attachmentId}`;
  if (!planCache.has(key)) {
    const p = call('planImage', { floorId }).then((r) => blobUrl(r.mime, r.data));
    p.catch(() => planCache.delete(key));
    planCache.set(key, p);
  }
  return planCache.get(key);
}
