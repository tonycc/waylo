import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentName, Attached, FlowDef, Plan, Row, SendInput, Task, WalkResult, WalkStep } from '../shared/types.ts';
import { NeedLogin, type Agent } from './agent.ts';
import { readDef } from './defs.ts';
import { detect, installArgs } from './detect.ts';
import { fetchElectron } from './desktop.ts';
import { needTool } from './tools.ts';
import { PLACE, pictures, place, type Picture } from './files.ts';
import { SetupError, Stopped, listed, watcher, type Ask, type Desk, type Engine, type Run } from './engine.ts';
import { GitError, here } from './git.ts';
import { publish, readyToPublish } from './github.ts';
import { run as exec } from './proc.ts';
import { PROTO, STEPS_AGAIN, buildPrompt, flowChatPrompt, judgePrompt, parse, protoPrompt, reviewPrompt, stepsPrompt, type Answer } from './prompts.ts';
import { Conflict, FLOW_NEVER, Unsaved } from './workspace.ts';

/** walk 是检查的一部分：试用前由 Waylo 先操作一遍 */
const STEPS = ['proto', 'build', 'check', 'walk', 'try', 'use', 'pr'] as const;
export type FlowStep = (typeof STEPS)[number];
const NAMES: Record<FlowStep, string> = { proto: '原型', build: '开发', check: '检查', walk: '检查', try: '试用', use: '用上', pr: '提交 PR' };

type AskKind = 'proto' | 'walk' | 'keep' | 'try' | 'stuck' | 'disagree' | 'replan' | 'failed' | 'conflict' | 'question' | 'drop' | 'pr';
/** 一件事的流程。每走一步就存下来，关掉 Waylo 再打开能接着走。 */
export interface Flow {
  taskId: string; projectId: string;
  status: 'active' | 'paused' | 'done' | 'dropped';
  /** 开始时锁定的流程和方案，中途改设置不影响它 */
  def: FlowDef; plan: Plan;
  /** 正在做第几个任务、走到哪一步 */
  at: number; step: FlowStep; tries: number;
  who: { build: AgentName; check: AgentName; proto?: AgentName };
  /** 要修的问题；用户的补充；等着做的无关小改；用户想改的方案 */
  issues: string[]; notes: string[]; small: SendInput[]; replan?: string;
  did: string[]; how?: string;
  /** 上次检查提出的问题，复查时只核对这些；检查时留意到的少见情况，试用时告诉用户 */
  asked?: string[]; rare?: string[];
  /** 从零开始做的项目 */
  fresh?: boolean;
  /** 用户确认过原型 */
  proto?: boolean;
  /** 通过了检查的版本。之后又有改动时要重新检查 */
  passed?: string;
  /** 试用前要操作的步骤。只存在这里，负责开发的 AI 看不到 */
  walk?: { steps: WalkStep[]; /** 用户同意操作 */ agreed?: boolean; /** 用户选择自己试 */ self?: boolean; /** 用户想怎么改步骤 */ notes?: string[]; /** 都操作通过了 */ done?: boolean; /** 没能操作成的那一条 */ unsure?: string; /** 步骤为什么变了 */ changed?: boolean };
  /** 副本里的进度 */
  base?: string; saved?: string;
  ask?: { id: string; kind: AskKind };
  page: string;
}

/** 开发流程：开发、检查、试用、用上，按任务循环。步骤和次数由这里控制，AI 不能自己推进。 */
export class Flows {
  private talks = new Map<string, Promise<void>>();
  private chats = new Set<Agent>();
  constructor(private e: Engine) {}

  of(taskId: string): Flow | undefined { const f = this.e.store.flow(taskId); return f && this.open(f) ? f : undefined; }
  active(projectId: string): Flow | undefined { return this.e.store.flows(projectId).find((f) => this.open(f)); }
  private open(f: Flow) { return f.status === 'active' || f.status === 'paused'; }
  private save(f: Flow) { this.e.store.saveFlow(f); }
  /** 说话和走流程会同时改同一条记录，所以每次都读最新的再改 */
  private edit(taskId: string, change: (f: Flow) => void): Flow { const f = this.e.store.flow(taskId)!; change(f); this.save(f); return f; }

  // ---------- 开始 ----------
  /** id：用哪一套流程；没有时按项目是不是空的来定 */
  async start(task: Task, planId: string, order: number[], id?: string): Promise<void> {
    const e = this.e, m = e.store.message(planId); if (m?.kind !== 'plan' || m.picked) return;
    const items = order.map((i) => m.plan.items[i]).filter((x) => !!x);
    if (!items.length) throw new Error('至少要留一个任务');
    if (e.runs.has(task.id)) throw new Error(`“${task.title}”还在进行，做完再开始`);
    const p = e.project(task.projectId), fresh = e.blank(p.id), { def, problem } = readDef(p.path, id ?? (fresh ? 'new' : 'feature')), ready = e.ready();
    const build = m.agent && ready.includes(m.agent) ? m.agent : def.build.who && ready.includes(def.build.who) ? def.build.who : ready[0];
    if (!build) throw new Error('现在没有可以用的 AI');
    if (e.enqueue(task, () => void this.start(e.task(task.id), planId, order, id).catch((x: Error) => { e.post(task.id, { kind: 'say', text: `没能自动开始：${x.message}` }); e.set(task, { status: 'waiting' }); }), { whole: true })) return;
    if (problem) e.post(task.id, { kind: 'note', text: `项目里的流程设置有问题：${problem}。这次先用默认流程。` });
    // 选了“只用某个 AI”时，检查也由它来做，但用一个全新的会话
    const wanted = m.agent ?? def.check.who, usable = (a?: AgentName) => (a && ready.includes(a) ? a : undefined), other = ready.find((a) => a !== build) ?? build;
    const look = m.plan.look && def.proto.when !== 'never', plan = { ...m.plan, items, look };
    e.put({ ...m, plan, picked: 'start' });
    const flow: Flow = { taskId: task.id, projectId: p.id, status: 'active', def, plan, fresh, at: 0, step: look ? 'proto' : 'build', tries: 0, who: { build, check: usable(wanted) ?? other, proto: m.agent ? undefined : usable(def.proto.who) }, issues: [], notes: [], small: [], did: [], page: '/' };
    this.save(flow); this.mark(flow, 'running'); void this.drive(task.id);
  }

  /** 按流程设置整理方案：要不要先做原型，要不要分任务 */
  shape(projectId: string, plan: Plan): Plan {
    const { def } = readDef(this.e.project(projectId).path, this.e.blank(projectId) ? 'new' : 'feature'), { items } = plan;
    return { ...plan, look: def.proto.when === 'auto' ? plan.look ?? false : def.proto.when === 'always',
      ...(def.split.when === 'never' && items.length > 1 && { items: [{ title: plan.title, do: items.flatMap((x) => x.do), try: items.map((x) => x.try).filter(Boolean).join('\n') }] }) };
  }

