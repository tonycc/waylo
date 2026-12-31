import { useEffect, useRef, useState } from 'react';
import { FREE } from '../shared/types.ts';
import type { AgentName, ProjectView, Task, Where as Place } from '../shared/types.ts';
import { Icon, Mark } from './Icon.tsx';
import { Messages } from './Messages.tsx';
import { Preview } from './Preview.tsx';
import { Begin, FreeList, NoAgent, ProjectItem, STATUS } from './Projects.tsx';
import { stopNow } from './Over.tsx';
import { addFiles, attempt, call, closePanel, fileMenu, goTo, openPanel, openTask, pickFolder, send, set, toast, usable, useStore } from './state.ts';

/** 主界面：左边是全部项目和会话，右边是选中的会话 */
export function Work() {
  const s = useStore(), show = s.nav ? undefined : () => set({ nav: true });
  return (
    <div className="work">
      {s.nav && <Side hide={() => set({ nav: false })} />}
      {s.view && !s.creating ? <Session key={s.view.project.id} view={s.view} show={show} /> : <section className="chat home" aria-label="项目"><Bar title={s.creating || !s.projects.length ? '新建项目' : ''} show={show} /><Begin /></section>}
    </div>
  );
}
function Bar({ title, show }: { title: string; show?: () => void }) {
  return <div className={`bar${show ? ' edge' : ''}`}>{show && <button type="button" className="ib" aria-label="显示侧栏" title="显示侧栏" onClick={show}><Icon name="panelL" /></button>}<h1 className="cut">{title}</h1><span className="grow" /></div>;
}

function Session({ view, show }: { view: ProjectView; show?: () => void }) {
  const s = useStore(), [width, setWidth] = useState(56), [over, setOver] = useState(false);
  const task = s.tasks.find((t) => t.id === s.taskId), free = view.project.id === FREE, box = useRef<HTMLDivElement>(null);
  const resize = (x: number) => { const r = box.current!.getBoundingClientRect(); setWidth(Math.min(72, Math.max(30, ((r.right - x) / r.width) * 100))); };
  return (
    <div className="main" ref={box}>
      <section className={`chat${task ? '' : ' home'}`} aria-label="聊天" onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
        onDrop={(e) => { e.preventDefault(); setOver(false); const list = [...e.dataTransfer.items].flatMap((i) => (i.webkitGetAsEntry()?.isDirectory ? [] : i.getAsFile() ?? [])); if (list.length < e.dataTransfer.items.length) toast('不能加文件夹，请选里面的文件'); addFiles(list); }}>
        {over && <div className="drop">松开后加到这句话里</div>}
        <Bar title={task?.title ?? (free ? '新会话' : `在“${view.project.name}”里开始新会话`)} show={show} />
        {task ? <Messages task={task} view={view} /> : <div className="log"><div className="col"><h2>{view.blank ? '想做一个什么？' : '这次想做什么？'}</h2></div></div>}
        <Composer view={view} task={task} />
        {!task && <div className="col sugs"><p className="tip">{free ? <>这个会话不带项目，可以先聊想法、问问题。要动手做的时候，会请你选一个项目，或者新建一个。</> : view.blank ? <>说说你的想法就行，例如“做一个让客人自己约课的网页”。会先跟你说清楚要做什么，再给你看一个能点开的样子，你确认后才开始做。</> : <>直接说就行：小改动会马上改，例如“把报名按钮改成绿色”；新功能会先和你说清楚再开始。<br />{view.project.kind === 'web' && <>想先看看应用，可以<button type="button" className="lk go" onClick={() => openPanel({ side: 'now' })}>打开预览</button>；点“指给它看”能直接选中要改的地方。</>}</>}</p><NoAgent /></div>}
      </section>
      {s.panel && <>
        <div className="rz" role="separator" aria-orientation="vertical" aria-label="拖动调整宽度" aria-valuenow={Math.round(width)} tabIndex={0}
          onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); document.body.classList.add('drags'); }}
          onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.clientX); }}
          onLostPointerCapture={() => document.body.classList.remove('drags')}
          onKeyDown={(e) => { if (e.key === 'ArrowLeft') setWidth((w) => Math.min(72, w + 2)); if (e.key === 'ArrowRight') setWidth((w) => Math.max(30, w - 2)); }} />
        <Preview view={view} task={task} width={width} />
      </>}
    </div>
  );
}

