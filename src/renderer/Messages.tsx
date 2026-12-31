import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Message, ProjectView, Task } from '../shared/types.ts';
import { Icon, Mark } from './Icon.tsx';
import { attempt, call, openPanel, useStore } from './state.ts';

/** 只处理回复里常见的加粗和代码标记，其余按原文显示 */
const rich = (text: string): ReactNode => text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map((p, i) => (p.startsWith('**') && p.length > 4 ? <strong key={i}>{p.slice(2, -2)}</strong> : p.startsWith('`') && p.length > 2 ? <code key={i}>{p.slice(1, -1)}</code> : <Fragment key={i}>{p}</Fragment>));

export function Messages({ task, view }: { task: Task; view: ProjectView }) {
  const s = useStore(), log = useRef<HTMLDivElement>(null), stick = useRef(true);
  useLayoutEffect(() => { stick.current = true; }, [task.id]);
  useLayoutEffect(() => { if (stick.current && log.current) log.current.scrollTop = log.current.scrollHeight; }, [s.messages, task.status]);
  return (
    <div className="log" ref={log} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
      <div className="col">{s.messages.map((m) => <div className="item" key={m.id}><One m={m} live={view.live} web={view.project.kind === 'web'} /></div>)}
        {task.status === 'running' && !s.messages.some((m) => m.kind === 'act' && m.live) && <div className="item"><div className="acth"><Mark name={task.agent} /><strong>{task.agent}</strong><span className="mu">正在看</span><span className="spin" /></div></div>}</div>
    </div>
  );
}

function One({ m, live, web }: { m: Message; live: string[]; web: boolean }) {
  const [busy, setBusy] = useState(false);
  const act = (fn: () => Promise<unknown>) => { setBusy(true); void attempt(fn).finally(() => setBusy(false)); };
  if (m.kind === 'me') return <div className="me">{m.picked && <><span className="chip"><Icon name="pick" />{m.picked}</span><br /></>}{m.text}</div>;
  if (m.kind === 'say') return <p className="say">{rich(m.text)}</p>;
  if (m.kind === 'note') return <div className="note"><Icon name="shield" /><p>{m.text}</p></div>;
  if (m.kind === 'act') return <Act m={m} />;
  if (m.kind === 'ask') return (
    <div className={`card${m.picked ? ' used' : ''}`}><h2>{m.title}</h2><p className="pre">{m.text}</p>
      {m.side && web && !m.picked && <p className="links"><button type="button" className="lk go" onClick={() => openPanel({ side: m.side })}>打开预览，看改之后的样子</button></p>}
      <div className="opts last">{m.choices.map((c) => <button type="button" className="opt" key={c.id} aria-pressed={m.picked === c.id} disabled={!!m.picked || busy} onClick={() => act(() => call('answer', m.taskId, m.id, c.id))}><i /><span>{c.name}<small>{c.sub}</small></span></button>)}</div></div>
  );
  const on = live.includes(m.commit);
  return (
    <div className="card"><div className={`dh${on ? '' : ' off'}`}><Icon name="okc" /><h2>{on ? m.title : '这次改动现在没有在用'}</h2></div>
      {m.before && m.after && <div className="ba"><figure><img src={m.before} alt="改之前的页面" /><figcaption>改之前</figcaption></figure><figure><img src={m.after} alt="改之后的页面" /><figcaption>改之后</figcaption></figure></div>}
      <ul className="facts">{m.rows.map((r) => <li key={r}>{r}</li>)}</ul>
      <div className="acts"><button type="button" className="btn" disabled={busy} onClick={() => act(async () => { await call('toggle', m.taskId, m.id); })}><Icon name="undo" />{on ? '撤销这次改动' : '恢复这次改动'}</button><span className="grow" />{web && <button type="button" className="lk go" onClick={() => openPanel({ side: 'now' })}>打开预览</button>}<button type="button" className="lk" onClick={() => openPanel({ pane: 'hist' })}>历史版本</button><button type="button" className="lk" onClick={() => openPanel({ pane: 'tech' })}>技术详情</button></div></div>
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