  /** 把进度交给界面 */
  private mark(f: Flow, status: Task['status']) {
    const t = this.e.task(f.taskId), show = STEPS.filter((s) => s !== 'walk' && (s !== 'proto' || (f.plan.look && f.at === 0)) && (s !== 'pr' || f.def.pr));
    this.e.set(t, { status, agent: (f.step === 'proto' && f.who.proto) || f.who.build, stage: show.indexOf(f.step === 'walk' ? 'check' : f.step), flow: { state: f.status === 'paused' ? 'paused' : 'active', at: f.at, count: f.plan.items.length, name: f.plan.items[f.at]?.title ?? '' },
      stages: show.map((id) => ({ id, name: NAMES[id], who: id === 'proto' ? f.who.proto ?? f.who.build : id === 'build' ? f.who.build : id === 'check' ? (f.def.check.review ? `Waylo 和 ${f.who.check}` : 'Waylo') : id === 'try' ? '你' : 'Waylo' })) });
  }

  // ---------- 副本 ----------
  /** 找到这个流程的副本；重新打开 Waylo 后，从存下的进度接上 */
  peek(f: Flow): Desk | undefined { return this.e.desks.get(f.taskId) ?? (f.base ? this.desk(f) : undefined); }
  desk(f: Flow): Desk {
    const d = this.e.desk(f.projectId, f.taskId, FLOW_NEVER);
    if (!d.ready && f.base && f.saved && d.ws.attach(f.base, f.saved)) d.ready = true;
    return d;
  }
  private keepDesk(taskId: string, d: Desk) { this.edit(taskId, (f) => { f.base = d.ws.base; f.saved = d.ws.saved; }); }

  /** 建好副本，或者把项目里新的改动同步进来 */
  private async ready(run: Run, keep: boolean): Promise<Desk | undefined> {
    const e = this.e, id = run.task.id, f = this.of(id)!, signal = run.stop.signal; let d = this.desk(f); here(e.project(f.projectId).path);
    // 副本不在了（例如被清理软件删掉）：从项目现在的样子重新做这个任务
    if ((d.ready || f.base) && !d.ws.exists()) {
      if (d.ready) await e.dropDesk(id);
      this.edit(id, (x) => { x.base = x.saved = undefined; if (x.step !== 'proto') x.step = 'build'; x.tries = 0; x.did = []; x.issues = []; x.asked = x.rare = x.walk = x.passed = undefined; });
      if (f.step !== 'proto') e.post(id, { kind: 'note', text: '这个任务还没用上的改动不见了，要重新做一遍。你的项目没有受影响。' });
      this.mark(this.of(id)!, 'running'); d = this.desk(this.of(id)!);
    }
    if (d.ready) {
      await e.tidy(d);
      // 上次可能停在一半，先收好已经写下的部分，再同步
      const p = e.project(f.projectId); if (keep) await e.lock(p.id, () => e.keep(p));
      const { kept } = await d.ws.enforce(true); if (kept.length) await d.ws.save('没有做完的部分');
      try { if (await d.ws.sync()) this.keepDesk(id, d); } catch (x) { if (!(x instanceof Conflict)) throw x; this.keepDesk(id, d); this.clash(id); return undefined; }
      return d;
    }
    run.keep = keep;
    if (!await e.prepare(run, (ask) => this.ask(id, 'keep', ask))) return undefined;
    run.before ??= e.look(f.projectId, 'now', f.page);
    await e.cleared(id); await d.ws.create(); await d.ws.carry(signal); d.ready = true; this.keepDesk(id, d);
    return d;
  }

  // ---------- 走流程 ----------
  async drive(taskId: string, keep = false): Promise<void> {
    const e = this.e, task = e.task(taskId);
    if (e.closing || e.runs.has(taskId) || !this.of(taskId)) return;
    if (e.enqueue(task, () => void this.drive(taskId, keep))) return;
    const run: Run = { task, key: taskId, input: { projectId: task.projectId, text: '', page: '/' }, stop: new AbortController(), next: 'do', log: [], tries: 0, title: '', did: [], agreed: true, holds: true };
    void e.endChats((_, x) => x === taskId); // 方案定了，接下来是开发和检查，先让出内存
    e.runs.set(taskId, run);
    const free = () => { if (e.runs.get(taskId) === run) e.runs.delete(taskId); };
    try {
      for (;;) {
        run.stop.signal.throwIfAborted();
        const f = this.of(taskId); if (!f || f.status !== 'active') { free(); return; }
        run.input.page = f.page;
        // 一步结束后，先处理这期间用户说的话
        if (f.replan) { free(); this.askReplan(f); return; }
        if (f.small.length) { free(); await this.doSmall(f); return; }
        if (f.notes.length && f.step !== 'build' && f.step !== 'proto') this.edit(taskId, (x) => { x.step = 'build'; x.tries = 0; x.asked = undefined; });
        this.mark(this.of(taskId)!, 'running');
        if (this.of(taskId)!.step === 'pr') { free(); await this.offer(taskId); return; }
        const d = await this.ready(run, keep); keep = false;
        if (!d) { free(); return; }
        run.stop.signal.throwIfAborted(); const now = this.of(taskId)!; // 准备时可能退回了上一步
        const go = now.step === 'proto' ? await this.proto(run, d) : now.step === 'build' ? await this.build(run, d) : now.step === 'walk' ? await this.walk(run, d) : now.step === 'check' ? await this.check(run, d) : now.step === 'try' ? await this.tryOut(run, d) : await this.use(run, d);
        if (!go) { free(); return; }
      }
    } catch (x) { free(); await this.failed(run, x); }
    finally { if (!e.closing) { e.relax(task.projectId); await e.pushView(task.projectId).catch(() => {}); e.pump(task.projectId); } }
  }

