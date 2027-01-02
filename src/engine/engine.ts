import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { FREE } from '../shared/types.ts';
import type { AgentInfo, AgentName, Attached, Choice, DiffFile, EngineApi, EngineEvent, Item, Library, Message, MessageBody, PageCheck, PageResult, ModelInfo, PreviewState, Project, Way, ProjectView, Row, SendInput, Settings, Side, FlowDef, FlowInfo, Task, WalkCheck, WalkResult, WalkStep, Where } from '../shared/types.ts';
import { NeedLogin, type Agent, type AgentProvider, type ToolCall } from './agent.ts';
import { copyDef, listDefs, readDef, resetDef, writeDef } from './defs.ts';
import { detect, installArgs, scriptArgs, type Recipe } from './detect.ts';
import { branchOf, git, GitError, here, setupGit } from './git.ts';
import { changedAt, isDoc, isLook, planText, scan } from './library.ts';
import { Busy, checkApp, fetchElectron, openApp } from './desktop.ts';
import { startPreview, type Preview } from './preview.ts';
import { run } from './proc.ts';
import { keepFiles, pictures, place } from './files.ts';
import { Flows } from './flow.ts';
import { ANSWER, PLAN_AGAIN, chatPrompt, firstPrompt, fixPrompt, freePrompt, morePrompt, nextPrompt, parse, type Answer } from './prompts.ts';
import { Store } from './store.ts';
import { needTool } from './tools.ts';
import { Conflict, Unsaved, Workspace, archive, begin, blank, diffOf, goBack, needsOf, since } from './workspace.ts';

export interface Host {
  emit(event: EngineEvent): void;
  /** 在看不见的窗口里打开页面检查 */
  checkPage(check: PageCheck): Promise<PageResult>;
  /** 在看不见的窗口里按步骤操作 */
  walkPage(check: WalkCheck): Promise<WalkResult>;
}
type Async<T> = { [K in keyof T]: T[K] extends (...a: infer A) => infer R ? (...a: A) => Promise<R> : never };

const KEEP = '存成一个版本，只保存在这台电脑上';
const MAX_FIX = 2, IDLE = 5 * 60_000;
const LATER = /^(?:我|我们)?(?:以后|将来|有空|下次)(?:再|想|要|可以|能|的话|，|,)*/;
/** 一看就是要改界面的话，省掉先判断的一轮；其余的先只看不改，由 AI 判断 */
const DIRECT = /直接(?:做|改)|只是小改|^(?:请|麻烦|帮我|给我)*(?:把|将).+|改成|改为|换成|(?:大|小|宽|窄|粗|细|高|矮|深|浅|亮|暗)一?点/;
const TALK = /[?？]|吗|呢|什么|怎么|为何|多少|几[个门条页种]|哪|能不能|可不可以|是不是|别动|别改|不要动|先不|讨论|建议|觉得|想法|方案/;
/** 停下后说“继续”：接着做刚才的事 */
const AGAIN = /^(?:请|麻烦)?你?(?:继续|接着|重新|再)(?:做|改|走|来|试)?(?:一?[次遍下])?吧?[。.！!]?$/;
/** “其他的都不要动”是在说改动的范围，不是先别动手 */
const SCOPE = /(?:其他|其它|其余|别的|剩下|另外)[^，。,.；;！!？?\n]{0,10}?(?:不要|别|不用|不能|不)(?:再|去|乱)?(?:动|改|变)[^，。,.；;！!？?\n]{0,4}/g;
const direct = (text: string) => { const t = text.replace(SCOPE, ''); return DIRECT.test(t) && !TALK.test(t); };
const AGENTS: AgentName[] = ['Claude', 'Codex'];

type Step = 'chat' | 'do' | 'auto' | 'save';
type Act = Extract<Message, { kind: 'act' }>;
export type Ask = { title: string; text: string; login?: AgentName; side?: Side; steps?: { text: string; self?: boolean }[]; choices: Choice[] };

/** 正在处理的一句话：先看是不是要改，要改时再动手、检查、合并 */
export interface Run {
  /** 副本的名字。流程中插入的小改用单独的副本。 */
  key: string;
  task: Task; input: SendInput; stop: AbortController; next: Step;
  /** 正在改这个项目。只看不改时不占用，同一个项目的其他会话可以同时改 */
  holds?: boolean;
  /** 进行中又补充的话，还没有处理；说过的都会处理 */
  more?: More[];
  /** 已经看到、下一次交给 AI 时要带上的补充 */
  add?: string; added?: boolean;
  /** 只看不改时用的 agent */
  chat?: Agent;
  /** 对话里“正在改”那一行，以及已经做完的部分 */
  act?: Act; log: Row[]; label?: { who: AgentName | 'Waylo'; title: string };
  /** 动手后发现不是小改，回到对话里给方案 */
  big?: boolean;
  /** 等用户决定时又说了话：如果只是提问，回答后接着等这个决定 */
  back?: Ask;
  tries: number; title: string; did: string[];
  /** 改之前的页面，用来区分原来就有的问题 */
  before?: Promise<PageResult | undefined>;
  after?: string;
  /** 在修一个问题：怎样操作能看出修好了，以及操作的结果 */
  fix?: Fix;
  /** 用户看过原因后，同意用上较大的改动 */
  agreed: boolean;
  /** 用户同意把自己没存档的改动存成一个版本 */
  keep?: boolean;
}
/** ok：改之前做不到，改之后做到了；bad：改之后还是做不到；unsure：没法确认，要请用户试。said：写进结果里的说明 */
interface Fix { steps?: WalkStep[]; state?: 'ok' | 'bad' | 'unsure'; said?: string; /** 已经请 AI 重写过一次步骤 */ asked?: boolean }
interface More { text: string; id?: string }
/** 排队的改动。go 开始做；run 是还没动手的要求，流程和方案没有 */
interface Waiting { task: Task; whole: boolean; note: string; run?: Run; go(): void }
/** 任务的工作区和 agent。空闲一段时间后关掉。 */
export interface Desk { projectId: string; ws: Workspace; ready: boolean; agent?: Agent; idle?: NodeJS.Timeout; /** 用户在这份副本里试用过应用，应用可能留下了文件 */ tried?: boolean }
/** 只看不改的会话。连续聊天时接着用同一个，AI 记得刚才看过和说过的。空闲一段时间后关掉。 */
interface Chat { agent: Agent; dir: string; /** 打开时的模型等选项，改了就要重新打开 */ set: string; /** 已经告诉过它的消息，和当时用户选了什么 */ knows?: Map<string, string | undefined>; /** 它自己上次的回答 */ said?: string; idle?: NodeJS.Timeout }
interface Shown { dir: string; state: PreviewState; preview?: Preview; starting?: Promise<Preview | undefined>; stop: AbortController }

const pick = (m: Message) => ('picked' in m ? m.picked : undefined);

export class Stopped extends Error { override message = '做到一半自己停下了'; }
export class SetupError extends Error {}

export class Engine implements Async<EngineApi> {
  // 没有写 private 的成员，也给开发流程（flow.ts）使用
  readonly store: Store;
  private flows = new Flows(this);
  private agents: AgentInfo[] = AGENTS.map((name) => ({ name, status: 'checking' }));
  desks = new Map<string, Desk>();
  /** 正在删的副本。删完之前不能在同一个位置建新的 */
  private dropping = new Map<string, Promise<void>>();
  private shown = new Map<string, Shown>();
  /** 侧面板里打开的原型 */
  private looks = new Map<string, Promise<Preview>>();
  /** 正在进行的会话。不同项目、只看不改的可以同时有 */
  runs = new Map<string, Run>();
  private queue: Waiting[] = [];
  private lists = new Map<AgentName, ModelInfo[]>();
  /** 等用户决定的改动 */
  private held = new Map<string, Run>();
  private asks = new Map<string, Ask>();
  private locks = new Map<string, Promise<unknown>>();
  /** 空闲的聊天会话，最多留一个，少占内存。正在用的不在这里 */
  private chats = new Map<string, Chat>();
  closing = false;
  /** 预览窗口开着的项目 */
  private watching = new Set<string>();
  /** 副本正在改之前、改之后之间切换：预览等它换回来再打开，不然会启动错误的版本 */
  private swaps = new Map<string, Promise<void>>();
  private installs = new Map<string, Promise<void>>();
  private quit = new AbortController();

  constructor(private dataDir: string, readonly provider: AgentProvider, readonly host: Host) {
    mkdirSync(dataDir, { recursive: true }); setupGit(dataDir);
    this.store = new Store(join(dataDir, 'waylo.db'));
    const free = join(dataDir, 'free'); mkdirSync(free, { recursive: true });
    this.store.saveProject({ id: FREE, path: free, name: '', kind: 'other', openedAt: 0 });
    // 开发流程的副本要留着接着用，其他的都清掉
    const work = join(dataDir, 'work'), keep = this.flows.restore();
    if (existsSync(work)) for (const d of readdirSync(work)) if (!keep.includes(d)) { try { rmSync(join(work, d), { recursive: true, force: true }); } catch (e) { console.error('[副本] 没有删掉', e); } } // 删不掉也要能打开
    // 上次退出时没做完的任务：副本已经清掉，正式项目没有动过，可以重新开始
    for (const t of this.store.allTasks()) if (!keep.includes(t.id) && ['running', 'waiting', 'queued'].includes(t.status)) {
      const all = this.store.messages(t.id), ask = all.findLast((m) => m.kind === 'ask' && !m.picked && !m.back);
      for (const m of all) if (m.kind === 'act' && m.live) this.store.saveMessage({ ...m, live: false, title: '没有做完' }); else if (m.kind === 'queue' && !m.over) this.store.saveMessage({ ...m, over: true });
      // 确认过的方案还没轮到：回到等用户点“按这个开始”
      if (t.status === 'queued' && all.some((m) => m.kind === 'plan' && !m.picked)) { this.store.saveTask({ ...t, status: 'waiting' }); continue; }
      if (t.status === 'waiting' && !ask) continue; // 只是在等用户回答问题
      if (ask?.kind === 'ask') this.store.saveMessage({ ...ask, picked: '-' });
      this.store.saveMessage({ kind: 'say', text: '上次没有做完就关闭了，你的项目没有受影响。', id: randomUUID(), taskId: t.id });
      this.store.saveTask({ ...t, status: 'stopped', stage: -1, stages: [] });
    }
  }

  // ---------- 项目 ----------
  async init() {
    void this.refreshAgents(); const all = this.store.projects(), made = all.find((p) => p.made);
    const projects = all.filter((p) => p.id !== FREE && !p.removed && existsSync(p.path));
    return { projects, tasks: [this.project(FREE), ...projects].flatMap((p) => this.store.tasks(p.id)), agents: this.agents, settings: this.store.settings(), place: made && existsSync(dirname(made.path)) ? dirname(made.path) : join(homedir(), 'Waylo') };
  }

