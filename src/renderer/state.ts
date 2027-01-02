import { useSyncExternalStore } from 'react';
import type { Bridge } from '../preload/index.ts';
import { FREE } from '../shared/types.ts';
import type { AgentInfo, AgentName, EngineApi, Message, Project, ProjectView, SendInput, Settings, Side, Task, Update } from '../shared/types.ts';

declare global { interface Window { waylo: Bridge } }

export interface State {
  loaded: boolean;
  projects: Project[];
  /** 全部项目的会话，最近有动静的在前 */
  tasks: Task[];
  /** 左侧展开了哪些项目 */
  unfold: string[];
  /** 正在填新项目的名字和位置 */
  creating?: boolean;
  /** 新建或打开项目后，要放进去的不带项目的会话 */
  carry?: { taskId: string; messageId: string };
  /** 新建项目时默认放在哪里 */
  place: string;
  agents: AgentInfo[];
  opening?: string;
  view?: ProjectView;
  /** 右边的侧面板，默认收起。点右上角的按钮或对话里的链接才打开 */
  panel?: { tab: PanelTab; pane?: 'tech' };
  /** 上次看的是哪个标签 */
  last?: PanelTab;
  /** 选中的原型和文档；空字表示看列表 */
  look?: string;
  doc?: string;
  /** 选中的会话；没有时显示“这次想做什么” */
  taskId?: string;
  messages: Message[];
  side: Side;
  reload: Record<Side, number>;
  agent?: AgentName;
  /** 粘贴或拖进来、还没发出去的文件 */
  files: File[];
  toast?: string;
  settings: Settings;
  /** 有没有新版本 */
  update: Update;
  /** 左侧栏是不是显示 */
  nav: boolean;
  /** 打开的设置页 */
  tab?: Tab;
  /** 盖在上面的小窗口 */
  over?: { kind: 'keys' } | { kind: 'delete'; task: Task } | { kind: 'file'; projectId: string; file: string; x: number; y: number };
}
export type PanelTab = 'app' | 'look' | 'docs';
export type Tab = 'way' | 'ai' | 'look';
let state: State = { loaded: false, projects: [], tasks: [], unfold: [], place: '', agents: [], messages: [], side: 'now', reload: { now: 0, new: 0 }, files: [], nav: true, update: { state: 'off' }, settings: { off: [], personal: false, models: {}, detail: 'mid', theme: 'auto', notify: true, editor: 'system' } };
const subs = new Set<() => void>();
export const get = () => state;
export function set(change: Partial<State>) { state = { ...state, ...change }; subs.forEach((f) => f()); }
export const useStore = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, get);

/** 用户在预览里看的页面。变化很频繁，不需要重画界面。 */
export const seen = { page: '/' };

let timer: number | undefined;
export function toast(text: string) { set({ toast: text }); clearTimeout(timer); timer = window.setTimeout(() => set({ toast: undefined }), 4500); }
/** 改一项设置；马上生效 */
export function change(c: Partial<Settings>) { void attempt(() => call('saveSettings', c)); }
/** AI 能不能选：能用，并且没有在设置里关掉 */
export const usable = (s: State) => s.agents.filter((a) => (a.status === 'ready' || a.status === 'checking') && !s.settings.off.includes(a.name)).map((a) => a.name);
/** 在鼠标的位置打开文件菜单；file 为空时是项目文件夹 */
export function fileMenu(e: { clientX: number; clientY: number; currentTarget: Element }, file: string, projectId = state.view!.project.id) { const r = e.currentTarget.getBoundingClientRect(); set({ over: { kind: 'file', projectId, file, x: e.clientX || r.left, y: e.clientY || r.bottom } }); }

export async function call<K extends keyof EngineApi>(method: K, ...args: Parameters<EngineApi[K]>): Promise<ReturnType<EngineApi[K]>> {
  const r = await window.waylo.call(method, args);
  if (!r.ok) throw new Error(r.error);
  return r.value as ReturnType<EngineApi[K]>;
}
/** 出错时用提示告诉用户，不打断界面 */
export async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try { return await fn(); } catch (e) { toast(e instanceof Error ? e.message : String(e)); return undefined; }
}

