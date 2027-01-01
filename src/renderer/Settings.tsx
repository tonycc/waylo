import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FREE } from '../shared/types.ts';
import type { AgentName, Detail, Editor, FlowDef, FlowInfo, ModelInfo, Settings as All, Update, When } from '../shared/types.ts';
import { Icon, Mark } from './Icon.tsx';
import { AgentSetup, STATUS } from './Projects.tsx';
import { attempt, call, change, set, toast, usable, useStore, type Tab } from './state.ts';

const TABS: [Tab, string][] = [['way', '工作方式'], ['ai', 'AI 工具'], ['look', '通用']];
export function Settings({ tab }: { tab: Tab }) {
  const mac = window.waylo.platform === 'darwin';
  return (
    <div className="set">
      <nav className="side" aria-label="设置">
        <div className="top" /><button type="button" className="row" onClick={() => set({ tab: undefined })}><Icon name="left" />回到会话</button>
        <ul className="tabs">{TABS.map(([id, name]) => <li key={id}><button type="button" className="row" aria-current={id === tab} onClick={() => set({ tab: id })}>{name}</button></li>)}</ul>
      </nav>
      <main>{mac && <div className="bar" />}<div className="bd2">{tab === 'way' ? <Way /> : tab === 'ai' ? <Ai /> : <Look />}</div></main>
    </div>
  );
}

function Seg<T extends string>({ name, value, list, pick }: { name: string; value: T; list: [T, string][]; pick: (v: T) => void }) { return <div className="seg" role="group" aria-label={name}>{list.map(([id, text]) => <button type="button" key={id} aria-pressed={id === value} onClick={() => pick(id)}>{text}</button>)}</div>; }
function Switch({ name, on, flip }: { name: string; on: boolean; flip: () => void }) { return <button type="button" className="sw" role="switch" aria-checked={on} aria-label={name} onClick={flip} />; }

// ---------- 工作方式 ----------
type StepId = 'plan' | 'proto' | 'split' | 'build' | 'check' | 'try' | 'use' | 'pr';
interface StepInfo { id: StepId; name: string; about: string; who?: boolean; note?: boolean; can?: boolean }
const STEPS: StepInfo[] = [
  { id: 'plan', name: '方案', about: '先说清楚要做什么、不做什么，你确认后才会动手。平时的提问和小改动，也由这里选的 AI 来做。', who: true, note: true },
  { id: 'split', name: '拆任务', about: '内容多时分成几个能单独试用的任务，一个一个做。', note: true, can: true },
  { id: 'proto', name: '原型', about: '写真实功能之前，先做一个能点开看的样子，请你确认。', who: true, note: true, can: true },
  { id: 'build', name: '开发', about: '在单独的副本里写代码，不会直接动你的项目。', who: true, note: true },
  { id: 'check', name: '检查', about: 'Waylo 会打开应用看一遍，并运行自带的测试，这一部分始终会做。下面这些可以调整。', who: true, note: true },
  { id: 'try', name: '试用', about: '请你自己打开看看，满意了才算完成。' },
  { id: 'use', name: '用上', about: '合进你的项目，并存成一个版本，随时能回退到这次改动之前。' },
  { id: 'pr', name: '提交 PR', about: '全部做完后，把改动交到 GitHub，请别人看过再合并。每次都会先问你。项目要先和 GitHub 上的仓库连起来。', can: true },
];
const WHEN: Record<When, string> = { always: '总是有', auto: '需要时才有', never: '不要' };