function Side({ hide }: { hide: () => void }) {
  const s = useStore(), view = s.view, off = s.settings.off, ready = s.agents.filter((a) => a.status === 'ready' && !off.includes(a.name));
  return (
    <nav className="side" aria-label="项目和会话">
      <div className="top"><span className="brand"><Mark name="Waylo" />Waylo</span><span className="grow" /><button type="button" className="ib" aria-label="收起侧栏" title="收起侧栏" onClick={hide}><Icon name="panelL" /></button></div>
      <button type="button" className="row" title="不带项目。要在项目里开始，点项目旁边的按钮" disabled={!!s.opening} onClick={() => void goTo(FREE)}><Icon name="compose" />新会话</button>
      <button type="button" className="row" disabled={!!s.opening} onClick={() => { if (s.panel) closePanel(); set({ creating: true, carry: undefined }); }}><Icon name="spark" />新建项目</button>
      <button type="button" className="row" disabled={!!s.opening} title="电脑上已有的项目" onClick={() => void pickFolder()}><Icon name="folder" />打开文件夹</button>
      <FreeList />
      <h2>项目</h2>
      {s.projects.length ? <ul className="pjs">{s.projects.map((p) => <ProjectItem key={p.id} p={p} />)}</ul> : <p className="none">还没有项目</p>}
      {view && view.project.id !== FREE && <>
        <h2 className="cut">“{view.project.name}”以后再说</h2>
        {view.later.length ? <ul>{view.later.map((l) => (
          <li key={l.id} className="lat"><button type="button" className="row" title={l.text} onClick={() => { void openTask(); setTimeout(() => window.dispatchEvent(new CustomEvent('fill', { detail: l.text })), 50); }}><Icon name="clock" /><span className="cut">{l.text}</span></button>
            <button type="button" className="ib" aria-label={`删除：${l.text}`} title="删除" onClick={() => void attempt(() => call('removeLater', view.project.id, l.id))}><Icon name="x" /></button></li>))}</ul> : <p className="none">随口提到的想法会记在这里</p>}
      </>}
      <div className="foot"><button type="button" className="row" title={`${s.agents.map((a) => `${a.name}：${off.includes(a.name) ? '已经关掉' : STATUS[a.status]}`).join('\n')}\n点一下重新查看`} onClick={() => void attempt(() => call('refreshAgents'))}><span className="duo">{ready.map((a) => <Mark key={a.name} name={a.name} />)}</span><span className="cut">{ready.length ? `${ready.map((a) => a.name).join('、')} 可以用${s.agents.filter((a) => !off.includes(a.name) && a.status !== 'ready' && a.status !== 'checking').map((a) => `，${a.name} ${STATUS[a.status]}`).join('')}` : s.agents.some((a) => a.status === 'checking') ? '正在查看 AI' : '没有可以用的 AI'}</span></button>
        <div className="f2"><button type="button" className="row" onClick={() => set({ tab: 'way' })}><Icon name="tune" />设置</button><button type="button" className="ib" aria-label="快捷键" title="快捷键" onClick={() => set({ over: { kind: 'keys' } })}><Icon name="keyb" /></button></div></div>
    </nav>
  );
}

const MODES: [AgentName | undefined, string, string][] = [[undefined, '自动安排', '由 Waylo 选一个能用的'], ['Claude', '只用 Claude', '这次由 Claude 来改'], ['Codex', '只用 Codex', '这次由 Codex 来改']];

