import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AgentName, FlowInfo, Message, ProjectView, Task } from '../shared/types.ts';
import { Icon } from './Icon.tsx';
import type { MarkName } from './Icon.tsx';
import { AgentSetup } from './Projects.tsx';
import { FileLink, Rich } from './Rich.tsx';
import { attempt, call, drawing, openPanel, openSide, pickFolder, placeTask, set, useStore } from './state.ts';

export function Messages({ task, view }: { task: Task; view: ProjectView }) {
  const s = useStore(), log = useRef<HTMLDivElement>(null), stick = useRef(true), top = useRef(0);
  useLayoutEffect(() => { stick.current = true; }, [task.id]);
  useLayoutEffect(() => { if (stick.current && log.current) log.current.scrollTop = log.current.scrollHeight; }, [s.messages, task.status, task.talking]);
  // 下面的进度展开、收起时，也保持在最后一条
  useLayoutEffect(() => { const el = log.current!, o = new ResizeObserver(() => { if (stick.current) el.scrollTop = el.scrollHeight; }); o.observe(el); o.observe(el.firstElementChild!); return () => o.disconnect(); }, []);
  const [steps, setSteps] = useState(true), asked = s.messages.findLast((m) => m.kind === 'me')?.at;
  const list = s.messages.filter((m) => (m.kind === 'queue' ? !m.over : s.settings.detail !== 'less' || m.kind !== 'act' || m.live || m.bad));
  // 进度卡片放在正在做的那一步，或者等用户回答的那张卡片前面；都没有时放在最后
  const now = list.findLastIndex((m) => (m.kind === 'act' && m.live) || (m.kind === 'ask' && !m.picked)), cut = now < 0 ? list.length : now;
  const item = (m: Message) => <div className={`item ${m.kind}-i`} key={m.id}><One m={m} live={view.live} task={task} ways={view.ways} fresh={view.fresh} /></div>;
  return (
    <div className="log" ref={log} onScroll={(e) => { const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight < 60) stick.current = true; else if (el.scrollTop < top.current) stick.current = false; top.current = el.scrollTop; }}>
      <div className="col">{list.slice(0, cut).map(item)}
        {task.flow && <Flow key="flow" task={task} open={steps} toggle={() => setSteps(!steps)} />}
        {list.slice(cut).map(item)}
        {task.talking ? <div className="item"><p className="acth"><Dots who="Waylo" /><span className="tt">正在看你说的话</span><Since at={asked} /></p></div> : task.status === 'running' && !s.messages.some((m) => m.kind === 'act' && m.live) && <div className="item"><p className="acth"><Dots who={task.agent} /><span className="tt">{task.agent} 正在看</span><Since at={asked} /></p></div>}</div>
    </div>
  );
}

