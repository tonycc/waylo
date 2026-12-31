import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentName, Attached, Message, Plan, Row, SendInput, Task } from '../shared/types.ts';
import { NeedLogin, type Agent } from './agent.ts';
import { detect, installArgs } from './detect.ts';
import { pictures, place } from './files.ts';
import { SetupError, Stopped, listed, watcher, type Ask, type Desk, type Engine, type Run } from './engine.ts';
import { run as exec } from './proc.ts';
import { buildPrompt, flowChatPrompt, parse, reviewPrompt } from './prompts.ts';
import { Conflict, FLOW_NEVER, Unsaved } from './workspace.ts';

const STEPS = ['build', 'check', 'try', 'use'] as const;
export type FlowStep = (typeof STEPS)[number];
const NAMES: Record<FlowStep, string> = { build: '开发', check: '检查', try: '试用', use: '用上' };
const AGENTS: AgentName[] = ['Claude', 'Codex'];

/** 流程的写法。项目里有 .waylo/flows/feature.json 时用项目的，否则用默认的。 */
export interface FlowDef {
  name: string;
  build: { who: AgentName; note?: string };
  /** max：发现问题后最多自动退回几次；review：另一个 AI 是否也检查一遍 */
  check: { who: AgentName; note?: string; max: number; review: boolean };
}
const DEFAULT: FlowDef = { name: '加新功能', build: { who: 'Claude' }, check: { who: 'Codex', max: 2, review: true } };

/** 读出项目自己的流程。写得不对时返回原因，由调用方改用默认流程。 */
export function readDef(dir: string): { def: FlowDef; problem?: string } {
  const file = join(dir, '.waylo/flows/feature.json');
  if (!existsSync(file)) return { def: DEFAULT };
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as { name?: unknown; build?: Partial<FlowDef['build']>; check?: Partial<FlowDef['check']> };
    const who = (x: unknown, or: AgentName, where: string): AgentName => { if (x === undefined) return or; const a = AGENTS.find((n) => n === x); if (!a) throw new Error(`“${where}”只能由 Claude 或 Codex 来做`); return a; };
    const max = j.check?.max ?? DEFAULT.check.max;
    if (!Number.isInteger(max) || max < 1 || max > 3) throw new Error('退回次数只能是 1 到 3');
    const note = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, 2000) : undefined);
    return { def: {
      name: typeof j.name === 'string' && j.name.trim() ? j.name.trim().slice(0, 20) : DEFAULT.name,
      build: { who: who(j.build?.who, DEFAULT.build.who, '开发'), note: note(j.build?.note) },
      check: { who: who(j.check?.who, DEFAULT.check.who, '检查'), note: note(j.check?.note), max, review: j.check?.review !== false },
    } };
  } catch (e) { return { def: DEFAULT, problem: e instanceof SyntaxError ? '文件格式不对' : (e as Error).message }; }
}

