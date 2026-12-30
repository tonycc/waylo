import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import type { AgentInfo, AgentName, Choice, DiffFile, EngineApi, EngineEvent, Message, MessageBody, PageCheck, PageResult, PreviewState, Project, ProjectView, Row, SendInput, Side, StageId, Task } from '../shared/types.ts';
import { NeedLogin, type Agent, type AgentProvider, type ToolCall } from './agent.ts';
import { detect, installArgs, scriptArgs, type Recipe } from './detect.ts';
import { git, setupGit } from './git.ts';
import { startPreview, type Preview } from './preview.ts';
import { run } from './proc.ts';
import { firstPrompt, fixPrompt, nextPrompt, parse, type Answer } from './prompts.ts';
import { Store } from './store.ts';
import { Conflict, Unsaved, Workspace, archive, diffOf, flip, goBack, needsOf } from './workspace.ts';

export interface Host {
  emit(event: EngineEvent): void;
  /** 在看不见的窗口里打开页面检查 */
  checkPage(check: PageCheck): Promise<PageResult>;
}
type Async<T> = { [K in keyof T]: T[K] extends (...a: infer A) => infer R ? (...a: A) => Promise<R> : never };

const KEEP = '在当前分支生成一个 Git 提交，只保存在这台电脑上';
const MAX_FIX = 2, IDLE = 5 * 60_000;
const LATER = /^(?:我|我们)?(?:以后|将来|有空|下次)(?:再|想|要|可以|能|的话|，|,)*/;
const AGENTS: AgentName[] = ['Claude', 'Codex'];

/** 正在进行的一次改动 */
interface Run {
  task: Task; input: SendInput; stop: AbortController;
  tries: number; title: string; did: string[];
  /** 改之前的页面，用来区分原来就有的问题 */
  before?: Promise<PageResult | undefined>;
  after?: string;
  /** 用户看过原因后，同意用上较大的改动 */
  agreed: boolean;
  /** 用户同意把自己没存档的改动存成一个版本 */
  keep?: boolean;
}
/** 任务的工作区和 agent。空闲一段时间后关掉。 */
interface Desk { ws: Workspace; ready: boolean; agent?: Agent; idle?: NodeJS.Timeout }
interface Shown { state: PreviewState; preview?: Preview; starting?: Promise<Preview | undefined>; stop: AbortController }

class Stopped extends Error {}
class SetupError extends Error {}

export class Engine implements Async<EngineApi> {
  private store: Store;
  private agents: AgentInfo[] = AGENTS.map((name) => ({ name, status: 'checking' }));
  private desks = new Map<string, Desk>();
  private shown = new Map<string, Shown>();
  private current?: Run;
  /** 等用户决定的改动 */
  private held = new Map<string, Run>();
  private locks = new Map<string, Promise<unknown>>();
  private closing = false;
  /** 预览窗口开着的项目 */
  private watching = new Set<string>();
  private installs = new Map<string, Promise<void>>();
  private quit = new AbortController();

  constructor(private dataDir: string, private provider: AgentProvider, private host: Host) {
    mkdirSync(dataDir, { recursive: true }); setupGit(dataDir);
    rmSync(join(dataDir, 'work'), { recursive: true, force: true });
    this.store = new Store(join(dataDir, 'waylo.db'));
    // 上次退出时没做完的任务：副本已经清掉，正式项目没有动过，可以重新开始
    for (const t of this.store.allTasks()) if (t.status === 'running' || t.status === 'waiting') {
      for (const m of this.store.messages(t.id)) if (m.kind === 'act' && m.live) this.store.saveMessage({ ...m, live: false, title: '没有做完' });
      if (t.stage >= 0) this.store.saveTask({ ...t, status: 'stopped' });
    }
  }

  // ---------- 项目 ----------
  async init() { void this.refreshAgents(); return { projects: this.store.projects().filter((p) => existsSync(p.path)), agents: this.agents }; }

  async refreshAgents() {
    await Promise.all(AGENTS.map(async (name) => {
      const status = await this.provider.check(name).catch(() => 'broken' as const);
      this.agents = this.agents.map((a) => (a.name === name ? { name, status } : a));
      this.host.emit({ type: 'agents', agents: this.agents });
    }));
  }

