import { useEffect, useRef, useState } from 'react';
import type { AgentName, ProjectView, Task } from '../shared/types.ts';
import { Icon, Mark } from './Icon.tsx';
import { Messages } from './Messages.tsx';
import { Preview } from './Preview.tsx';
import { Avatar, when } from './Start.tsx';
import { attempt, call, goStart, openTask, prepare, send, set, useStore } from './state.ts';

export function Work({ view }: { view: ProjectView }) {
  const s = useStore(), [nav, setNav] = useState(true), [open, setOpen] = useState(true), [width, setWidth] = useState(48);
  const task = view.tasks.find((t) => t.id === s.taskId), box = useRef<HTMLDivElement>(null);
  const resize = (x: number) => { const r = box.current!.getBoundingClientRect(); setWidth(Math.min(72, Math.max(30, ((r.right - x) / r.width) * 100))); };
  return (
    <div className="work" ref={box}>
      {nav && <Side view={view} hide={() => setNav(false)} />}
      <section className={`chat${task ? '' : ' home'}`} aria-label="聊天">
        <div className={`bar${nav ? '' : ' edge'}`}>
          {!nav && <button type="button" className="ib" aria-label="显示侧栏" title="显示侧栏" onClick={() => setNav(true)}><Icon name="panelL" /></button>}
          <h1 className="cut">{task?.title ?? '新任务'}</h1><span className="grow" />
          {!open && <button type="button" className="tb" onClick={() => setOpen(true)}><Icon name="panelR" />打开预览</button>}
        </div>
        {task ? <Messages task={task} view={view} show={(side) => { set({ side }); setOpen(true); }} /> : view.needs.length ? <Prepare view={view} /> : <div className="log"><div className="col"><h2>这次想做什么？</h2></div></div>}
        {(task || !view.needs.length) && <Composer view={view} task={task} openPreview={() => setOpen(true)} />}
        {!task && !view.needs.length && <div className="col sugs"><p className="tip">现在可以做界面小改，例如“把报名按钮改成绿色，再大一点”。<br />也可以点“指给它看”，在预览里选中要改的地方。</p></div>}
      </section>
      {open && <>
        <div className="rz" role="separator" aria-orientation="vertical" aria-label="拖动调整宽度" aria-valuenow={Math.round(width)} tabIndex={0}
          onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); document.body.classList.add('drags'); }}
          onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.clientX); }}
          onLostPointerCapture={() => document.body.classList.remove('drags')}
          onKeyDown={(e) => { if (e.key === 'ArrowLeft') setWidth((w) => Math.min(72, w + 2)); if (e.key === 'ArrowRight') setWidth((w) => Math.max(30, w - 2)); }} />
        <Preview view={view} task={task} width={width} close={() => setOpen(false)} />
      </>}
    </div>
  );
}

function Side({ view, hide }: { view: ProjectView; hide: () => void }) {
  const s = useStore(), ready = s.agents.filter((a) => a.status === 'ready');
  return (
    <nav className="side" aria-label="应用和任务">
      <div className="top"><span className="brand"><Mark name="Waylo" />Waylo</span><span className="grow" /><button type="button" className="ib" aria-label="收起侧栏" title="收起侧栏" onClick={hide}><Icon name="panelL" /></button></div>
      <button type="button" className="row proj" title="换一个应用" onClick={() => void goStart()}><Avatar name={view.project.name} /><span className="grow"><strong className="cut">{view.project.name}</strong><small className="cut">{view.project.path}</small></span><Icon name="updown" /></button>
      <button type="button" className="row" onClick={() => void openTask()}><Icon name="compose" />新任务</button>
      <h2>任务</h2>
      {view.tasks.length ? <ul>{view.tasks.map((t) => (
        <li key={t.id}><button type="button" className="row" aria-current={t.id === s.taskId} onClick={() => void openTask(t.id)}>
          {t.status === 'running' ? <span className="st0"><span className="spin" /></span> : t.status === 'waiting' ? <span className="st0 ask" /> : <Icon name={t.status === 'stopped' ? 'ring' : 'okc'} />}
          <span className="cut">{t.title}</span><em className={t.status === 'waiting' ? 'ask' : ''}>{t.status === 'running' ? '进行中' : t.status === 'waiting' ? '等你回复' : t.status === 'stopped' ? '已停下' : when(t.updatedAt)}</em>
        </button></li>))}</ul> : <p className="none">还没有任务</p>}
      <h2>以后再说</h2>
      {view.later.length ? <ul>{view.later.map((l) => (
        <li key={l.id} className="lat"><button type="button" className="row" title={l.text} onClick={() => { void openTask(); window.dispatchEvent(new CustomEvent('fill', { detail: l.text })); }}><Icon name="clock" /><span className="cut">{l.text}</span></button>
          <button type="button" className="ib" aria-label={`删除：${l.text}`} title="删除" onClick={() => void attempt(() => call('removeLater', view.project.id, l.id))}><Icon name="x" /></button></li>))}</ul> : <p className="none">随口提到的想法会记在这里</p>}
      <div className="foot"><button type="button" className="row" title="重新查看" onClick={() => void attempt(() => call('refreshAgents'))}><span className="duo">{ready.map((a) => <Mark key={a.name} name={a.name} />)}</span><span className="cut">{ready.length ? `${ready.map((a) => a.name).join('、')} 可以用` : s.agents.some((a) => a.status === 'checking') ? '正在查看 AI' : '没有可以用的 AI'}</span></button></div>
    </nav>
  );
}