  async refreshAgents() {
    await Promise.all(AGENTS.map(async (name) => {
      const status = await this.provider.check(name).catch(() => 'broken' as const);
      this.agent(name, { status, ...(status === 'ready' && { said: undefined }) });
    }));
  }
  private agent(name: AgentName, change: Partial<AgentInfo>) { this.agents = this.agents.map((a) => (a.name === name ? { ...a, ...change } : a)); this.host.emit({ type: 'agents', agents: this.agents }); }
  private setups = new Map<AgentName, AbortController>();
  async setupAgent(name: AgentName, key = false): Promise<void> {
    if (!AGENTS.includes(name) || this.setups.has(name)) return;
    const stop = new AbortController(), look = () => this.provider.check(name).catch(() => 'broken' as const); this.setups.set(name, stop);
    try {
      let status = await look();
      if (status === 'missing' || status === 'broken') { this.agent(name, { status, doing: 'install', said: undefined }); await this.provider.install(name, stop.signal); status = await look(); }
      if (status === 'login') { this.agent(name, { status, doing: 'login', said: undefined }); await this.provider.login(name, key, stop.signal); status = await look(); }
      this.agent(name, { status, said: status === 'ready' ? undefined : status === 'login' ? '还没有登录成功，可以再试一次。' : '装好了，但是启动不了。可以重新打开 Waylo 再试。' });
    } catch (e) { if (!stop.signal.aborted) this.agent(name, { said: e instanceof Error ? e.message : String(e) }); }
    finally { this.setups.delete(name); if (!this.closing) { this.agent(name, { doing: undefined }); } }
  }
  async cancelSetup(name: AgentName): Promise<void> { this.setups.get(name)?.abort(); }

  async openProject(path: string): Promise<ProjectView> {
    const dir = realpathSync(path), recipe = detect(dir), old = this.store.projectAt(dir);
    await needsOf(dir, recipe);
    const project: Project = { id: old?.id ?? randomUUID(), path: dir, name: basename(dir), kind: recipe.kind, openedAt: Date.now(), ...(old?.made && { made: true }) };
    this.store.saveProject(project);
    return this.enter(project.id);
  }
  async openFree(): Promise<ProjectView> { return this.enter(FREE); }
  /** 换到另一个项目：别的项目的预览没有人看了 */
  private enter(projectId: string): Promise<ProjectView> {
    for (const [key, s] of [...this.shown]) if (!s.state.own && !key.startsWith(projectId) && !this.at(key.split(':')[0]!)) void this.hide(key);
    for (const key of [...this.looks.keys()]) if (!key.startsWith(projectId)) void this.shut(key);
    this.watching.clear(); return this.view(projectId);
  }