  /** 先做一个能点开看的样子。它只是一个单独的文件，不进入项目。 */
  private async proto(run: Run, d: Desk): Promise<boolean> {
    const e = this.e, id = run.task.id, f = this.of(id)!, name = f.who.proto ?? f.who.build, signal = run.stop.signal, keep = join(e.protoDir(id), 'index.html'), file = join(d.ws.dir, PLACE, PROTO);
    const act = e.post(id, { kind: 'act', who: name, title: f.notes.length ? '正在改原型' : '正在做原型', live: true, rows: [], files: [] });
    const end = (title: string, rows: Row[] = []) => e.put({ ...act, live: false, title, rows });
    try {
      if (d.agent?.name !== name) { await d.agent?.close(); d.agent = undefined; }
      const first = !d.agent; d.agent ??= await e.openAgent(name, d.ws.dir, { taskId: id }); signal.throwIfAborted();
      const notes = [...f.notes], files = first || notes.length ? e.files(id) : []; place(files, d.ws.dir);
      if (existsSync(keep)) place([{ name: PROTO, path: keep }], d.ws.dir); else { mkdirSync(join(d.ws.dir, PLACE), { recursive: true }); rmSync(file, { force: true }); }
      const images = pictures(files); let issues: string[] = [], a: Answer | undefined;
      for (let n = 0; n < 2; n++) {
        const r = await d.agent.prompt(protoPrompt({ files, dir: d.ws.dir, agent: name, first: first && !n, plan: f.plan, at: 0, issues, notes: n ? [] : notes, before: e.store.messages(id), blank: !!f.fresh, desktop: f.plan.desktop || detect(e.project(f.projectId).path).kind === 'desktop', extra: f.def.proto?.note }), { text: () => {}, tool: () => {} }, images.splice(0));
        signal.throwIfAborted(); if (r.stopped) throw new Stopped();
        await d.ws.enforce(false); // 原型之外的改动都不要
        a = parse(r.text);
        if (a.kind === 'unclear' && a.text) { end('有个问题要问你'); this.edit(id, (x) => { x.notes = x.notes.slice(notes.length); }); e.post(id, { kind: 'say', text: a.text }); this.wait(id, 'question'); return false; }
        if (!existsSync(file)) { issues = [`没有找到 ${PLACE}/${PROTO}，请把原型写到这个文件里`]; continue; }
        mkdirSync(e.protoDir(id), { recursive: true }); copyFileSync(file, keep); e.host.emit({ type: 'reload', projectId: f.projectId, side: 'new' });
        const look = await e.look(f.projectId, 'new', '/'); signal.throwIfAborted();
        issues = !look ? [] : [...(look.opened ? [] : ['页面打不开，或者是空白的']), ...look.errors.slice(0, 3), ...(look.overflow && !f.plan.desktop && detect(e.project(f.projectId).path).kind !== 'desktop' ? ['在 390 像素宽的手机屏幕上，内容横向超出了屏幕'] : [])];
        if (!issues.length) break;
      }
      if (!existsSync(keep)) throw new Error(`${name} 没有做出原型`);
      this.edit(id, (x) => { x.notes = x.notes.slice(notes.length); });
      end(notes.length ? '原型改好了' : '原型做好了', (a?.did ?? []).map((text) => ({ text, state: 'ok' })));
      this.doze(d);
      this.ask(id, 'proto', { title: '先看看样子对不对', text: `${a?.how || '打开看一看，点一点。'}\n\n这只是样子，内容都是例子，还没有真实的功能。${issues.length ? '它打开时有点小毛病，不影响看样子。' : ''}想改哪里，直接在下面说。`, side: 'new', choices: [{ id: 'ok', name: '就照这个做', sub: `开始做${f.plan.items.length > 1 ? `第一个任务“${f.plan.items[0]!.title}”` : '真实的功能'}` }] });
      return false;
    } catch (x) { end(signal.aborted ? '停下了' : '没有做完'); throw x; }
  }
  /** 等用户可能要很久，过一会儿就关掉 AI，省下内存 */
  private doze(d: Desk) { clearTimeout(d.idle); d.idle = setTimeout(() => { const a = d.agent; d.agent = undefined; void a?.close(); }, 5 * 60_000); d.idle.unref(); }

  private async build(run: Run, d: Desk): Promise<boolean> {
    const e = this.e, id = run.task.id, f = this.of(id)!, name = f.who.build, signal = run.stop.signal, item = f.plan.items[f.at]!;
    run.before ??= e.look(f.projectId, 'now', f.page);
    const act = e.post(id, { kind: 'act', who: name, title: f.issues.length ? '正在修' : '正在开发', live: true, rows: [], files: [] });
    const end = (title: string, rows = act.rows) => e.put({ ...act, live: false, title, rows: rows.map((r) => (r.state === 'run' ? { ...r, state: 'ok' } : r)) });
    try {
      // 从零做的项目多半要用 Node.js。AI 启动后就看不到新装的命令了，所以先备好；没装成也照样做
      if (f.fresh) { const t = setTimeout(() => { act.rows = [{ text: '准备 Node.js，第一次可能要几分钟', state: 'run' }]; e.put({ ...act }); }, 1000); await needTool('npm', signal).catch(() => signal.throwIfAborted()).finally(() => clearTimeout(t)); }
      if (d.agent?.name !== name) { await d.agent?.close(); d.agent = undefined; }
      const first = !d.agent; d.agent ??= await e.openAgent(name, d.ws.dir, { taskId: id }); signal.throwIfAborted();
      const notes = [...f.notes], was = d.ws.saved, seen = watcher(d.ws, (rows) => { act.rows = rows; e.put({ ...act }); });
      // 新的会话要给全部文件；接着说时只在用户有补充时再给
      const files = first || notes.length ? e.files(id) : []; place(files, d.ws.dir);
      if (f.proto) place([{ name: PROTO, path: join(e.protoDir(id), 'index.html') }], d.ws.dir);
      const r = await d.agent.prompt(buildPrompt({ proto: f.proto, scratch: f.fresh && f.at === 0 && d.ws.saved === d.ws.base, files, dir: d.ws.dir, agent: name, first, plan: f.plan, at: f.at, issues: f.issues, notes, extra: f.def.build.note, before: e.store.messages(id), started: d.ws.saved !== d.ws.base }), { text: () => {}, tool: seen.tool }, pictures(files)).finally(seen.stop);
      signal.throwIfAborted(); if (r.stopped) throw new Stopped();
      const a = parse(r.text), { kept, reverted } = await d.ws.enforce(true);
      if (kept.length) await d.ws.save(item.title);
      let broken: string | undefined;
      if (kept.includes('package.json')) { await e.hide(`${f.projectId}:new`); broken = await this.deps(d.ws.dir, signal); }
      if (broken === undefined && kept.includes('package.json')) { const more = await d.ws.enforce(true); if (more.kept.length) await d.ws.save('更新组件清单'); }
      this.keepDesk(id, d);
      this.edit(id, (x) => { x.notes = x.notes.slice(notes.length); x.issues = broken ? [`新加的组件装不上：\n${broken}`] : []; if (a.did.length && !f.issues.length) x.did = [...x.did, ...a.did]; if (a.how) x.how = a.how; });
      if (reverted.length) e.post(id, { kind: 'note', text: `${name} 还动了 ${reverted.slice(0, 3).join('、')}，这些文件不归这次改，已经还原。` });
      if (a.kind === 'unclear' && a.text) { end('有个问题要问你'); e.post(id, { kind: 'say', text: a.text }); this.wait(id, 'question'); return false; }
      if (d.ws.saved === was && f.issues.length && a.disagree) {
        end('有不同意见');
        this.edit(id, (x) => { x.issues = f.issues; });
        this.ask(id, 'disagree', { title: `${name} 和检查的意见不一样`, text: `检查认为：${f.issues.join('；')}\n\n${name} 认为不用改：${a.disagree}`, choices: [{ id: 'fix', name: '按检查的意见改', sub: `${name} 会照着改` }, { id: 'keep', name: `按 ${name} 的意见`, sub: '不改这一点，直接请你试用' }] });
        return false;
      }
      if (d.ws.saved === d.ws.base) {
        end('没有改动'); if (a.text) e.post(id, { kind: 'say', text: a.text });
        this.ask(id, 'failed', { title: '这个任务没有做出改动', text: '可以补充说明要做成什么样，也可以让它再试一次。', choices: this.others(f, 'build') }); return false;
      }
      end(f.issues.length ? '修好了' : '做好了', a.did.length ? a.did.map((t) => ({ text: t, state: 'ok' })) : act.rows);
      this.edit(id, (x) => { x.step = x.issues.length ? 'build' : 'check'; if (x.issues.length) x.tries++; });
      if (broken && this.of(id)!.tries > f.def.check.max) { this.stuck(id); return false; }
      return true;
    } catch (x) { end(signal.aborted ? '停下了' : '没有做完'); throw x; }
  }