window.waylo.onEvent((e) => {
  const v = state.view;
  if (e.type === 'agents') set({ agents: e.agents });
  else if (e.type === 'settings') set({ settings: e.settings });
  else if (e.type === 'update') set({ update: e.update });
  else if (e.type === 'gone') set({ tasks: state.tasks.filter((t) => t.id !== e.taskId), ...(state.taskId === e.taskId && { taskId: undefined, messages: [], side: 'now' as const }) });
  else if (e.type === 'view') { if (e.view.project.id === v?.project.id) set({ view: e.view }); }
  else if (e.type === 'task') {
    const old = state.tasks.find((t) => t.id === e.task.id);
    if (e.task.id === state.taskId && old?.status === 'running' && e.task.status !== 'running' && e.task.status !== 'waiting') set({ side: 'now' });
    set({ tasks: [e.task, ...state.tasks.filter((t) => t.id !== e.task.id)] });
  } else if (e.type === 'message') {
    if (e.message.taskId !== state.taskId) return;
    const i = state.messages.findIndex((m) => m.id === e.message.id);
    set({ messages: i < 0 ? [...state.messages, e.message] : state.messages.with(i, e.message) });
  } else if (e.type === 'preview') {
    if (v?.project.id !== e.projectId) return;
    set({ view: { ...v, previews: v.previews.map((p) => (p.side === e.preview.side ? e.preview : p)) } });
  } else if (e.type === 'open') { if (e.taskId !== state.taskId || state.tab) void goTo(e.projectId, e.taskId); }
  else if (e.projectId === v?.project.id) set({ reload: { ...state.reload, [e.side]: state.reload[e.side] + 1 } });
});