  async createProject(name: string, place: string): Promise<ProjectView> {
    const n = name.trim();
    if (!n) throw new Error('先给项目起个名字');
    if (/[\\/:*?"<>|\p{Cc}]/u.test(n) || /^\.|\.$/.test(n) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n)) throw new Error('名字里不能有 / \\ : * ? " < > |，也不能用点开头或结尾');
    if (n.length > 60) throw new Error('名字太长了，最多 60 个字');
    const dir = join(place, n), had = existsSync(dir);
    if (had && !empty(dir)) throw new Error(`这个位置已经有“${n}”了，换个名字，或者直接打开它`);
    try { mkdirSync(dir, { recursive: true }); await begin(dir); } catch (e) {
      if (!had) rmSync(dir, { recursive: true, force: true });
      throw /EACCES|EPERM|EROFS/.test(String(e)) ? new Error('这个位置不能新建文件夹，换一个位置试试') : e;
    }
    const { project } = await this.openProject(dir);
    this.store.saveProject({ ...project, made: true });
    if (!this.store.versions(project.id).length) this.addVersion(project.id, await git(dir, 'rev-parse', 'HEAD'), '新建项目', []);
    return this.view(project.id);
  }

  async removeProject(projectId: string): Promise<void> {
    const p = this.project(projectId), mine = (r: { task: Task }) => r.task.projectId === projectId, busy = [...this.runs.values(), ...this.queue].find(mine), held = [...this.held.values()].find(mine);
    if (busy) throw new Error(`“${busy.task.title}”还在进行，停下或做完后再移除`);
    if (held) throw new Error(`“${held.task.title}”在等你决定，处理完再移除`);
    this.store.saveProject({ ...p, removed: true }); for (const side of ['now', 'new']) void this.hide(`${projectId}:${side}`); void this.endChats((c) => c.dir === p.path); this.watching.delete(projectId); this.relax(projectId);
  }

  /** 安装项目运行需要的组件。预览和任务可能同时用到，只装一次；停下任务不会打断它。 */
  private install(p: Project): Promise<void> {
    if (this.closing) return Promise.reject(new Stopped());
    const old = this.installs.get(p.id); if (old) return old;
    const go = this.lock(p.id, async () => {
      const recipe = detect(p.path), before = await needsOf(p.path, recipe); if (!before.install) return;
      let out = ''; await needTool(recipe.manager, this.quit.signal).catch((e: Error) => { throw new SetupError(e.message); });
      for (const args of installArgs(p.path, recipe.manager)) {
        const r = await run(recipe.manager, args, p.path, { timeout: 10 * 60_000, signal: this.quit.signal });
        out = r.out; if (this.closing) break;
        if (!r.ok) continue;
        if (recipe.kind === 'desktop') { const bad = await fetchElectron(p.path, this.quit.signal); if (bad) { out = bad; continue; } }
        // 安装更新了锁定文件时单独存好，不和用户自己的改动混在一起
        if (!before.archive && !before.unsaved.length && (await needsOf(p.path, recipe)).unsaved.length) await this.keep(p, '更新组件清单');
        return;
      }
      // 装了一半的不留下，否则下次会以为已经装好
      rmSync(join(p.path, 'node_modules'), { recursive: true, force: true });
      throw new SetupError(out.trim().slice(-800));
    }).finally(() => this.installs.delete(p.id));
    this.installs.set(p.id, go); return go;
  }
  async keep(p: Project, name?: string) {
    await archive(p.path, name);
    if (this.store.versions(p.id).length) this.addVersion(p.id, await git(p.path, 'rev-parse', 'HEAD'), name ?? '你自己做的改动', this.live(p.id));
  }

  project(id: string): Project { const p = this.store.project(id); if (!p) throw new Error('没有找到这个项目'); return p; }
  async where(projectId: string): Promise<Where> {
    return branchOf(this.project(projectId).path);
  }
  private live(projectId: string): string[] { return this.store.versions(projectId)[0]?.live ?? []; }

  private async view(projectId: string): Promise<ProjectView> {
    const project = this.project(projectId);
    return {
      project, tasks: this.store.tasks(projectId), later: this.store.later(projectId),
      live: this.live(projectId),
      previews: (['now', 'new'] as const).map((side) => this.shown.get(`${projectId}:${side}`)?.state ?? { side, status: 'off', url: '' }),
      ways: this.ways(projectId), blank: this.blank(projectId), fresh: !!this.newDir(projectId),
    };
  }
  /** 现在的版本和新版本各自怎样试用 */
  private ways(projectId: string): ProjectView['ways'] {
    // 副本还在准备时文件不全，先按项目现在的样子算
    const dir = this.newDir(projectId), wait = [...this.desks.values()].some((d) => d.ws.dir === dir && !d.ready), r = dir ? detect(wait ? this.project(projectId).path : dir) : undefined, now = projectId === FREE ? undefined : detect(this.project(projectId).path);
    const way = (x?: Recipe): Way | undefined => (x?.app ? 'window' : x?.dev ? 'page' : undefined);
    return { now: way(now), new: way(r) ?? (r && r.kind !== 'desktop' ? 'page' : undefined) };
  }
  blank(projectId: string): boolean { if (projectId === FREE) return false; try { return blank(this.project(projectId).path); } catch { return false; } }
  async pushView(projectId: string) { this.host.emit({ type: 'view', view: await this.view(projectId) }); }
  private addVersion(projectId: string, commit: string, name: string, live: string[]) { this.store.addVersion(projectId, commit, name, live); }

  /** 对同一个正式项目的写入一个接一个做 */
  lock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const p = (this.locks.get(id) ?? Promise.resolve()).catch(() => {}).then(fn);
    this.locks.set(id, p.catch(() => {})); return p;
  }

  // ---------- 预览 ----------
  async openPreview(projectId: string, side: Side, again = false) {
    this.watching.add(projectId); if (side === 'new') await this.swaps.get(projectId); if (!this.watching.has(projectId)) return;
    if (again) await this.hide(`${projectId}:${side}`);
    void this.show(projectId, side);
  }
  async closePreview(projectId: string) { this.watching.delete(projectId); this.relax(projectId); for (const key of [...this.looks.keys()]) if (key.startsWith(projectId)) void this.shut(key); }
  /** 没有人看、也没有任务要用时，关掉预览，省下内存 */
  relax(projectId: string) {
    if (this.watching.has(projectId) || this.busy(projectId).length) return;
    for (const side of ['now', 'new']) { const key = `${projectId}:${side}`; if (!this.shown.get(key)?.state.own) void this.hide(key); } // 桌面应用的窗口由用户自己关
  }

  /** 在应用自己的窗口里打开。两个版本的窗口看起来一样，所以一次只开一个 */
  async openApp(projectId: string, side: Side, again = false) {
    const key = `${projectId}:${side}`, s = this.shown.get(key);
    if (s?.preview && !again && !s.state.stale) { s.preview.front?.(); return; }
    if (s?.starting && !again) return;
    await Promise.all([this.hide(key), this.hide(`${projectId}:${side === 'now' ? 'new' : 'now'}`)]);
    const d = side === 'new' ? [...this.desks.values()].find((x) => x.ws.dir === this.newDir(projectId)) : undefined;
    if (d && !this.at(projectId)) d.tried = true;
    void this.show(projectId, side, true);
  }
  async closeApp(projectId: string, side: Side) { await this.hide(`${projectId}:${side}`); }
  /** 接着改之前，关掉正在试用的窗口，去掉它在副本里留下的文件 */
  async tidy(d: Desk) { if (!d.tried) return; d.tried = false; await this.hide(`${d.projectId}:new`); await d.ws.enforce(false); }

  /** own：用户要求打开应用自己的窗口。没有要求时不打开，免得突然弹出来 */
  private show(projectId: string, side: Side, own = false): Promise<Preview | undefined> {
    const key = `${projectId}:${side}`, old = this.shown.get(key);
    if (this.closing) return Promise.resolve(undefined); // 退出时界面还开着，可能又要求打开预览
    const project = this.project(projectId), dir = side === 'now' ? project.path : this.newDir(projectId);
    if (!dir) return Promise.resolve(undefined);
    const recipe = detect(dir), seed = dir === this.protoDir(this.flows.active(projectId)?.taskId ?? '-') ? project.path + ':原型' : project.path; // 原型用另一个地址，不和应用共用数据
    if (own ? !recipe.app : !recipe.dev) return Promise.resolve(undefined);
    if (old?.dir === dir && (old.starting || old.preview)) return old.starting ?? Promise.resolve(old.preview);
    if (old) void this.hide(key); // 换成了另一份副本
    const s: Shown = { dir, state: { side, status: 'starting', url: '', ...(own && { own }) }, stop: new AbortController() };
    const set = (state: PreviewState) => { s.state = state; if (this.shown.get(key) === s) this.host.emit({ type: 'preview', projectId, preview: state }); };
    this.shown.set(key, s); set(s.state);
    s.starting = (recipe.dev === 'static' ? Promise.resolve() : needTool(recipe.manager, s.stop.signal)).then(() => (side === 'now' ? this.install(project) : undefined)).then(() => (own ? openApp({ dir, recipe, home: this.dataDir, signal: s.stop.signal, ...(side === 'new' && { data: this.trialDir(projectId) }) }) : startPreview(dir, recipe, seed, side === 'now' ? 0 : 1, s.stop.signal))).then((p) => {
      s.preview = p; s.starting = undefined;
      set({ side, status: 'up', url: p.url, ...(own && { own }) });
      p.onExit((bad) => { if (s.preview) { s.preview = undefined; set({ side, status: bad ? 'failed' : 'off', url: '', ...(own && { own }), ...(bad && { detail: bad }) }); } }); return p;
    }, (e: Error) => { s.starting = undefined; if (!s.stop.signal.aborted) set({ side, status: 'failed', url: '', detail: e.message, ...(own && { own }) }); return undefined; });
    return s.starting;
  }
  async hide(key: string) {
    const s = this.shown.get(key); if (!s) return;
    this.shown.delete(key); s.stop.abort();
    const [projectId, side] = key.split(':') as [string, Side];
    this.host.emit({ type: 'preview', projectId, preview: { side, status: 'off', url: '' } });
    const p = s.preview ?? await s.starting; s.preview = undefined; await p?.stop();
  }
  /** 试用桌面应用的新版本时，用单独的一份数据，不动用户平时的内容 */
  private trialDir(projectId: string): string { const dir = join(this.dataDir, 'apps', projectId); mkdirSync(dir, { recursive: true }); return dir; }
  /** 在后台启动桌面应用看一遍，窗口不显示 */
  private async inspect(projectId: string, dir: string, signal?: AbortSignal): Promise<PageResult | undefined> {
    const stop = signal ? AbortSignal.any([signal, this.quit.signal]) : this.quit.signal, recipe = detect(dir); if (!recipe.app || stop.aborted) return undefined;
    try {
      await this.hide(`${projectId}:new`); // 正在试用的是上一个版本，关掉
      await needTool(recipe.manager, stop); return await checkApp({ dir, recipe, home: this.dataDir, signal: stop });
    } catch (e) { return stop.aborted ? undefined : { opened: false, errors: [], overflow: false, [e instanceof Busy ? 'skip' : 'detail']: e instanceof Error ? e.message : String(e) }; }
  }
  /** 还没用上的新版本在哪里：小改的副本、流程的副本，或者正在看的原型 */
  private newDir(projectId: string): string | undefined {
    const run = this.busy(projectId)[0], f = this.flows.active(projectId);
    if (run && run.key !== f?.taskId) return this.desks.get(run.key)?.ws.dir;
    if (!f) return undefined;
    if (f.step === 'proto') return existsSync(join(this.protoDir(f.taskId), 'index.html')) ? this.protoDir(f.taskId) : undefined;
    const d = this.flows.peek(f); return d?.ready && d.ws.exists() ? d.ws.dir : undefined;
  }
  /** 原型放在副本之外，不会进入项目 */
  protoDir(taskId: string): string { return join(this.dataDir, 'files', taskId, 'prototype'); }

  // ---------- 原型和文档 ----------
  async library(projectId: string): Promise<Library> {
    if (projectId === FREE) return { looks: [], docs: [] };
    const looks: Item[] = [], docs: Item[] = [], { path } = this.project(projectId);
    for (const t of this.store.tasks(projectId)) {
      const plans = this.store.messages(t.id).flatMap((m) => (m.kind === 'plan' && (!m.picked || m.picked === 'start') ? [m] : [])), at = changedAt(join(this.protoDir(t.id), 'index.html'));
      // 定过新方案的，旧方案做到一半就不用了，但已经用上的部分还是照它做的，所以都留着
      for (const m of plans) docs.push({ id: `plan:${m.id}`, name: m.plan.title, at: m.at ?? t.updatedAt, taskId: t.id, ...(!m.picked && { open: true }) });
      if (at) looks.push({ id: `task:${t.id}`, name: plans.findLast((m) => m.picked)?.plan.title ?? t.title, at, taskId: t.id, ...(this.flows.of(t.id)?.step === 'proto' && { open: true }) });
    }
    const newer = (a: Item, b: Item) => b.at - a.at, found = existsSync(path) ? scan(path) : { looks: [], docs: [] };
    const own = (file: string): Item => ({ id: `file:${file}`, name: basename(file), at: changedAt(join(path, file)), file });
    return { looks: [...looks.sort(newer), ...found.looks.map(own)], docs: [...docs.sort(newer), ...found.docs.map(own)] };
  }
  async openLook(projectId: string, id: string): Promise<string> {
    const p = this.project(projectId), [kind, name] = cut(id); let dir = p.path, page = '/', key = `${projectId}:file`;
    if (this.closing) throw new Stopped();
    if (kind === 'task') {
      if (this.task(name).projectId !== projectId) throw new Error('没有找到这个原型');
      dir = this.protoDir(name); key = `${projectId}:${name}`; if (!existsSync(join(dir, 'index.html'))) throw new Error('这个原型已经不在了');
    } else { if (!isLook(name)) throw new Error('没有找到这个原型'); await this.fileAt(projectId, name); page = `/${name.split('/').map(encodeURIComponent).join('/')}`; }
    let on = this.looks.get(key);
    // 每个原型用自己的地址，不和应用共用数据
    if (!on) { on = startPreview(dir, { ...detect(dir), dev: 'static' }, `${key}:原型`, 0, this.quit.signal); this.looks.set(key, on); on.catch(() => this.looks.delete(key)); }
    return (await on).url + page;
  }
  private async shut(key: string) { const on = this.looks.get(key); this.looks.delete(key); await (await on?.catch(() => undefined))?.stop(); }
  async readDoc(projectId: string, id: string): Promise<string> {
    const [kind, name] = cut(id);
    if (kind === 'plan') { const m = this.store.message(name); if (m?.kind !== 'plan' || this.task(m.taskId).projectId !== projectId) throw new Error('这个方案已经不在了'); return planText(m.plan); }
    if (!isDoc(name)) throw new Error('这种文件不能在这里看');
    const path = await this.fileAt(projectId, name); if (statSync(path).size > 1024 * 1024) throw new Error('这个文件太大了，请用别的软件打开');
    return readFileSync(path, 'utf8');
  }

  // ---------- 任务和消息 ----------
  /** 正在改这个项目的会话 */
  at(projectId: string): Run | undefined { return [...this.runs.values()].find((r) => r.holds && r.task.projectId === projectId); }
  /** 正在改，或者改好了等用户决定的 */
  private busy(projectId: string): Run[] { return [...this.runs.values(), ...this.held.values()].filter((r) => r.holds && r.task.projectId === projectId); }
  /** 同一个项目一次只做一个改动，这样不会互相覆盖。返回要等的那个会话的名字。whole：要开始一整个流程 */
  private blocker(task: Task, whole = false): string | undefined {
    const run = this.busy(task.projectId).find((r) => r.task.id !== task.id); if (run) return run.task.title;
    const f = this.flows.active(task.projectId);
    return f && f.taskId !== task.id && (whole || f.status === 'active') ? f.plan.title : undefined;
  }
  /** 轮不到时排队，返回 true。前一个结束后自动开始 */
  enqueue(task: Task, go: () => void, o: { run?: Run; whole?: boolean } = {}): boolean {
    const name = this.blocker(task, o.whole); if (!name) return false;
    for (const m of o.run?.more?.splice(0) ?? []) { o.run!.input = joined(o.run!.input, m); this.sees([m], 'queue'); }
    this.runs.delete(task.id); const note = this.post(task.id, { kind: 'queue', name });
    this.queue.push({ task, whole: !!o.whole, note: note.id, run: o.run, go }); this.set(task, { status: 'queued' }); return true;
  }
  leave(taskId: string): Waiting | undefined {
    const i = this.queue.findIndex((w) => w.task.id === taskId); if (i < 0) return undefined;
    const [w] = this.queue.splice(i, 1), m = this.store.messages(taskId).find((x) => x.id === w!.note);
    if (m?.kind === 'queue') this.put({ ...m, over: true });
    return w;
  }
  /** 有改动结束或停下时，看看轮到谁 */
  pump(projectId: string) {
    if (this.closing) return;
    for (const w of this.queue.filter((x) => x.task.projectId === projectId)) if (!this.blocker(w.task, w.whole)) {
      this.leave(w.task.id); this.sees(this.store.messages(w.task.id).flatMap((m) => (m.kind === 'me' && m.seen === 'queue' ? [{ id: m.id }] : [])), 'seen'); w.go();
    }
  }
  private sees(list: { id?: string }[], seen: 'seen' | 'queue' = 'seen') { for (const { id } of list) { const m = id && this.store.message(id); if (m && m.kind === 'me') this.put({ ...m, seen }); } }

  async messages(taskId: string) { return this.store.messages(taskId); }
  post<K extends MessageBody['kind']>(taskId: string, body: Extract<MessageBody, { kind: K }>): Extract<Message, { kind: K }> { const m = { ...body, id: randomUUID(), taskId, at: Date.now() } as Message; this.put(m); return m as Extract<Message, { kind: K }>; }
  put(m: Message) { this.store.saveMessage(m); this.host.emit({ type: 'message', message: m }); }
  set(t: Task, change: Partial<Task>) { const now = this.store.task(t.id); if (now?.named && !change.named) delete change.title; Object.assign(t, now, change, { updatedAt: Date.now() }); this.store.saveTask(t); this.host.emit({ type: 'task', task: { ...t } }); }
  task(id: string): Task { const t = this.store.task(id); if (!t) throw new Error('没有找到这个会话'); return t; }

  /** 这个任务里用户给过的文件。last 为 true 时只要最近一句话带的 */
  files(taskId: string, last = false): Attached[] { const all = this.store.messages(taskId).flatMap((m) => (m.kind === 'me' ? [m.files ?? []] : [])); return last ? all.at(-1) ?? [] : all.flat().slice(-10); }

  async renameTask(taskId: string, title: string) {
    const t = this.task(taskId), name = title.trim().replace(/\s+/g, ' ').slice(0, 40); if (!name) throw new Error('还没有写名字');
    // 不改时间，列表里的位置不变
    const next = { ...t, title: name, named: true }; this.store.saveTask(next); this.host.emit({ type: 'task', task: next });
    const run = this.runs.get(taskId) ?? this.held.get(taskId); if (run) Object.assign(run.task, { title: name, named: true });
  }
  async removeTask(taskId: string) {
    const t = this.task(taskId);
    if (this.flows.of(taskId)) throw new Error('它的开发流程还没有结束，做完或放弃后再删除');
    if (this.runs.has(taskId) || t.status === 'running' || t.status === 'queued') throw new Error('还在进行，停下后再删除');
    if (this.held.has(taskId)) throw new Error('有一处改动在等你决定，处理完再删除');
    await this.endChats((_, id) => id === taskId); await this.dropDesk(taskId); await this.shut(`${t.projectId}:${taskId}`); this.store.removeTask(taskId); rmSync(join(this.dataDir, 'files', taskId), { recursive: true, force: true });
    this.host.emit({ type: 'gone', taskId });
  }

  async send({ files: uploads, ...input }: SendInput): Promise<{ taskId: string }> {
    const text = input.text.trim() || (uploads?.length ? '看一下我附上的文件' : ''), project = this.project(input.projectId);
    if (!text) throw new Error('还没有写内容');
    const keep = (taskId: string) => { const f = keepFiles(join(this.dataDir, 'files', taskId), uploads); return f.length ? f : undefined; };
    if (LATER.test(text) && project.id !== FREE) {
      this.store.addLater(project.id, text.replace(LATER, '').replace(/[。.]$/, '') || text);
      const t = input.taskId ? this.task(input.taskId) : this.newTask(project.id, text, this.pickAgent(input.agent));
      this.post(t.id, { kind: 'me', text, files: keep(t.id) }); this.post(t.id, { kind: 'say', text: '记到“以后再说”了，这次不会动它。想做的时候，在左边点一下就行。' });
      if (!input.taskId) this.set(t, { status: 'done' });
      await this.pushView(project.id); return { taskId: t.id };
    }
    const flow = input.taskId ? this.flows.of(input.taskId) : undefined;
    if (flow?.status === 'paused' && AGAIN.test(text) && !uploads?.length) { this.post(flow.taskId, { kind: 'me', text }); await this.flows.resume(flow.taskId); return { taskId: flow.taskId }; }
    if (flow) { this.flows.say(flow, { ...input, text }, keep(flow.taskId)); return { taskId: flow.taskId }; }
    const live = input.taskId ? this.runs.get(input.taskId) : undefined, line = input.taskId ? this.queue.find((w) => w.task.id === input.taskId) : undefined;
    // 正在做，或者还在排队：先收下，做完手上这一步就看
    if (live || line?.run) {
      const id = input.taskId!, files = keep(id), m = this.post(id, { kind: 'me', text, files, seen: live ? 'wait' : 'queue' });
      if (live) (live.more ??= []).push({ text, id: m.id }); else line!.run!.input = joined(line!.run!.input, { text });
      return { taskId: id };
    }
    if (line) { this.leave(line.task.id); this.set(line.task, { status: 'waiting' }); } // 方案还没轮到时又有了新想法：先回到方案
    const agent = this.pickAgent(input.agent, project), t = input.taskId ? this.task(input.taskId) : this.newTask(project.id, text, agent), files = keep(t.id);
    const redo = t.status === 'stopped' && AGAIN.test(text) ? this.unfinished(t.id) : '';
    this.post(t.id, { kind: 'me', text, files });
    this.proceed(t, { ...input, text: redo || text }, agent); return { taskId: t.id };
  }
  /** 停下前要做的事，中途补充的也算上 */
  private unfinished(taskId: string): string {
    const said = this.store.messages(taskId).filter((m) => m.kind === 'me').filter((m) => !AGAIN.test(m.text)), list = said.slice(Math.max(0, said.findLastIndex((m) => !m.seen)));
    this.sees(list.map((m) => ({ id: m.seen && m.id }))); return list.map((m) => m.text).join('\n另外：');
  }
  async placeTask(taskId: string, messageId: string, projectId: string) {
    const t = this.task(taskId), m = this.store.message(messageId), p = this.project(projectId);
    if (t.projectId !== FREE || p.id === FREE || m?.kind !== 'place' || m.taskId !== taskId || m.picked || this.runs.has(taskId)) return;
    here(p.path); const agent = this.pickAgent(m.agent, p), said = this.store.messages(taskId).findLast((x) => x.kind === 'me'); if (said?.kind !== 'me') return;
    this.put({ ...m, picked: p.name }); this.set(t, { projectId: p.id });
    this.proceed(t, { projectId: p.id, taskId, text: said.text, agent: m.agent, page: '/' }, agent);
  }
  /** 处理一句已经放进对话里的话 */
  proceed(t: Task, input: SendInput, agent: AgentName) {
    for (const m of this.store.messages(t.id)) if (m.kind === 'place' && !m.picked) this.put({ ...m, picked: '-' });
    // 等决定时又补充了新要求：在已经改好的基础上接着做
    const held = this.held.get(t.id), ready = !!this.desks.get(t.id)?.ready; this.held.delete(t.id); if (held) this.closeAsk(t.id);
    this.begin({ key: t.id, holds: held?.holds, task: t, input, stop: new AbortController(), next: ready ? 'do' : this.first(t.projectId, input.text), big: this.blank(t.projectId), log: [], back: held && ready ? this.asks.get(t.id) : undefined, tries: 0, title: held?.title ?? '', did: held?.did ?? [], fix: held?.fix, before: held?.before, agreed: false }, agent);
  }

  /** 空项目里没有东西可以小改，先说清楚要做什么 */
  private first(projectId: string, text: string): Step { return direct(text) && projectId !== FREE && !this.blank(projectId) ? 'do' : 'chat'; }
  /** 没有指定时，看流程设置里方案由谁来做 */
  private pickAgent(wanted?: AgentName, p?: Project): AgentName {
    const ready = this.ready();
    if (wanted && ready.includes(wanted)) return wanted;
    if (wanted) throw new Error(`${wanted} 现在用不了，换一个试试`);
    const own = p && existsSync(p.path) ? readDef(p.path, this.blank(p.id) ? 'new' : 'feature').def.plan.who : undefined;
    if (own && ready.includes(own)) return own;
    if (!ready[0]) throw new Error('这台电脑上还没有可以用的 AI。请先安装并登录 Claude Code 或 Codex');
    return ready[0];
  }
  private newTask(projectId: string, text: string, agent: AgentName): Task {
    const t: Task = { id: randomUUID(), projectId, title: text.length > 16 ? text.slice(0, 16) + '…' : text, status: 'done', stage: -1, stages: [], agent, updatedAt: Date.now() };
    this.set(t, {}); return t;
  }
  private closeAsk(taskId: string, picked?: string) {
    const m = this.store.messages(taskId).findLast((x) => x.kind === 'ask' && !x.picked);
    if (m?.kind === 'ask') this.put({ ...m, picked: picked ?? '-' });
  }

  private begin(run: Run, agent: AgentName) {
    this.runs.set(run.task.id, run);
    // 流程中插入的小改不影响流程的进度显示
    this.set(run.task, { status: 'running', agent, ...(run.key === run.task.id && { stage: -1, stages: [] }) });
    void this.drive(run);
  }

  /** 流程中插入的无关小改 */
  beginSmall(task: Task, input: SendInput, more: SendInput[] = []) { this.begin({ key: task.id + '.small', more: more.map(({ text }) => ({ text })), task, input, stop: new AbortController(), next: 'do', log: [], tries: 0, title: '', did: [], agreed: false }, this.pickAgent()); }
  beginPlan(task: Task, input: SendInput) { this.begin({ key: task.id, task, input, stop: new AbortController(), next: 'chat', big: true, log: [], tries: 0, title: '', did: [], agreed: false }, this.pickAgent()); }
  ready(): AgentName[] { const { off } = this.store.settings(); return this.agents.filter((a) => (a.status === 'ready' || a.status === 'checking') && !off.includes(a.name)).map((a) => a.name); }
  /** 按设置里的模型等选项打开一个 AI。taskId：把用掉的容量显示在这个会话里 */
  async openAgent(name: AgentName, dir: string, o: { readOnly?: boolean; taskId?: string } = {}): Promise<Agent> {
    const { models, personal } = this.store.settings(), a = await this.provider.open(name, dir, { readOnly: o.readOnly, model: models[name], personal });
    if (a.models.length) this.lists.set(name, a.models);
    if (o.taskId) a.onRoom = (room) => { const t = this.closing ? undefined : this.store.task(o.taskId!); if (t && t.room !== room) { this.store.saveTask({ ...t, room }); this.host.emit({ type: 'task', task: { ...t, room } }); } };
    return a;
  }
  /** 和只看不改的 AI 说一句话：能接着上次的会话就接着，不能就新开一个。hold 在使用期间拿着 AI，用来停下它。 */
  async chat(taskId: string, name: AgentName, dir: string, signal: AbortSignal | undefined, hold: (a?: Agent) => void, fn: (agent: Agent, before: Message[], again: boolean) => Promise<Answer>): Promise<Answer> {
    for (;;) {
      const { models, personal } = this.store.settings(), set = JSON.stringify([models[name], personal]), old = this.chats.get(taskId);
      if (old) { this.chats.delete(taskId); clearTimeout(old.idle); }
      const fits = old?.agent.alive && old.agent.name === name && old.dir === dir && old.set === set; if (old && !fits) await old.agent.close();
      const c: Chat = fits ? old! : { agent: await this.openAgent(name, dir, { readOnly: true, taskId }), dir, set }, { knows, said } = c; hold(c.agent);
      try {
        const all = this.store.messages(taskId).filter((m) => !(m.kind === 'me' && m.seen === 'wait')), before = this.before(taskId);
        const a = await fn(c.agent, knows ? before.filter((m) => (!knows.has(m.id) || knows.get(m.id) !== pick(m)) && !(m.kind === 'say' && m.text === said)) : before, !!knows);
        c.knows = new Map(all.map((m) => [m.id, pick(m)])); c.said = a.text; hold(); this.keepChat(taskId, c); return a;
      } catch (e) {
        hold(); await c.agent.close();
        if (!knows || this.closing || signal?.aborted || e instanceof Stopped || e instanceof NeedLogin) throw e; // 旧的会话坏了，换一个新的再说一次
      }
    }
  }
  private keepChat(taskId: string, c: Chat) {
    void this.endChats(); if (this.closing || !c.agent.alive || !this.store.task(taskId)) { void c.agent.close(); return; }
    this.chats.set(taskId, c); c.idle = setTimeout(() => void this.endChats((x) => x === c), IDLE); c.idle.unref();
  }
  async endChats(which: (c: Chat, taskId: string) => boolean = () => true): Promise<void> {
    await Promise.all([...this.chats].filter(([id, c]) => which(c, id)).map(([id, c]) => { this.chats.delete(id); clearTimeout(c.idle); return c.agent.close(); }));
  }
  async unsaved(p: Project): Promise<string[]> { return (await needsOf(p.path, detect(p.path))).unsaved; }

  async stop(taskId: string) {
    if (this.flows.of(taskId)) return this.flows.pause(taskId);
    const run = this.runs.get(taskId); if (run) return this.halt(run);
    const w = this.leave(taskId); if (!w) return;
    if (!w.run) { this.set(w.task, { status: 'waiting' }); return; } // 方案留着，可以再开始
    this.post(taskId, { kind: 'say', text: '好的，这次不做了，项目没有变化。' }); this.set(w.task, { status: 'stopped' });
  }
  async drop(taskId: string) { await this.flows.askDrop(taskId); }
  async halt(r: Run) {
    r.stop.abort(new Stopped()); await Promise.all([r.chat, this.desks.get(r.key)?.agent].map((a) => a?.cancel().catch(() => {})));
  }
  async resume(taskId: string) {
    return this.flows.resume(taskId);
  }

  // ---------- 流程 ----------
  /** 每一步的结果决定下一步；次数和顺序由这里控制，agent 不能推进 */
  private async drive(run: Run) {
    const { task } = run; let issues: string[] = [], next: Step | 'end' | 'wait' = run.next;
    try {
      here(this.project(task.projectId).path);
      while (next !== 'end' && next !== 'wait') {
        run.stop.signal.throwIfAborted(); run.next = next;
        if (next !== 'chat') {
          if (!run.holds) { if (this.enqueue(task, () => { run.holds = true; this.begin(run, task.agent); }, { run })) return; run.holds = true; }
          // 做完一步，先看这期间补充的话
          if (run.more?.length) { if (next !== 'do') issues = []; const list = run.more.splice(0); for (const m of list) run.input = joined(run.input, m); this.sees(list); run.add = list.map((m) => m.text).join('\n'); run.added = true; run.agreed = false; run.tries = 0; next = run.next = 'do'; }
        }
        if (next === 'chat') next = await this.stageChat(run);
        else if (next === 'do') next = await this.stageDo(run, issues);
        else if (next === 'auto') {
          issues = await this.stageAuto(run); const sound = !issues.length; if (sound) issues = await this.prove(run);
          if (!issues.length) next = this.weigh(run, await this.deskOf(run).ws.risk());
          else if (run.tries++ < MAX_FIX) next = 'do';
          else if (sound) {
            const risk = await this.deskOf(run).ws.risk();
            next = this.hold(run, { title: '照着操作了一遍，问题还在', text: `改了 ${MAX_FIX} 次，Waylo 操作时还是不行：\n${run.fix!.said}\n\n也可能是 Waylo 操作得不对。可以打开预览自己试一下。你的项目没有受影响。${risk ? `\n\n请留意：${risk}。` : ''}`, side: 'new', choices: [{ id: 'retry', name: '再试一次', sub: '换个思路重新修' }, { id: 'use', name: '我试过了，用上', sub: '保存成新版本，随时能回退' }, { id: 'drop', name: '不要这次改动', sub: '项目保持原样' }] });
          } else { this.finish(run, '没有改好'); next = this.hold(run, { title: '自动检查还是没有通过', text: `改了 ${MAX_FIX} 次，还有问题：${issues.join('；')}。你的项目没有受影响。`, choices: [{ id: 'retry', name: '再试一次', sub: '换个思路重新修' }, { id: 'drop', name: '不要这次改动', sub: '项目保持原样' }] }); }
        } else next = await this.stageSave(run);
      }
      if (next === 'end') { this.runs.delete(task.id); this.set(task, { status: task.status === 'waiting' ? 'waiting' : 'done' }); this.rest(run); }
    } catch (e) { await this.failed(run, e); }
    if (this.closing) return;
    // 最后一刻补充的话也不能漏：接着处理。停下的不再继续
    if (run.more?.length && !run.stop.signal.aborted && !this.failing.delete(task.id)) {
      const list = run.more.splice(0); this.sees(list);
      let input: SendInput = { ...run.input, text: list[0]!.text }; for (const m of list.slice(1)) input = joined(input, m);
      if (this.flows.of(task.id)) this.flows.say(this.flows.of(task.id)!, input, undefined, true); else this.proceed(task, input, task.agent);
    }
    this.failing.delete(task.id);
    this.relax(task.projectId); await this.pushView(task.projectId).catch(() => {});
    if (!this.runs.has(task.id) && !this.held.has(task.id)) this.flows.after(task);
    this.pump(task.projectId);
  }
  /** 出错后在等用户决定的，补充的话留到再试时一起处理 */
  private failing = new Set<string>();

  /** 更新对话里“正在改”那一行；还没有时先加上 */
  progress(run: Run, rows: Row[]) {
    run.act ??= this.post(run.task.id, { kind: 'act', who: run.label?.who ?? run.task.agent, title: run.label?.title ?? '正在改', live: true, rows: [], files: [] });
    this.put(Object.assign(run.act, { rows: [...run.log, ...rows] }));
  }
  finish(run: Run, title: string) {
    if (run.act) this.put({ ...run.act, title, live: false, rows: run.act.rows.map((r) => (r.state === 'run' ? { ...r, state: 'ok' } : r)) });
    run.act = undefined; run.log = [];
  }
  /** 这句话之前的对话 */
  before(taskId: string): Message[] { const all = this.store.messages(taskId); return all.slice(0, all.findLastIndex((m) => m.kind === 'me')); }

  /** 只看不改：直接在用户的项目里读，不存档、不装组件、不建副本。确定是小改才往下走。 */
  private async stageChat(run: Run): Promise<Step | 'end' | 'wait'> {
    const { task, input } = run, signal = run.stop.signal, dir = this.project(task.projectId).path, free = task.projectId === FREE, blank = this.blank(task.projectId), { def } = readDef(dir, blank ? 'new' : 'feature');
    const answer = await this.chat(task.id, task.agent, dir, signal, (a) => { run.chat = a; }, async (agent, before, again) => {
      const files = this.files(task.id, again), images = pictures(files);
      const ask = async (text: string) => { signal.throwIfAborted(); const r = await agent.prompt(text, { text: () => {}, tool: () => {} }, images.splice(0)); signal.throwIfAborted(); if (r.stopped) throw new Stopped(); return parse(r.text); };
      let answer = await ask(free ? freePrompt({ ...input, dir, agent: task.agent, before, again, files }) : chatPrompt({ ...input, dir, agent: task.agent, before, again, files, big: run.big, blank, note: def.plan.note, split: def.split }));
      // 有时只写了分类，没有回答
      if (!free && (answer.kind === 'feature' || (answer.kind === 'plan' && !answer.plan))) answer = await ask(PLAN_AGAIN);
      if (!(free && answer.kind === 'project') && answer.kind !== 'small' && answer.kind !== 'plan' && !answer.text) answer = { ...answer, ...await ask(ANSWER) };
      return answer;
    });
    if (free && ['project', 'small', 'feature', 'plan'].includes(answer.kind ?? '')) {
      if (answer.text) this.post(task.id, { kind: 'say', text: answer.text });
      this.post(task.id, { kind: 'place', agent: input.agent });
      this.set(task, { status: 'waiting', ...((answer.title ?? answer.plan?.title) && { title: answer.title ?? answer.plan!.title }) }); return 'end';
    }
    return answer.kind === 'small' && !run.big ? 'do' : this.talk(run, answer);
  }

  private deskOf(run: Run): Desk { return this.desk(run.task.projectId, run.key); }
  desk(projectId: string, key: string, never?: string[]): Desk {
    let d = this.desks.get(key);
    if (!d) { d = { projectId, ws: new Workspace(join(this.dataDir, 'work', key), this.project(projectId).path, never), ready: false }; this.desks.set(key, d); }
    clearTimeout(d.idle); return d;
  }

  /** 动手之前的准备。能自己做的直接做，只有存用户自己的改动时才问。 */
  async prepare(run: Run, hold: (ask: Ask) => void = (ask) => { this.hold(run, ask); }): Promise<boolean> {
    const { task } = run, signal = run.stop.signal, p = this.project(task.projectId), needs = await needsOf(p.path, detect(p.path));
    if (!needs.archive && needs.unsaved.length && !run.keep) {
      hold({ title: `你有 ${needs.unsaved.length} 处改动还没有存档`, text: `先存好，才不会和 AI 的改动混在一起：\n${listed(needs.unsaved)}`, choices: [{ id: 'keep', name: '存好并继续', sub: KEEP }, { id: 'cancel', name: '先不改了', sub: '我自己先处理这些改动' }] });
      return false;
    }
    if (this.installs.has(p.id)) await this.setup(run, p); // 打开预览时已经在安装，等它装完再存
    if (needs.archive) {
      await this.lock(p.id, () => archive(p.path));
      this.post(task.id, { kind: 'note', text: '已经给项目现在的样子存了一个版本，只保存在这台电脑上。' });
    } else if (run.keep) await this.lock(p.id, () => this.keep(p));
    run.keep = false; signal.throwIfAborted();
    if ((await needsOf(p.path, detect(p.path))).install) await this.setup(run, p);
    return true;
  }
  /** 等组件装好，并在对话里说明进度 */
  private async setup(run: Run, p: Project): Promise<void> {
    const signal = run.stop.signal, act = this.post(run.task.id, { kind: 'act', who: 'Waylo', title: '正在准备', live: true, rows: [{ text: '安装应用运行需要的组件，第一次可能要几分钟', state: 'run' }], files: [] });
    const end = (title: string, state: Row['state']) => this.put({ ...act, live: false, title, rows: [{ text: '安装应用运行需要的组件', state }] });
    try {
      await Promise.race([this.install(p), new Promise<never>((_, no) => { if (signal.aborted) no(new Stopped()); signal.addEventListener('abort', () => no(new Stopped()), { once: true }); })]);
      end('准备好了', 'ok');
    } catch (e) { if (!this.closing) end(signal.aborted ? '停下了' : '没有准备好', 'bad'); throw e; }
  }

  private async stageDo(run: Run, issues: string[]): Promise<Step | 'end' | 'wait'> {
    if (!this.desks.get(run.key)?.ready && !await this.prepare(run)) return 'wait';
    await this.tidy(this.deskOf(run));
    const { task, input } = run, signal = run.stop.signal, name = task.agent, d = this.deskOf(run), fix = issues.length > 0, lap = timer();
    if (!d.ready) {
      run.before ??= this.look(task.projectId, 'now', input.page);
      await this.cleared(run.key); await d.ws.create(); lap('建副本');
    }
    if (d.agent?.name !== name) { await d.agent?.close(); d.agent = undefined; }
    // 带上依赖的同时启动 AI，少等几秒。两边都结束后再处理出错，避免留下没关的 AI
    const first = !d.agent, both = await Promise.allSettled([
      d.ready ? undefined : d.ws.carry(signal).then(() => { d.ready = true; void this.show(task.projectId, 'new'); }),
      first ? this.openAgent(name, d.ws.dir, { taskId: task.id }).then((a) => { d.agent = a; }) : undefined,
    ]);
    for (const x of both) if (x.status === 'rejected') throw x.reason;
    signal.throwIfAborted(); void this.show(task.projectId, 'new'); lap('带上依赖并启动 AI');
    const agent = d.agent!;
    const given = fix && !first ? [] : this.files(task.id, !first); place(given, d.ws.dir);
    const start = () => firstPrompt({ ...input, files: given, placed: true, dir: d.ws.dir, agent: name, before: this.before(task.id) });
    const add = run.add; run.add = undefined;
    const text = fix ? (first ? start() + '\n\n' : '') + fixPrompt(issues) + (add && !first ? morePrompt(add) : '') : first ? start() : nextPrompt({ ...input, text: add ?? input.text, files: given, placed: true });
    // 真的开始改了才显示“正在改”，只是看代码时不显示
    const seen = watcher(d.ws, (rows) => { if (run.act || rows.some((x) => x.text.startsWith('改'))) this.progress(run, rows); }), { rows } = seen;
    const r = await agent.prompt(text, { text: () => {}, tool: seen.tool }, pictures(given)).finally(seen.stop);
    signal.throwIfAborted();
    if (r.stopped) throw new Stopped();
    lap('AI 修改'); const answer = parse(r.text), small = answer.kind === 'small' || !answer.kind;
    const { kept, reverted } = await d.ws.enforce(small);
    signal.throwIfAborted();
    // 有的应用启动后会记住旧代码，所以改完就停下，后面看到的都是新代码
    if (kept.length) { await d.ws.save(answer.title || task.title); if (detect(d.ws.dir).dev !== 'static') await this.hide(`${task.projectId}:new`); }
    const files = await d.ws.changed();
    // 中途补充的是提问或另一件大事：回答它，前面改好的照常用上
    if (!small && files.length && run.added && !run.back) {
      if (answer.text) this.post(task.id, { kind: 'say', text: answer.text });
      if (answer.kind === 'feature') { this.store.addLater(task.projectId, add ?? input.text); this.post(task.id, { kind: 'say', text: '这一点比较大，先记到“以后再说”，把前面改好的先用上。' }); }
      return 'auto';
    }
    if (!small || !files.length) {
      this.finish(run, '看过了，没有改动');
      // 动手后才发现不是小改：回到只看不改，给出方案
      if (!fix && answer.kind === 'feature' && !run.back && run.key === task.id) { await this.dropDesk(run.key); run.big = true; return 'chat'; }
      if (!fix) return this.talk(run, answer);
      this.post(task.id, { kind: 'say', text: '照这个要求改会让应用出问题，所以这次没有改动。可以换个说法再试一次。' }); return 'end';
    }
    run.log = [...run.log, ...(!fix && answer.did.length ? answer.did.map((t): Row => ({ text: t, state: 'ok' })) : [...rows.values()].map((x): Row => ({ ...x, state: 'ok' })))];
    this.progress(run, []); this.put(Object.assign(run.act!, { files }));
    if (reverted.length) this.post(task.id, { kind: 'note', text: `${name} 还动了 ${reverted.slice(0, 3).join('、')}${reverted.length > 3 ? ` 等 ${reverted.length} 个文件` : ''}，和这次要求无关，已经还原。` });
    if (answer.fix || run.fix) run.fix = { steps: answer.steps ?? run.fix?.steps, asked: run.fix?.asked };
    if (!fix) { run.did = [...run.did, ...answer.did]; if (answer.title) { run.title ||= answer.title; if (run.key === task.id) this.set(task, { title: answer.title }); } }
    return 'auto';
  }

  /** 没有改动：回答问题、追问，或者说明这不是小改 */
  private talk(run: Run, a: Answer): 'end' | 'wait' {
    const { task } = run;
    if (run.back) { this.post(task.id, { kind: 'say', text: a.text || '没有需要改的地方。' }); return this.hold(run, run.back); }
    const busy = run.key === task.id ? undefined : this.flows.of(task.id); // 流程中插入的小改
    if (a.plan && !busy) {
      for (const m of this.store.messages(task.id)) if (m.kind === 'plan' && !m.picked) this.put({ ...m, picked: '-' });
      if (a.text) this.post(task.id, { kind: 'say', text: a.text });
      this.post(task.id, { kind: 'plan', plan: this.flows.shape(task.projectId, a.plan), agent: run.input.agent });
      this.set(task, { status: 'waiting', title: a.plan.title }); return 'end';
    }
    if (a.title && run.key === task.id && !this.store.messages(task.id).some((m) => m.kind === 'done')) this.set(task, { title: a.title });
    if (busy && (a.kind === 'feature' || a.kind === 'plan')) {
      this.store.addLater(task.projectId, run.input.text);
      this.post(task.id, { kind: 'say', text: `${a.text}\n\n“${busy.plan.title}”还没有做完，同一个项目一次只做一件事。我先把它记到“以后再说”。`.trim() });
    } else this.post(task.id, { kind: 'say', text: a.text || (a.kind === 'plan' || a.kind === 'feature' ? '这次没有整理好方案，请再说一次。' : '没有需要改的地方。') });
    if (a.kind === 'unclear') this.set(task, { status: 'waiting' });
    return 'end';
  }

  /** 打开页面看一遍。没有预览时返回 undefined。 */
  async look(projectId: string, side: Side, page: string, signal?: AbortSignal): Promise<PageResult | undefined> {
    const dir = side === 'now' ? this.project(projectId).path : this.newDir(projectId); if (dir && detect(dir).app) return side === 'new' ? this.inspect(projectId, dir, signal) : undefined; // 应用可能会往自己的文件夹里写东西，所以不在用户的项目里启动
    const p = await this.show(projectId, side); if (!p) return undefined;
    return this.host.checkPage({ url: new URL(page.startsWith('/') && !page.startsWith('//') ? page : '/', p.url).href, partition: partition(projectId) }).catch(() => undefined);
  }

  /** 按确认过的步骤操作新版本。每次都用全新的、不保存的浏览数据，不影响用户试用。 */
  async walk(projectId: string, steps: WalkStep[], signal: AbortSignal, quiet = false): Promise<WalkResult | undefined> {
    const p = await this.show(projectId, 'new'); signal.throwIfAborted(); if (!p) return undefined;
    let late: NodeJS.Timeout | undefined;
    return Promise.race([this.host.walkPage({ url: p.url + '/', partition: `walk-${randomUUID()}`, steps, quiet }), new Promise<never>((_, no) => { late = setTimeout(() => no(new Error('操作的时间太长，没有做完')), 3 * 60_000); signal.addEventListener('abort', () => no(new Stopped()), { once: true }); })]).finally(() => clearTimeout(late));
  }

  /** 在后台检查，有问题才显示。返回需要修的问题；原来就有的问题不算。 */
  async stageAuto(run: Run): Promise<string[]> {
    const { task, input } = run, signal = run.stop.signal, { ws } = this.deskOf(run), recipe = detect(ws.dir), issues: string[] = [], lap = timer();
    // 打开页面和运行测试同时进行
    const go = () => run_(recipe, ws.dir, signal), tested = recipe.test ? go() : undefined;
    const found: Row[] = [], row = (text: string) => (state: Row['state'], done = text) => { found.push({ text: done, state }); };
    if (recipe.dev || recipe.app) {
      if (recipe.dev) this.host.emit({ type: 'reload', projectId: task.projectId, side: 'new' });
      // 桌面应用改之前的样子，在副本里临时换回去看
      if (recipe.app && !await run.before) { run.before = ws.atBase(() => this.inspect(task.projectId, ws.dir, signal)); await run.before; signal.throwIfAborted(); }
      const open = row('打开应用看一遍'), [old, first] = await Promise.all([run.before, this.look(task.projectId, 'new', input.page, signal)]), was = old?.skip ? undefined : old;
      signal.throwIfAborted();
      // 电脑慢时可能没来得及启动，重新启动再看一次，避免误报
      const again = !first?.opened && !first?.skip && (!was || was.opened); if (again) await this.hide(`${task.projectId}:new`);
      const now = again ? await this.look(task.projectId, 'new', input.page, signal) : first; signal.throwIfAborted();
      const opened = !!now?.opened, fresh = now?.errors.filter((e) => !was?.errors.includes(e)) ?? [];
      run.after = now?.shot;
      if (now?.skip) this.post(task.id, { kind: 'note', text: `这次没有检查新版本能不能打开。${now.skip}` });
      else if (!opened && was && !was.opened) open('ok', '应用打不开，改之前就是这样');
      else if (!opened) { open('bad', '应用打不开了'); issues.push('应用打不开，或者页面是空白的。' + (now?.detail ?? this.shown.get(`${task.projectId}:new`)?.state.detail ?? '') + fresh.join('；')); }
      else if (fresh.length) { open('bad', '页面打开后报错'); issues.push('页面打开后出现新的错误：' + fresh.slice(0, 3).join('；')); }
      else open('ok', '应用能正常打开');
      if (recipe.app) await ws.enforce(false); // 应用启动时自己写下的文件不算改动
      if (opened && recipe.dev) {
        const phone = row('看手机上的样子');
        if (now.overflow && !was?.overflow) { phone('bad', '手机上内容超出了屏幕'); issues.push('在 390 像素宽的手机屏幕上，页面内容横向超出了屏幕，改之前没有这个问题。'); }
        else phone('ok', now.overflow ? '手机上内容超出屏幕，改之前就是这样' : '手机上显示正常');
      }
    }
    if (recipe.test) {
      const test = row('运行应用自带的测试');
      const r = await tested!;
      signal.throwIfAborted();
      if (r.ok) test('ok', '自带的测试都通过了');
      else {
        const old = await ws.atBase(go); signal.throwIfAborted();
        if (old.ok) { test('bad', '自带的测试没有通过'); issues.push('项目自带的测试没有通过：\n' + r.out.trim().slice(-2500)); }
        else test('ok', '自带的测试没有通过，改之前就是这样');
      }
      await ws.enforce(false); // 测试留下的文件不算改动
    }
    lap('自动检查'); if (issues.length) found.push({ text: `检查发现 ${issues.length} 个问题，退回给 ${task.agent} 修`, state: 'bad' });
    run.log.push(...found); this.progress(run, []); return issues;
  }

  private async swap<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    let open!: () => void; this.swaps.set(projectId, new Promise((r) => { open = r; }));
    try { return await fn(); } finally { this.swaps.delete(projectId); open(); }
  }