function Composer({ view, task }: { view: ProjectView; task?: Task }) {
  const s = useStore(), [text, setText] = useState(''), [menu, setMenu] = useState<'who' | 'room'>(), [steps, setSteps] = useState(false), [busy, setBusy] = useState(false), box = useRef<HTMLTextAreaElement>(null), pick = useRef<HTMLInputElement>(null);
  useEffect(() => { const f = (e: Event) => { setText((e as CustomEvent<string>).detail); box.current?.focus(); }; window.addEventListener('fill', f); return () => window.removeEventListener('fill', f); }, []);
  useEffect(() => { box.current?.focus(); }, [task?.id]);
  useEffect(() => { if (!menu) return; const f = (e: PointerEvent) => { if (!(e.target as Element).closest?.('.tools')) setMenu(undefined); }, k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setMenu(undefined); } }; window.addEventListener('pointerdown', f); window.addEventListener('keydown', k, true); return () => { window.removeEventListener('pointerdown', f); window.removeEventListener('keydown', k, true); }; }, [menu]);
  useEffect(() => { setMenu(undefined); }, [task?.id]);
  const flow = task?.flow, running = task?.status === 'running' && !flow, web = view.project.kind === 'web' || view.fresh, mode = MODES.find((m) => m[0] === s.agent)!;
  const can = usable(s), shown = s.agent ? [s.agent] : can, queued = task?.status === 'queued', empty = !text.trim() && !s.files.length;
  const go = async () => { if (empty || busy) return; setBusy(true); if (await send(text)) setText(''); setBusy(false); };
  return (
    <div className="col cw">
      {task?.flow && <Flow task={task} open={steps} toggle={() => setSteps(!steps)} />}
      <div className="comp">
        {s.picked && <div><button type="button" className="chip" aria-label="取消选中" onClick={() => set({ picked: undefined })}><Icon name="pick" />{s.picked.label}<Icon name="x" /></button></div>}
        {s.files.length > 0 && <div className="atts">{s.files.map((f, i) => <button type="button" className="chip" key={i} aria-label={`去掉：${f.name}`} onClick={() => set({ files: s.files.filter((x) => x !== f) })}><Icon name="clip" />{f.name}<Icon name="x" /></button>)}</div>}
        <textarea ref={box} value={text} aria-label="想做什么、改什么" placeholder={queued ? '还想加什么，先写在这里' : running ? '想补充或纠正，直接说，不用停下' : task?.status === 'stopped' ? '想接着做，说“继续”就行' : flow ? '有问题或想法随时说，不会打断进度' : view.project.id === FREE ? '想聊什么、想做什么，直接说' : task ? '还想怎么改，接着说' : '想做什么、改什么，直接说'}
          onPaste={(e) => { const list = [...e.clipboardData.files]; if (list.length) { e.preventDefault(); addFiles(list); } }} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void go(); } }} />
        <div className="tools">
          <button type="button" className="tb" aria-expanded={menu === 'who'} aria-label={mode[1]} title={mode[1]} onClick={() => setMenu(menu === 'who' ? undefined : 'who')}><span className="duo">{shown.map((a) => <Mark key={a} name={a} />)}</span><span className="tx">{mode[1]}</span><Icon name="down" /></button>
          {web && <button type="button" className="tb" aria-label="指给它看" title="指给它看" aria-pressed={s.picking} onClick={() => { if (!s.panel) openPanel(); set({ picking: !s.picking }); }}><Icon name="pick" /><span className="tx">指给它看</span></button>}
          <button type="button" className="tb" aria-label="加文件" title="加文件" onClick={() => pick.current?.click()}><Icon name="clip" /><span className="tx">加文件</span></button><input ref={pick} type="file" multiple hidden aria-label="选择要加的文件" onChange={(e) => { addFiles([...e.target.files ?? []]); e.target.value = ''; }} />
          {menu === 'who' && <div className="menu">{MODES.map(([id, name, sub]) => <button type="button" key={name} aria-pressed={id === s.agent} disabled={!!id && !can.includes(id)} onClick={() => { set({ agent: id }); setMenu(undefined); }}><span>{name}<small>{id && !can.includes(id) ? (s.settings.off.includes(id) ? '已经在设置里关掉' : '这台电脑上现在用不了') : sub}</small></span>{id === s.agent && <Icon name="check" />}</button>)}</div>}
          <span className="grow" />
          {task?.room !== undefined && <button type="button" className={`tb mtb${task.room >= 80 ? ' hot' : ''}`} aria-label={`会话容量：已用 ${task.room}%`} title={`会话容量：已用 ${task.room}%`} aria-expanded={menu === 'room'} onClick={() => setMenu(menu === 'room' ? undefined : 'room')}><span className="tx">容量</span><Gauge at={task.room} /></button>}
          {menu === 'room' && task?.room !== undefined && <div className="use uc" role="group" aria-label="会话容量"><div className="um"><p><strong>会话容量</strong><span className="grow" />已用 {task.room}%</p><Gauge at={task.room} /><small>快装满时，会自动整理前面的内容，不用另开会话。</small></div></div>}
          {task && empty && (running || queued || (flow?.state === 'active' && task.status === 'running')) ? <button type="button" className="send" aria-label={queued ? '不再排队' : flow ? '暂停' : '先停下'} title={`${queued ? '不再排队' : flow ? '暂停' : '先停下'}（Esc）`} onClick={stopNow}><Icon name="stop" /></button>
            : <button type="button" className={`send${empty ? ' idle' : ''}`} disabled={busy} aria-label="发送" onClick={() => void go()}><Icon name="send" /></button>}
        </div>
      </div>
      {view.project.id === FREE ? <div className="where" /> : <Where view={view} />}
    </div>
  );
}