  /** 新加了组件时装上。成功时返回 undefined。 */
  private async deps(dir: string, signal?: AbortSignal): Promise<string | undefined> {
    const { manager } = detect(dir); await needTool(manager, signal); const r = await exec(manager, installArgs(dir, manager).at(-1)!, dir, { timeout: 10 * 60_000, signal });
    signal?.throwIfAborted(); return r.ok ? detect(dir).kind === 'desktop' ? fetchElectron(dir, signal) : undefined : r.out.trim().slice(-1200);
  }

  private async check(run: Run, d: Desk): Promise<boolean> {
    const e = this.e, id = run.task.id, f = this.of(id)!;
    run.label = { who: 'Waylo', title: '正在自动检查' }; run.log = []; e.progress(run, []);
    let issues = await e.stageAuto(run); e.finish(run, issues.length ? '检查发现问题' : '自动检查通过');
    if (!issues.length && f.def.check.review) issues = await this.review(run, d, f);
    if (!issues.length) { this.edit(id, (x) => { x.step = 'walk'; x.passed = d.ws.saved; }); return true; }
    return this.back(id, issues);
  }
  /** 退回修改；次数用完就请用户决定 */
  private back(id: string, issues: string[]): boolean {
    const f = this.of(id)!, again = f.tries < f.def.check.max;
    this.edit(id, (x) => { x.issues = issues; if (again) { x.step = 'build'; x.tries++; } });
    if (again) return true;
    this.stuck(id); return false;
  }
  private stuck(id: string) {
    const f = this.of(id)!;
    this.ask(id, 'stuck', { title: '检查还是没有通过', text: `已经退回修改 ${f.def.check.max} 次，还有这些问题：\n${f.issues.map((x) => `· ${x.slice(0, 300)}`).join('\n')}\n\n你的项目没有受影响。`, side: 'new', choices: [{ id: 'retry', name: '再修一次', sub: '也可以先告诉它怎么改' }, { id: 'try', name: '我自己试试看', sub: '带着这些问题进入试用，由你决定要不要用' }, { id: 'pause', name: '先放一放', sub: '改动保留着，以后可以接着做' }] });
  }

  /** 试用前先操作一遍：写步骤，请用户确认，逐条操作。确认之前不操作。 */
  private async walk(run: Run, d: Desk): Promise<boolean> {
    const e = this.e, id = run.task.id, signal = run.stop.signal, f = this.of(id)!, last = f.at + 1 >= f.plan.items.length, skip = f.def.try === 'end' && !last, next = () => { this.edit(id, (x) => { x.step = skip ? 'use' : 'try'; }); return true; };
    if (f.passed !== d.ws.saved) { this.edit(id, (x) => { x.step = 'check'; }); return true; } // 这期间又有改动
    if (skip || !f.def.check.walk || !detect(d.ws.dir).dev || f.walk?.self) return next();
    if (!f.walk?.steps.length || f.walk.notes?.length) await this.writeSteps(run, d, f);
    const w = this.of(id)!.walk;
    if (!w?.steps.some((s) => !s.self)) return next();
    if (!w.agreed) { this.askWalk(id); return false; }
    let steps = w.steps;
    for (let n = 0; ; n++) {
      const act = e.post(id, { kind: 'act', who: 'Waylo', title: '正在按步骤操作一遍', live: true, rows: [], files: [] }), todo = steps.filter((s) => !s.self);
      let r: WalkResult | undefined;
      try { r = await e.walk(f.projectId, todo, signal); signal.throwIfAborted(); } catch (x) { e.put({ ...act, live: false, title: signal.aborted ? '停下了' : '没有做完' }); throw x; }
      await d.ws.enforce(false); // 操作时应用自己写下的文件不算改动
      const rows = todo.flatMap((s, i): Row[] => (r?.steps[i] ? [{ text: s.text, state: r.steps[i].ok ? 'ok' : 'bad' }] : [])), bad = r ? r.steps.findIndex((s) => !s.ok) : 0;
      if (r && bad < 0 && r.steps.length === todo.length) {
        e.put({ ...act, live: false, title: `操作过一遍，${todo.length} 步都通过`, rows });
        this.edit(id, (x) => { if (x.walk) { x.walk.done = true; x.walk.unsure = undefined; } }); return next();
      }
      e.put({ ...act, live: false, title: `第 ${Math.max(bad, 0) + 1} 步没有通过`, rows });
      if (!r) return this.back(id, ['应用没有启动起来，不能操作。']);
      const a = await this.judge(run, d, f, steps, steps.indexOf(todo[bad]!), r, bad);
      if (a.kind !== 'steps' || !a.steps) { const issues = a.issues?.length ? a.issues : [`${todo[bad]!.text}：${r.steps[bad]?.why ?? '没有做到'}`]; this.edit(id, (x) => { x.asked = issues; }); return this.back(id, issues); }
      const same = a.steps.length === steps.length && a.steps.every((s, i) => s.text === steps[i]!.text && !s.self === !steps[i]!.self);
      if (n >= 2) { this.edit(id, (x) => { if (x.walk) { x.walk.done = false; x.walk.unsure = todo[bad]!.text; } }); return next(); }
      steps = a.steps;
      this.edit(id, (x) => { x.walk = { steps, agreed: same, changed: !same }; });
      // 用户看到的步骤变了，要重新确认
      if (!same) { this.askWalk(id); return false; }
    }
  }
  private askWalk(id: string) {
    const f = this.of(id)!, w = f.walk!;
    this.ask(id, 'walk', { title: '试用前，我先操作一遍，可以吗？', text: `${w.changed ? '步骤和刚才不一样了，请再看一下。' : ''}我会在后台窗口里照下面的步骤操作新做好的部分，用的是测试内容。你同意之前，我不会操作。想改哪一步，直接在下面说。`, side: 'new', steps: w.steps.map(({ text, self }) => ({ text, ...(self && { self }) })), choices: [{ id: 'go', name: '开始操作', sub: '每一步都通过后，再请你试用' }, { id: 'self', name: '我自己试', sub: '这个任务不用先操作，直接试用' }] });
  }