  /** 修的是一个问题时，在改之后和改之前的版本上各操作一遍：改之前做不到、改之后做到了，才算修好。返回要退回修改的问题。 */
  private async prove(run: Run): Promise<string[]> {
    const f = run.fix; if (!f) return [];
    const { ws } = this.deskOf(run), id = run.task.projectId, signal = run.stop.signal, steps = f.steps ?? [], how = steps.map((s) => s.text).join('；');
    const end = (state: Fix['state'], said: string, row: Row, issues: string[] = []) => { Object.assign(f, { state, said }); run.log.push(row); this.progress(run, []); return issues; };
    const unsure = (why: string) => end('unsure', `${why}，请你试一下有没有修好${how && `：${how}`}`, { text: `${why}，要请你试一下`, state: 'ok' });
    if (!detect(ws.dir).dev || !steps.length || steps.some((s) => s.self)) return unsure('Waylo 没有自己操作确认');
    this.progress(run, [{ text: '操作一遍，看是不是真的修好了', state: 'run' }]);
    // 操作时应用自己写下的文件不算改动
    const go = async () => { const r = await this.walk(id, steps, signal, true).catch((e) => { console.error('[操作]', e); return undefined; }); signal.throwIfAborted(); return r; };
    const failed = (r: WalkResult) => { const i = r.steps.findIndex((s) => !s.ok); return i < 0 ? undefined : { text: steps[i]!.text, why: r.steps[i]!.why ?? '没有做到' }; };
    const now = await go(); await ws.enforce(false); signal.throwIfAborted();
    if (!now) return unsure('Waylo 没能操作成');
    const still = failed(now);
    if (still && now.blocked) return unsure('要向外面的网站提交内容，Waylo 没有操作');
    if (still) return end('bad', `${still.text}：${still.why}`, { text: `操作了一遍，还是不行：${still.why}`, state: 'bad' }, [`照这一步操作还是不行：${still.text}。原因：${still.why}。${now.errors.length ? `页面的报错：${now.errors.slice(0, 3).join('；')}。` : ''}停下时页面上的文字：“${now.page.slice(0, 1000)}”。如果应用其实是对的，只是步骤写得不准，就改正 steps，不能为了通过而去掉检查`]);
    const side = `${id}:new`, old = await this.swap(id, async () => { await this.hide(side); const r = await ws.atBase(async () => { try { return await go(); } finally { await this.hide(side); } }); await ws.enforce(false); return r; }); signal.throwIfAborted();
    const was = old && failed(old);
    if (!old) return (await run.before)?.opened === false ? end('ok', 'Waylo 操作确认过：改之前应用打不开，改之后正常', { text: '操作了一遍，真的修好了', state: 'ok' }) : unsure('Waylo 没能在改之前的版本上重现这个问题');
    if (was && !old.blocked) return end('ok', `Waylo 操作确认过：改之前${was.why}，改之后正常`, { text: `操作了一遍，真的修好了。改之前${was.why}`, state: 'ok' });
    if (was || f.asked || run.tries >= MAX_FIX) return unsure('Waylo 没能重现这个问题');
    f.asked = true;
    return end(undefined, '', { text: '改之前的版本也能做到，没有重现问题，再看一遍', state: 'bad' }, ['照 steps 操作，改之前的版本也都能做到，说明这些步骤没有重现用户说的问题，也可能没有找对原因。请重新看一遍：原因不对就改对；原因对就把 steps 改成能重现问题的；实在重现不了，steps 写 []']);
  }

