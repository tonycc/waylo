import type { WebviewTag } from 'electron';
import { useEffect, useRef, useState } from 'react';
import type { DiffFile, Picked, PreviewState, ProjectView, Side, Task } from '../shared/types.ts';
import { Icon } from './Icon.tsx';
import { KINDS, when } from './Projects.tsx';
import { attempt, call, closePanel, openPanel, seen, set, useStore } from './state.ts';

export function Preview({ view, task, width }: { view: ProjectView; task?: Task; width: number }) {
  const s = useStore(), [phone, setPhone] = useState(false), [again, setAgain] = useState(0);
  const pane = s.panel?.pane, close = () => openPanel();
  const both = view.fresh && (task?.status === 'running' || task?.status === 'waiting' || !!task?.flow), side: Side = both ? s.side : 'now', now = view.previews.find((p) => p.side === side)!;
  const web = side === 'new' || view.project.kind === 'web', tab = (x: 'hist' | 'tech') => openPanel({ pane: pane === x ? undefined : x });
  // 打开窗口后才启动应用，平时不占内存
  useEffect(() => { if (web && now.status === 'off') void attempt(() => call('openPreview', view.project.id, side)); }, [web, side, now.status, view.project.id]);
  useEffect(() => { void attempt(() => call('openPreview', view.project.id, side)); }, []);
  return (
    <section className="view" aria-label="应用预览" style={{ flexBasis: `${width}%` }}>
      <div className="bar">
        {both ? <div className="seg"><button type="button" aria-pressed={side === 'now'} onClick={() => set({ side: 'now' })}>现在的版本</button><button type="button" aria-pressed={side === 'new'} onClick={() => set({ side: 'new' })}>改之后</button></div> : <h1 className="cut">应用预览</h1>}
        <span className="grow" />
        {web && <><button type="button" className="ib opt1" aria-label="电脑宽度" title="电脑宽度" aria-pressed={!phone} onClick={() => setPhone(false)}><Icon name="desk" /></button><button type="button" className="ib opt1" aria-label="手机宽度" title="手机宽度" aria-pressed={phone} onClick={() => setPhone(true)}><Icon name="phone" /></button><span className="sep opt1" /></>}
        <button type="button" className="tb" aria-label="历史版本" title="历史版本" aria-pressed={pane === 'hist'} onClick={() => tab('hist')}><Icon name="hist" /><span>历史版本</span></button>
        <button type="button" className="tb" aria-label="技术详情" title="技术详情" aria-pressed={pane === 'tech'} onClick={() => tab('tech')}><Icon name="code" /><span>技术详情</span></button>
        <span className="sep" /><button type="button" className="ib" aria-label="关闭预览" title="关闭预览" onClick={closePanel}><Icon name="x" /></button>
      </div>
      {web && <div className="addr"><button type="button" className="ib" aria-label="刷新" title="刷新" disabled={now.status !== 'up'} onClick={() => setAgain(again + 1)}><Icon name="reload" /></button><span className="wh cut">{view.project.name}</span><span className={`pv0${side === 'new' ? ' draft' : now.status === 'up' ? '' : ' past'}`}>{side === 'new' ? '新版本，还没用上' : now.status === 'up' ? '正在使用' : '没有启动'}</span></div>}
      <div className={`stage${phone ? ' ph' : ''}`}>
        {view.previews.map((p) => p.status === 'up' && <Site key={p.url} view={view} preview={p} on={p.side === side} reload={s.reload[p.side] + again} />)}
        {now.status !== 'up' && <Empty view={view} preview={now} web={web} />}
      </div>
      {pane === 'hist' && <History view={view} close={close} />}
      {pane === 'tech' && <Tech task={task} close={close} />}
    </section>
  );
}

function Empty({ view, preview, web }: { view: ProjectView; preview: PreviewState; web: boolean }) {
  const go = <button type="button" className="btn" onClick={() => void attempt(() => call('openPreview', view.project.id, preview.side, true))}>再试一次</button>;
  return <div className="empty">{!web ? view.blank ? <><h2>项目还是空的</h2><p>第一个任务用上以后，这里就能看到了。</p></>
    : <><h2>这个{KINDS[view.project.kind]}还不能在这里启动</h2><p>可以照常提出修改，改好后请用你平时的方式启动来看。</p></>
    : preview.status === 'starting' ? <><span className="spin" /><p>正在启动应用，第一次可能要几分钟</p></>
    : preview.status === 'failed' ? <><h2>应用没有启动起来</h2><p>可以把下面的内容复制给 AI，请它帮忙看看。</p>{preview.detail && <pre>{preview.detail}</pre>}{go}</>
    : <><p>应用还没有启动</p>{go}</>}</div>;
}