function One({ m, live, task, ways, fresh }: { m: Message; live: string[]; task: Task; ways: ProjectView['ways']; fresh: boolean }) {
  const [busy, setBusy] = useState(false);
  const act = (fn: () => Promise<unknown>) => { setBusy(true); void attempt(fn).finally(() => setBusy(false)); };
  if (m.kind === 'me') return <><div className="me">{m.files && <><span className="atts">{m.files.map((f) => <span className="chip" key={f.path}><Icon name="clip" />{f.name}</span>)}</span><br /></>}{m.text}</div>{m.seen === 'seen' ? <p className="seen"><Icon name="check" />已经看到</p> : m.seen && ['running', 'queued', 'waiting'].includes(task.status) ? <p className="seen">{m.seen === 'queue' ? '开始后一起做' : '做完手上这一步就看'}</p> : null}</>;
  if (m.kind === 'say') return <Rich text={m.text} />;
  if (m.kind === 'queue') return <div className="note que"><Icon name="clock" /><p><strong>排队中。</strong>“{m.name}”还在改同一个项目。它做完或暂停后，这里就自动开始，不用守着。</p><button type="button" className="lk" disabled={busy} onClick={() => act(() => call('stop', m.taskId))}>不做了</button></div>;
  if (m.kind === 'note') return <div className="note"><Icon name="shield" /><p>{m.text}</p></div>;
  if (m.kind === 'act') return <Act m={m} />;
  if (m.kind === 'ask') return (
    <div className={`card${m.picked ? ' used' : ''}`}><h2>{m.title}</h2><Rich text={m.text} />
      {m.steps && <ol className="steps">{m.steps.map((x, i) => <li key={i}><i>{i + 1}</i><span className="grow">{x.text}{x.self && <small>会真的付款或发消息，不操作，留给你自己试</small>}</span></li>)}</ol>}
      {m.side && (m.side === 'new' ? fresh : ways.now) && !m.picked && <p className="links"><button type="button" className="lk go" onClick={() => (drawing(task) ? openPanel({ tab: 'look', look: `task:${task.id}` }) : openSide(m.side!))}>{drawing(task) ? '打开原型' : ways[m.side] === 'window' ? '打开应用，试新的版本' : '打开预览，看新的样子'}</button></p>}
      {m.login && !m.picked && <Login name={m.login} />}
      <div className="opts last">{m.choices.map((c) => <button type="button" className="opt" key={c.id} aria-pressed={m.picked === c.id} disabled={!!m.picked || busy} onClick={() => act(() => call('answer', m.taskId, m.id, c.id))}><i /><span>{c.name}<small>{c.sub}</small></span></button>)}</div></div>
  );
  if (m.kind === 'plan') return <PlanCard m={m} task={task} />;
  if (m.kind === 'place') return <Place m={m} />;
  const on = live.includes(m.commit);
  return (
    <div className="card"><div className={`dh${on ? '' : ' off'}`}><Icon name="okc" /><h2>{on ? m.title : '这次改动已经回退'}</h2></div>
      {m.before && m.after && <div className="ba"><figure><img src={m.before} alt="改之前的页面" /><figcaption>改之前</figcaption></figure><figure><img src={m.after} alt="改之后的页面" /><figcaption>改之后</figcaption></figure></div>}
      <ul className="facts">{m.rows.map((r) => <li key={r}>{r}</li>)}</ul>
      <div className="acts">{on && <button type="button" className="btn" disabled={busy} onClick={() => act(() => call('goBack', m.taskId, m.id))}><Icon name="undo" />回退到这次改动之前</button>}<span className="grow" />{ways.now && <button type="button" className="lk go" onClick={() => openSide('now')}>{ways.now === 'window' ? '打开应用' : '打开预览'}</button>}<button type="button" className="lk" onClick={() => openPanel({ pane: 'tech' })}>技术详情</button></div></div>
  );
}

/** 做到一半发现没有登录时，直接在对话里登录 */
function Login({ name }: { name: AgentName }) {
  const a = useStore().agents.find((x) => x.name === name); if (!a) return null;
  return <p className="links login">{a.status === 'ready' && !a.doing ? <><Icon name="check" />{name} 已经登录，可以再试一次了</> : <>{a.said && <span>{a.said}</span>}<AgentSetup a={a} /></>}</p>;
}

/** 不带项目的会话要动手时，选放在哪个项目里做 */
function Place({ m }: { m: Extract<Message, { kind: 'place' }> }) {
  const s = useStore(), [busy, setBusy] = useState(false), at = { taskId: m.taskId, messageId: m.id };
  if (m.picked) return m.picked === '-' ? null : <div className="note"><Icon name="folder" /><p>已经放进“{m.picked}”，接着在这里做。</p></div>;
  const act = (fn: () => Promise<unknown>) => { setBusy(true); void fn().finally(() => setBusy(false)); }, off = busy || !!s.opening;
  return (
    <div className="card"><h2>要放在哪个项目里做？</h2><p>选好以后，这个会话会移到那个项目里，马上接着做。</p>
      <div className="opts last">{s.projects.map((p) => <button type="button" className="opt" key={p.id} disabled={off} onClick={() => act(() => placeTask(at, p.id))}><i /><span>{p.name}<small>{p.path}</small></span></button>)}
        <button type="button" className="opt" disabled={off} onClick={() => set({ creating: true, carry: at })}><i /><span>新建项目<small>从头做一个新的</small></span></button>
        <button type="button" className="opt" disabled={off} onClick={() => act(() => pickFolder(at))}><i /><span>打开文件夹<small>项目在电脑上，还没有加到 Waylo</small></span></button></div></div>
  );
}

