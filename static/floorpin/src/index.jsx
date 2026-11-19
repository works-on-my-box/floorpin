import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import App from './App.jsx';

(async () => {
  try {
    await view.theme.enable(); // светлая или тёмная тема Jira — токены оформления
  } catch (e) {
    console.warn('[floorpin] theme', e);
  }
  const ctx = await view.getContext();
  createRoot(document.getElementById('root')).render(<App ctx={ctx} />);
})();