function Prepare({ view }: { view: ProjectView }) {
  const s = useStore(), { needs } = view;
  return (
    <div className="log"><div className="col"><div className="card"><h2>开始之前，先准备一下</h2>
      <ul className="facts">
        {needs.includes('install') && <li>安装这个应用运行需要的组件，可能要几分钟。</li>}
        {needs.includes('archive') && <li>给应用现在的样子存一个版本，以后随时能退回来。</li>}
        {needs.includes('unsaved') && <li>项目里有还没存档的改动，先存成一个版本，避免和 AI 的改动混在一起。</li>}
      </ul>
      <div className="acts"><button type="button" className="btn go" disabled={s.preparing} onClick={() => void prepare()}>{s.preparing ? <><span className="spin" />正在准备</> : '准备好并开始'}</button><small>不会改动应用的内容</small></div>
    </div></div></div>
  );
}

const MODES: [AgentName | undefined, string, string][] = [[undefined, '自动安排', '由 Waylo 选一个能用的'], ['Claude', '只用 Claude', '这次由 Claude 来改'], ['Codex', '只用 Codex', '这次由 Codex 来改']];

function Composer({ view, task, openPreview }: { view: ProjectView; task?: Task; openPreview: () => void }) {
  const s = useStore(), [text, setText] = useState(''), [menu, setMenu] = useState(false), [steps, setSteps] = useState(false), [busy, setBusy] = useState(false), box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const f = (e: Event) => { setText((e as CustomEvent<string>).detail); box.current?.focus(); }; window.addEventListener('fill', f); return () => window.removeEventListener('fill', f); }, []);
  useEffect(() => { box.current?.focus(); }, [task?.id]);
  useEffect(() => { if (!menu) return; const f = (e: PointerEvent) => { if (!(e.target as Element).closest?.('.tools')) setMenu(false); }; window.addEventListener('pointerdown', f); return () => window.removeEventListener('pointerdown', f); }, [menu]);
  const running = task?.status === 'running', web = view.previews.some((p) => p.status === 'up'), mode = MODES.find((m) => m[0] === s.agent)!;
  const usable = s.agents.filter((a) => a.status === 'ready' || a.status === 'checking').map((a) => a.name), shown = s.agent ? [s.agent] : usable;
  const go = async () => { if (!text.trim() || busy || running) return; setBusy(true); if (await send(text)) setText(''); setBusy(false); };
  return (
    <div className="col cw">
      {task && task.stage >= 0 && task.status !== 'done' && <Flow task={task} open={steps} toggle={() => setSteps(!steps)} />}
      <div className="comp">
        {s.picked && <div><button type="button" className="chip" aria-label="取消选中" onClick={() => set({ picked: undefined })}><Icon name="pick" />{s.picked.label}<Icon name="x" /></button></div>}
        <textarea ref={box} value={text} disabled={running} aria-label="想做什么、改什么" placeholder={running ? '正在做，想停下就点右边的方块' : task ? '还想怎么改，接着说' : '想做什么、改什么，直接说'}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void go(); } }} />
        <div className="tools">
          <button type="button" className="tb" aria-expanded={menu} onClick={() => setMenu(!menu)}><span className="duo">{shown.map((a) => <Mark key={a} name={a} />)}</span>{mode[1]}<Icon name="down" /></button>
          {web && <button type="button" className="tb" aria-pressed={s.picking} onClick={() => { openPreview(); set({ picking: !s.picking }); }}><Icon name="pick" />指给它看</button>}
          {menu && <div className="menu">{MODES.map(([id, name, sub]) => <button type="button" key={name} aria-pressed={id === s.agent} disabled={!!id && !usable.includes(id)} onClick={() => { set({ agent: id }); setMenu(false); }}><span>{name}<small>{id && !usable.includes(id) ? '这台电脑上现在用不了' : sub}</small></span>{id === s.agent && <Icon name="check" />}</button>)}</div>}
          {running ? <button type="button" className="send" aria-label="先停下" title="先停下" onClick={() => void attempt(() => call('stop', task.id))}><Icon name="stop" /></button>
            : <>{task?.status === 'stopped' && !text && <button type="button" className="btn go end" onClick={() => void attempt(() => call('resume', task.id))}>重新做</button>}
              {(task?.status !== 'stopped' || text) && <button type="button" className={`send${text.trim() ? '' : ' idle'}`} disabled={busy} aria-label="发送" onClick={() => void go()}><Icon name="send" /></button>}</>}
        </div>
      </div>
    </div>
  );
}

/** 流程进度：平时一行，点开看全部步骤，任务完成后消失 */
function Flow({ task, open, toggle }: { task: Task; open: boolean; toggle: () => void }) {
  const state = task.status === 'waiting' ? 'ask' : task.status === 'running' ? 'live' : '', now = task.stages[task.stage];
  const text = task.status === 'waiting' ? '等你决定' : task.status === 'stopped' ? '已经停下，应用没有受影响' : now?.id === 'do' ? `${now.who} 正在改` : now?.id === 'auto' ? '正在自动检查' : '正在保存新版本';
  const cls = (i: number) => (i < task.stage ? 'done' : i === task.stage ? 'now' : 'next');
  return (
    <div className={`flow ${state}`}>
      {open && <ol>{task.stages.map((p, i) => <li key={p.id} className={cls(i)}><i>{i < task.stage && <Icon name="check" />}</i><strong>{p.name}</strong><span>{p.who}</span></li>)}</ol>}
      <button type="button" className="fh" aria-expanded={open} onClick={toggle}><i className="dot" /><strong className="cut">{text}</strong><span className="grow" /><span className="sg" aria-hidden="true">{task.stages.map((p, i) => <i key={p.id} className={cls(i)} />)}</span><small>第 {task.stage + 1} 步，共 {task.stages.length} 步</small><Icon name="up" /></button>
    </div>
  );
}