  /** 请负责检查的 AI 做一件只看不改的事 */
  private async asking(run: Run, d: Desk, title: string, done: string, fn: (ask: (text: string, images?: Picture[]) => Promise<Answer>) => Promise<Answer>): Promise<Answer> {
    const e = this.e, id = run.task.id, name = this.of(id)!.who.check, signal = run.stop.signal, act = e.post(id, { kind: 'act', who: name, title, live: true, rows: [], files: [] });
    let agent: Agent | undefined;
    try {
      agent = run.chat = await e.openAgent(name, d.ws.dir, { readOnly: true }); signal.throwIfAborted();
      const a = await fn(async (text, images) => { const r = await agent!.prompt(text, { text: () => {}, tool: () => {} }, images); signal.throwIfAborted(); if (r.stopped) throw new Stopped(); return parse(r.text); });
      await d.ws.enforce(false); e.put({ ...act, live: false, title: done }); return a;
    } catch (x) { e.put({ ...act, live: false, title: signal.aborted ? '停下了' : '没有做完' }); throw x; } finally { run.chat = undefined; await agent?.close(); }
  }
  private async writeSteps(run: Run, d: Desk, f: Flow): Promise<void> {
    const id = run.task.id, notes = f.walk?.notes ?? [];
    const a = await this.asking(run, d, '正在想怎么试', '想好了怎么试', async (ask) => {
      const x = await ask(stepsPrompt({ dir: d.ws.dir, agent: f.who.check, plan: f.plan, at: f.at, before: this.e.store.messages(id), old: f.walk?.steps, notes }));
      return x.steps ? x : ask(STEPS_AGAIN);
    });
    if (!a.steps) this.e.post(id, { kind: 'note', text: '这次没有想出能自动操作的步骤，要请你自己多试一下。' });
    this.edit(id, (x) => { x.walk = { steps: a.steps ?? [], notes: x.walk?.notes?.slice(notes.length) }; });
  }
  /** 没有通过时，看是应用的问题，还是步骤写得不准 */
  private judge(run: Run, d: Desk, f: Flow, steps: WalkStep[], bad: number, r: WalkResult, at: number): Promise<Answer> {
    return this.asking(run, d, '正在看哪里不对', '找到原因了', (ask) => ask(judgePrompt({ dir: d.ws.dir, agent: f.who.check, plan: f.plan, at: f.at, before: this.e.store.messages(run.task.id), steps, bad, why: r.steps[at]?.why ?? '', page: r.page, errors: r.errors }), r.shot ? [{ mimeType: 'image/jpeg', data: r.shot }] : []));
  }

  /** 另一个 AI 对照方案检查。只提问题，改了什么都会还原，看完就关掉。 */
  private async review(run: Run, d: Desk, f: Flow): Promise<string[]> {
    const e = this.e, id = run.task.id, name = f.who.check, signal = run.stop.signal;
    const act = e.post(id, { kind: 'act', who: name, title: '正在检查', live: true, rows: [], files: [] });
    const end = (title: string, rows: Row[]) => e.put({ ...act, live: false, title, rows });
    let agent: Agent | undefined;
    try {
      agent = run.chat = await e.openAgent(name, d.ws.dir, { readOnly: true }); signal.throwIfAborted();
      const files = e.files(id), images = pictures(files); place(files, d.ws.dir); if (f.proto) place([{ name: PROTO, path: join(e.protoDir(id), 'index.html') }], d.ws.dir);
      const ask = async (text: string) => { const r = await agent!.prompt(text, { text: () => {}, tool: () => {} }, images.splice(0)); signal.throwIfAborted(); if (r.stopped) throw new Stopped(); return parse(r.text); };
      const text = reviewPrompt({ proto: f.proto, files, asked: f.asked, dir: d.ws.dir, agent: name, plan: f.plan, at: f.at, diff: await d.ws.patch(), changed: await d.ws.changed(), extra: f.def.check.note, before: e.store.messages(id) });
      let a = await ask(text);
      if (a.pass === undefined) a = await ask('请给出检查结论。最后一行照旧只写 JSON，要有 pass 和 issues。');
      await d.ws.enforce(false);
      if (a.pass === undefined) throw new Error(`${name} 没有给出检查结论`);
      const issues = a.pass ? [] : a.issues?.length ? a.issues : [a.text || '没有说明原因'];
      this.edit(id, (y) => { y.asked = issues.length ? issues : undefined; y.rare = [...new Set([...(f.asked ? y.rare ?? [] : []), ...(a.rare ?? [])])].slice(0, 3); });
      end(issues.length ? `发现 ${issues.length} 个问题` : '检查通过', issues.length ? issues.map((x) => ({ text: x, state: 'bad' })) : [{ text: '对照方案看过，没有发现问题', state: 'ok' }]);
      return issues;
    } catch (x) { end(signal.aborted ? '停下了' : '没有做完', []); throw x; } finally { run.chat = undefined; await agent?.close(); }
  }

  private async tryOut(run: Run, d: Desk): Promise<boolean> {
    const id = run.task.id, f = this.of(id)!, item = f.plan.items[f.at]!, risk = await d.ws.risk(true), { dev, app } = detect(d.ws.dir);
    // 全部做完才试一次时，前面的任务也要在这里一起试
    const all = f.def.try === 'end' && f.plan.items.length > 1 ? f.plan.items.map((x, i) => `${i + 1}. ${x.title}：${x.try || '看看和你想的是不是一样'}`).join('\n') : '';
    this.doze(d);
    const w = f.walk, mine = w && !w.self ? w.steps.filter((s) => s.self).map((s) => `· ${s.text}`) : [];
    const walked = `${w?.done ? '\n\nWaylo 已经按确认过的步骤操作过一遍，都通过了。' : w?.unsure ? `\n\n这一步 Waylo 没能操作成，请你重点试一下：\n· ${w.unsure}` : ''}${mine.length ? `\n\n这些会真的付款或发消息，Waylo 没有操作，留给你决定：\n${mine.join('\n')}` : ''}`;
    const left = f.issues.length ? `\n\n还没解决的问题：\n${f.issues.map((x) => `· ${x.slice(0, 300)}`).join('\n')}` : '';
    this.ask(id, 'try', { title: all ? `“${f.plan.title}”全部做好了，请你试一试` : `“${item.title}”做好了，请你试一试`, text: `${all || f.how || item.try || '打开应用，看看和你想的是不是一样。'}${walked}${left}${f.rare?.length ? `\n\n检查时还留意到少见的情况，不影响正常使用，要处理就说一声：\n${f.rare.map((x) => `· ${x.slice(0, 300)}`).join('\n')}` : ''}${risk ? `\n\n请留意：${risk}。` : ''}${app ? '\n\n应用会在它自己的窗口里打开，用的是单独的一份数据，看不到你平时存的内容，也不会动到它们。' : ''}\n\n哪里不满意，直接在下面说。`, side: dev || app ? 'new' : undefined, choices: [{ id: 'use', name: '可以，用上', sub: f.at + 1 < f.plan.items.length ? `存成一个版本，接着做“${f.plan.items[f.at + 1]!.title}”` : '存成一个版本，随时能回退' }] });
    return false;
  }

