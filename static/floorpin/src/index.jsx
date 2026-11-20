import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import App from './App.jsx';
import { PortalCreate, PortalRequest } from './Portal.jsx';

(async () => {
  try {
    await view.theme.enable(); // светлая или тёмная тема Jira — токены оформления
  } catch (e) {
    console.warn('[floorpin] theme', e);
  }
  const ctx = await view.getContext();
  const root = createRoot(document.getElementById('root'));
  // один сборник на три модуля: страница проекта, панель формы портала, блок в заявке портала
  if (ctx.moduleKey === 'floorpin-portal-create' || ctx.moduleKey === 'floorpin-portal-request') {
    document.body.classList.add('fp-portal');
    root.render(ctx.moduleKey === 'floorpin-portal-create' ? <PortalCreate /> : <PortalRequest />);
  } else {
    root.render(<App ctx={ctx} />);
  }
})();