/** 方案：确认前可以去掉任务、调整先后 */
function PlanCard({ m, task }: { m: Extract<Message, { kind: 'plan' }>; task: Task }) {
  const [order, setOrder] = useState(() => m.plan.items.map((_, i) => i)), [busy, setBusy] = useState(false), open = !m.picked, queued = open && task.status === 'queued';
  const [flows, setFlows] = useState<FlowInfo[]>([]), [flow, setFlow] = useState('');
  // 有自己的流程时，可以选这次用哪一套
  useEffect(() => { if (open) void call('flowDefs', task.projectId).then((l) => setFlows(l.filter((f) => f.own)), () => {}); }, [open]);
  const list = open ? order : m.plan.items.map((_, i) => i), move = (at: number, by: number) => { const next = [...order]; [next[at], next[at + by]] = [next[at + by]!, next[at]!]; setOrder(next); };
  const start = () => { setBusy(true); void attempt(() => call('answer', m.taskId, m.id, `start:${order.join(',')}${flow && `@${flow}`}`)).finally(() => setBusy(false)); };
  return (
    <div className={`card plan${open ? '' : ' used'}`}><h2>方案：{m.plan.title}</h2>
      {m.plan.do.length > 0 && <><h3>做什么</h3><ul className="facts">{m.plan.do.map((x) => <li key={x}>{x}</li>)}</ul></>}
      {m.plan.not.length > 0 && <><h3>这次不做</h3><ul className="facts">{m.plan.not.map((x) => <li key={x}>{x}</li>)}</ul></>}
      {!!m.plan.rules?.length && <><h3>数据规则</h3><ul className="facts">{m.plan.rules.map((x) => <li key={x}>{x}</li>)}</ul></>}
      {m.plan.look && <><h3>先看样子</h3><ul className="facts"><li>开始后先做一个能点开看的原型，你确认了再写真实的功能</li></ul></>}
      <h3>{list.length > 1 ? `分 ${list.length} 个任务，做完一个试一个` : '一次做完'}</h3>
      <ol>{list.map((i, at) => { const item = m.plan.items[i]!; return (
        <li key={i}><i>{at + 1}</i><span className="grow"><strong>{item.title}</strong><small>{item.do.join('；')}</small></span>
          {open && list.length > 1 && <span className="mv"><button type="button" className="ib" disabled={at === 0} aria-label={`把“${item.title}”提前`} title="提前" onClick={() => move(at, -1)}><Icon name="up" /></button><button type="button" className="ib" disabled={at === list.length - 1} aria-label={`把“${item.title}”推后`} title="推后" onClick={() => move(at, 1)}><Icon name="down" /></button><button type="button" className="ib" aria-label={`这次不做“${item.title}”`} title="这次不做" onClick={() => setOrder(order.filter((x) => x !== i))}><Icon name="x" /></button></span>}</li>); })}</ol>
      <div className="acts">{queued ? <span className="mu">轮到后自动开始</span> : open ? <><span className="mu">想改哪里，直接在下面说</span><span className="grow" />{flows.length > 0 && <select className="pick" aria-label="用哪套流程" value={flow} onChange={(e) => setFlow(e.target.value)}><option value="">默认流程</option>{flows.map((f) => <option key={f.id} value={f.id}>{f.def.name}</option>)}</select>}<button type="button" className="btn go" disabled={busy || !order.length} onClick={start}>按这个开始</button></> : <span className="mu">{m.picked === 'start' ? '已经按这个方案开始' : '已经换成新的方案'}</span>}</div></div>
  );
}