  private async use(run: Run, d: Desk): Promise<boolean> {
    const e = this.e, id = run.task.id, f = this.of(id)!, item = f.plan.items[f.at]!, p = e.project(f.projectId), files = await d.ws.changed();
    run.title = item.title; run.did = f.did;
    if (!run.after) run.after = (await e.look(f.projectId, 'new', f.page))?.shot;
    try { await e.merge(run, d.ws, f.plan.items.length > 1 ? `“${item.title}”已经用上` : '做好了，已经用上'); }
    catch (x) {
      if (x instanceof Unsaved) { this.ask(id, 'keep', { title: '你的项目里有还没存档的改动', text: `这个任务已经做好了。你在这期间也改了项目里的文件，要先存好才能合在一起：\n${listed(await e.unsaved(p))}`, choices: [{ id: 'keep', name: '存好并用上', sub: '先把你的改动存成一个版本' }, { id: 'pause', name: '先放一放', sub: '我自己先处理这些改动' }] }); return false; }
      if (x instanceof Conflict) { this.clash(id); return false; }
      throw x;
    }
    if (files.includes('package.json')) {
      const act = e.post(id, { kind: 'act', who: 'Waylo', title: '正在更新组件', live: true, rows: [], files: [] });
      const bad = await e.lock(p.id, () => this.deps(p.path));
      if (!bad && (await e.unsaved(p)).length) await e.lock(p.id, () => e.keep(p, '更新组件清单'));
      e.put({ ...act, live: false, title: bad ? '新组件没有装好，打开预览时可能会出错' : '组件更新好了' });
      await e.hide(`${p.id}:now`);
    }
    run.before = undefined; run.after = undefined;
    // 先记下副本已经不用了，再删。反过来的话，开着的预览会在删除途中把它又登记回来
    const next = this.edit(id, (x) => { x.at++; x.step = 'build'; x.tries = 0; x.issues = []; x.did = []; x.how = undefined; x.asked = x.rare = x.walk = x.passed = undefined; x.base = x.saved = undefined; if (x.at >= x.plan.items.length) { if (x.def.pr) { x.at--; x.step = 'pr'; } else x.status = 'done'; } });
    await e.dropDesk(id); await e.pushView(p.id);
    if (next.status !== 'done') return true;
    this.end(id); return false;
  }
  /** 全部做完。最后一刻说的补充和小改接着做，不能漏掉 */
  private end(id: string) {
    const e = this.e, f = e.store.flow(id)!, t = e.task(id), rest: SendInput[] = [...(f.notes.length ? [{ projectId: f.projectId, taskId: id, text: f.notes.join('\n另外：'), page: f.page }] : []), ...f.small];
    this.edit(id, (x) => { x.status = 'done'; x.notes = []; x.small = []; });
    if (f.plan.items.length > 1) e.post(id, { kind: 'say', text: `“${f.plan.title}”全部做完了，一共 ${f.plan.items.length} 个任务。` });
    e.runs.delete(id); e.set(t, { status: 'done', stage: -1, stages: [], flow: undefined });
    if (rest.length) e.beginSmall(t, rest[0]!, rest.slice(1));
  }

  // ---------- 提交 PR ----------
  /** 交到 GitHub 之后别人就能看到，所以每次都先问 */
  private async offer(id: string) {
    const f = this.of(id)!, r = await readyToPublish(this.e.project(f.projectId).path);
    if ('why' in r) { this.e.post(id, { kind: 'note', text: `没有提交 PR：${r.why}。改动都在你的电脑上，不受影响。` }); this.end(id); return; }
    this.ask(id, 'pr', { title: '要把这次改动交到 GitHub 吗？', text: `会在 ${r.repo} 里新建一个分支，并提交一个 PR（请别人看过再合并的改动）。能看到这个仓库的人都能看到它。\n\n里面有这些改动：\n${listed(r.commits)}`, choices: [{ id: 'send', name: '提交', sub: `交到 ${r.repo}，不会直接改动它的主分支` }, { id: 'skip', name: '这次不提交', sub: '改动只留在这台电脑上' }] });
  }
  private async sendPr(id: string) {
    const e = this.e, f = this.of(id)!, p = e.project(f.projectId), act = e.post(id, { kind: 'act', who: 'Waylo', title: '正在提交 PR', live: true, rows: [], files: [] });
    this.mark(f, 'running');
    try {
      const { url, open } = await publish(p.path, f.plan.title, `${f.plan.do.map((x) => `- ${x}`).join('\n')}\n`);
      e.put({ ...act, live: false, title: open ? 'PR 提交好了' : '改动已经传上去了' });
      e.post(id, { kind: 'say', text: open ? `PR 提交好了：[打开看看](${url})` : `改动已经传到 GitHub。还差一步：[打开这个网页](${url})，点“Create pull request”就提交好了。` });
      this.end(id);
    } catch (x) {
      if (e.closing) return;
      e.put({ ...act, live: false, title: '没有提交成功' });
      this.ask(id, 'pr', { title: 'PR 没有提交成功', text: `${(x as Error).message}\n\n改动都在你的电脑上，不受影响。`, choices: [{ id: 'send', name: '再试一次', sub: '重新提交' }, { id: 'skip', name: '这次不提交', sub: '改动只留在这台电脑上' }] });
    }
    await e.pushView(f.projectId).catch(() => {}); e.pump(f.projectId);
  }

  // ---------- 等用户 ----------
  private wait(id: string, kind: AskKind, askId = '') {
    this.e.runs.delete(id); // 用户可以马上回答
    this.edit(id, (f) => { f.ask = { id: askId, kind }; }); this.mark(this.of(id)!, 'waiting');
  }
  private ask(id: string, kind: AskKind, ask: Ask) { this.closeAsk(id); const m = this.e.post(id, { kind: 'ask', ...ask }); this.wait(id, kind, m.id); }
  private closeAsk(id: string, picked = '-') {
    const f = this.of(id), m = f?.ask && this.e.store.messages(id).find((x) => x.id === f.ask!.id);
    if (m?.kind === 'ask' && !m.picked) this.e.put({ ...m, picked });
    if (f?.ask) this.edit(id, (x) => { x.ask = undefined; });
  }
  /** 回答完问题后，把还在等的选择再放到最下面 */
  private again(id: string) {
    const f = this.of(id), old = f?.ask && this.e.store.messages(id).find((x) => x.id === f.ask!.id); if (!f?.ask || old?.kind !== 'ask' || old.picked) return;
    this.ask(id, f.ask.kind, { title: old.title, text: old.text, side: old.side, steps: old.steps, choices: old.choices });
  }
  private clash(id: string) { this.ask(id, 'conflict', { title: '和项目里新的改动碰到了一起', text: '同样的地方后来又改过，不能自动合在一起。', choices: [{ id: 'redo', name: '在新的基础上重新做', sub: '只重做这个任务' }, { id: 'pause', name: '先放一放', sub: '项目保持现在的样子' }] }); }
  private others(f: Flow, role: 'build' | 'check' | 'proto') {
    const me = f.who[role] ?? f.who.build;
    return [{ id: `agent:${me}`, name: '再试一次', sub: `还是由 ${me} 来做` }, ...this.e.ready().filter((a) => a !== me).map((a) => ({ id: `agent:${a}`, name: `换 ${a} 接着做`, sub: '方案、已经做好的部分和检查结果都会交给它' })), { id: 'pause', name: '先放一放', sub: '已经做好的部分会留着' }];
  }

