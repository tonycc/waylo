import { useEffect, useState } from 'react';
import { Start } from './Start.tsx';
import { Work } from './Work.tsx';
import { start, useStore } from './state.ts';

export function App() {
  const s = useStore();
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => { void start(); const m = matchMedia('(prefers-color-scheme: dark)'), f = () => setDark(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return (
    <div className={`wl ${window.waylo.platform === 'darwin' ? 'mac' : 'pc'}${dark ? ' dark' : ''}`}>
      {!s.loaded ? null : s.view ? <Work key={s.view.project.id} view={s.view} /> : <Start />}
      {s.toast && <div className="toast" role="status">{s.toast}</div>}
    </div>
  );
}