type AskKind = 'keep' | 'try' | 'stuck' | 'disagree' | 'replan' | 'failed' | 'conflict' | 'question' | 'drop';
/** 一件事的流程。每走一步就存下来，关掉 Waylo 再打开能接着走。 */
export interface Flow {
  taskId: string; projectId: string;
  status: 'active' | 'paused' | 'done' | 'dropped';
  /** 开始时锁定的流程和方案，中途改设置不影响它 */
  def: FlowDef; plan: Plan;
  /** 正在做第几个任务、走到哪一步 */
  at: number; step: FlowStep; tries: number;
  who: { build: AgentName; check: AgentName };
  /** 要修的问题；用户的补充；等着做的无关小改；用户想改的方案 */
  issues: string[]; notes: string[]; small: SendInput[]; replan?: string;
  did: string[]; how?: string;
  /** 上次检查提出的问题，复查时只核对这些；检查时留意到的少见情况，试用时告诉用户 */
  asked?: string[]; rare?: string[];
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
  async start(task: Task, m: Extract<Message, { kind: 'plan' }>, order: number[]): Promise<void> {
    const e = this.e, items = order.map((i) => m.plan.items[i]).filter((x) => !!x);
    if (!items.length) throw new Error('至少要留一个任务');
    if (e.current) throw new Error(`“${e.current.task.title}”还在进行，做完再开始`);
    const other = this.active(task.projectId);
    if (other) throw new Error(`“${other.plan.title}”还没有做完。同一个项目一次只做一件事`);
    const p = e.project(task.projectId), { def, problem } = readDef(p.path), ready = e.ready();
    if (problem) e.post(task.id, { kind: 'note', text: `项目里的流程设置有问题：${problem}。这次先用默认流程。` });
    const build = m.agent && ready.includes(m.agent) ? m.agent : ready.includes(def.build.who) ? def.build.who : ready[0];
    if (!build) throw new Error('现在没有可以用的 AI');
    // 选了“只用某个 AI”时，检查也由它来做，但用一个全新的会话
    const wanted = m.agent ?? def.check.who;
    const plan = { ...m.plan, items };
    e.put({ ...m, plan, picked: 'start' });
    const flow: Flow = { taskId: task.id, projectId: p.id, status: 'active', def, plan, at: 0, step: 'build', tries: 0, who: { build, check: ready.includes(wanted) ? wanted : ready.find((a) => a !== build) ?? build }, issues: [], notes: [], small: [], did: [], page: '/' };
    this.save(flow); this.mark(flow, 'running'); void this.drive(task.id);
  }

  /** 把进度交给界面 */
  private mark(f: Flow, status: Task['status']) {
    const t = this.e.task(f.taskId);
    this.e.set(t, { status, agent: f.who.build, stage: STEPS.indexOf(f.step), flow: { state: f.status === 'paused' ? 'paused' : 'active', at: f.at, count: f.plan.items.length, name: f.plan.items[f.at]?.title ?? '' },
      stages: STEPS.map((id) => ({ id, name: NAMES[id], who: id === 'build' ? f.who.build : id === 'check' ? (f.def.check.review ? `Waylo 和 ${f.who.check}` : 'Waylo') : id === 'try' ? '你' : 'Waylo' })) });
  }

  // ---------- 副本 ----------
  /** 找到这个流程的副本；重新打开 Waylo 后，从存下的进度接上 */
  desk(f: Flow): Desk {
    const d = this.e.desk(f.projectId, f.taskId, FLOW_NEVER);
    if (!d.ready && f.base && f.saved && d.ws.attach(f.base, f.saved)) d.ready = true;
    return d;
  }
  private keepDesk(taskId: string, d: Desk) { this.edit(taskId, (f) => { f.base = d.ws.base; f.saved = d.ws.saved; }); }

  /** 建好副本，或者把项目里新的改动同步进来 */
  private async ready(run: Run, keep: boolean): Promise<Desk | undefined> {
    const e = this.e, id = run.task.id, f = this.of(id)!, d = this.desk(f), signal = run.stop.signal;
    if (d.ready) {
      // 上次可能停在一半，先收好已经写下的部分，再同步
      const p = e.project(f.projectId); if (keep) await e.lock(p.id, () => e.keep(p));
      const { kept } = await d.ws.enforce(true); if (kept.length) await d.ws.save('没有做完的部分');
      try { if (await d.ws.sync()) this.keepDesk(id, d); } catch (x) { if (!(x instanceof Conflict)) throw x; this.keepDesk(id, d); this.clash(id); return undefined; }
      return d;
    }
    run.keep = keep;
    if (!await e.prepare(run, (ask) => this.ask(id, 'keep', ask))) return undefined;
    run.before ??= e.look(f.projectId, 'now', f.page);
    await d.ws.create(); await d.ws.carry(signal); d.ready = true; this.keepDesk(id, d);
    return d;
  }

