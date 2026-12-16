import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import App from './App.jsx';
import { PortalCreate, PortalRequest, PortalJobs } from './Portal.jsx';

(async () => {
  try {
    await view.theme.enable(); // светлая или тёмная тема Jira — токены оформления
  } catch (e) {
    console.warn('[floorpin] theme', e);
  }
  const ctx = await view.getContext();
  const root = createRoot(document.getElementById('root'));
  // один сборник на четыре модуля: страница проекта, панель формы портала, блок в заявке портала, работы фирмы
  if (ctx.moduleKey === 'floorpin-portal-jobs') {
    document.body.classList.add('fp-portal', 'fp-portal-jobs'); // no padding: nothing is drawn for a tenant
    root.render(<PortalJobs />);
  } else if (ctx.moduleKey === 'floorpin-portal-create' || ctx.moduleKey === 'floorpin-portal-request') {
    document.body.classList.add('fp-portal');
    root.render(ctx.moduleKey === 'floorpin-portal-create' ? <PortalCreate /> : <PortalRequest />);
  } else {
    root.render(<App ctx={ctx} />);
  }
})();
