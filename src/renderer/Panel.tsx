import type { WebviewTag } from 'electron';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Item, Library, ProjectView, Task } from '../shared/types.ts';
import { Icon } from './Icon.tsx';
import { App, useSides } from './Preview.tsx';
import { Rich } from './Rich.tsx';
import { SIDE_KEY } from './Over.tsx';
import { call, closePanel, fileMenu, goTo, openPanel, set, useStore, type PanelTab } from './state.ts';

const TABS: [PanelTab, string][] = [['app', '应用预览'], ['look', '原型'], ['docs', '文档']];

/** 右边的侧面板：应用预览、原型和文档都在这里看。默认收起 */
export function Panel({ view, task, width }: { view: ProjectView; task?: Task; width: number }) {
  const s = useStore(), { tab, pane } = s.panel!, [phone, setPhone] = useState(false), { web } = useSides(view, task), lib = useLibrary(view);
  // 看过应用以后，切到别的标签时应用留在后面，填到一半的内容不会丢
  const [began, setBegan] = useState(tab === 'app'); useEffect(() => { if (tab === 'app') setBegan(true); }, [tab]);
  const page = tab === 'app' ? web : tab === 'look' && !!pickOf(lib?.looks, s.look);
  return (
    <section className="view" aria-label="侧面板" style={{ flexBasis: `${width}%` }}>
      <div className="bar">
        <div className="seg">{TABS.map(([id, name]) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => openPanel({ tab: id })}>{name}</button>)}</div>
        <span className="grow" />
        {page && <><button type="button" className="ib opt1" aria-label="电脑宽度" title="电脑宽度" aria-pressed={!phone} onClick={() => setPhone(false)}><Icon name="desk" /></button><button type="button" className="ib opt1" aria-label="手机宽度" title="手机宽度" aria-pressed={phone} onClick={() => setPhone(true)}><Icon name="phone" /></button><span className="sep opt1" /></>}
        {tab === 'app' && <button type="button" className="tb" aria-label="技术详情" title="技术详情" aria-pressed={pane === 'tech'} onClick={() => openPanel({ tab, pane: pane === 'tech' ? undefined : 'tech' })}><Icon name="code" /><span>技术详情</span></button>}
        <button type="button" className="ib" aria-label="收起侧面板" title={`收起侧面板（${SIDE_KEY}）`} aria-expanded="true" onClick={closePanel}><Icon name="panelR" /></button>
      </div>
      {(began || tab === 'app') && <div className={`tabp${tab === 'app' ? '' : ' off'}`}><App view={view} task={task} phone={phone} on={tab === 'app'} /></div>}
      {tab === 'look' && <Looks view={view} list={lib?.looks} phone={phone} />}
      {tab === 'docs' && <Docs view={view} list={lib?.docs} />}
    </section>
  );
}

/** 项目里的原型和文档。会话有进展、回到窗口时重新读 */
function useLibrary(view: ProjectView): Library | undefined {
  const s = useStore(), id = view.project.id, [lib, setLib] = useState<Library>();
  const step = s.tasks.filter((t) => t.projectId === id).map((t) => `${t.id}${t.title}${t.status}${t.stage}`).join();
  useEffect(() => {
    let last = 0, off = false;
    const read = () => { const n = ++last; void call('library', id).then((r) => { if (!off && n === last) setLib(r); }, () => { if (!off) setLib((x) => x ?? { looks: [], docs: [] }); }); };
    read(); window.addEventListener('focus', read);
    return () => { off = true; window.removeEventListener('focus', read); };
  }, [id, view, step, s.reload]);
  return lib;
}
/** 要看哪一个：用户选的；没有选过时，等确认的那个，或者唯一的一个。空字表示看列表 */
function pickOf(list: Item[] | undefined, id: string | undefined): Item | undefined {
  if (!list || id === '') return undefined;
  return list.find((x) => x.id === id) ?? list.find((x) => x.open && x.id.startsWith('task:')) ?? (list.length === 1 ? list[0] : undefined);
}

const day = (at: number) => { const d = new Date(at), now = new Date(); return `${d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()} 年 `}${d.getMonth() + 1} 月 ${d.getDate()} 日 ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
function List({ list, icon, mine, pick }: { list: Item[]; icon: 'desk' | 'file'; mine: string; pick: (id: string) => void }) {
  const groups: [string, Item[]][] = [[mine, list.filter((x) => !x.file)], ['项目文件夹里的', list.filter((x) => x.file)]];
  return <div className="lib">{groups.map(([name, items]) => items.length > 0 && <section key={name} aria-label={name}><h2>{name}</h2><ul>{items.map((x) => (
    <li key={x.id}><button type="button" className="lb" onClick={() => pick(x.id)}><Icon name={icon} /><span className="grow"><strong className="cut">{x.name}</strong><small className="cut">{x.file ?? day(x.at)}</small></span>{x.open && <em>等你确认</em>}<Icon name="right" /></button></li>))}</ul></section>)}</div>;
}
/** 内容上面的一行：返回列表、名字，以及它从哪里来 */
function Head({ item, view, back, children }: { item: Item; view: ProjectView; back?: () => void; children?: ReactNode }) {
  const s = useStore();
  return <div className="addr">{back && <button type="button" className="ib" aria-label="返回列表" title="返回列表" onClick={back}><Icon name="left" /></button>}{children}<span className="wh cut" title={item.file ?? item.name}>{item.name}</span><span className="grow" />
    {item.open && <span className="pv0 draft">等你确认</span>}
    {item.file ? <button type="button" className="lk" title="打开、显示位置或复制路径" onClick={(e) => fileMenu(e, item.file!)}>打开文件</button> : item.taskId !== s.taskId && <button type="button" className="lk" onClick={() => void goTo(view.project.id, item.taskId)}>去这个会话</button>}</div>;
}
const Wait = () => <div className="stage"><div className="empty"><span className="spin" /></div></div>;

