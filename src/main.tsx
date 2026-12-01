import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Tapping a number field selects its value, so typing replaces it (0 → 500)
// instead of the cursor landing after the old number.
document.addEventListener('focusin', (e) => {
  const el = e.target;
  if (el instanceof HTMLInputElement && el.type === 'number') {
    setTimeout(() => {
      try {
        el.select();
      } catch {
        // some browsers don't allow selecting number fields; nothing to do
      }
    }, 0);
  }
});

createRoot(document.getElementById('root')!).render(<App />);
