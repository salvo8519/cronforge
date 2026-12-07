import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

window.addEventListener('vite:preloadError', (event) => {
  const key = 'cronforge_chunk_reload_ts';
  const last = Number(window.sessionStorage.getItem(key) || '0');
  if (Date.now() - last > 10_000) {
    event.preventDefault();
    window.sessionStorage.setItem(key, String(Date.now()));
    window.location.reload();
  }
});

createRoot(document.getElementById('root')!).render(<App />);