function Act({ m }: { m: Extract<Message, { kind: 'act' }> }) {
  const { detail } = useStore().settings, [pick, setPick] = useState<boolean>(), open = pick ?? (m.live || detail === 'more');
  return <>
    <button type="button" className="acth" aria-expanded={open} onClick={() => setPick(!open)}>{m.live && <Dots who={m.who} />}<span className="tt">{m.who} {m.title}</span>{m.live && <Since at={m.at} />}{m.rows.length > 0 && <Icon name="right" />}</button>
    {open && m.rows.length > 0 && <ul className="lines">{(m.live ? m.rows.slice(detail === 'less' ? -1 : detail === 'mid' ? -6 : 0) : m.rows).map((r) => <li key={r.text} className={r.state === 'run' ? 'on' : r.state === 'bad' ? 'bad' : ''}>{r.state === 'run' ? <span className="spin" /> : <Icon name={r.state === 'ok' ? 'check' : 'x'} />}<span>{r.text}</span></li>)}</ul>}
    {detail === 'more' && open && m.files.length > 0 && <p className="rich moved">动了这些文件：{m.files.map((f) => <FileLink key={f} file={f} />)}</p>}
    {m.bad && <p className="res bad"><Icon name="warn" /><span>{m.bad}</span></p>}
  </>;
}

/** 正在做事：四个轮流变淡的点，颜色跟着是谁在做 */
const Dots = ({ who }: { who: MarkName }) => <span className={`dots ${who}`} aria-hidden="true"><i /><i /><i /><i /></span>;
/** 已经用了多久，每秒更新 */
function Since({ at }: { at?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  if (!at) return null;
  const n = Math.max(0, Math.floor((now - at) / 1000));
  return <span className="since">{n < 60 ? `${n} 秒` : `${Math.floor(n / 60)} 分 ${n % 60} 秒`}</span>;
}

/** 流程进度：对话里的一张卡片，列出全部步骤，可以收起，也可以暂停或放弃。全部做完后消失 */
function Flow({ task, open, toggle }: { task: Task; open: boolean; toggle: () => void }) {
  const preparing = useStore().messages.some((m) => m.kind === 'act' && m.live && m.title === '正在准备'), f = task.flow!, now = task.stages[task.stage], who = now?.who ?? '', paused = f.state === 'paused';
  const state = task.status === 'waiting' ? 'ask' : task.status === 'running' ? 'live' : '';
  const text = task.status === 'queued' ? '排队中' : paused && task.status !== 'running' ? '已暂停' : task.status === 'waiting' ? (now?.id === 'try' ? '等你试用' : now?.id === 'proto' ? '等你看原型' : '等你决定') : preparing ? '正在准备' : now?.id === 'proto' ? `${who} 正在做原型` : now?.id === 'build' ? `${who} 正在开发` : now?.id === 'check' ? '正在检查' : now?.id === 'use' ? '正在用上' : now?.id === 'pr' ? '正在提交 PR' : '准备请你试用';
  const cls = (i: number) => (i < task.stage ? 'done' : i === task.stage ? 'now' : 'next');
  return (
    <section className={`flow ${state}`} aria-label="进度">
      <button type="button" className="fh" aria-expanded={open} onClick={toggle}><strong className="cut">{text}{f.name && `：${f.name}`}</strong><span className="grow" /><small>第 {f.at + 1} 个任务，共 {f.count} 个</small><Icon name="down" /></button>
      {open && <ol>{task.stages.map((p, i) => <li key={p.id} className={cls(i)} aria-current={i === task.stage ? 'step' : undefined}>{i === task.stage && state === 'live' ? <span className="spin" /> : <i>{i < task.stage && <Icon name="check" />}</i>}<strong>{p.name}</strong><span>{p.who}</span></li>)}</ol>}
      {(open || (paused && task.status === 'stopped')) && <div className="fa">{paused ? <button type="button" className="lk go" onClick={() => void attempt(() => call('resume', task.id))}>接着走</button> : <button type="button" className="lk" onClick={() => void attempt(() => call('stop', task.id))}>暂停</button>}<button type="button" className="lk" onClick={() => void attempt(() => call('drop', task.id))}>放弃</button></div>}
    </section>
  );
}