  /** 实际改动比小改大时，先问用户 */
  private weigh(run: Run, risk?: string): Step | 'wait' {
    if (!risk || run.agreed) return 'save';
    return this.hold(run, { title: '这次的改动比较大，要用上吗？', text: `${risk}。检查都通过了，可以先打开预览看看改之后的样子。`, side: 'new', choices: [{ id: 'use', name: '用上', sub: '保存成新版本，随时能回退' }, { id: 'drop', name: '不要这次改动', sub: '项目保持原样' }] });
  }

  private hold(run: Run, ask: Ask): 'wait' {
    this.finish(run, '改好了，还没用上'); this.asks.set(run.task.id, ask); run.back = undefined;
    this.post(run.task.id, { kind: 'ask', ...ask }); this.held.set(run.task.id, run); this.runs.delete(run.task.id);
    this.set(run.task, { status: 'waiting' }); return 'wait';
  }

  async answer(taskId: string, messageId: string, choice: string) {
    const plan = this.store.messages(taskId).find((x) => x.id === messageId);
    if (plan?.kind === 'plan') { if (!plan.picked && choice.startsWith('start:')) { const [order, id] = choice.slice(6).split('@'); await this.flows.start(this.task(taskId), plan.id, order!.split(',').filter(Boolean).map(Number), id); } return; }
    if (await this.flows.answer(taskId, messageId, choice)) return;
    const run = this.held.get(taskId), m = this.store.messages(taskId).find((x) => x.id === messageId);
    if (m?.kind === 'ask' && !m.picked && m.back) {
      if (choice === 'back') await this.goBack(taskId, m.back, m.text);
      this.put({ ...m, picked: choice }); return;
    }
    if (!run || m?.kind !== 'ask' || m.picked || !m.choices.some((c) => c.id === choice)) return;
    this.held.delete(taskId); this.put({ ...m, picked: choice }); run.stop = new AbortController();
    if (choice === 'drop' || choice === 'cancel') {
      this.sees(run.more?.splice(0) ?? []); await this.dropDesk(run.key); this.post(taskId, { kind: 'say', text: choice === 'cancel' ? '好的，什么都没有动。处理好以后，再跟我说一次就行。' : '好的，这次改动没有用上，你的项目还是原来的样子。' });
      this.set(run.task, { status: 'done' }); this.relax(run.task.projectId); await this.pushView(run.task.projectId); this.flows.after(run.task); this.pump(run.task.projectId); return;
    }
    if (choice.startsWith('agent:')) { run.tries = 0; run.next = this.first(run.task.projectId, run.input.text); this.begin(run, choice.slice(6) as AgentName); return; }
    this.runs.set(taskId, run);
    if (choice === 'use') run.agreed = true;
    if (choice === 'retry') run.tries = 0;
    if (choice === 'keep' || choice === 'save') run.keep = true;
    run.next = choice === 'keep' ? 'do' : choice === 'use' || choice === 'save' ? 'save' : 'auto';
    this.set(run.task, { status: 'running' });
    void this.drive(run);
  }

