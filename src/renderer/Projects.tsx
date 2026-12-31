import { useState } from 'react';
import type { AgentInfo, AppKind, Project } from '../shared/types.ts';
import { Icon } from './Icon.tsx';
import { attempt, call, createProject, fold, goTo, pickFolder, removeProject, set, useStore } from './state.ts';

export const KINDS: Record<AppKind, string> = { web: '网页应用', phone: '手机应用', desktop: '桌面应用', other: '应用' };
const COLORS = [['#dde7f3', '#1f3c93'], ['#dcecee', '#0f5f6b'], ['#dcebe3', '#1b5440'], ['#e6e0f4', '#5a3f9e']] as const;
export function Avatar({ name }: { name: string }) {
  const [background, color] = COLORS[[...name].reduce((n, c) => n + c.codePointAt(0)!, 0) % COLORS.length]!;
  return <span className="av" style={{ background, color }} aria-hidden="true">{([...name][0] ?? '').toUpperCase()}</span>;
}
export function when(at: number): string {
  const d = new Date(at), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 864e5);
  return days <= 0 ? '今天' : days === 1 ? '昨天' : days < 7 ? `${days} 天前` : `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}
export const STATUS: Record<AgentInfo['status'], string> = { checking: '正在查看', ready: '已经登录', login: '还没有登录', missing: '没有安装', broken: '启动不了' };

/** 新建项目：起名字、选位置 */
export function NewProject({ cancel }: { cancel?: () => void }) {
  const s = useStore(), [name, setName] = useState(''), [place, setPlace] = useState<string>(), at = place ?? s.place;
  return (
    <form className="new" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void createProject(name.trim(), at); }}>
      <label htmlFor="new-name">给项目起个名字</label>
      <input id="new-name" value={name} autoFocus maxLength={60} placeholder="例如：约课小站" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') cancel?.(); }} />
      <p><span className="cut" title={at}>放在 {at}</span><button type="button" className="lk go" onClick={() => void window.waylo.pickFolder(true).then((p) => { if (p) setPlace(p); })}>换个位置</button></p>
      <div>{cancel && <button type="button" className="btn" onClick={cancel}>取消</button>}<button type="submit" className="btn go" disabled={!name.trim() || !!s.opening}>新建</button></div>
    </form>
  );
}

/** 还没有打开项目，或者正在新建时，主界面中间的内容 */
export function Begin() {
  const s = useStore(), first = !s.projects.length;
  return (
    <div className="log mid"><div className="col begin">
      <h2>{s.creating || first ? '从一个想法开始' : '从左边选一个项目'}</h2>
      {(s.creating || first) && <>
        <div className="group"><NewProject cancel={first ? undefined : () => set({ creating: false })} /></div>
        {first && <p className="tip">电脑上已经有项目？<button type="button" className="lk go" disabled={!!s.opening} onClick={() => void pickFolder()}>打开它的文件夹</button></p>}
      </>}
      <NoAgent />
    </div></div>
  );
}

/** 一个 AI 都不能用时，说明要做什么 */
export function NoAgent() {
  const s = useStore();
  if (s.agents.some((a) => a.status === 'ready' || a.status === 'checking')) return null;
  return <div className="need"><p>至少要有一个 AI 能用。请先安装并在终端里登录 Claude Code 或 Codex。</p><p>{s.agents.map((a) => `${a.name}${STATUS[a.status]}`).join('，')}。<button type="button" className="lk go" onClick={() => void attempt(() => call('refreshAgents'))}>重新查看</button></p></div>;
}

const FEW = 5;
/** 左侧的一个项目和它的会话 */
export function ProjectItem({ p }: { p: Project }) {
  const s = useStore(), [all, setAll] = useState(false), here = s.view?.project.id === p.id, open = s.unfold.includes(p.id), tasks = s.tasks.filter((t) => t.projectId === p.id);
  // 选中的会话排在后面时也要看得到
  const shown = all || tasks.length <= FEW + 1 ? tasks : tasks.filter((t, i) => i < FEW || t.id === s.taskId), waits = tasks.some((t) => t.status === 'waiting'), runs = tasks.some((t) => t.status === 'running');
  return (
    <li className="pj">
      <div className={`lat${here ? ' here' : ''}`}>
        <button type="button" className="ib tw" aria-expanded={open} aria-label={`${open ? '收起' : '展开'}：${p.name}`} onClick={() => fold(p.id)}><Icon name={open ? 'down' : 'right'} /></button>
        <button type="button" className="row pn" title={p.path} disabled={!!s.opening} onClick={() => void goTo(p.id)}><Avatar name={p.name} /><span className="cut">{p.name}</span>{s.opening === p.path ? <span className="spin" /> : !open && waits ? <span className="st0 ask" title="有会话在等你" /> : !open && runs ? <span className="spin" /> : null}</button>
        <button type="button" className="ib" aria-label={`在“${p.name}”里开始新会话`} title="新会话" disabled={!!s.opening} onClick={() => void goTo(p.id)}><Icon name="compose" /></button>
        <button type="button" className="ib" aria-label={`从列表移除：${p.name}`} title="从列表移除，不删除文件" disabled={!!s.opening} onClick={() => void removeProject(p)}><Icon name="x" /></button>
      </div>
      {open && (tasks.length ? <ul>{shown.map((t) => (
        <li key={t.id}><button type="button" className="row" aria-current={here && !s.creating && t.id === s.taskId} title={t.title} disabled={!!s.opening} onClick={() => void goTo(p.id, t.id)}>
          {t.status === 'running' ? <span className="st0"><span className="spin" /></span> : t.status === 'waiting' ? <span className="st0 ask" /> : <Icon name={t.status === 'stopped' ? 'ring' : 'okc'} />}
          <span className="cut">{t.title}</span><em className={t.status === 'waiting' ? 'ask' : ''}>{t.status === 'running' ? '进行中' : t.status === 'waiting' ? '等你回复' : t.status === 'stopped' ? (t.flow ? '已暂停' : '已停下') : when(t.updatedAt)}</em>
        </button></li>))}
        {tasks.length > FEW + 1 && <li><button type="button" className="row more" onClick={() => setAll(!all)}>{all ? '收起' : `显示全部 ${tasks.length} 个会话`}</button></li>}</ul> : <p className="none">还没有会话</p>)}
    </li>
  );
}
