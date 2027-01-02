import type { WebviewTag } from 'electron';
import { useEffect, useRef, useState } from 'react';
import type { DiffFile, PreviewState, ProjectView, Side, Task } from '../shared/types.ts';
import { Icon } from './Icon.tsx';
import { KINDS } from './Projects.tsx';
import { attempt, call, drawing, fileMenu, openPanel, seen, set, useStore } from './state.ts';

/** 应用预览能看哪个版本。等用户看原型时，新版本就是原型，在“原型”里看 */
export function useSides(view: ProjectView, task?: Task) {
  const s = useStore(), proto = s.tasks.some((t) => t.projectId === view.project.id && drawing(t));
  const both = view.fresh && !proto && (task?.status === 'running' || task?.status === 'waiting' || !!task?.flow), side: Side = both ? s.side : 'now';
  return { both, side, web: view.ways[side] === 'page', own: view.ways[side] === 'window' };
}

export function App({ view, task, phone, on }: { view: ProjectView; task?: Task; phone: boolean; on: boolean }) {
  const s = useStore(), [again, setAgain] = useState(0), { both, side, web, own } = useSides(view, task), now = view.previews.find((p) => p.side === side)!;
  // 打开以后才启动应用，平时不占内存
  useEffect(() => { if (web && now.status === 'off') void attempt(() => call('openPreview', view.project.id, side)); }, [web, side, now.status, view.project.id]);
  useEffect(() => { if (!own) void attempt(() => call('openPreview', view.project.id, side)); }, []);
  return <>
    {(web || own || both) && <div className="addr">{!own && <button type="button" className="ib" aria-label="刷新" title="刷新" disabled={now.status !== 'up'} onClick={() => setAgain(again + 1)}><Icon name="reload" /></button>}{both ? <div className="seg"><button type="button" aria-pressed={side === 'now'} onClick={() => set({ side: 'now' })}>现在的版本</button><button type="button" aria-pressed={side === 'new'} onClick={() => set({ side: 'new' })}>改之后</button></div> : <span className="wh cut">{view.project.name}</span>}<span className={`pv0${side === 'new' ? ' draft' : now.status === 'up' ? '' : ' past'}`}>{side === 'new' ? '新版本，还没用上' : now.status === 'up' ? '正在使用' : '没有启动'}</span></div>}
    <div className={`stage${phone ? ' ph' : ''}`}>
      {view.previews.map((p) => p.status === 'up' && !p.own && (p.side === 'now' || both) && <Site key={p.url} view={view} preview={p} on={on && p.side === side} reload={s.reload[p.side] + again} />)}
      {own ? <Own view={view} preview={now} /> : now.status !== 'up' && <Empty view={view} preview={now} web={web} />}
    </div>
    {on && s.panel?.pane === 'tech' && <Tech task={task} close={() => openPanel({ tab: 'app' })} />}
  </>;
}

/** 桌面应用在自己的窗口里用，这里只显示它的情况 */
function Own({ view, preview: p }: { view: ProjectView; preview: PreviewState }) {
  const open = (again: boolean) => () => void attempt(() => call('openApp', view.project.id, p.side, again)), trial = p.side === 'new' && <p>新版本用的是单独的一份数据，不会动到你平时存的内容。</p>;
  const stop = <button type="button" className="btn" onClick={() => void attempt(() => call('closeApp', view.project.id, p.side))}>关闭应用</button>;
  return <div className="empty">{p.status === 'starting' ? <><span className="spin" /><p>正在启动应用，第一次可能要几分钟</p>{stop}</>
    : p.status === 'up' ? <><h2>应用已经在它自己的窗口里打开</h2>{p.stale ? <p>打开的还是改动之前的样子，重新启动才能看到新的。</p> : trial}
      <div className="acts">{p.stale ? <button type="button" className="btn go" onClick={open(true)}>重新启动</button> : <><button type="button" className="btn go" onClick={open(false)}>切到应用窗口</button><button type="button" className="btn" onClick={open(true)}>重新启动</button></>}{stop}</div></>
    : p.status === 'failed' ? <><h2>应用没有启动起来，或者中途出错停下了</h2><p>可以把下面的内容复制给 AI，请它帮忙看看。</p>{p.detail && <pre>{p.detail}</pre>}<button type="button" className="btn" onClick={open(true)}>再试一次</button></>
    : <><h2>应用会在它自己的窗口里打开</h2>{trial}<button type="button" className="btn go" onClick={open(false)}>{p.side === 'new' ? '打开新版本' : '打开应用'}</button></>}</div>;
}