  async openProject(path: string): Promise<ProjectView> {
    const dir = realpathSync(path), recipe = detect(dir), old = this.store.projectAt(dir);
    await needsOf(dir, recipe);
    const project: Project = { id: old?.id ?? randomUUID(), path: dir, name: basename(dir), kind: recipe.kind, openedAt: Date.now() };
    this.store.saveProject(project);
    for (const key of [...this.shown.keys()]) if (!key.startsWith(project.id) && !key.startsWith(this.current?.task.projectId ?? '-')) void this.hide(key);
    this.watching.clear();
    return this.view(project.id);
  }

  /** 安装项目运行需要的组件。预览和任务可能同时用到，只装一次；停下任务不会打断它。 */
  private install(p: Project): Promise<void> {
    const old = this.installs.get(p.id); if (old) return old;
    const go = this.lock(p.id, async () => {
      const recipe = detect(p.path), before = await needsOf(p.path, recipe); if (!before.install) return;
      let out = '';
      for (const args of installArgs(p.path, recipe.manager)) {
        const r = await run(recipe.manager, args, p.path, { timeout: 10 * 60_000, signal: this.quit.signal });
        out = r.out; if (this.closing) break;
        if (!r.ok) continue;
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
  private async keep(p: Project, name?: string) {
    await archive(p.path, name);
    if (this.store.versions(p.id).length) this.addVersion(p.id, await git(p.path, 'rev-parse', 'HEAD'), name ?? '你自己做的改动', this.live(p.id));
  }

  private project(id: string): Project { const p = this.store.project(id); if (!p) throw new Error('没有找到这个应用'); return p; }
  private live(projectId: string): string[] { return this.store.versions(projectId)[0]?.live ?? []; }

  private async view(projectId: string): Promise<ProjectView> {
    const project = this.project(projectId);
    return {
      project, tasks: this.store.tasks(projectId), later: this.store.later(projectId),
      versions: this.store.versions(projectId).map(({ live: _live, ...v }) => v), live: this.live(projectId),
      previews: (['now', 'new'] as const).map((side) => this.shown.get(`${projectId}:${side}`)?.state ?? { side, status: 'off', url: '' }),
    };
  }
  private async pushView(projectId: string) { this.host.emit({ type: 'view', view: await this.view(projectId) }); }
  private addVersion(projectId: string, commit: string, name: string, live: string[]) { this.store.addVersion(projectId, commit, name, live); }

  /** 对同一个正式项目的写入一个接一个做 */
  private lock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const p = (this.locks.get(id) ?? Promise.resolve()).catch(() => {}).then(fn);
    this.locks.set(id, p.catch(() => {})); return p;
  }

  // ---------- 预览 ----------
  async openPreview(projectId: string, side: Side, again = false) {
    this.watching.add(projectId);
    if (again) await this.hide(`${projectId}:${side}`);
    void this.show(projectId, side);
  }
  async closePreview(projectId: string) { this.watching.delete(projectId); this.relax(projectId); }
  /** 没有人看、也没有任务要用时，关掉预览，省下内存 */
  private relax(projectId: string) { if (!this.watching.has(projectId) && !this.running(projectId)) void this.hide(`${projectId}:now`); }

  private show(projectId: string, side: Side): Promise<Preview | undefined> {
    const key = `${projectId}:${side}`, old = this.shown.get(key);
    if (old && (old.starting || old.preview)) return old.starting ?? Promise.resolve(old.preview);
    const project = this.project(projectId), recipe = detect(project.path);
    if (!recipe.dev) return Promise.resolve(undefined);
    const dir = side === 'now' ? project.path : this.running(projectId)?.ws.dir;
    if (!dir) return Promise.resolve(undefined);
    const s: Shown = { state: { side, status: 'starting', url: '' }, stop: new AbortController() };
    const set = (state: PreviewState) => { s.state = state; if (this.shown.get(key) === s) this.host.emit({ type: 'preview', projectId, preview: state }); };
    this.shown.set(key, s); set(s.state);
    s.starting = (side === 'now' ? this.install(project) : Promise.resolve()).then(() => startPreview(dir, recipe, project.path, side === 'now' ? 0 : 1, s.stop.signal)).then((p) => {
      s.preview = p; s.starting = undefined;
      p.onExit(() => { if (s.preview) { s.preview = undefined; set({ side, status: 'failed', url: '', detail: '应用自己停止了' }); } });
      set({ side, status: 'up', url: p.url }); return p;
    }, (e: Error) => { s.starting = undefined; if (!s.stop.signal.aborted) set({ side, status: 'failed', url: '', detail: e.message }); return undefined; });
    return s.starting;
  }
  private async hide(key: string) {
    const s = this.shown.get(key); if (!s) return;
    this.shown.delete(key); s.stop.abort();
    const [projectId, side] = key.split(':') as [string, Side];
    this.host.emit({ type: 'preview', projectId, preview: { side, status: 'off', url: '' } });
    const p = s.preview ?? await s.starting; s.preview = undefined; await p?.stop();
  }
  private running(projectId: string): Desk | undefined {
    const run = [this.current, ...this.held.values()].find((r) => r?.task.projectId === projectId);
    return run && this.desks.get(run.task.id);
  }

  // ---------- 任务和消息 ----------
  async messages(taskId: string) { return this.store.messages(taskId); }
  private post<K extends MessageBody['kind']>(taskId: string, body: Extract<MessageBody, { kind: K }>): Extract<Message, { kind: K }> { const m = { ...body, id: randomUUID(), taskId } as Message; this.put(m); return m as Extract<Message, { kind: K }>; }
  private put(m: Message) { this.store.saveMessage(m); this.host.emit({ type: 'message', message: m }); }
  private set(t: Task, change: Partial<Task>) { Object.assign(t, change, { updatedAt: Date.now() }); this.store.saveTask(t); this.host.emit({ type: 'task', task: { ...t } }); }
  private task(id: string): Task { const t = this.store.task(id); if (!t) throw new Error('没有找到这个任务'); return t; }

  async send(input: SendInput): Promise<{ taskId: string }> {
    const text = input.text.trim(), project = this.project(input.projectId);
    if (!text) throw new Error('还没有写内容');
    if (LATER.test(text)) {
      this.store.addLater(project.id, text.replace(LATER, '').replace(/[。.]$/, '') || text);
      const t = input.taskId ? this.task(input.taskId) : this.newTask(project.id, text, this.pickAgent(input.agent));
      this.post(t.id, { kind: 'me', text }); this.post(t.id, { kind: 'say', text: '记到“以后再说”了，这次不会动它。想做的时候，在左边点一下就行。' });
      if (!input.taskId) this.set(t, { status: 'done' });
      await this.pushView(project.id); return { taskId: t.id };
    }
    if (this.current) throw new Error(`“${this.current.task.title}”还在进行，做完再开始新的`);
    const waiting = [...this.held.values()].find((r) => r.task.id !== input.taskId);
    if (waiting) throw new Error(`“${waiting.task.title}”在等你决定，先处理完再开始新的`);
    const agent = this.pickAgent(input.agent);
    const t = input.taskId ? this.task(input.taskId) : this.newTask(project.id, text, agent);
    // 等决定时又补充了新要求：在已经改好的基础上接着做
    const held = this.held.get(t.id); this.held.delete(t.id); if (held) this.closeAsk(t.id);
    this.post(t.id, { kind: 'me', text, picked: input.picked?.label });
    this.begin({ task: t, input: { ...input, text }, stop: new AbortController(), tries: 0, title: held?.title ?? '', did: held?.did ?? [], before: held?.before, agreed: false }, agent);
    return { taskId: t.id };
  }

  private pickAgent(wanted?: AgentName): AgentName {
    const ready = this.agents.filter((a) => a.status === 'ready' || a.status === 'checking').map((a) => a.name);
    if (wanted && ready.includes(wanted)) return wanted;
    if (wanted) throw new Error(`${wanted} 现在用不了，换一个试试`);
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
    this.current = run;
    this.set(run.task, { status: 'running', stage: 0, agent, stages: [{ id: 'do', name: '修改', who: agent }, { id: 'auto', name: '自动检查', who: 'Waylo' }, { id: 'save', name: '完成', who: '随时能撤销' }] });
    void this.drive(run);
  }

  async stop(taskId: string) {
    const r = this.current; if (r?.task.id !== taskId) return;
    r.stop.abort(new Stopped()); await this.desks.get(taskId)?.agent?.cancel().catch(() => {});
  }
  async resume(taskId: string) {
    if (this.current) throw new Error(`“${this.current.task.title}”还在进行`);
    const t = this.task(taskId), last = this.store.messages(taskId).findLast((m) => m.kind === 'me');
    if (t.status !== 'stopped' || last?.kind !== 'me') return;
    this.begin({ task: t, input: { projectId: t.projectId, taskId, text: last.text, page: '/' }, stop: new AbortController(), tries: 0, title: '', did: [], agreed: false }, this.pickAgent());
  }

  // ---------- 流程 ----------
  /** 每一步的结果决定下一步；次数和顺序由这里控制，agent 不能推进 */
  private async drive(run: Run) {
    const { task } = run; let next: StageId | 'end' | 'wait' = run.task.stages[run.task.stage]?.id ?? 'do';
    let issues: string[] = [];
    try {
      while (next !== 'end' && next !== 'wait') {
        run.stop.signal.throwIfAborted();
        this.set(task, { stage: task.stages.findIndex((s) => s.id === next) });
        if (next === 'do') next = await this.stageDo(run, issues);
        else if (next === 'auto') {
          issues = await this.stageAuto(run);
          if (!issues.length) next = this.weigh(run, await this.desk(task).ws.risk());
          else if (run.tries++ < MAX_FIX) next = 'do';
          else next = this.hold(run, { title: '自动检查还是没有通过', text: `改了 ${MAX_FIX} 次，还有问题：${issues.join('；')}。你的应用没有受影响。`, choices: [{ id: 'retry', name: '再试一次', sub: '换个思路重新修' }, { id: 'drop', name: '不要这次改动', sub: '应用保持原样' }] });
        } else next = await this.stageSave(run);
      }
      if (next === 'end') { this.current = undefined; this.set(task, { status: task.status === 'waiting' ? 'waiting' : 'done', stage: -1 }); this.rest(task.id); }
    } catch (e) { await this.failed(run, e); }
    if (this.closing) return;
    this.relax(task.projectId); await this.pushView(task.projectId).catch(() => {});
  }

  private desk(task: Task): Desk {
    let d = this.desks.get(task.id);
    if (!d) { d = { ws: new Workspace(join(this.dataDir, 'work', task.id), this.project(task.projectId).path), ready: false }; this.desks.set(task.id, d); }
    clearTimeout(d.idle); return d;
  }

  /** 动手之前的准备。能自己做的直接做，只有存用户自己的改动时才问。 */
  private async prepare(run: Run): Promise<boolean> {
    const { task } = run, signal = run.stop.signal, p = this.project(task.projectId), needs = await needsOf(p.path, detect(p.path));
    if (!needs.archive && needs.unsaved.length && !run.keep) {
      this.hold(run, { title: `你有 ${needs.unsaved.length} 处改动还没有存档`, text: `先存好，才不会和 AI 的改动混在一起：\n${listed(needs.unsaved)}`, choices: [{ id: 'keep', name: '存好并继续', sub: KEEP }, { id: 'cancel', name: '先不改了', sub: '我自己先处理这些改动' }] });
      return false;
    }
    if (this.installs.has(p.id)) await this.setup(run, p); // 打开预览时已经在安装，等它装完再存
    if (needs.archive) {
      await this.lock(p.id, () => archive(p.path));
      this.post(task.id, { kind: 'note', text: '已经给应用现在的样子存了一个版本，以后随时能退回来。' });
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

  private async stageDo(run: Run, issues: string[]): Promise<StageId | 'end' | 'wait'> {
    if (!this.desks.get(run.task.id)?.ready && !await this.prepare(run)) return 'wait';
    const { task, input } = run, signal = run.stop.signal, name = task.agent, d = this.desk(task), fix = issues.length > 0;
    const act = this.post(task.id, { kind: 'act', who: name, title: fix ? '正在修' : '正在看', live: true, rows: [], files: [] });
    const end = (title: string, bad?: string) => { act.live = false; act.title = title; act.bad = bad; for (const r of act.rows) if (r.state === 'run') r.state = 'ok'; this.put({ ...act }); };
    try {
      if (!d.ready) {
        run.before ??= this.look(task.projectId, 'now', input.page);
        await d.ws.create(signal); d.ready = true;
      }
      void this.show(task.projectId, 'new');
      if (d.agent?.name !== name) { await d.agent?.close(); d.agent = undefined; }
      const first = !d.agent; d.agent ??= await this.provider.open(name, d.ws.dir);
      signal.throwIfAborted();
      const before = this.store.messages(task.id).filter((m) => m.kind !== 'act').slice(0, -1);
      const text = fix ? (first ? firstPrompt({ ...input, dir: d.ws.dir, agent: name, before }) + '\n\n' : '') + fixPrompt(issues) : first ? firstPrompt({ ...input, dir: d.ws.dir, agent: name, before }) : nextPrompt(input);
      const rows = new Map<string, Row>();
      const r = await d.agent.prompt(text, { text: () => {}, tool: (c) => { if (track(rows, c, d.ws.dir)) { act.rows = [...rows.values()]; act.title = fix ? '正在修' : act.rows.some((x) => x.text.startsWith('改')) ? '正在改' : '正在看'; this.put({ ...act }); } } });
      signal.throwIfAborted();
      if (r.stopped) throw new Stopped();
      const answer = parse(r.text), small = answer.kind === 'small' || !answer.kind;
      const { kept, reverted } = await d.ws.enforce(small);
      signal.throwIfAborted();
      if (kept.length) await d.ws.save(answer.title || task.title);
      act.files = await d.ws.changed();
      if (!small || !act.files.length) {
        end('看过了');
        if (!fix) return this.talk(run, answer);
        this.post(task.id, { kind: 'say', text: '照这个要求改会让应用出问题，所以这次没有改动。可以换个说法再试一次。' }); return 'end';
      }
      if (!fix && answer.did.length) act.rows = answer.did.map((t) => ({ text: t, state: 'ok' }));
      end(fix ? '修好了' : '改好了');
      if (reverted.length) this.post(task.id, { kind: 'note', text: `${name} 还动了 ${reverted.slice(0, 3).join('、')}${reverted.length > 3 ? ` 等 ${reverted.length} 个文件` : ''}，和这次要求无关，已经还原。` });
      if (!fix) { run.did = [...run.did, ...answer.did]; if (answer.title) { run.title ||= answer.title; this.set(task, { title: answer.title }); } }
      return 'auto';
    } catch (e) { end(signal.aborted || e instanceof Stopped ? '停下了' : '没有做完'); throw e; }
  }

  /** 没有改动：回答问题、追问，或者说明这不是小改 */
  private talk(run: Run, a: Answer): 'end' {
    const { task } = run;
    if (a.title && !this.store.messages(task.id).some((m) => m.kind === 'done')) this.set(task, { title: a.title });
    if (a.kind === 'feature') {
      this.store.addLater(task.projectId, run.input.text);
      this.post(task.id, { kind: 'say', text: `${a.text}\n\n现在的版本只能做界面小改，我先把它记到“以后再说”，没有动你的应用。`.trim() });
    } else this.post(task.id, { kind: 'say', text: a.text || '没有需要改的地方。' });
    if (a.kind === 'unclear') this.set(task, { status: 'waiting' });
    return 'end';
  }

  /** 打开页面看一遍。没有预览时返回 undefined。 */
  private async look(projectId: string, side: Side, page: string): Promise<PageResult | undefined> {
    const p = await this.show(projectId, side); if (!p) return undefined;
    return this.host.checkPage({ url: new URL(page.startsWith('/') && !page.startsWith('//') ? page : '/', p.url).href, partition: partition(projectId) }).catch(() => undefined);
  }

  /** 自动检查。返回需要修的问题；原来就有的问题不算。 */
  private async stageAuto(run: Run): Promise<string[]> {
    const { task, input } = run, signal = run.stop.signal, { ws } = this.desk(task), recipe = detect(ws.dir), issues: string[] = [];
    const act = this.post(task.id, { kind: 'act', who: 'Waylo', title: '正在检查', live: true, rows: [], files: [] });
    const row = (text: string) => { const r: Row = { text, state: 'run' }; act.rows.push(r); this.put({ ...act }); return (state: Row['state'], done = text) => { r.state = state; r.text = done; this.put({ ...act }); }; };
    try {
      if (recipe.dev) {
        this.host.emit({ type: 'reload', projectId: task.projectId, side: 'new' });
        const open = row('打开应用看一遍'), [was, now] = await Promise.all([run.before, this.look(task.projectId, 'new', input.page)]);
        signal.throwIfAborted();
        const opened = !!now?.opened, fresh = now?.errors.filter((e) => !was?.errors.includes(e)) ?? [];
        run.after = now?.shot;
        if (!opened && was && !was.opened) open('ok', '应用打不开，改之前就是这样');
        else if (!opened) { open('bad', '应用打不开了'); issues.push('应用打不开，或者页面是空白的。' + (this.shown.get(`${task.projectId}:new`)?.state.detail ?? '') + fresh.join('；')); }
        else if (fresh.length) { open('bad', '页面打开后报错'); issues.push('页面打开后出现新的错误：' + fresh.slice(0, 3).join('；')); }
        else open('ok', '应用能正常打开');
        if (opened) {
          const phone = row('看手机上的样子');
          if (now.overflow && !was?.overflow) { phone('bad', '手机上内容超出了屏幕'); issues.push('在 390 像素宽的手机屏幕上，页面内容横向超出了屏幕，改之前没有这个问题。'); }
          else phone('ok', now.overflow ? '手机上内容超出屏幕，改之前就是这样' : '手机上显示正常');
        }
      }
      if (recipe.test) {
        const test = row('运行应用自带的测试');
        const go = () => run_(recipe, ws.dir, signal), r = await go();
        signal.throwIfAborted();
        if (r.ok) test('ok', '自带的测试都通过了');
        else {
          const old = await ws.atBase(go); signal.throwIfAborted();
          if (old.ok) { test('bad', '自带的测试没有通过'); issues.push('项目自带的测试没有通过：\n' + r.out.trim().slice(-2500)); }
          else test('ok', '自带的测试没有通过，改之前就是这样');
        }
        await ws.enforce(false); // 测试留下的文件不算改动
      }
      row('没有动到别的地方')('ok');
      act.live = false; act.title = issues.length ? '检查发现问题' : '检查过了'; if (issues.length) act.bad = `发现 ${issues.length} 个问题，退回给 ${task.agent} 修。`;
      this.put({ ...act }); return issues;
    } catch (e) { act.live = false; act.title = '检查停下了'; for (const r of act.rows) if (r.state === 'run') r.state = 'bad'; this.put({ ...act }); throw e; }
  }

  /** 实际改动比小改大时，先问用户 */
  private weigh(run: Run, risk?: string): StageId | 'wait' {
    if (!risk || run.agreed) return 'save';
    return this.hold(run, { title: '这次的改动比较大，要用上吗？', text: `${risk}。检查都通过了，可以先打开预览看看改之后的样子。`, side: 'new', choices: [{ id: 'use', name: '用上', sub: '保存成新版本，随时能撤销' }, { id: 'drop', name: '不要这次改动', sub: '应用保持原样' }] });
  }

  private hold(run: Run, ask: { title: string; text: string; side?: Side; choices: Choice[] }): 'wait' {
    this.post(run.task.id, { kind: 'ask', ...ask }); this.held.set(run.task.id, run); this.current = undefined;
    this.set(run.task, { status: 'waiting' }); return 'wait';
  }

  async answer(taskId: string, messageId: string, choice: string) {
    const run = this.held.get(taskId), m = this.store.messages(taskId).find((x) => x.id === messageId);
    if (m?.kind === 'ask' && !m.picked && m.flip) {
      this.put({ ...m, picked: choice }); if (choice !== 'keep') return;
      const p = this.project(this.task(taskId).projectId); await this.lock(p.id, () => this.keep(p)); return this.toggle(taskId, m.flip);
    }
    if (!run || m?.kind !== 'ask' || m.picked || !m.choices.some((c) => c.id === choice)) return;
    if (this.current) throw new Error(`“${this.current.task.title}”还在进行`);
    this.held.delete(taskId); this.put({ ...m, picked: choice }); run.stop = new AbortController();
    if (choice === 'drop' || choice === 'cancel') {
      await this.dropDesk(taskId); this.post(taskId, { kind: 'say', text: choice === 'cancel' ? '好的，什么都没有动。处理好以后，再跟我说一次就行。' : '好的，这次改动没有用上，你的应用还是原来的样子。' });
      this.set(run.task, { status: 'done', stage: -1 }); this.relax(run.task.projectId); await this.pushView(run.task.projectId); return;
    }
    if (choice.startsWith('agent:')) { run.tries = 0; this.begin(run, choice.slice(6) as AgentName); return; }
    this.current = run;
    if (choice === 'use') run.agreed = true;
    if (choice === 'retry') run.tries = 0;
    if (choice === 'keep' || choice === 'save') run.keep = true;
    const stage: StageId = choice === 'keep' ? 'do' : choice === 'use' || choice === 'save' ? 'save' : 'auto';
    this.set(run.task, { status: 'running', stage: run.task.stages.findIndex((s) => s.id === stage) });
    void this.drive(run);
  }

  private async stageSave(run: Run): Promise<'end' | 'wait'> {
    const { task } = run, { ws } = this.desk(task), p = this.project(task.projectId), title = run.title || task.title;
    let commit: string;
    try {
      commit = await this.lock(p.id, async () => {
        if (run.keep) { await this.keep(p); run.keep = false; }
        const base = await git(p.path, 'rev-parse', 'HEAD'), c = await ws.merge(title);
        if (!this.store.versions(p.id).length) this.addVersion(p.id, base, '开始用 Waylo 时的样子', []);
        this.addVersion(p.id, c, title, [...this.live(p.id), c]); return c;
      });
    } catch (e) {
      if (e instanceof Unsaved) return this.hold(run, { title: '你的项目里有还没存档的改动', text: `这次改动已经做好了。你在这期间也改了项目里的文件，要先存好才能合在一起：\n${listed((await needsOf(p.path, detect(p.path))).unsaved)}`, choices: [{ id: 'save', name: '存好并用上', sub: '先把你的改动生成一个 Git 提交，再用上这次改动' }, { id: 'drop', name: '不要这次改动', sub: '应用保持原样' }] });
      if (e instanceof Conflict) return this.hold(run, { title: '和你自己的改动碰到了一起', text: '你在别处改了同样的地方，不能自动合在一起。可以不要这次改动，再重新说一遍要求。', choices: [{ id: 'drop', name: '不要这次改动', sub: '保留你自己的改动' }] });
      throw e;
    }
    const before = await run.before;
    this.post(task.id, { kind: 'done', title: '改好了，已经用上', commit, rows: [...run.did, '原来的样子保存在历史版本里'], before: before?.shot, after: run.after });
    this.host.emit({ type: 'reload', projectId: p.id, side: 'now' });
    return 'end';
  }

  private async failed(run: Run, e: unknown) {
    const { task } = run, stopped = run.stop.signal.aborted || e instanceof Stopped;
    this.current = undefined;
    if (this.closing) return;
    // 停下或出错时，半成品不保留；正式项目一直没有动过
    await this.dropDesk(task.id);
    if (stopped) { this.set(task, { status: 'stopped' }); return; }
    const setup = e instanceof SetupError, login = e instanceof NeedLogin, others = this.agents.filter((a) => a.status === 'ready' && a.name !== task.agent);
    if (login) void this.refreshAgents();
    const text = login ? `请先在终端里登录 ${task.agent === 'Claude' ? 'Claude Code' : 'Codex'}，再点“再试一次”。` : (e instanceof Error ? e.message : String(e)).slice(0, 400);
    this.hold({ ...run, before: undefined }, { title: setup ? '应用需要的组件没有装好' : login ? `${task.agent} 还没有登录` : `${task.agent} 没有做完`, text: `${text}\n你的应用没有受影响。`, choices: [{ id: `agent:${task.agent}`, name: '再试一次', sub: setup ? '重新安装，然后接着改' : `还是由 ${task.agent} 来做` }, ...(setup ? [] : others).map((o) => ({ id: `agent:${o.name}`, name: `换 ${o.name} 来做`, sub: '从头开始改' })), { id: 'drop', name: '先不做了', sub: '应用保持原样' }] });
  }

  // ---------- 收尾、撤销和历史 ----------
  private rest(taskId: string) {
    const d = this.desks.get(taskId); if (!d) return;
    const t = this.task(taskId);
    // 追问时保留现场；其他情况下副本已经没有用，马上清掉
    if (t.status !== 'waiting') { void this.dropDesk(taskId); return; }
    d.idle = setTimeout(() => void this.dropDesk(taskId), IDLE); d.idle.unref();
  }
  private async dropDesk(taskId: string) {
    const d = this.desks.get(taskId); if (!d) return;
    this.desks.delete(taskId); clearTimeout(d.idle);
    await Promise.all([this.hide(`${this.task(taskId).projectId}:new`), d.agent?.close()]);
    try { d.ws.remove(); } catch { /* 下次启动时会再清一次 */ }
  }

  async toggle(taskId: string, messageId: string) {
    const m = this.store.messages(taskId).find((x) => x.id === messageId), t = this.task(taskId), p = this.project(t.projectId);
    if (m?.kind !== 'done') return;
    const { unsaved } = await needsOf(p.path, detect(p.path));
    if (unsaved.length) {
      this.post(t.id, { kind: 'ask', title: `你有 ${unsaved.length} 处改动还没有存档`, text: `先存好才能继续，这样你自己的改动不会丢：\n${listed(unsaved)}`, flip: m.id, choices: [{ id: 'keep', name: '存好并继续', sub: KEEP }, { id: 'cancel', name: '先不动', sub: '应用保持现在的样子' }] });
      return;
    }
    await this.write(p, async () => {
      const live = this.live(p.id), undo = live.includes(m.commit), name = `${undo ? '撤销' : '恢复'}：${t.title}`;
      const c = await flip(p.path, m.commit, undo, name);
      this.addVersion(p.id, c, name, undo ? live.filter((x) => x !== m.commit) : [...live, m.commit]);
    });
  }
  async restore(projectId: string, versionId: number) {
    const p = this.project(projectId), v = this.store.versions(projectId).find((x) => x.id === versionId);
    if (!v) throw new Error('没有找到这个版本');
    await this.write(p, async () => { if ((await needsOf(p.path, detect(p.path))).unsaved.length) await this.keep(p); const name = `退回到：${v.name}`; this.addVersion(p.id, await goBack(p.path, v.commit, name), name, v.live); });
  }
  private async write(p: Project, fn: () => Promise<void>) {
    try { await this.lock(p.id, fn); } catch (e) {
      if (e instanceof Unsaved) throw new Error('项目里有还没有存档的改动，请先存好再试');
      if (e instanceof Conflict) throw new Error('后来的改动也动了同样的地方，不能单独撤销。可以在“历史版本”里退回');
      throw e;
    }
    this.host.emit({ type: 'reload', projectId: p.id, side: 'now' }); await this.pushView(p.id);
  }

  async diff(taskId: string): Promise<DiffFile[]> {
    const d = this.desks.get(taskId), t = this.task(taskId);
    if (d?.ready && d.ws.saved !== d.ws.base) return diffOf(join(d.ws.root, 'engine.git'), d.ws.base, d.ws.saved);
    const m = this.store.messages(taskId).findLast((x) => x.kind === 'done');
    return m?.kind === 'done' ? diffOf(this.project(t.projectId).path, m.commit + '^', m.commit) : [];
  }
  async removeLater(projectId: string, id: number) { this.store.removeLater(projectId, id); await this.pushView(projectId); }

  async close() {
    this.closing = true; this.quit.abort(); this.current?.stop.abort(new Stopped());
    await Promise.all([...[...this.desks.values()].map((d) => d.agent?.close()), ...[...this.shown.keys()].map((k) => this.hide(k)), ...[...this.installs.values()].map((x) => x.catch(() => {}))]);
    this.store.close();
  }
}

export const partition = (projectId: string) => `persist:app-${projectId}`;
const listed = (files: string[]) => files.slice(0, 8).map((f) => `· ${f}`).join('\n') + (files.length > 8 ? `\n· 还有 ${files.length - 8} 处` : '');
const run_ = (r: Recipe, dir: string, signal: AbortSignal) => run(r.manager, scriptArgs(r.manager, 'test', []), dir, { timeout: 180_000, signal, env: { CI: '1' } });

/** 把 agent 的动作换成看得懂的一行。返回是否有变化。 */
function track(rows: Map<string, Row>, c: ToolCall, dir: string): boolean {
  const verb = c.kind === 'edit' || c.kind === 'delete' || c.kind === 'move' ? '改' : c.kind === 'read' || c.kind === 'search' ? '看' : c.kind === 'execute' ? '运行' : '';
  if (!verb) return false;
  const file = c.paths[0] && relative(dir, c.paths[0]);
  const text = verb === '运行' ? '运行命令查看或检查' : file && !file.startsWith('..') ? `${verb} ${file}` : `${verb}代码`;
  const state = c.status === 'failed' ? 'bad' : c.status === 'completed' ? 'ok' : 'run', old = rows.get(text);
  if (old?.state === state || (old?.state === 'ok' && state === 'run')) return false;
  if (state === 'bad' && verb !== '改') return false;
  rows.set(text, { text, state }); return true;
}
