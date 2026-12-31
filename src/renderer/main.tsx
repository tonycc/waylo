import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './style.css';

// 文件拖到别处时，不要让窗口打开它
for (const type of ['dragover', 'drop'] as const) window.addEventListener(type, (e) => e.preventDefault());

createRoot(document.getElementById('root')!).render(<App />);