const Gauge = ({ at }: { at: number }) => <span className={`gau${at >= 80 ? ' hot' : ''}`} aria-hidden="true"><i style={{ width: `${at}%` }} /></span>;

/** 输入框下面：现在的项目和代码分支。点项目名称看它的目录；分支只显示，不能在这里换 */
function Where({ view }: { view: ProjectView }) {
  const [at, setAt] = useState<Place>(), id = view.project.id;
  // 项目有变化时重新读；用户在别的工具里换了分支，回到 Waylo 时也重新读
  useEffect(() => {
    let last = 0, off = false;
    const read = () => { const n = ++last; void call('where', id).then((r) => { if (!off && n === last) setAt(r); }, () => {}); };
    read(); window.addEventListener('focus', read);
    return () => { off = true; window.removeEventListener('focus', read); };
  }, [id, view]);
  if (!at) return <div className="where" />;
  const branch = at.state === 'branch' ? at.branch : at.state === 'loose' ? '没有停在分支上' : '还没有代码分支';
  return (
    <div className="where">
      <button type="button" className="wf" title="看项目目录" aria-label={`项目：${view.project.name}，看项目目录`} aria-haspopup="menu" onClick={(e) => fileMenu(e, '', id)}><Icon name="folder" /><span className="cut">{view.project.name}</span></button>
      <span className="wb" title={at.state === 'branch' ? `代码分支：${branch}` : branch} aria-label={at.state === 'branch' ? `代码分支：${branch}` : branch} role="note"><Icon name="branch" /><span className="cut">{branch}</span></span>
    </div>
  );
}

/** 流程进度：平时一行，点开看全部步骤，也可以暂停或放弃。全部做完后消失 */
function Flow({ task, open, toggle }: { task: Task; open: boolean; toggle: () => void }) {
  const preparing = useStore().messages.some((m) => m.kind === 'act' && m.live && m.title === '正在准备'), f = task.flow!, now = task.stages[task.stage], who = now?.who ?? '', paused = f.state === 'paused';
  const state = task.status === 'waiting' ? 'ask' : task.status === 'running' ? 'live' : '';
  const text = task.status === 'queued' ? '排队中' : paused && task.status !== 'running' ? '已暂停' : task.status === 'waiting' ? (now?.id === 'try' ? '等你试用' : now?.id === 'proto' ? '等你看原型' : '等你决定') : preparing ? '正在准备' : now?.id === 'proto' ? `${who} 正在做原型` : now?.id === 'build' ? `${who} 正在开发` : now?.id === 'check' ? '正在检查' : now?.id === 'use' ? '正在用上' : now?.id === 'pr' ? '正在提交 PR' : '准备请你试用';
  const cls = (i: number) => (i < task.stage ? 'done' : i === task.stage ? 'now' : 'next');
  return (
    <div className={`flow ${state}`}>
      {open && <><ol>{task.stages.map((p, i) => <li key={p.id} className={cls(i)}><i>{i < task.stage && <Icon name="check" />}</i><strong>{p.name}</strong><span>{p.who}</span></li>)}</ol>
        <div className="fa">{paused ? <button type="button" className="lk go" onClick={() => void attempt(() => call('resume', task.id))}>接着走</button> : <button type="button" className="lk go" onClick={() => void attempt(() => call('stop', task.id))}>暂停</button>}<button type="button" className="lk" onClick={() => void attempt(() => call('drop', task.id))}>放弃</button></div></>}
      <div className="fr">{paused && !open && task.status === 'stopped' && <button type="button" className="lk go" onClick={() => void attempt(() => call('resume', task.id))}>接着走</button>}<button type="button" className="fh" aria-expanded={open} onClick={toggle}><i className="dot" /><strong className="cut">{text}{f.name && `：${f.name}`}</strong><span className="grow" /><span className="sg" aria-hidden="true">{task.stages.map((p, i) => <i key={p.id} className={cls(i)} />)}</span><small>第 {f.at + 1} 个任务，共 {f.count} 个</small><Icon name="up" /></button></div>
    </div>
  );
}