  // ---------- 走流程 ----------
  async drive(taskId: string, keep = false): Promise<void> {
    const e = this.e, task = e.task(taskId);
    if (e.current || e.closing) return;
    const run: Run = { task, key: taskId, input: { projectId: task.projectId, text: '', page: '/' }, stop: new AbortController(), next: 'do', log: [], tries: 0, title: '', did: [], agreed: true };
    e.current = run;
    const free = () => { if (e.current === run) e.current = undefined; };
    try {
      for (;;) {
        run.stop.signal.throwIfAborted();
        const f = this.of(taskId); if (!f || f.status !== 'active') { free(); return; }
        run.input.page = f.page;
        // 一步结束后，先处理这期间用户说的话
        if (f.replan) { free(); this.askReplan(f); return; }
        if (f.small.length) { free(); await this.doSmall(f); return; }
        if (f.notes.length && f.step !== 'build') this.edit(taskId, (x) => { x.step = 'build'; x.tries = 0; x.asked = undefined; });
        const now = this.of(taskId)!;
        this.mark(now, 'running');
        const d = await this.ready(run, keep); keep = false;
        if (!d) { free(); return; }
        run.stop.signal.throwIfAborted();
        const go = now.step === 'build' ? await this.build(run, d) : now.step === 'check' ? await this.check(run, d) : now.step === 'try' ? await this.tryOut(run, d) : await this.use(run, d);
        if (!go) { free(); return; }
      }
    } catch (x) { free(); await this.failed(run, x); }
    finally { if (!e.closing) { e.relax(task.projectId); await e.pushView(task.projectId).catch(() => {}); } }
  }