/** 在用户的页面里等一次点击，返回选中的位置 */
const PICK = `new Promise((done) => {
  window.__waylo?.(); const d = document, box = d.createElement('div'); let at;
  box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #2d63d8;background:rgba(45,99,216,.12);border-radius:4px;display:none';
  d.documentElement.append(box);
  const path = (e) => { const out = []; while (e && e !== d.body && out.length < 5) { if (e.id) { out.unshift('#' + CSS.escape(e.id)); break; } const same = [...(e.parentElement?.children ?? [])].filter((x) => x.tagName === e.tagName); out.unshift(e.tagName.toLowerCase() + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(e) + 1) + ')' : '')); e = e.parentElement; } return out.join(' > '); };
  const name = (e) => { const t = e.tagName, r = e.getAttribute('role'); return t === 'BUTTON' || r === 'button' ? '按钮' : /^H[1-6]$/.test(t) ? '标题' : t === 'IMG' || t === 'SVG' ? '图片' : t === 'A' ? '链接' : /INPUT|TEXTAREA|SELECT/.test(t) ? '输入框' : '文字'; };
  const move = (e) => { at = e.target; const r = at.getBoundingClientRect(); Object.assign(box.style, { display: 'block', left: r.left - 2 + 'px', top: r.top - 2 + 'px', width: r.width + 'px', height: r.height + 'px' }); };
  const stop = (v) => { box.remove(); d.removeEventListener('mousemove', move, true); for (const n of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup']) d.removeEventListener(n, eat, true); d.removeEventListener('keydown', key, true); delete window.__waylo; done(v); };
  const eat = (e) => { e.preventDefault(); e.stopImmediatePropagation(); if (e.type !== 'click') return; const x = e.target.closest('button,a') ?? e.target, text = (x.innerText || x.getAttribute('aria-label') || x.alt || x.placeholder || '').trim().replace(/\\s+/g, ' ').slice(0, 14); stop({ label: name(x) + (text ? '“' + text + '”' : ''), selector: path(x), html: x.outerHTML.slice(0, 1200) }); };
  const key = (e) => { if (e.key === 'Escape') stop(null); };
  d.addEventListener('mousemove', move, true); for (const n of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup']) d.addEventListener(n, eat, true); d.addEventListener('keydown', key, true); window.__waylo = () => stop(null);
})`;

function Site({ view, preview, on, reload }: { view: ProjectView; preview: PreviewState; on: boolean; reload: number }) {
  const s = useStore(), ref = useRef<WebviewTag>(null), [src] = useState(() => new URL(seen.page, preview.url).href), first = useRef(reload), live = useRef(on);
  live.current = on;
  useEffect(() => {
    const el = ref.current!, note = (e: { url: string }) => { if (live.current) try { const u = new URL(e.url); seen.page = u.pathname + u.search + u.hash; } catch { /* 不是网页地址 */ } };
    el.addEventListener('did-navigate', note); el.addEventListener('did-navigate-in-page', note);
    return () => { el.removeEventListener('did-navigate', note); el.removeEventListener('did-navigate-in-page', note); };
  }, []);
  useEffect(() => { if (reload !== first.current) { first.current = reload; try { ref.current?.reload(); } catch { /* 还没有加载好 */ } } }, [reload]);
  useEffect(() => {
    if (!s.picking || !on) return;
    const el = ref.current!; let alive = true;
    el.executeJavaScript(PICK).then((p: Picked | null) => { if (alive) set({ picking: false, ...(p && { picked: p }) }); }, () => { if (alive) set({ picking: false }); });
    return () => { alive = false; el.executeJavaScript('window.__waylo?.()').catch(() => {}); };
  }, [s.picking, on]);
  return <webview ref={ref} src={src} partition={`persist:app-${view.project.id}`} allowpopups={'true' as unknown as boolean} className={`site${on ? '' : ' off'}`} />;
}

function History({ view, close }: { view: ProjectView; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const back = (id: number) => { setBusy(true); void attempt(() => call('restore', view.project.id, id)).finally(() => { setBusy(false); set({ side: 'now' }); }); };
  return (
    <aside className="pane" aria-label="历史版本"><div className="bar"><h1>历史版本</h1><span className="grow" /><button type="button" className="ib" aria-label="关闭" onClick={close}><Icon name="x" /></button></div>
      <div className="in"><p className="mu">{view.versions.length ? '可以退回到任何一个版本。退回的是项目本身，已经存下的数据不会变。如果有没存档的改动，会先存成一个版本。' : '第一次改动用上以后，这里会有可以退回的版本。'}</p>
        {view.versions.map((v, i) => <div className="ver flat" key={v.id}><div><strong>{v.name}</strong><p>{when(v.at)} {new Date(v.at).toTimeString().slice(0, 5)}</p>{i === 0 ? <p className="ok">正在使用</p> : <button type="button" className="lk go" disabled={busy} onClick={() => back(v.id)}>退回到这个版本</button>}</div></div>)}
      </div></aside>
  );
}

function Tech({ task, close }: { task?: Task; close: () => void }) {
  const [files, setFiles] = useState<DiffFile[]>();
  useEffect(() => { let on = true; setFiles(undefined); if (task) void attempt(() => call('diff', task.id)).then((f) => { if (on) setFiles(f ?? []); }); else setFiles([]); return () => { on = false; }; }, [task?.id, task?.stage, task?.status]);
  return (
    <aside className="pane low" aria-label="技术详情"><div className="bar"><h1>改动的代码</h1><span className="grow" /><button type="button" className="ib" aria-label="关闭" onClick={close}><Icon name="x" /></button></div>
      <div className="in">{files?.length === 0 && <p className="mu">这里还没有代码改动。</p>}{files?.map((f) => <div className="diff" key={f.file}><h3>{f.file}</h3>{f.lines.map((l, i) => <p key={i} className={l[0] === '+' ? 'a' : l[0] === '-' ? 'd' : l.startsWith('@@') ? 'at' : ''}>{l || ' '}</p>)}</div>)}</div></aside>
  );
}