function Empty({ view, preview, web }: { view: ProjectView; preview: PreviewState; web: boolean }) {
  const go = <button type="button" className="btn" onClick={() => void attempt(() => call('openPreview', view.project.id, preview.side, true))}>再试一次</button>;
  return <div className="empty">{!web ? view.blank ? <><h2>项目还是空的</h2><p>第一个任务用上以后，这里就能看到了。</p></>
    : <><h2>这个{KINDS[view.project.kind]}还不能在这里启动</h2><p>可以照常提出修改，改好后请用你平时的方式启动来看。</p></>
    : preview.status === 'starting' ? <><span className="spin" /><p>正在启动应用，第一次可能要几分钟</p></>
    : preview.status === 'failed' ? <><h2>应用没有启动起来</h2><p>可以把下面的内容复制给 AI，请它帮忙看看。</p>{preview.detail && <pre>{preview.detail}</pre>}{go}</>
    : <><p>应用还没有启动</p>{go}</>}</div>;
}

function Site({ view, preview, on, reload }: { view: ProjectView; preview: PreviewState; on: boolean; reload: number }) {
  const ref = useRef<WebviewTag>(null), [src] = useState(() => new URL(seen.page, preview.url).href), first = useRef(reload), live = useRef(on);
  live.current = on;
  useEffect(() => {
    const el = ref.current!, note = (e: { url: string }) => { if (live.current) try { const u = new URL(e.url); seen.page = u.pathname + u.search + u.hash; } catch { /* 不是网页地址 */ } };
    el.addEventListener('did-navigate', note); el.addEventListener('did-navigate-in-page', note);
    return () => { el.removeEventListener('did-navigate', note); el.removeEventListener('did-navigate-in-page', note); };
  }, []);
  useEffect(() => { if (reload !== first.current) { first.current = reload; try { ref.current?.reload(); } catch { /* 还没有加载好 */ } } }, [reload]);
  return <webview ref={ref} src={src} partition={`persist:app-${view.project.id}`} allowpopups={'true' as unknown as boolean} className={`site${on ? '' : ' off'}`} />;
}

function Tech({ task, close }: { task?: Task; close: () => void }) {
  const [files, setFiles] = useState<DiffFile[]>();
  useEffect(() => { let on = true; setFiles(undefined); if (task) void attempt(() => call('diff', task.id)).then((f) => { if (on) setFiles(f ?? []); }); else setFiles([]); return () => { on = false; }; }, [task?.id, task?.stage, task?.status]);
  return (
    <aside className="pane low" aria-label="技术详情"><div className="bar"><h1>改动的代码</h1><span className="grow" /><button type="button" className="ib" aria-label="关闭" onClick={close}><Icon name="x" /></button></div>
      <div className="in">{files?.length === 0 && <p className="mu">这里还没有代码改动。</p>}{files?.map((f) => <div className="diff" key={f.file}><h3><button type="button" className="lk" title="打开、显示位置或复制路径" onClick={(e) => fileMenu(e, f.file)}>{f.file}</button></h3>{f.lines.map((l, i) => <p key={i} className={l[0] === '+' ? 'a' : l[0] === '-' ? 'd' : l.startsWith('@@') ? 'at' : ''}>{l || ' '}</p>)}</div>)}</div></aside>
  );
}