  private async build(run: Run, d: Desk): Promise<boolean> {
    const e = this.e, id = run.task.id, f = this.of(id)!, name = f.who.build, signal = run.stop.signal, item = f.plan.items[f.at]!;
    run.before ??= e.look(f.projectId, 'now', f.page);
    const act = e.post(id, { kind: 'act', who: name, title: f.issues.length ? '正在修' : '正在开发', live: true, rows: [], files: [] });
    const end = (title: string, rows = act.rows) => e.put({ ...act, live: false, title, rows: rows.map((r) => (r.state === 'run' ? { ...r, state: 'ok' } : r)) });
    try {
      if (d.agent?.name !== name) { await d.agent?.close(); d.agent = undefined; }
      const first = !d.agent; d.agent ??= await e.provider.open(name, d.ws.dir); signal.throwIfAborted();
      const notes = [...f.notes], was = d.ws.saved, seen = watcher(d.ws, (rows) => { act.rows = rows; e.put({ ...act }); });
      // 新的会话要给全部文件；接着说时只在用户有补充时再给
      const files = first || notes.length ? e.files(id) : []; place(files, d.ws.dir);
      const r = await d.agent.prompt(buildPrompt({ files, dir: d.ws.dir, agent: name, first, plan: f.plan, at: f.at, issues: f.issues, notes, extra: f.def.build.note, before: e.store.messages(id), started: d.ws.saved !== d.ws.base }), { text: () => {}, tool: seen.tool }, pictures(files)).finally(seen.stop);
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
    const { manager } = detect(dir), r = await exec(manager, installArgs(dir, manager).at(-1)!, dir, { timeout: 10 * 60_000, signal });
    signal?.throwIfAborted(); return r.ok ? undefined : r.out.trim().slice(-1200);
  }

  private async check(run: Run, d: Desk): Promise<boolean> {
    const e = this.e, id = run.task.id, f = this.of(id)!;
    run.label = { who: 'Waylo', title: '正在自动检查' }; run.log = []; e.progress(run, []);
    let issues = await e.stageAuto(run); e.finish(run, issues.length ? '检查发现问题' : '自动检查通过');
    if (!issues.length && f.def.check.review) issues = await this.review(run, d, f);
    if (!issues.length) { this.edit(id, (x) => { x.step = 'try'; }); return true; }
    const again = f.tries < f.def.check.max;
    this.edit(id, (x) => { x.issues = issues; if (again) { x.step = 'build'; x.tries++; } });
    if (again) return true;
    this.stuck(id); return false;
  }
  private stuck(id: string) {
    const f = this.of(id)!;
    this.ask(id, 'stuck', { title: '检查还是没有通过', text: `已经退回修改 ${f.def.check.max} 次，还有这些问题：\n${f.issues.map((x) => `· ${x.slice(0, 300)}`).join('\n')}\n\n你的项目没有受影响。`, side: 'new', choices: [{ id: 'retry', name: '再修一次', sub: '也可以先告诉它怎么改' }, { id: 'try', name: '我自己试试看', sub: '带着这些问题进入试用，由你决定要不要用' }, { id: 'pause', name: '先放一放', sub: '改动保留着，以后可以接着做' }] });
  }

  /** 另一个 AI 对照方案检查。只提问题，改了什么都会还原，看完就关掉。 */
  private async review(run: Run, d: Desk, f: Flow): Promise<string[]> {
    const e = this.e, id = run.task.id, name = f.who.check, signal = run.stop.signal;
    const act = e.post(id, { kind: 'act', who: name, title: '正在检查', live: true, rows: [], files: [] });
    const end = (title: string, rows: Row[]) => e.put({ ...act, live: false, title, rows });
    let agent: Agent | undefined;
    try {
      agent = run.chat = await e.provider.open(name, d.ws.dir, true); signal.throwIfAborted();
      const files = e.files(id), images = pictures(files); place(files, d.ws.dir);
      const ask = async (text: string) => { const r = await agent!.prompt(text, { text: () => {}, tool: () => {} }, images.splice(0)); signal.throwIfAborted(); if (r.stopped) throw new Stopped(); return parse(r.text); };
      const text = reviewPrompt({ files, asked: f.asked, dir: d.ws.dir, agent: name, plan: f.plan, at: f.at, diff: await d.ws.patch(), changed: await d.ws.changed(), extra: f.def.check.note, before: e.store.messages(id) });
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
    const id = run.task.id, f = this.of(id)!, item = f.plan.items[f.at]!, risk = await d.ws.risk(true), web = !!detect(d.ws.dir).dev;
    // 等用户试用可能要很久，过一会儿就关掉 AI，省下内存
    clearTimeout(d.idle); d.idle = setTimeout(() => { const a = d.agent; d.agent = undefined; void a?.close(); }, 5 * 60_000); d.idle.unref();
    const left = f.issues.length ? `\n\n还没解决的问题：\n${f.issues.map((x) => `· ${x.slice(0, 300)}`).join('\n')}` : '';
    this.ask(id, 'try', { title: `“${item.title}”做好了，请你试一试`, text: `${f.how || item.try || '打开应用，看看和你想的是不是一样。'}${left}${f.rare?.length ? `\n\n检查时还留意到少见的情况，不影响正常使用，要处理就说一声：\n${f.rare.map((x) => `· ${x.slice(0, 300)}`).join('\n')}` : ''}${risk ? `\n\n请留意：${risk}。` : ''}\n\n哪里不满意，直接在下面说。`, side: web ? 'new' : undefined, choices: [{ id: 'use', name: '可以，用上', sub: f.at + 1 < f.plan.items.length ? `存成一个版本，接着做“${f.plan.items[f.at + 1]!.title}”` : '存成一个版本，随时能撤销' }] });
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
    await e.dropDesk(id); run.before = undefined; run.after = undefined;
    const next = this.edit(id, (x) => { x.at++; x.step = 'build'; x.tries = 0; x.issues = []; x.did = []; x.how = undefined; x.asked = x.rare = undefined; x.base = x.saved = undefined; if (x.at >= x.plan.items.length) x.status = 'done'; });
    await e.pushView(p.id);
    if (next.status !== 'done') return true;
    const t = e.task(id), later = next.small.splice(0); this.save(next);
    if (f.plan.items.length > 1) e.post(id, { kind: 'say', text: `“${f.plan.title}”全部做完了，一共 ${f.plan.items.length} 个任务。` });
    e.set(t, { status: 'done', stage: -1, stages: [], flow: undefined });
    if (later.length) { e.current = undefined; for (const s of later.slice(1)) e.store.addLater(p.id, s.text); e.beginSmall(t, later[0]!); }
    return false;
  }

  // ---------- 等用户 ----------
  private wait(id: string, kind: AskKind, askId = '') {
    if (this.e.current?.task.id === id) this.e.current = undefined; // 用户可以马上回答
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
    this.ask(id, f.ask.kind, { title: old.title, text: old.text, side: old.side, choices: old.choices });
  }
  private clash(id: string) { this.ask(id, 'conflict', { title: '和项目里新的改动碰到了一起', text: '同样的地方后来又改过，不能自动合在一起。', choices: [{ id: 'redo', name: '在新的基础上重新做', sub: '只重做这个任务' }, { id: 'pause', name: '先放一放', sub: '项目保持现在的样子' }] }); }
  private others(f: Flow, role: 'build' | 'check') {
    const me = f.who[role];
    return [{ id: `agent:${me}`, name: '再试一次', sub: `还是由 ${me} 来做` }, ...this.e.ready().filter((a) => a !== me).map((a) => ({ id: `agent:${a}`, name: `换 ${a} 接着做`, sub: '方案、已经做好的部分和检查结果都会交给它' })), { id: 'pause', name: '先放一放', sub: '已经做好的部分会留着' }];
  }

  async answer(taskId: string, messageId: string, choice: string): Promise<boolean> {
    const e = this.e, f = this.of(taskId), kind = f?.ask?.kind; if (!f || !kind || f.ask!.id !== messageId) return false;
    const m = e.store.messages(taskId).find((x) => x.id === messageId);
    if (m?.kind !== 'ask' || m.picked || !m.choices.some((c) => c.id === choice)) return true;
    if (e.current) throw new Error(`“${e.current.task.title}”还在进行`);
    this.closeAsk(taskId, choice);
    if (choice === 'pause' || (kind === 'keep' && choice === 'cancel')) { await this.pause(taskId); return true; }
    if (kind === 'drop') { if (choice === 'drop') await this.drop(taskId); else this.mark(this.of(taskId)!, 'stopped'); return true; }
    if (kind === 'replan' && choice === 'replan') { await this.replan(taskId); return true; }
    this.edit(taskId, (x) => {
      x.status = 'active';
      if (kind === 'try') x.step = 'use';
      if (kind === 'stuck') { if (choice === 'try') x.step = 'try'; else { x.step = 'build'; x.tries = 0; } }
      if (kind === 'disagree') { if (choice === 'keep') { x.issues = []; x.step = 'try'; } else { x.step = 'build'; x.notes.push('用户决定按检查的意见改，请照着改。'); } }
      if (kind === 'replan') x.replan = undefined;
      if (kind === 'conflict') { x.step = 'build'; x.base = x.saved = undefined; x.did = []; x.issues = []; x.asked = x.rare = undefined; }
      if (choice.startsWith('agent:')) x.who[x.step === 'check' ? 'check' : 'build'] = choice.slice(6) as AgentName;
    });
    if (kind === 'conflict') await e.dropDesk(taskId);
    void this.drive(taskId, choice === 'keep'); return true;
  }

  // ---------- 流程中说的话 ----------
  /** 先弄清楚这句话是什么，再决定怎么办。正在开发时也可以说，不用等。 */
  say(f: Flow, input: SendInput, files?: Attached[]): void {
    const e = this.e, id = f.taskId;
    e.post(id, { kind: 'me', text: input.text, picked: input.picked?.label, files });
    this.edit(id, (x) => { x.page = input.page; });
    const go = (this.talks.get(id) ?? Promise.resolve()).then(() => this.talk(id, input, files)).catch((x: Error) => { if (!e.closing) { e.post(id, { kind: 'say', text: x instanceof NeedLogin ? `${x.message}，请登录后再说一次。` : `刚才这句话没有处理好，请再说一次。${x.message.slice(0, 200)}` }); this.again(id); } });
    this.talks.set(id, go);
  }
  private async talk(id: string, input: SendInput, files: Attached[] = []) {
    const e = this.e; let f = this.of(id); if (!f || e.closing) return;
    const busy = (on: boolean) => { const t = e.task(id); e.set(t, { talking: on || undefined }); };
    busy(true);
    let a: ReturnType<typeof parse> | undefined;
    try {
      const d = this.desk(f), dir = d.ready ? d.ws.dir : e.project(f.projectId).path, names = [...new Set([f.who.build, f.who.check])];
      // 一个用不了时（例如额度用完），由另一个来回答
      for (const [i, name] of names.entries()) {
        let agent: Agent | undefined;
        try {
          agent = await e.provider.open(name, dir, true); this.chats.add(agent);
          a = parse((await agent.prompt(flowChatPrompt({ ...input, files, dir, agent: name, plan: f.plan, at: f.at, step: NAMES[f.step], before: e.before(id) }), { text: () => {}, tool: () => {} }, pictures(files))).text); break;
        } catch (x) { if (i === names.length - 1 || e.closing) throw x; } finally { if (agent) this.chats.delete(agent); await agent?.close(); }
      }
    } finally { if (!e.closing) busy(false); }
    f = this.of(id); if (!f || !a || e.closing) return;
    const live = e.current?.task.id === id, picked = input.picked ? `（用户在页面上点选了 ${input.picked.selector}）` : '', say = (text: string) => e.post(id, { kind: 'say', text });
    const kind = a.kind === 'plan' ? 'replan' : f.ask?.kind === 'question' && a.kind === 'unclear' ? 'adjust' : a.kind;
    if (kind === 'feature') { e.store.addLater(f.projectId, input.text); say(a.text || '这是另一件事，先记到“以后再说”，不影响现在的进度。'); await e.pushView(f.projectId); this.again(id); return; }
    if (kind === 'adjust') {
      this.edit(id, (x) => { x.notes.push(input.text + picked + (files.length ? `（附了 ${files.map((y) => y.name).join('、')}）` : '')); });
      say(live ? '好，这一点会加进现在的任务，当前这一步结束后就改。' : '好，这就改。改完会重新检查，再请你试。');
    } else if (kind === 'small') {
      this.edit(id, (x) => { x.small.push({ ...input, taskId: id }); });
      if (live) say('好，当前这一步结束后马上改，会单独存成一个版本。');
    } else if (kind === 'replan') {
      this.edit(id, (x) => { x.replan = a.text || '这会改变已经确认的方案。'; });
      if (live) say('这会改变已经确认的方案。当前这一步结束后，我先跟你说清楚哪些要重做。');
    } else { say(a.text || '我没有看明白，可以换个说法吗？'); this.again(id); return; }
    if (live || e.current) return;
    this.closeAsk(id);
    const paused = f.status === 'paused';
    if (paused && kind === 'small') { await this.doSmall(this.of(id)!); return; }
    this.edit(id, (x) => { x.status = 'active'; if (kind === 'adjust') { x.step = 'build'; x.tries = 0; x.asked = undefined; } });
    void this.drive(id);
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
    await e.dropDesk(id); this.edit(id, (x) => { x.status = 'dropped'; });
    const t = e.task(id), last = e.store.messages(id).findLast((m) => m.kind === 'me');
    e.set(t, { status: 'done', stage: -1, stages: [], flow: undefined });
    e.beginPlan(t, { projectId: f.projectId, taskId: id, page: f.page, text: `请按我刚才说的重新给出方案：${last?.kind === 'me' ? last.text : f.replan}${used.length ? `\n已经做好并用上的任务：${used.join('、')}。新方案只写还要做的。` : ''}` });
  }

  // ---------- 暂停、继续、放弃 ----------
  async pause(id: string) {
    const e = this.e, f = this.of(id); if (!f) return;
    if (f.status === 'paused') { if (e.current?.task.id === id) await e.halt(e.current); return; }
    this.closeAsk(id); const p = this.edit(id, (x) => { x.status = 'paused'; });
    if (e.current?.task.id === id) { await e.halt(e.current); return; }
    e.post(id, { kind: 'say', text: '已经暂停，做好的部分都留着。想继续时，点“接着走”。' }); this.mark(p, 'stopped');
    await this.sleep(p);
  }
  private async sleep(f: Flow) { const d = this.e.desks.get(f.taskId); clearTimeout(d?.idle); const a = d?.agent; if (d) d.agent = undefined; await Promise.all([a?.close(), this.e.hide(`${f.projectId}:new`)]); this.e.relax(f.projectId); }
  async resume(id: string) {
    const e = this.e, f = this.of(id); if (!f || f.status !== 'paused') return;
    if (e.current) throw new Error(`“${e.current.task.title}”还在进行，做完再接着走`);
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
    e.set(e.task(id), { status: 'done', stage: -1, stages: [], flow: undefined }); e.relax(f.projectId); await e.pushView(f.projectId);
  }

  private async failed(run: Run, x: unknown) {
    const e = this.e, id = run.task.id; if (e.closing) return;
    e.finish(run, run.stop.signal.aborted ? '停下了' : '没有做完');
    let f = this.of(id); if (!f) return;
    if (run.stop.signal.aborted) {
      if (f.status !== 'paused') f = this.edit(id, (y) => { y.status = 'paused'; });
      e.post(id, { kind: 'say', text: '已经暂停，做好的部分都留着。想继续时，点“接着走”。' }); this.mark(f, 'stopped'); await this.sleep(f); return;
    }
    await this.sleep(f);
    const role = f.step === 'check' ? 'check' : 'build', who = f.who[role], login = x instanceof NeedLogin, setup = x instanceof SetupError;
    if (login) void e.refreshAgents();
    this.ask(id, 'failed', { title: setup ? '应用需要的组件没有装好' : login ? `${who} 还没有登录` : `${who} 没有做完`, text: `${login ? '请先在终端里登录，再点“再试一次”。' : x instanceof Error ? x.message.slice(0, 400) : String(x)}\n已经做好的部分都留着，你的项目没有受影响。`, choices: this.others(f, role) });
  }

  /** 重新打开 Waylo 时：正在做的变成暂停，等用户的照旧。返回还要保留的副本。 */
  restore(): string[] {
    const e = this.e, keep: string[] = [];
    for (const f of e.store.flows()) {
      if (!this.open(f)) continue;
      keep.push(f.taskId); const t = e.task(f.taskId), all = e.store.messages(f.taskId);
      for (const m of all) if (m.kind === 'act' && m.live) e.store.saveMessage({ ...m, live: false, title: '没有做完' });
      for (const m of all) if (m.kind === 'ask' && !m.picked && m.id !== f.ask?.id) e.store.saveMessage({ ...m, picked: '-' });
      if (t.talking) e.store.saveTask({ ...t, talking: undefined });
      if (t.status === 'waiting' && f.ask) continue;
      f.ask = undefined;
      if (f.status !== 'paused') { f.status = 'paused'; e.post(f.taskId, { kind: 'say', text: '上次没有做完就关闭了，进度都还在。点“接着走”，从刚才的地方继续。' }); }
      this.save(f); this.mark(f, 'stopped');
    }
    return keep;
  }
  async close() { await Promise.all([...this.chats].map((a) => a.close())); }
}