  /** 合并到项目，存成一个版本，在对话里说明改了什么 */
  async merge(run: Run, ws: Workspace, done: string): Promise<void> {
    const { task } = run, p = this.project(task.projectId), title = run.title || task.title;
    const commit = await this.lock(p.id, async () => {
      if (run.keep) { await this.keep(p); run.keep = false; }
      const base = await git(p.path, 'rev-parse', 'HEAD'), c = await ws.merge(title);
      if (!this.store.versions(p.id).length) this.addVersion(p.id, base, '开始用 Waylo 时的样子', []);
      this.addVersion(p.id, c, title, [...this.live(p.id), c]);
      this.store.saveProject({ ...this.project(p.id), kind: detect(p.path).kind }); return c; // 新项目做出第一个任务后，才知道是什么类型
    });
    this.finish(run, '改好了');
    const before = await run.before;
    this.post(task.id, { kind: 'done', title: done, name: title, commit, rows: [...run.did, ...(run.added ? ['你中途补充的也一起看过了'] : []), ...(run.fix?.state === 'bad' ? ['Waylo 操作时没有成功，是你试过后决定用上的'] : run.fix?.said ? [run.fix.said] : []), '不满意可以回退到这次改动之前'], before: before?.shot, after: run.after });
    this.refresh(p.id);
  }
  private async stageSave(run: Run): Promise<'end' | 'wait'> {
    const p = this.project(run.task.projectId);
    try { await this.merge(run, this.deskOf(run).ws, run.fix?.state === 'unsure' ? '改好了，请你试一下' : '改好了，已经用上'); return 'end'; } catch (e) {
      if (e instanceof Unsaved) return this.hold(run, { title: '你的项目里有还没存档的改动', text: `这次改动已经做好了。你在这期间也改了项目里的文件，要先存好才能合在一起：\n${listed(await this.unsaved(p))}`, choices: [{ id: 'save', name: '存好并用上', sub: '先把你的改动存成一个版本，再用上这次改动' }, { id: 'drop', name: '不要这次改动', sub: '项目保持原样' }] });
      if (e instanceof Conflict) return this.hold(run, { title: '和你自己的改动碰到了一起', text: '你在别处改了同样的地方，不能自动合在一起。可以不要这次改动，再重新说一遍要求。', choices: [{ id: 'drop', name: '不要这次改动', sub: '保留你自己的改动' }] });
      throw e;
    }
  }

