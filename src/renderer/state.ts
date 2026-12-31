import { useSyncExternalStore } from 'react';
import type { Bridge } from '../preload/index.ts';
import type { AgentInfo, AgentName, EngineApi, Message, Picked, Project, ProjectView, SendInput, Side } from '../shared/types.ts';

declare global { interface Window { waylo: Bridge } }

export interface State {
  loaded: boolean;
  projects: Project[];
  /** 新建项目时默认放在哪里 */
  place: string;
  agents: AgentInfo[];
  opening?: string;
  view?: ProjectView;
  /** 预览窗口默认关闭，点对话里的链接才打开 */
  panel?: { pane?: 'hist' | 'tech' };
  /** 选中的任务；没有时显示“这次想做什么” */
  taskId?: string;
  messages: Message[];
  side: Side;
  reload: Record<Side, number>;
  agent?: AgentName;
  picked?: Picked;
  picking: boolean;
  /** 粘贴或拖进来、还没发出去的文件 */
  files: File[];
  toast?: string;
}
let state: State = { loaded: false, projects: [], place: '', agents: [], messages: [], side: 'now', reload: { now: 0, new: 0 }, picking: false, files: [] };
const subs = new Set<() => void>();
export const get = () => state;
export function set(change: Partial<State>) { state = { ...state, ...change }; subs.forEach((f) => f()); }
export const useStore = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, get);

/** 用户在预览里看的页面。变化很频繁，不需要重画界面。 */
export const seen = { page: '/' };

let timer: number | undefined;
export function toast(text: string) { set({ toast: text }); clearTimeout(timer); timer = window.setTimeout(() => set({ toast: undefined }), 4500); }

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
  else if (e.type === 'view') { if (e.view.project.id === v?.project.id) set({ view: e.view }); }
  else if (e.type === 'task') {
    if (v?.project.id !== e.task.projectId) return;
    const old = v.tasks.find((t) => t.id === e.task.id);
    if (e.task.id === state.taskId && old?.status === 'running' && e.task.status !== 'running' && e.task.status !== 'waiting') set({ side: 'now' });
    set({ view: { ...v, tasks: [e.task, ...v.tasks.filter((t) => t.id !== e.task.id)] } });
  } else if (e.type === 'message') {
    if (e.message.taskId !== state.taskId) return;
    const i = state.messages.findIndex((m) => m.id === e.message.id);
    set({ messages: i < 0 ? [...state.messages, e.message] : state.messages.with(i, e.message) });
  } else if (e.type === 'preview') {
    if (v?.project.id !== e.projectId) return;
    set({ view: { ...v, previews: v.previews.map((p) => (p.side === e.preview.side ? e.preview : p)) } });
  } else if (e.type === 'open') { if (e.projectId === v?.project.id && e.taskId !== state.taskId) void openTask(e.taskId); }
  else if (e.projectId === v?.project.id) set({ reload: { ...state.reload, [e.side]: state.reload[e.side] + 1 } });
});

export async function start() {
  const r = await attempt(() => call('init'));
  if (r) set({ ...r, loaded: true });
}
/** 只从列表移除，文件和记录都还在 */
export async function removeProject(p: Project) {
  const r = await attempt(async () => { await call('removeProject', p.id); return call('init'); });
  if (r) { set(r); toast(`“${p.name}”已从列表移除，电脑上的文件还在。重新打开这个文件夹，记录也会回来`); }
}
/** 新建成功返回 true */
export async function createProject(name: string, place: string): Promise<boolean> { return enter(`${place}/${name}`, () => call('createProject', name, place)); }
export async function openProject(path: string) { await enter(path, () => call('openProject', path)); }
async function enter(path: string, open: () => Promise<ProjectView>): Promise<boolean> {
  if (state.opening) return false;
  set({ opening: path }); seen.page = '/';
  const view = await attempt(open);
  set({ opening: undefined, ...(view && { view, panel: undefined, taskId: undefined, messages: [], side: 'now' as const, picked: undefined, picking: false, files: [] }) });
  return !!view;
}
export async function pickFolder() { const path = await window.waylo.pickFolder(); if (path) await openProject(path); }
export async function goStart() { if (state.panel) closePanel(); set({ view: undefined, taskId: undefined, messages: [] }); const r = await attempt(() => call('init')); if (r) set(r); }
export async function openTask(id?: string) {
  set({ taskId: id, messages: [], side: state.view?.tasks.find((t) => t.id === id && (t.status === 'running' || t.status === 'waiting')) ? 'new' : 'now', picked: undefined, picking: false });
  if (!id) return;
  const messages = await attempt(() => call('messages', id));
  if (messages && state.taskId === id) set({ messages });
}
export function openPanel(o: { side?: Side; pane?: 'hist' | 'tech' } = {}) { set({ panel: { pane: o.pane }, ...(o.side && { side: o.side }) }); }
export function closePanel() { set({ panel: undefined, picking: false }); void attempt(() => call('closePreview', state.view!.project.id)); }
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
  const view = state.view!, input: SendInput = { projectId: view.project.id, taskId: state.taskId, text, picked: state.picked, agent: state.agent, page: seen.page, ...(files.length && { files }) };
  const r = await attempt(() => call('send', input));
  if (!r) return false;
  set({ picked: undefined, picking: false, side: 'new', files: state.files.filter((f) => !sent.includes(f)) });
  if (state.taskId !== r.taskId) await openTask(r.taskId);
  return true;
}
