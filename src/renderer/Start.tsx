import { useState } from 'react';
import type { AgentInfo, AppKind } from '../shared/types.ts';
import { Icon, Mark } from './Icon.tsx';
import { attempt, call, createProject, openProject, pickFolder, removeProject, useStore } from './state.ts';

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
const STATUS: Record<AgentInfo['status'], string> = { checking: '正在查看', ready: '已经登录', login: '还没有登录', missing: '没有安装', broken: '启动不了' };

/** 新建项目：点开后起名字、选位置 */
function NewProject() {
  const s = useStore(), [open, setOpen] = useState(false), [name, setName] = useState(''), [place, setPlace] = useState<string>(), at = place ?? s.place;
  if (!open) return <button type="button" className="gr" disabled={!!s.opening} onClick={() => setOpen(true)}><span className="av n"><Icon name="spark" /></span><span><strong>新建项目</strong><small>从一个想法开始做</small></span><Icon name="right" /></button>;
  return (
    <form className="new" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void createProject(name.trim(), at); }}>
      <label htmlFor="new-name">给项目起个名字</label>
      <input id="new-name" value={name} autoFocus maxLength={60} placeholder="例如：约课小站" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }} />
      <p><span className="cut" title={at}>放在 {at}</span><button type="button" className="lk go" onClick={() => void window.waylo.pickFolder(true).then((p) => { if (p) setPlace(p); })}>换个位置</button></p>
      <div><button type="button" className="btn" onClick={() => setOpen(false)}>取消</button><button type="submit" className="btn go" disabled={!name.trim() || !!s.opening}>新建</button></div>
    </form>
  );
}

export function Start() {
  const s = useStore(), usable = s.agents.some((a) => a.status === 'ready' || a.status === 'checking');
  return (
    <div className="open">
      <div className="drag" />
      <div className="wel">
        <span className="mark"><Mark name="Waylo" /></span>
        <h1>想把应用做成什么样，说出来就行</h1>
        <p>Waylo 安排电脑上的 AI 来改，自动检查过才会用上，不满意随时能撤销。</p>
        <h2>你的项目</h2>
        <div className="group">
          {s.projects.map((p) => (
            <div className="lat" key={p.id}><button type="button" className="gr" disabled={!!s.opening} onClick={() => void openProject(p.path)}>
              <Avatar name={p.name} /><span className="grow"><strong className="cut">{p.name}</strong><small className="cut">{s.opening === p.path ? '正在打开' : `${p.path}，${when(p.openedAt)}打开过`}</small></span>
              <span className="ty">{KINDS[p.kind]}</span>{s.opening === p.path ? <span className="spin" /> : <Icon name="right" />}
            </button><button type="button" className="ib" aria-label={`从列表移除：${p.name}`} title="从列表移除，不删除文件" disabled={!!s.opening} onClick={() => void removeProject(p)}><Icon name="x" /></button></div>
          ))}
          <NewProject />
          <button type="button" className="gr" disabled={!!s.opening} onClick={() => void pickFolder()}><span className="av n"><Icon name="folder" /></span><span><strong>选择{s.projects.length ? '其他' : ''}文件夹</strong><small>电脑上已有的项目</small></span>{s.opening && !s.projects.some((p) => p.path === s.opening) ? <span className="spin" /> : <Icon name="right" />}</button>
        </div>
        <h2>这台电脑上的 AI</h2>
        <div className="group">
          {s.agents.map((a) => <div className="gr" key={a.name}><Mark name={a.name} /><span className="grow"><strong>{a.name === 'Claude' ? 'Claude Code' : a.name}</strong></span><small>{STATUS[a.status]}</small></div>)}
        </div>
        <p className="tip">{usable ? '有一个能用就可以开始。' : '至少要有一个能用。请先安装并在终端里登录 Claude Code 或 Codex。'}{' '}{!usable && <button type="button" className="lk" onClick={() => void attempt(() => call('refreshAgents'))}>重新查看</button>}</p>
      </div>
    </div>
  );
}
