import { useEffect, useState } from 'react';
import { Over } from './Over.tsx';
import { Settings } from './Settings.tsx';
import { Work } from './Work.tsx';
import { start, useStore } from './state.ts';

export function App() {
  const s = useStore();
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => { void start(); const m = matchMedia('(prefers-color-scheme: dark)'), f = () => setDark(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return (
    <div className={`wl ${window.waylo.platform === 'darwin' ? 'mac' : 'pc'}${(s.settings.theme === 'auto' ? dark : s.settings.theme === 'dark') ? ' dark' : ''}`}>
      {/* 打开设置时，会话和预览留在后面，回来时还是原来的样子 */}
      {s.loaded && <div className="back" hidden={!!s.tab}><Work /></div>}
      {s.tab && <Settings tab={s.tab} />}
      <Over />
      {s.toast && <div className="toast" role="status">{s.toast}</div>}
    </div>
  );
}
