import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FREE } from '../shared/types.ts';
import type { FileAct, KeyPress } from '../shared/types.ts';
import { Icon } from './Icon.tsx';
import { copy } from './Rich.tsx';
import { EDITORS } from './Settings.tsx';
import { attempt, call, closePanel, get, goTo, openPanel, set, toast, useStore } from './state.ts';

const mac = window.waylo.platform === 'darwin', win = window.waylo.platform === 'win32', mod = mac ? '⌘' : 'Ctrl+', shift = mac ? '⇧' : 'Shift+', both = mac ? '⇧⌘' : 'Ctrl+Shift+';
/** 全部快捷键。新加的也要写在这里 */
export const KEYS: [string, string][] = [['新会话', `${mod}N`], ['停下', 'Esc'], ['上一个会话', `${both}[`], ['下一个会话', `${both}]`], ['打开或关闭预览', `${both}B`], ['收起或显示左侧', `${mod}B`], ['看快捷键', `${mod}/`], ['发送', mac ? '↩' : 'Enter'], ['换行', `${shift}${mac ? '↩' : 'Enter'}`]];

/** 停下选中的会话。正在排队的就不再排 */
export function stopNow(): boolean {
  const s = get(), t = s.tasks.find((x) => x.id === s.taskId); if (!t || s.tab || s.creating || (t.status !== 'running' && t.status !== 'queued')) return false;
  void attempt(() => call('stop', t.id)); return true;
}
/** 在左边看得到的会话之间切换 */
function step(by: number) {
  const s = get(), list = [FREE, ...s.projects.map((p) => p.id).filter((id) => s.unfold.includes(id))].flatMap((id) => s.tasks.filter((t) => t.projectId === id)); if (!list.length || s.opening) return;
  const i = list.findIndex((t) => t.id === s.taskId), next = i < 0 ? list[by > 0 ? 0 : list.length - 1]! : list[(i + by + list.length) % list.length]!; void goTo(next.projectId, next.id);
}
/** 返回 true 表示已经处理 */
export function press(k: KeyPress): boolean {
  const s = get();
  if (k.alt) return false;
  if (k.key === 'Escape') {
    if (k.mod || k.shift) return false;
    if (s.over) { set({ over: undefined }); return true; }
    if (s.picking) { set({ picking: false }); return true; }
    if (s.tab) { set({ tab: undefined }); return true; }
    return stopNow();
  }
  if (!k.mod) return false;
  if (k.shift) {
    if (k.code === 'BracketLeft' || k.code === 'BracketRight') { step(k.code === 'BracketLeft' ? -1 : 1); return true; }
    if (k.code === 'KeyB' && s.view && s.view.project.id !== FREE && !s.creating && !s.tab) { if (s.panel) closePanel(); else openPanel(); return true; }
    return false;
  }
  if (k.code === 'KeyN' && !s.opening) { void goTo(FREE); return true; }
  if (k.code === 'KeyB') { set({ nav: !s.nav }); return true; }
  if (k.key === '/' || k.code === 'Slash') { set({ over: s.over?.kind === 'keys' ? undefined : { kind: 'keys' } }); return true; }
  return false;
}

export function Over() {
  const s = useStore(), o = s.over, close = () => set({ over: undefined });
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if (!e.defaultPrevented && !e.isComposing && press({ key: e.key, code: e.code, mod: mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey, shift: e.shiftKey, alt: e.altKey })) e.preventDefault(); };
    window.addEventListener('keydown', f); window.waylo.onKey((k) => { press(k); }); return () => window.removeEventListener('keydown', f);
  }, []);
  if (o?.kind === 'file') return <FileMenu key={`${o.projectId}:${o.file}`} o={o} close={close} />;
  if (o?.kind === 'keys') return <div className="dim"><button type="button" className="veil" tabIndex={-1} aria-label="关闭快捷键" onClick={close} /><div className="keys" role="dialog" aria-label="快捷键"><div className="bar"><h1>快捷键</h1><span className="grow" /><button type="button" className="ib" autoFocus aria-label="关闭" onClick={close}><Icon name="x" /></button></div><ul>{KEYS.map(([n, k]) => <li key={n}>{n}<kbd>{k}</kbd></li>)}</ul></div></div>;
  if (o?.kind === 'delete') return <div className="dim"><button type="button" className="veil" tabIndex={-1} aria-label="取消" onClick={close} /><div className="keys ask1" role="alertdialog" aria-label="删除会话"><h1>删除“{o.task.title}”吗？</h1><p>只删除对话记录，代码不受影响。删除后找不回来，也不能再从这个会话里回退它做过的改动。</p><div><button type="button" className="btn" autoFocus onClick={close}>取消</button><button type="button" className="btn bad" onClick={() => { close(); void attempt(() => call('removeTask', o.task.id)); }}>删除</button></div></div></div>;
  return null;
}

const FINDER = mac ? '访达' : win ? '文件资源管理器' : '文件管理器';
function FileMenu({ o, close }: { o: { projectId: string; file: string; x: number; y: number }; close: () => void }) {
  const s = useStore(), box = useRef<HTMLDivElement>(null), [at, setAt] = useState({ left: o.x, top: o.y + 6 }), p = s.projects.find((x) => x.id === o.projectId);
  useLayoutEffect(() => { const r = box.current!.getBoundingClientRect(); setAt({ left: Math.max(8, Math.min(o.x, innerWidth - r.width - 8)), top: o.y + 6 + r.height > innerHeight - 8 ? Math.max(8, o.y - r.height - 10) : o.y + 6 }); box.current!.querySelector('button')?.focus(); }, []);
  const go = (act: FileAct) => { close(); void attempt(async () => { const path = await call('fileAt', o.projectId, o.file); if (act === 'copy') copy(path, '路径已经复制'); else { const said = await window.waylo.file(act, path, s.settings.editor); if (said) toast(said); } }); };
  return <><button type="button" className="veil" tabIndex={-1} aria-label="关闭菜单" onClick={close} /><div className="menu fm" role="menu" ref={box} style={at}><p className={o.file ? 'cut' : 'full'}>{o.file || p?.path}</p>
    {(!o.file && s.settings.editor === 'system') || <button type="button" role="menuitem" onClick={() => go('open')}>{s.settings.editor === 'system' ? '用默认程序打开' : `用 ${EDITORS[s.settings.editor]} 打开`}</button>}
    <button type="button" role="menuitem" onClick={() => go('show')}>{o.file ? `在${FINDER}里显示` : `在${FINDER}里打开`}</button><button type="button" role="menuitem" onClick={() => go('copy')}>复制路径</button></div></>;
}