  async answer(taskId: string, messageId: string, choice: string): Promise<boolean> {
    const e = this.e, f = this.of(taskId), kind = f?.ask?.kind; if (!f || !kind || f.ask!.id !== messageId) return false;
    const m = e.store.messages(taskId).find((x) => x.id === messageId);
    if (m?.kind !== 'ask' || m.picked || !m.choices.some((c) => c.id === choice)) return true;
    this.closeAsk(taskId, choice);
    if (choice === 'pause' || (kind === 'keep' && choice === 'cancel')) { await this.pause(taskId); return true; }
    if (kind === 'drop') { if (choice === 'drop') await this.drop(taskId); else this.mark(this.of(taskId)!, 'stopped'); return true; }
    if (kind === 'pr') { if (choice === 'send') void this.sendPr(taskId); else { this.end(taskId); await e.pushView(f.projectId); e.pump(f.projectId); } return true; }
    if (kind === 'replan' && choice === 'replan') { await this.replan(taskId); return true; }
    this.edit(taskId, (x) => {
      x.status = 'active';
      if (kind === 'try') x.step = 'use';
      if (kind === 'proto') { x.step = 'build'; x.proto = true; }
      if (kind === 'walk' && x.walk) { if (choice === 'go') x.walk.agreed = true; else x.walk.self = true; }
      if (kind === 'stuck') { if (choice === 'try') x.step = 'try'; else { x.step = 'build'; x.tries = 0; } }
      if (kind === 'disagree') { if (choice === 'keep') { x.issues = []; x.step = 'try'; } else { x.step = 'build'; x.notes.push('用户决定按检查的意见改，请照着改。'); } }
      if (kind === 'replan') x.replan = undefined;
      if (kind === 'conflict') { x.step = 'build'; x.base = x.saved = undefined; x.did = []; x.issues = []; x.asked = x.rare = x.walk = x.passed = undefined; }
      if (choice.startsWith('agent:')) x.who[this.role(x)] = choice.slice(6) as AgentName;
    });
    if (kind === 'conflict') await e.dropDesk(taskId);
    // 真实的功能由新的会话来写，不带着做原型时的想法
    if (kind === 'proto') { const d = e.desks.get(taskId), a = d?.agent; if (d) d.agent = undefined; await a?.close(); }
    void this.drive(taskId, choice === 'keep'); return true;
  }

  // ---------- 流程中说的话 ----------
  /** 先弄清楚这句话是什么，再决定怎么办。正在开发时也可以说，不用等。 */
  say(f: Flow, input: SendInput, files?: Attached[], posted = false): void {
    const e = this.e, id = f.taskId;
    const m = posted ? undefined : e.post(id, { kind: 'me', text: input.text, files, ...(f.ask?.kind === 'walk' && { aside: true }), ...(e.runs.has(id) && { seen: 'wait' as const }) });
    this.edit(id, (x) => { x.page = input.page; });
    const go = (this.talks.get(id) ?? Promise.resolve()).then(() => this.talk(id, input, files)).then(() => { if (m?.seen && !e.closing) e.put({ ...m, seen: 'seen' }); }).catch((x: Error) => { if (!e.closing) { e.post(id, { kind: 'say', text: x instanceof NeedLogin ? `${x.message}，请登录后再说一次。` : `刚才这句话没有处理好，请再说一次。${x.message.slice(0, 200)}` }); this.again(id); } });
    this.talks.set(id, go);
  }
  private async talk(id: string, input: SendInput, files: Attached[] = []) {
    const e = this.e; let f = this.of(id); if (e.closing) return; if (!f) { this.late(id, input); return; }
    const steps = f.ask?.kind === 'walk' ? f.walk?.steps : undefined, blank = e.blank(f.projectId);
    const busy = (on: boolean) => { const t = e.task(id); e.set(t, { talking: on || undefined }); };
    busy(true);
    let a: ReturnType<typeof parse> | undefined;
    try {
      const d = this.desk(f), dir = d.ready && d.ws.exists() ? d.ws.dir : e.project(f.projectId).path, names = [...new Set([f.who.build, f.who.check])];
      // 一个用不了时（例如额度用完），由另一个来回答
      for (const [i, name] of names.entries()) {
        let agent: Agent | undefined;
        const hold = (x?: Agent) => { if (agent) this.chats.delete(agent); agent = x; if (x) this.chats.add(x); };
        try {
          a = await e.chat(id, name, dir, undefined, hold, async (x, before, again) => parse((await x.prompt(flowChatPrompt({ ...input, files, dir, agent: name, plan: f!.plan, at: f!.at, step: NAMES[f!.step], steps, proto: f!.step === 'proto', blank, before, again }), { text: () => {}, tool: () => {} }, pictures(files))).text)); break;
        } catch (x) { if (i === names.length - 1 || e.closing) throw x; }
      }
    } finally { if (!e.closing) busy(false); }
    f = this.of(id); if (!a || e.closing) return;
    // 正在想的时候流程刚好做完：回答照常给，要改的接着改
    if (!f) { if (a.kind === 'question' || a.kind === 'unclear') e.post(id, { kind: 'say', text: a.text || '我没有看明白，可以换个说法吗？' }); else this.late(id, input); return; }
    const live = e.runs.has(id), say = (text: string) => e.post(id, { kind: 'say', text, ...(steps && { aside: true }) });
    const kind = a.kind === 'steps' && !steps ? 'adjust' : a.kind === 'small' && blank ? 'adjust' : a.kind === 'plan' ? 'replan' : f.ask?.kind === 'question' && a.kind === 'unclear' ? 'adjust' : a.kind;
    if (kind === 'feature') { e.store.addLater(f.projectId, input.text); say(a.text || '这是另一件事，先记到“以后再说”，不影响现在的进度。'); await e.pushView(f.projectId); this.again(id); return; }
    if (kind === 'steps') {
      this.edit(id, (x) => { x.walk = { steps: x.walk?.steps ?? [], notes: [...x.walk?.notes ?? [], input.text] }; }); say('好，我把步骤改一下，再请你确认。');
    } else if (kind === 'adjust') {
      this.edit(id, (x) => { x.notes.push(input.text + (files.length ? `（附了 ${files.map((y) => y.name).join('、')}）` : '')); });
      say(live ? '好，这一点会加进现在的任务，当前这一步结束后就改。' : f.step === 'proto' ? '好，这就改。改完再请你看。' : '好，这就改。改完会重新检查，再请你试。');
    } else if (kind === 'small') {
      this.edit(id, (x) => { x.small.push({ ...input, taskId: id }); });
      if (live) say('好，当前这一步结束后马上改，会单独存成一个版本。');
    } else if (kind === 'replan') {
      this.edit(id, (x) => { x.replan = a.text || '这会改变已经确认的方案。'; });
      if (live) say('这会改变已经确认的方案。当前这一步结束后，我先跟你说清楚哪些要重做。');
    } else { say(a.text || '我没有看明白，可以换个说法吗？'); this.again(id); return; }
    if (live || e.runs.has(id)) return;
    this.closeAsk(id);
    const paused = f.status === 'paused';
    if (paused && kind === 'small') { await this.doSmall(this.of(id)!); return; }
    this.edit(id, (x) => { x.status = 'active'; if (kind === 'adjust' && x.step !== 'proto') { x.step = 'build'; x.tries = 0; x.asked = undefined; if (x.walk && !x.walk.agreed && !x.walk.self) x.walk = undefined; } });
    void this.drive(id);
  }
  /** 流程已经结束后才轮到的话，当作普通的一句话处理。放弃了的不再处理 */
  private late(id: string, input: SendInput) {
    const e = this.e; if (e.store.flow(id)?.status !== 'done') return;
    const live = e.runs.get(id); if (live) (live.more ??= []).push({ text: input.text }); else e.proceed(e.task(id), { ...input, taskId: id }, e.task(id).agent);
  }
  /** 和流程无关的小改：单独的副本，单独的版本 */
  private async doSmall(f: Flow) {
    const s = f.small[0]!; this.edit(f.taskId, (x) => { x.small.shift(); });
    await this.e.hide(`${f.projectId}:new`); this.e.beginSmall(this.e.task(f.taskId), s);
  }
  /** 无关小改做完或放下后，流程接着走 */
  after(task: Task): boolean {
    const f = this.of(task.id); if (!f) return false;
    if (f.status === 'paused') this.mark(f, 'stopped'); else void this.drive(task.id);
    return true;
  }