function Way() {
  const s = useStore(), p = s.view?.project.id === FREE ? undefined : s.view?.project, [list, setList] = useState<FlowInfo[]>(), [id, setId] = useState('feature'), [at, setAt] = useState<StepId>('build'), turn = useRef(0);
  useEffect(() => { let on = true; if (p) void attempt(() => call('flowDefs', p.id)).then((l) => { if (on && l) setList(l); }); return () => { on = false; }; }, [p?.id]);
  const lead = <><h1>工作方式</h1><p className="lead">默认就能用，不改也没关系。想多检查一遍，或者换个 AI 来做，可以在这里调整。{p && `这里的设置只用在“${p.name}”，存在它的文件夹里。`}</p></>;
  if (!p) return <>{lead}<p className="mu">先打开一个项目，才能调整它的工作方式。</p></>;
  const flow = list?.find((f) => f.id === id) ?? list?.[0]; if (!list || !flow) return lead;
  const { def } = flow, step = STEPS.find((x) => x.id === at)!, ready = usable(s);
  const save = (next: FlowDef) => { const n = ++turn.current; setList(list.map((f) => (f.id === flow.id ? { ...f, def: next } : f))); void attempt(() => call('saveFlowDef', p.id, flow.id, next)).then((l) => { if (l && n === turn.current) setList(l); }); };
  const part = <K extends 'plan' | 'proto' | 'split' | 'build' | 'check'>(k: K, c: Partial<FlowDef[K]>) => save({ ...def, [k]: { ...def[k], ...c } });
  const reset = (keep: boolean) => { turn.current++; void attempt(() => call('resetFlowDef', p.id, flow.id, keep)).then((l) => { if (l) { setList(l); if (!keep) setId('feature'); } }); };
  const duplicate = () => void attempt(async () => { const next = await call('copyFlowDef', p.id, flow.id); setList(await call('flowDefs', p.id)); setId(next); });
  const who = (k: StepId): AgentName | undefined => (k === 'plan' || k === 'proto' || k === 'build' || k === 'check' ? def[k].who : undefined), note = (k: StepId) => (k === 'plan' || k === 'proto' || k === 'split' || k === 'build' || k === 'check' ? def[k].note : undefined);
  const auto = (k: StepId): AgentName | undefined => { const build = def.build.who && ready.includes(def.build.who) ? def.build.who : ready[0]; return k === 'check' ? ready.find((a) => a !== build) ?? build : k === 'proto' ? build : ready[0]; };
  const on = (k: StepId) => (k === 'pr' ? def.pr : k === 'proto' || k === 'split' ? def[k].when !== 'never' : true);
  const sum = (x: StepInfo): string => {
    if (!on(x.id)) return '没有开启';
    const bits = [x.id === 'proto' || x.id === 'split' ? WHEN[def[x.id].when] : '', x.id === 'check' && !def.check.review ? '只做自动检查' : x.who ? (who(x.id) ? `由 ${who(x.id)} 来做${ready.includes(who(x.id)!) ? '' : '，现在用不了，会换另一个'}` : `自动安排${auto(x.id) ? `，现在是 ${auto(x.id)}` : ''}`) : '', x.id === 'try' ? (def.try === 'each' ? '每个任务都请你试' : '全部做完再请你试一次') : '', x.id === 'use' ? 'Waylo 自动完成' : x.id === 'pr' ? '做完后问你要不要提交' : '', note(x.id) ? '有特别要求' : ''];
    return bits.filter(Boolean).join('，');
  };
  const flip = (k: StepId) => { setAt(k); if (k === 'pr') save({ ...def, pr: !def.pr }); else if (k === 'proto' || k === 'split') part(k, { when: on(k) ? 'never' : 'auto' }); };
  return <>
    {lead}
    <div className="flows"><Seg name="选择流程" value={flow.id} list={list.map((f) => [f.id, f.def.name])} pick={setId} /><button type="button" className="tb" onClick={duplicate}><Icon name="copy" />复制一套</button></div>
    {flow.own && <div className="own"><label className="fld">名字<Text key={flow.id} value={def.name} max={20} save={(name) => { if (name) save({ ...def, name }); }} /></label><button type="button" className="btn" onClick={() => reset(false)}>删掉这套流程</button></div>}
    {flow.own && <p className="tip">确认方案时，可以选用这套流程。</p>}
    {flow.problem && <div className="need"><p>这套流程的设置有问题：{flow.problem}。现在按默认的来做。在下面改任何一项，或者恢复默认，就能修好。</p></div>}
    <div className="sop">
      <div>
        <div className="group">{STEPS.map((x) => <div key={x.id} className={`stg${on(x.id) ? '' : ' off'}${x.id === at ? ' sel' : ''}`}><i /><button type="button" className="nm" aria-pressed={x.id === at} onClick={() => setAt(x.id)}><strong>{x.name}</strong><small>{sum(x)}</small></button>{x.can ? <Switch name={x.name} on={on(x.id)} flip={() => flip(x.id)} /> : <Icon name="lock" />}</div>)}</div>
        <p className="tip">带锁的步骤不能关，它们保证改动不越界、随时能回退。</p>
      </div>
      <div className="group det" key={flow.id + at}>
        <div><h2>{step.name}</h2><p className="mu">{step.about}</p></div>
        {(at === 'proto' || at === 'split') && <label className="fld">要不要这一步<select value={def[at].when} onChange={(e) => part(at, { when: e.target.value as When })}>{Object.entries(WHEN).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>}
        {at === 'check' && <>
          <label className="fld">发现问题后，最多退回几次<select value={def.check.max} onChange={(e) => part('check', { max: Number(e.target.value) })}>{[1, 2, 3].map((n) => <option key={n} value={n}>{n} 次，然后来问我</option>)}</select></label>
          <div className="swl"><span>请另一个 AI 再检查一遍<small>对照方案一条条看，专门找没做到的地方</small></span><Switch name="请另一个 AI 再检查一遍" on={def.check.review} flip={() => part('check', { review: !def.check.review })} /></div>
          <div className="swl"><span>试用前先操作一遍<small>照着步骤在后台点一遍，步骤会先给你看</small></span><Switch name="试用前先操作一遍" on={def.check.walk} flip={() => part('check', { walk: !def.check.walk })} /></div></>}
        {step.who && (at === 'plan' || at === 'proto' || at === 'build' || at === 'check') && (at !== 'check' || def.check.review || def.check.walk) && <label className="fld">由谁来做<select value={def[at].who ?? 'auto'} onChange={(e) => part(at, { who: e.target.value === 'auto' ? undefined : e.target.value as AgentName })}><option value="auto">自动安排</option>{(['Claude', 'Codex'] as const).map((a) => <option key={a} value={a}>{a}{ready.includes(a) ? '' : '（现在用不了）'}</option>)}</select></label>}
        {at === 'try' && <label className="fld">什么时候请你试<select value={def.try} onChange={(e) => save({ ...def, try: e.target.value as FlowDef['try'] })}><option value="each">每个任务做完都试</option><option value="end">全部做完再试一次</option></select></label>}
        {at === 'try' && def.try === 'end' && <p className="mu">前面的任务检查通过后会直接用上，每个都存成一个版本，能回退。</p>}
        {step.note && (at === 'plan' || at === 'proto' || at === 'split' || at === 'build' || at === 'check') && <label className="fld">特别要求<Text long value={def[at].note ?? ''} max={2000} hint={at === 'split' ? '例如：每个任务尽量小' : at === 'check' ? '例如：重点看手机上的样子' : '例如：保持现在的配色和布局'} save={(v) => part(at, { note: v || undefined })} /></label>}
        <div className="ends"><button type="button" className="btn" disabled={!flow.changed} onClick={() => reset(true)}>全部恢复默认</button><small className="mu">自动保存，下一次开始时生效</small></div>
      </div>
    </div>
  </>;
}
/** 停下打字，或者离开输入框时才保存 */
function Text({ value, save, max, long, hint }: { value: string; save: (v: string) => void; max: number; long?: boolean; hint?: string }) {
  const [text, setText] = useState(value), done = () => { if (text.trim() !== value) save(text.trim()); };
  useEffect(() => { if (text.trim() !== value) setText(value); }, [value]); // 恢复默认后
  useEffect(() => { if (text.trim() === value) return; const t = setTimeout(done, 900); return () => clearTimeout(t); }, [text]);
  const all = { value: text, maxLength: max, placeholder: hint, onChange: (e: { target: { value: string } }) => setText(e.target.value), onBlur: done };
  return long ? <textarea {...all} /> : <input {...all} />;
}

// ---------- AI 工具 ----------
function Ai() {
  const s = useStore(), { off, personal, models } = s.settings;
  return <>
    <h1>AI 工具</h1><p className="lead">Waylo 使用你电脑上已经登录的 AI，不会要你的密码。还没装好或登录的，在这里点一下就行。关掉其中一个，剩下的那个会用两次独立的对话分别开发和检查。</p>
    <div className="group">{s.agents.map((a) => { const on = !off.includes(a.name); return <div className="gr" key={a.name}><Mark name={a.name} /><span className="grow"><strong>{a.name}</strong><small>{on ? a.said ?? STATUS[a.status] : '已经关掉，不会用它'}</small></span>{on && <AgentSetup a={a} />}{on && a.status === 'ready' && <Model name={a.name} value={models[a.name]} pick={(id) => { const next = { ...models }; if (id) next[a.name] = id; else delete next[a.name]; change({ models: next }); }} />}<Switch name={a.name} on={on} flip={() => change({ off: on ? [...off, a.name] : off.filter((x) => x !== a.name) })} /></div>; })}
      <div className="gr soon"><span className="ag none" aria-hidden="true" /><span className="grow"><strong>Antigravity</strong><small>以后会支持</small></span></div></div>
    <p className="tip">模型默认沿用 AI 自己的设置。在别处装好或登录以后，<button type="button" className="lk go" onClick={() => void attempt(() => call('refreshAgents'))}>重新查看</button>就能用。</p>
    <div className="group gap"><div className="gr"><span className="grow"><strong>沿用 Claude 的个人全局设置</strong><small>包括你给 Claude Code 写的全局说明和偏好。关掉时只用项目里的说明，结果更稳定。Codex 没有这个开关，一直会用它自己的全局设置。</small></span><Switch name="沿用 Claude 的个人全局设置" on={personal} flip={() => change({ personal: !personal })} /></div></div>
  </>;
}
/** 点开时才去问 AI 有哪些模型 */
function Model({ name, value, pick }: { name: AgentName; value?: string; pick: (id?: string) => void }) {
  const [list, setList] = useState<ModelInfo[]>(), [busy, setBusy] = useState(false), load = () => { if (list || busy) return; setBusy(true); void attempt(() => call('models', name)).then((l) => { setList(l); setBusy(false); }); };
  useEffect(() => { if (value) load(); }, []);
  if (!list && !value) return <button type="button" className="tb" disabled={busy} aria-label={`${name}：选择模型`} onClick={load}>{busy ? <><span className="spin" />正在查看</> : '选择模型'}</button>;
  return <select className="pick" aria-label={`${name} 用哪个模型`} value={value ?? ''} onChange={(e) => pick(e.target.value || undefined)}><option value="">AI 自己的设置</option>{value && list && !list.some((m) => m.id === value) && <option value={value}>{value}（现在没有，用 AI 自己的设置）</option>}{value && !list && <option value={value}>{value}</option>}{list?.filter((m) => m.id !== 'default').map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>;
}

// ---------- 通用 ----------
const ABOUT: Record<Detail, string> = { less: '只显示正在做的那一步，做完后只留结果。', mid: '正在做时列出每一步，做完后收成一行，可以点开。', more: '一直列出每一步，还会写出动了哪些代码文件。' };
export const EDITORS: Record<Editor, string> = { system: '系统默认', vscode: 'VS Code', cursor: 'Cursor' };
function Look() {
  const { settings: v } = useStore(), row = (name: string, about: string, control: ReactNode) => <div className="gr"><span className="grow"><strong>{name}</strong><small>{about}</small></span>{control}</div>;
  return <>
    <h1>通用</h1><p className="lead">这些设置不影响 AI 怎么做。</p>
    <div className="group">
      {row('显示多少过程', ABOUT[v.detail], <Seg name="显示多少过程" value={v.detail} list={[['less', '简洁'], ['mid', '适中'], ['more', '详细']]} pick={(detail) => change({ detail })} />)}
      {row('外观', '浅色或深色界面', <Seg<All['theme']> name="外观" value={v.theme} list={[['auto', '跟随系统'], ['light', '浅色'], ['dark', '深色']]} pick={(theme) => change({ theme })} />)}
      {row('打开文件用', '从 Waylo 打开项目文件时，用哪个软件', <Seg name="打开文件用" value={v.editor} list={Object.entries(EDITORS) as [Editor, string][]} pick={(editor) => change({ editor })} />)}
      {row('系统通知', 'Waylo 不在最前面时，做完了或需要你决定就提醒', <Switch name="系统通知" on={v.notify} flip={() => change({ notify: !v.notify })} />)}
    </div>
    <h2 className="sub">版本和反馈</h2>
    <div className="group">
      <Version />
      {row('遇到问题', '日志只存在这台电脑上，记的是版本、系统和出错信息，不记对话。里面可能有文件名，发给别人之前可以先看一眼。', <><button type="button" className="btn" onClick={() => void attempt(window.waylo.saveLog).then((t) => { if (t) toast(t); })}>导出日志</button><button type="button" className="lk go" onClick={() => void window.waylo.feedback()}>去 GitHub 反馈</button></>)}
    </div>
  </>;
}
const NEWS: Record<Update['state'], (u: Update) => string> = { off: () => '从代码运行，不会自动更新', none: () => '有新版本时会自动下载，不打断正在做的事', checking: () => '正在查看有没有新版本', found: (u) => `有新版本 ${u.version}，需要自己下载安装`, loading: (u) => `正在下载新版本 ${u.version}，已完成 ${u.percent ?? 0}%`, ready: (u) => (u.waiting ? `等手上的事做完，就更新到 ${u.version}` : `新版本 ${u.version} 已经下载好，重启后就能用`), failed: () => '没有连上更新服务，以后会自动再试' };
function Version() {
  const { update: u } = useStore(), [v, setV] = useState(''); useEffect(() => { void window.waylo.version().then(setV); }, []);
  return <div className="gr"><span className="grow"><strong>Waylo {v}</strong><small>{NEWS[u.state](u)}</small></span>{u.state === 'ready' || u.state === 'found' ? <UpdateButton u={u} /> : u.state !== 'off' && <button type="button" className="btn" disabled={u.state === 'checking' || u.state === 'loading'} onClick={() => void window.waylo.update('check')}>检查更新</button>}</div>;
}
export function UpdateButton({ u }: { u: Update }) { return <button type="button" className="btn" onClick={() => void window.waylo.update(u.state === 'found' ? 'page' : u.waiting ? 'later' : 'install')}>{u.state === 'found' ? '去下载' : u.waiting ? '先不更新' : '重启更新'}</button>; }