  private async failed(run: Run, e: unknown) {
    const { task } = run, stopped = run.stop.signal.aborted; // AI 自己停下不算用户停的
    this.runs.delete(task.id);
    if (this.closing) return;
    if (!stopped) this.failing.add(task.id);
    this.finish(run, stopped ? '停下了' : '没有做完');
    // 停下或出错时，半成品不保留；正式项目一直没有动过
    await this.dropDesk(run.key);
    if (stopped) { this.post(task.id, { kind: 'say', text: '已经停下，项目没有受影响。' }); this.set(task, { status: 'stopped' }); return; }
    const setup = e instanceof SetupError, login = e instanceof NeedLogin, own = e instanceof GitError, others = this.ready().filter((a) => a !== task.agent);
    if (login) void this.refreshAgents();
    const text = login ? '先点“登录”，在打开的网页上完成，再点“再试一次”。' : (e instanceof Error ? e.message : String(e)).slice(0, 400);
    this.hold({ ...run, before: undefined, fix: undefined }, { title: setup ? '应用需要的组件没有装好' : login ? `${task.agent} 还没有登录` : `${own ? 'Waylo' : task.agent} 没有做完`, text: `${text}${own ? '' : '\n你的项目没有受影响。'}`, ...(login && { login: task.agent }), choices: [{ id: `agent:${task.agent}`, name: '再试一次', sub: setup ? '重新安装，然后接着改' : `还是由 ${task.agent} 来做` }, ...(setup || own ? [] : others).map((o) => ({ id: `agent:${o}`, name: `换 ${o} 来做`, sub: '从头开始' })), { id: 'drop', name: '先不做了', sub: '项目保持原样' }] });
  }

