import type { AgentInfo, AppKind } from '../shared/types.ts';
import { Icon, Mark } from './Icon.tsx';
import { attempt, call, openProject, pickFolder, useStore } from './state.ts';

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

export function Start() {
  const s = useStore(), usable = s.agents.some((a) => a.status === 'ready' || a.status === 'checking');
  return (
    <div className="open">
      <div className="drag" />
      <div className="wel">
        <span className="mark"><Mark name="Waylo" /></span>
        <h1>想把应用做成什么样，说出来就行</h1>
        <p>Waylo 安排电脑上的 AI 来改，自动检查过才会用上，不满意随时能撤销。</p>
        <h2>你的应用</h2>
        <div className="group">
          {s.projects.map((p) => (
            <button type="button" className="gr" key={p.id} disabled={!!s.opening} onClick={() => void openProject(p.path)}>
              <Avatar name={p.name} /><span className="grow"><strong className="cut">{p.name}</strong><small className="cut">{s.opening === p.path ? '正在打开' : `${p.path}，${when(p.openedAt)}打开过`}</small></span>
              <span className="ty">{KINDS[p.kind]}</span>{s.opening === p.path ? <span className="spin" /> : <Icon name="right" />}
            </button>
          ))}
          <button type="button" className="gr" disabled={!!s.opening} onClick={() => void pickFolder()}><span className="av n"><Icon name="folder" /></span><span><strong>选择{s.projects.length ? '其他' : ''}文件夹</strong><small>电脑上已有的应用项目</small></span>{s.opening && !s.projects.some((p) => p.path === s.opening) ? <span className="spin" /> : <Icon name="right" />}</button>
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