export async function start() {
  void window.waylo.update('look').then((update) => set({ update }));
  const r = await attempt(() => call('init'));
  // AI 的最新情况可能比这个回答先到，这时回答里的是旧的
  if (r) set({ ...r, agents: state.agents.length ? state.agents : r.agents });
  // 接着上次用的项目
  if (r?.projects[0]) await openProject(r.projects[0].path);
  set({ loaded: true });
}
/** 只从列表移除，文件和记录都还在 */
export async function removeProject(p: Project) {
  const ok = await attempt(async () => { await call('removeProject', p.id); return true; });
  if (!ok) return;
  const projects = state.projects.filter((x) => x.id !== p.id), here = state.view?.project.id === p.id;
  set({ projects, tasks: state.tasks.filter((t) => t.projectId !== p.id), ...(here && { view: undefined, panel: undefined, taskId: undefined, messages: [] }) });
  if (here && projects[0]) await openProject(projects[0].path);
  toast(`“${p.name}”已从列表移除，电脑上的文件还在。重新打开这个文件夹，记录也会回来`);
}
/** 新建成功返回 true */
export async function createProject(name: string, place: string): Promise<boolean> { const { carry } = state, ok = await enter(`${place}/${name}`, () => call('createProject', name, place)); if (ok) { set({ place }); if (carry) await placeTask(carry, state.view!.project.id); } return ok; }
/** 把不带项目的会话放进一个项目，并跟过去 */
export async function placeTask({ taskId, messageId }: { taskId: string; messageId: string }, projectId: string) {
  if (await attempt(async () => { await call('placeTask', taskId, messageId, projectId); return true; })) await goTo(projectId, taskId);
}
export async function openProject(path: string): Promise<boolean> { return enter(path, () => call('openProject', path)); }
/** 打开某个项目里的一个会话；没有给会话时开始新的 */
export async function goTo(projectId: string, taskId?: string) {
  const p = state.projects.find((x) => x.id === projectId); if (!p && projectId !== FREE) return;
  if (state.view?.project.id !== projectId && !await (p ? openProject(p.path) : enter(FREE, () => call('openFree')))) return;
  await openTask(taskId);
}
export function fold(id: string) { set({ unfold: state.unfold.includes(id) ? state.unfold.filter((x) => x !== id) : [...state.unfold, id] }); }
async function enter(path: string, open: () => Promise<ProjectView>): Promise<boolean> {
  if (state.opening) return false;
  set({ opening: path }); seen.page = '/';
  const view = await attempt(open);
  if (view) {
    // 已经在列表里的留在原来的位置，点一下不会跳到最上面
    const p = view.project, i = state.projects.findIndex((x) => x.id === p.id);
    set({ projects: p.id === FREE ? state.projects : i < 0 ? [p, ...state.projects] : state.projects.with(i, p), tasks: [...view.tasks, ...state.tasks.filter((t) => t.projectId !== p.id)], unfold: [...new Set([...state.unfold, p.id])] });
  }
  set({ opening: undefined, ...(view && { view, creating: false, carry: undefined, panel: undefined, last: undefined, look: undefined, doc: undefined, taskId: undefined, messages: [], side: 'now' as const, files: [] }) });
  return !!view;
}
export async function pickFolder(carry?: State['carry']) { const path = await window.waylo.pickFolder(); if (path && await openProject(path) && carry) await placeTask(carry, state.view!.project.id); }
export async function openTask(id?: string) {
  set({ taskId: id, messages: [], creating: false, carry: undefined, tab: undefined, side: state.tasks.find((t) => t.id === id && (t.status === 'running' || t.status === 'waiting')) ? 'new' : 'now' });
  if (!id) return;
  const messages = await attempt(() => call('messages', id));
  if (messages && state.taskId === id) set({ messages });
}
/** 正在做原型，或者在等用户看原型 */
export const drawing = (t: Task) => !!t.flow && t.stages[t.stage]?.id === 'proto';
/** 没有说看什么时，接着看上次的；第一次打开时，有原型要看就看原型，能预览的看应用，其他的看文档 */
export function openPanel(o: { tab?: PanelTab; side?: Side; pane?: 'tech'; look?: string } = {}) {
  const { project } = state.view!, tab = o.tab ?? (o.side || o.pane ? 'app' : state.last) ?? (state.tasks.some((t) => t.projectId === project.id && drawing(t)) ? 'look' : state.view!.ways.now ? 'app' : 'docs');
  set({ panel: { tab, pane: o.pane }, last: tab, ...(o.side && { side: o.side }), ...(o.look && { look: o.look }) });
}
/** 打开应用：网页在侧面板里看，桌面应用打开它自己的窗口，侧面板里显示它的情况 */
export function openSide(side: Side) {
  const v = state.view!; openPanel({ side });
  if (v.ways[side] === 'window') void attempt(() => call('openApp', v.project.id, side));
}
export function closePanel() { set({ panel: undefined }); void attempt(() => call('closePreview', state.view!.project.id)); }
export function addFiles(list: File[]) {
  const files = [...state.files, ...list], big = list.find((f) => f.size > 20 * 1024 * 1024);
  if (big) { toast(`“${big.name}”太大了，单个文件最多 20 MB`); return; }
  if (files.length > 10) { toast('一次最多加 10 个文件'); return; }
  set({ files });
}
/** 发出去返回 true，输入框才清空 */
export async function send(text: string): Promise<boolean> {
  const sent = state.files, files = await attempt(() => Promise.all(sent.map(async (f) => ({ name: f.name || '截图.png', data: new Uint8Array(await f.arrayBuffer()) }))));
  if (!files) return false;
  const view = state.view!, input: SendInput = { projectId: view.project.id, taskId: state.taskId, text, agent: state.agent, page: seen.page, ...(files.length && { files }) };
  const r = await attempt(() => call('send', input));
  if (!r) return false;
  set({ side: 'new', files: state.files.filter((f) => !sent.includes(f)) });
  if (state.taskId !== r.taskId) await openTask(r.taskId);
  return true;
}