  private askReplan(f: Flow) {
    this.ask(f.taskId, 'replan', { title: '要改已经确认的方案吗？', text: `${f.replan}${f.at ? `\n\n已经用上的 ${f.at} 个任务会保留。` : ''}\n还没用上的部分会重新做。`, choices: [{ id: 'replan', name: '重新定方案', sub: '先给出新的方案，你确认后再开始' }, { id: 'stay', name: '保持原来的方案', sub: '接着刚才的步骤做' }] });
  }
  private async replan(id: string) {
    const e = this.e, f = this.of(id)!, used = f.plan.items.slice(0, f.at).map((x) => x.title);
    this.edit(id, (x) => { x.status = 'dropped'; }); await e.dropDesk(id);
    const t = e.task(id), last = e.store.messages(id).findLast((m) => m.kind === 'me');
    e.set(t, { status: 'done', stage: -1, stages: [], flow: undefined });
    e.beginPlan(t, { projectId: f.projectId, taskId: id, page: f.page, text: `请按我刚才说的重新给出方案：${last?.kind === 'me' ? last.text : f.replan}${used.length ? `\n已经做好并用上的任务：${used.join('、')}。新方案只写还要做的。` : ''}` });
  }

  // ---------- 暂停、继续、放弃 ----------
  async pause(id: string) {
    const e = this.e, f = this.of(id); if (!f) return;
    if (f.status === 'paused') { const r = e.runs.get(id); if (r) await e.halt(r); return; }
    this.closeAsk(id); e.leave(id); const p = this.edit(id, (x) => { x.status = 'paused'; });
    const r = e.runs.get(id); if (r) { await e.halt(r); return; }
    e.post(id, { kind: 'say', text: '已经暂停，做好的部分都留着。想继续时，说“继续”就行。' }); this.mark(p, 'stopped');
    await this.sleep(p); e.pump(p.projectId);
  }
  private async sleep(f: Flow) { const d = this.e.desks.get(f.taskId); clearTimeout(d?.idle); const a = d?.agent; if (d) d.agent = undefined; await Promise.all([a?.close(), this.e.hide(`${f.projectId}:new`)]); this.e.relax(f.projectId); }
  async resume(id: string) {
    const e = this.e, f = this.of(id); if (!f || f.status !== 'paused') return;
    if (e.runs.has(id)) throw new Error('小改动还在进行，做完再接着走');
    this.closeAsk(id); this.edit(id, (x) => { x.status = 'active'; }); void this.drive(id);
  }
  async askDrop(id: string) {
    const f = this.of(id); if (!f) return;
    await this.pause(id);
    this.ask(id, 'drop', { title: `要放弃“${f.plan.title}”吗？`, text: `还没用上的改动会删掉，找不回来。${f.at ? `已经用上的 ${f.at} 个任务会保留。` : '你的项目保持现在的样子。'}`, choices: [{ id: 'drop', name: '放弃', sub: '删掉还没用上的改动' }, { id: 'stay', name: '先留着', sub: '以后可以接着走' }] });
  }
  private async drop(id: string) {
    const e = this.e, f = this.of(id)!; this.edit(id, (x) => { x.status = 'dropped'; }); await e.dropDesk(id);
    e.post(id, { kind: 'say', text: f.at ? `已经放弃剩下的部分。用上的 ${f.at} 个任务都还在。` : '已经放弃，你的项目没有变化。' });
    e.set(e.task(id), { status: 'done', stage: -1, stages: [], flow: undefined }); e.relax(f.projectId); await e.pushView(f.projectId); e.pump(f.projectId);
  }

  private role(f: Flow): 'build' | 'check' | 'proto' { return f.step === 'check' || f.step === 'walk' ? 'check' : f.step === 'proto' && f.who.proto ? 'proto' : 'build'; }
  private async failed(run: Run, x: unknown) {
    const e = this.e, id = run.task.id; if (e.closing) return;
    e.finish(run, run.stop.signal.aborted ? '停下了' : '没有做完');
    let f = this.of(id); if (!f) return;
    if (run.stop.signal.aborted) {
      if (f.status !== 'paused') f = this.edit(id, (y) => { y.status = 'paused'; });
      e.post(id, { kind: 'say', text: '已经暂停，做好的部分都留着。想继续时，说“继续”就行。' }); this.mark(f, 'stopped'); await this.sleep(f); return;
    }
    await this.sleep(f);
    const role = this.role(f), who = f.who[role] ?? f.who.build, login = x instanceof NeedLogin, setup = x instanceof SetupError, own = x instanceof GitError;
    if (login) void e.refreshAgents();
    this.ask(id, 'failed', { title: setup ? '应用需要的组件没有装好' : login ? `${who} 还没有登录` : `${own ? 'Waylo' : who} 没有做完`, text: `${login ? '先点“登录”，在打开的网页上完成，再点“再试一次”。' : x instanceof Error ? x.message.slice(0, 400) : String(x)}\n已经做好的部分都留着${own ? '' : '，你的项目没有受影响'}。`, ...(login && { login: who }), choices: own ? [{ id: `agent:${who}`, name: '再试一次', sub: '从刚才的地方接着做' }, { id: 'pause', name: '先放一放', sub: '已经做好的部分会留着' }] : this.others(f, role) });
  }

  /** 重新打开 Waylo 时：正在做的变成暂停，等用户的照旧。返回还要保留的副本。 */
  restore(): string[] {
    const e = this.e, keep: string[] = [];
    for (const f of e.store.flows()) {
      if (!this.open(f)) continue;
      keep.push(f.taskId); const t = e.task(f.taskId), all = e.store.messages(f.taskId);
      for (const m of all) if (m.kind === 'act' && m.live) e.store.saveMessage({ ...m, live: false, title: '没有做完' }); else if (m.kind === 'queue' && !m.over) e.store.saveMessage({ ...m, over: true });
      for (const m of all) if (m.kind === 'ask' && !m.picked && m.id !== f.ask?.id) e.store.saveMessage({ ...m, picked: '-' });
      if (t.talking) e.store.saveTask({ ...t, talking: undefined });
      if (t.status === 'waiting' && f.ask) continue;
      f.ask = undefined;
      if (f.status !== 'paused') { f.status = 'paused'; e.post(f.taskId, { kind: 'say', text: '上次没有做完就关闭了，进度都还在。说“继续”，就从刚才的地方接着做。' }); }
      this.save(f); this.mark(f, 'stopped');
    }
    return keep;
  }
  async close() { await Promise.all([...this.chats].map((a) => a.close())); }
}