function Looks({ view, list, phone }: { view: ProjectView; list?: Item[]; phone: boolean }) {
  const s = useStore(), item = pickOf(list, s.look);
  if (!list) return <Wait />;
  if (!list.length) return <div className="stage"><div className="empty"><h2>还没有原型</h2><p>做新项目或加新功能时，如果需要先看样子，会先做一个能点开看的原型，之后随时能在这里找到。</p></div></div>;
  if (!item) return <List list={list} icon="desk" mine="Waylo 里做的" pick={(look) => set({ look })} />;
  return <Look key={item.id} view={view} item={item} phone={phone} back={list.length > 1 ? () => set({ look: '' }) : undefined} />;
}
function Look({ view, item, phone, back }: { view: ProjectView; item: Item; phone: boolean; back?: () => void }) {
  const s = useStore(), ref = useRef<WebviewTag>(null), [url, setUrl] = useState(''), [bad, setBad] = useState(''), [again, setAgain] = useState(0), turn = s.reload.new + again, first = useRef(turn);
  useEffect(() => { let on = true; setBad(''); void call('openLook', view.project.id, item.id).then((u) => { if (on) setUrl(u); }, (e: Error) => { if (on) setBad(e.message); }); return () => { on = false; }; }, [item.id]);
  // 原型改过以后，显示新的样子
  useEffect(() => { if (turn !== first.current) { first.current = turn; try { ref.current?.reload(); } catch { /* 还没有加载好 */ } } }, [turn]);
  return <>
    <Head item={item} view={view} back={back}><button type="button" className="ib" aria-label="刷新" title="刷新" disabled={!url} onClick={() => setAgain(again + 1)}><Icon name="reload" /></button></Head>
    <div className={`stage${phone ? ' ph' : ''}`}>{bad ? <div className="empty"><h2>这个原型打不开</h2><p>{bad}</p></div> : url ? <webview ref={ref} src={url} partition={`persist:app-${view.project.id}`} allowpopups={'true' as unknown as boolean} className="site" /> : <div className="empty"><span className="spin" /></div>}</div>
  </>;
}

function Docs({ view, list }: { view: ProjectView; list?: Item[] }) {
  const s = useStore(), item = pickOf(list, s.doc);
  if (!list) return <Wait />;
  if (!list.length) return <div className="stage"><div className="empty"><h2>还没有文档</h2><p>你确认过的方案，和项目文件夹里的 Markdown 文档，都会列在这里。</p></div></div>;
  if (!item) return <List list={list} icon="file" mine="方案" pick={(doc) => set({ doc })} />;
  return <Doc key={item.id} view={view} item={item} back={list.length > 1 ? () => set({ doc: '' }) : undefined} />;
}
function Doc({ view, item, back }: { view: ProjectView; item: Item; back?: () => void }) {
  const [text, setText] = useState<string>(), [bad, setBad] = useState('');
  useEffect(() => { let on = true; void call('readDoc', view.project.id, item.id).then((t) => { if (on) { setText(t); setBad(''); } }, (e: Error) => { if (on) setBad(e.message); }); return () => { on = false; }; }, [item.id, item.at]);
  return <><Head item={item} view={view} back={back} />{bad ? <div className="stage"><div className="empty"><h2>这篇文档打不开</h2><p>{bad}</p></div></div> : text === undefined ? <Wait /> : <div className="paper"><article>{text.trim() ? <Rich text={tidy(text, item.file)} /> : <p className="mu">这篇文档还是空的。</p>}</article></div>}</>;
}

const TAG = /(`[^`\n]*`)|<!--[\s\S]*?-->|<\/?(?:p|div|br|img|a|h[1-6]|picture|source|details|summary|center|sup|sub|kbd|b|i|em|strong|span)\b[^>]*>/gi;
/** 项目里的文档常带网页标记、图片和相对位置的链接：去掉标记，图片写成文字，链接换成从项目文件夹算起。代码不动 */
export function tidy(text: string, file = ''): string {
  const dir = file.slice(0, file.lastIndexOf('/') + 1);
  const from = (to: string) => { if (/^([a-z][\w+.-]*:|#|\/)/i.test(to)) return to; try { return new URL(to, `http://x/${dir}`).pathname.slice(1); } catch { return to; } };
  return text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '').split(/(^[ \t]*(?:```|~~~)[\s\S]*?^[ \t]*(?:```|~~~)[ \t]*$)/m).map((part, i) => (i % 2 ? part : part
    .replace(TAG, (_all, code?: string) => code ?? '')
    .replace(/(`[^`\n]*`)|!\[([^\]\n]*)\]\([^)\n]*\)/g, (_all, code?: string, alt?: string) => code ?? `（图片${alt ? `：${alt}` : ''}）`)
    .replace(/(`[^`\n]*`)|\]\(([^()\s]+)\)/g, (_all, code?: string, to?: string) => code ?? `](${from(to!)})`))).join('');
}