  // ---------- 收尾和回退 ----------
  private rest(run: Run) {
    const d = this.desks.get(run.key), t = run.task; if (!d) return;
    // 追问时保留现场；其他情况下副本已经没有用，马上清掉
    if (t.status !== 'waiting') { void this.dropDesk(run.key); return; }
    clearTimeout(d.idle);
    d.idle = setTimeout(() => void this.dropDesk(run.key), IDLE); d.idle.unref();
  }
  /** 等这个位置的旧副本删完 */
  async cleared(key: string) { await this.dropping.get(key); }
  async dropDesk(key: string) {
    const d = this.desks.get(key); if (!d) return;
    this.desks.delete(key); clearTimeout(d.idle);
    const go = Promise.all([this.hide(`${d.projectId}:new`), d.agent?.close(), this.endChats((c) => c.dir === d.ws.dir)]).catch(() => {}).then(() => d.ws.remove()).catch((e) => console.error('[副本] 没有删掉，下次启动时再清', e)).finally(() => { if (this.dropping.get(key) === go) this.dropping.delete(key); });
    this.dropping.set(key, go); await go;
  }

  /** 整个项目回到这次改动之前。后来还有别的改动时，先列出来请用户确认。 */
  async goBack(taskId: string, messageId: string, seen?: string) {
    const m = this.store.messages(taskId).find((x) => x.id === messageId), t = this.task(taskId), p = this.project(t.projectId);
    if (m?.kind !== 'done' || !this.live(p.id).includes(m.commit)) return;
    const busy = this.at(p.id); if (busy) throw new Error(`“${busy.task.title}”还在进行，等它结束再回退`);
    let ask: string | undefined;
    await this.lock(p.id, async () => {
      const unsaved = (await needsOf(p.path, detect(p.path))).unsaved, later = await since(p.path, m.commit);
      const text = [later.length && `这些后来的改动也会一起去掉：\n${listed(later)}`, unsaved.length && `你还没存档的改动会先存好，再一起去掉：\n${listed(unsaved)}`].filter(Boolean).join('\n\n');
      if (text && text !== seen) { ask = text; return; }
      if (unsaved.length) await this.keep(p);
      // 这次改动之前正在用哪些改动，按当时的记录算
      const all = this.store.versions(p.id), live = all[all.findIndex((v) => v.commit === m.commit) + 1]?.live ?? [], name = `回退到“${m.name ?? t.title}”之前`;
      this.addVersion(p.id, await goBack(p.path, m.commit, name), name, live);
    });
    if (ask) { this.post(t.id, { kind: 'ask', title: '要回退到这次改动之前吗？', text: ask, back: m.id, choices: [{ id: 'back', name: '回退', sub: '整个项目回到这次改动之前的样子' }, { id: 'cancel', name: '先不动', sub: '项目保持现在的样子' }] }); return; }
    this.refresh(p.id); await this.pushView(p.id);
  }
  /** 合并后等一下再刷新预览：马上刷新时，开发服务器可能还没发现文件变了，会给出旧内容 */
  private refresh(projectId: string) {
    setTimeout(() => { if (!this.closing) this.host.emit({ type: 'reload', projectId, side: 'now' }); }, 800).unref();
    const s = this.shown.get(`${projectId}:now`); if (s?.state.own && s.preview) { s.state = { ...s.state, stale: true }; this.host.emit({ type: 'preview', projectId, preview: s.state }); }
  }

  async diff(taskId: string): Promise<DiffFile[]> {
    const d = this.desks.get(taskId), t = this.task(taskId);
    if (d?.ready && d.ws.saved !== d.ws.base) return diffOf(join(d.ws.root, 'engine.git'), d.ws.base, d.ws.saved);
    const m = this.store.messages(taskId).findLast((x) => x.kind === 'done');
    return m?.kind === 'done' ? diffOf(this.project(t.projectId).path, m.commit + '^', m.commit) : [];
  }
  async removeLater(projectId: string, id: number) { this.store.removeLater(projectId, id); await this.pushView(projectId); }

  // ---------- 设置 ----------
  async saveSettings(change: Partial<Settings>): Promise<Settings> {
    const next = { ...this.store.settings(), ...change };
    if (AGENTS.every((a) => next.off.includes(a))) throw new Error('至少要留一个 AI');
    this.store.saveSettings(next); this.host.emit({ type: 'settings', settings: next }); return next;
  }
  /** 问 AI 自己有哪些模型，不会消耗额度 */
  async models(name: AgentName): Promise<ModelInfo[]> {
    const old = this.lists.get(name); if (old) return old;
    const dir = join(this.dataDir, 'empty'); mkdirSync(dir, { recursive: true });
    const a = await this.provider.open(name, dir, { readOnly: true }); await a.close(); this.lists.set(name, a.models); return a.models;
  }
  async flowDefs(projectId: string): Promise<FlowInfo[]> { return listDefs(this.project(projectId).path); }
  async saveFlowDef(projectId: string, id: string, def: FlowDef) { const p = this.project(projectId); here(p.path); await this.lock(p.id, async () => writeDef(p.path, id, def)); return listDefs(p.path); }
  async copyFlowDef(projectId: string, id: string) { const p = this.project(projectId); here(p.path); return this.lock(p.id, async () => copyDef(p.path, id)); }
  async resetFlowDef(projectId: string, id: string, keep: boolean) { const p = this.project(projectId); await this.lock(p.id, async () => resetDef(p.path, id, keep)); return listDefs(p.path); }
  async fileAt(projectId: string, file: string): Promise<string> {
    const { path } = this.project(projectId), full = resolve(path, file || '.'), missing = new Error(`没有找到“${file || basename(path)}”，它可能还没有用上，或者已经移动、删除了`);
    if (!existsSync(full)) throw missing;
    const real = realpathSync(full), r = relative(realpathSync(path), real); if (r === '..' || r.startsWith('..' + sep) || isAbsolute(r)) throw missing;
    return real;
  }

  async close() {
    this.closing = true; this.quit.abort(); for (const s of this.setups.values()) s.abort(); const runs = [...this.runs.values()]; for (const r of runs) r.stop.abort(new Stopped());
    await Promise.all([this.flows.close(), this.endChats(), ...runs.map((r) => r.chat?.close()), ...[...this.desks.values()].map((d) => d.agent?.close()), ...[...this.shown.keys()].map((k) => this.hide(k)), ...[...this.looks.keys()].map((k) => this.shut(k)), ...[...this.installs.values()].map((x) => x.catch(() => {}))]);
    this.store.close();
  }
}

const joined = (input: SendInput, m: More): SendInput => ({ ...input, text: `${input.text}\n另外：${m.text}` });
/** 分开编号里的种类和名字 */
const cut = (id: string): [string, string] => { const i = id.indexOf(':'); return [id.slice(0, i), id.slice(i + 1)]; };
const empty = (dir: string) => { try { return !readdirSync(dir).length; } catch { return false; } };
export const partition = (projectId: string) => `persist:app-${projectId}`;
/** 设置 WAYLO_TIMES 时，把每一步的用时写到终端 */
const timer = () => { let t = Date.now(); return (what: string) => { if (process.env.WAYLO_TIMES) console.log(`[用时] ${what} ${((Date.now() - t) / 1000).toFixed(1)} 秒`); t = Date.now(); }; };
export const listed = (files: string[]) => files.slice(0, 8).map((f) => `· ${f}`).join('\n') + (files.length > 8 ? `\n· 还有 ${files.length - 8} 处` : '');
const run_ = (r: Recipe, dir: string, signal: AbortSignal) => run(r.manager, scriptArgs(r.manager, 'test', []), dir, { timeout: 180_000, signal, env: { CI: '1' } });

/** 记下 AI 的动作。它常用命令直接写文件，所以命令运行完再看一眼改了哪些文件。 */
export function watcher(ws: Workspace, show: (rows: Row[]) => void): { rows: Map<string, Row>; tool(c: ToolCall): void; stop(): void } {
  const rows = new Map<string, Row>(); let looking = false, over = false;
  return { rows, stop: () => { over = true; }, tool: (c) => {
    if (track(rows, c, ws.dir)) show([...rows.values()]);
    if (looking || c.kind !== 'execute' || c.status !== 'completed') return;
    looking = true;
    void ws.touched().then((files) => { let fresh = false; for (const f of files.slice(0, 30)) { const text = `改 ${f}`; if (!rows.has(text)) { rows.set(text, { text, state: 'ok' }); fresh = true; } } if (fresh && !over) show([...rows.values()]); }).catch(() => {}).finally(() => { looking = false; });
  } };
}
/** 把 agent 的动作换成看得懂的一行。返回是否有变化。 */
function track(rows: Map<string, Row>, c: ToolCall, dir: string): boolean {
  const verb = c.kind === 'edit' || c.kind === 'delete' || c.kind === 'move' ? '改' : c.kind === 'read' || c.kind === 'search' ? '看' : c.kind === 'execute' ? '运行' : '';
  if (!verb) return false;
  const file = c.paths[0] && relative(dir, c.paths[0]);
  const text = verb === '运行' ? '运行命令' : file && !file.startsWith('..') ? `${verb} ${file}` : `${verb}代码`;
  const state = c.status === 'failed' ? 'bad' : c.status === 'completed' ? 'ok' : 'run', old = rows.get(text);
  if (old?.state === state || (old?.state === 'ok' && state === 'run')) return false;
  if (state === 'bad' && verb !== '改') return false;
  rows.set(text, { text, state }); return true;
}
