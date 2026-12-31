import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Message, ProjectView, Task } from '../shared/types.ts';
import { Icon, Mark } from './Icon.tsx';
import { attempt, call, openPanel, useStore } from './state.ts';

/** 只处理回复里常见的加粗和代码标记，其余按原文显示 */
const rich = (text: string): ReactNode => text.replace(/^(\s*)[-*] /gm, '$1· ').split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map((p, i) => (p.startsWith('**') && p.length > 4 ? <strong key={i}>{p.slice(2, -2)}</strong> : p.startsWith('`') && p.length > 2 ? <code key={i}>{p.slice(1, -1)}</code> : <Fragment key={i}>{p}</Fragment>));

export function Messages({ task, view }: { task: Task; view: ProjectView }) {
  const s = useStore(), log = useRef<HTMLDivElement>(null), stick = useRef(true), top = useRef(0);
  useLayoutEffect(() => { stick.current = true; }, [task.id]);
  useLayoutEffect(() => { if (stick.current && log.current) log.current.scrollTop = log.current.scrollHeight; }, [s.messages, task.status, task.talking]);
  // 下面的进度展开、收起时，也保持在最后一条
  useLayoutEffect(() => { const el = log.current!, o = new ResizeObserver(() => { if (stick.current) el.scrollTop = el.scrollHeight; }); o.observe(el); o.observe(el.firstElementChild!); return () => o.disconnect(); }, []);
  return (
    <div className="log" ref={log} onScroll={(e) => { const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight < 60) stick.current = true; else if (el.scrollTop < top.current) stick.current = false; top.current = el.scrollTop; }}>
      <div className="col">{s.messages.map((m) => <div className="item" key={m.id}><One m={m} live={view.live} web={view.project.kind === 'web'} fresh={view.fresh} /></div>)}
        {task.talking ? <div className="item"><div className="acth"><Mark name="Waylo" /><strong>Waylo</strong><span className="mu">正在看你说的话</span><span className="spin" /></div></div> : task.status === 'running' && !s.messages.some((m) => m.kind === 'act' && m.live) && <div className="item"><div className="acth"><Mark name={task.agent} /><strong>{task.agent}</strong><span className="mu">正在看</span><span className="spin" /></div></div>}</div>
    </div>
  );
}

function One({ m, live, web, fresh }: { m: Message; live: string[]; web: boolean; fresh: boolean }) {
  const [busy, setBusy] = useState(false);
  const act = (fn: () => Promise<unknown>) => { setBusy(true); void attempt(fn).finally(() => setBusy(false)); };
  if (m.kind === 'me') return <div className="me">{m.picked && <><span className="chip"><Icon name="pick" />{m.picked}</span><br /></>}{m.files && <><span className="atts">{m.files.map((f) => <span className="chip" key={f.path}><Icon name="clip" />{f.name}</span>)}</span><br /></>}{m.text}</div>;
  if (m.kind === 'say') return <p className="say">{rich(m.text)}</p>;
  if (m.kind === 'note') return <div className="note"><Icon name="shield" /><p>{m.text}</p></div>;
  if (m.kind === 'act') return <Act m={m} />;
  if (m.kind === 'ask') return (
    <div className={`card${m.picked ? ' used' : ''}`}><h2>{m.title}</h2><p className="pre">{m.text}</p>
      {m.steps && <ol className="steps">{m.steps.map((x, i) => <li key={i}><i>{i + 1}</i><span className="grow">{x.text}{x.self && <small>会真的付款或发消息，不操作，留给你自己试</small>}</span></li>)}</ol>}
      {m.side && (m.side === 'new' ? fresh : web) && !m.picked && <p className="links"><button type="button" className="lk go" onClick={() => openPanel({ side: m.side })}>打开预览，看新的样子</button></p>}
      <div className="opts last">{m.choices.map((c) => <button type="button" className="opt" key={c.id} aria-pressed={m.picked === c.id} disabled={!!m.picked || busy} onClick={() => act(() => call('answer', m.taskId, m.id, c.id))}><i /><span>{c.name}<small>{c.sub}</small></span></button>)}</div></div>
  );
  if (m.kind === 'plan') return <PlanCard m={m} />;
  const on = live.includes(m.commit);
  return (
    <div className="card"><div className={`dh${on ? '' : ' off'}`}><Icon name="okc" /><h2>{on ? m.title : '这次改动现在没有在用'}</h2></div>
      {m.before && m.after && <div className="ba"><figure><img src={m.before} alt="改之前的页面" /><figcaption>改之前</figcaption></figure><figure><img src={m.after} alt="改之后的页面" /><figcaption>改之后</figcaption></figure></div>}
      <ul className="facts">{m.rows.map((r) => <li key={r}>{r}</li>)}</ul>
      <div className="acts"><button type="button" className="btn" disabled={busy} onClick={() => act(async () => { await call('toggle', m.taskId, m.id); })}><Icon name="undo" />{on ? '撤销这次改动' : '恢复这次改动'}</button><span className="grow" />{web && <button type="button" className="lk go" onClick={() => openPanel({ side: 'now' })}>打开预览</button>}<button type="button" className="lk" onClick={() => openPanel({ pane: 'hist' })}>历史版本</button><button type="button" className="lk" onClick={() => openPanel({ pane: 'tech' })}>技术详情</button></div></div>
  );
}

/** 方案：确认前可以去掉任务、调整先后 */
function PlanCard({ m }: { m: Extract<Message, { kind: 'plan' }> }) {
  const [order, setOrder] = useState(() => m.plan.items.map((_, i) => i)), [busy, setBusy] = useState(false), open = !m.picked;
  const list = open ? order : m.plan.items.map((_, i) => i), move = (at: number, by: number) => { const next = [...order]; [next[at], next[at + by]] = [next[at + by]!, next[at]!]; setOrder(next); };
  const start = () => { setBusy(true); void attempt(() => call('answer', m.taskId, m.id, `start:${order.join(',')}`)).finally(() => setBusy(false)); };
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
      <div className="acts">{open ? <><span className="mu">想改哪里，直接在下面说</span><span className="grow" /><button type="button" className="btn go" disabled={busy} onClick={start}>按这个开始</button></> : <span className="mu">{m.picked === 'start' ? '已经按这个方案开始' : '已经换成新的方案'}</span>}</div></div>
  );
}

function Act({ m }: { m: Extract<Message, { kind: 'act' }> }) {
  const [pick, setPick] = useState<boolean>(), open = pick ?? m.live;
  return <>
    <button type="button" className="acth" aria-expanded={open} onClick={() => setPick(!open)}><Mark name={m.who} /><strong>{m.who}</strong><span className="mu">{m.title}</span>{m.live ? <span className="spin" /> : m.rows.length > 0 && <Icon name="right" />}</button>
    {open && m.rows.length > 0 && <ul className="lines">{(m.live ? m.rows.slice(-6) : m.rows).map((r) => <li key={r.text} className={r.state === 'run' ? 'on' : r.state === 'bad' ? 'bad' : ''}>{r.state === 'run' ? <span className="spin" /> : <Icon name={r.state === 'ok' ? 'check' : 'x'} />}<span>{r.text}</span></li>)}</ul>}
    {m.bad && <p className="res bad"><Icon name="warn" /><span>{m.bad}</span></p>}
  </>;
}
