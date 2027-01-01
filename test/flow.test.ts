import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AcpAgent, type AgentProvider } from '../src/engine/agent.ts';
import { Engine } from '../src/engine/engine.ts';
import { forgetLauncher } from '../src/engine/env.ts';
import { readDef } from '../src/engine/defs.ts';
import { parse } from '../src/engine/prompts.ts';
import type { AgentName, EngineEvent, Message, PageCheck, ProjectView, Task, WalkCheck, WalkResult } from '../src/shared/types.ts';
import { project, sh, temp, setup } from './fixture.ts';

forgetLauncher(process.env); vi.setConfig({ testTimeout: 20_000 });
let root: string, path: string, engine: Engine, events: EngineEvent[], tasks: Map<string, Task>, opened: string[], ready: AgentName[], view: ProjectView, asks: string[], walks: WalkCheck[], walk: (c: WalkCheck) => Promise<WalkResult>;
const provider: AgentProvider = { ...setup,
  check: async (n) => (ready.includes(n) ? 'ready' : 'missing'),
  open: async (n, cwd, o) => { const readOnly = o?.readOnly; opened.push(`${n}${readOnly ? '看' : '改'}`); const a = await AcpAgent.open(n, cwd, { command: 'node', args: [join(import.meta.dirname, 'mock-agent.mjs')], env: { MOCK_NAME: n }, modes: [], ...o }), say = a.prompt.bind(a); a.prompt = (t, ...x) => { if (!readOnly) asks.push(t); return say(t, ...x); }; return a; },
};
const checkPage = async (c: PageCheck) => { const html = await (await fetch(c.url)).text(); return { opened: true, errors: html.includes('throw new Error') ? ['坏了'] : [], overflow: false }; };
const make = async () => {
  engine = new Engine(join(root, 'data'), provider, { emit: (e) => { events.push(e); if (e.type === 'task') tasks.set(e.task.id, e.task); }, checkPage, walkPage: (c) => { walks.push(c); return walk(c); } });
  await engine.refreshAgents(); view = await engine.openProject(path); for (const t of view.tasks) tasks.set(t.id, t);
};
/** 大部分测试不看“先操作一遍”，在项目自己的流程设置里关掉 */
const quiet = () => { mkdirSync(join(path, '.waylo/flows'), { recursive: true }); writeFileSync(join(path, '.waylo/flows/feature.json'), '{"check":{"walk":false}}'); appendFileSync(join(path, '.git/info/exclude'), '.waylo\n'); };
const loud = () => rmSync(join(path, '.waylo'), { recursive: true });
beforeEach(async () => { root = temp(); path = project(root); quiet(); asks = []; walks = []; walk = async (c) => ({ steps: c.steps.map(() => ({ ok: true })), page: '', errors: [] }); events = []; opened = []; tasks = new Map(); ready = ['Claude', 'Codex']; await make(); });
afterEach(() => engine.close());

const page = () => readFileSync(join(path, 'index.html'), 'utf8'), count = () => Number(sh(path, 'rev-list', '--count', 'HEAD'));
/** Git 换文件时先删再写，等待时正好读到中间就当作还没好 */
const soon = async (fn: () => boolean | Promise<boolean>) => { try { return await fn(); } catch (e) { if ((e as { code?: string }).code === 'ENOENT') return false; throw e; } };
const until = async (what: string, fn: () => boolean | Promise<boolean>) => { const t = Date.now(); while (!(await soon(fn))) { if (Date.now() - t > 12000) throw new Error(`等太久了：${what} ${JSON.stringify([...tasks.values()])}\n${JSON.stringify(await engine.messages([...tasks.keys()].at(-1)!)).slice(-1800)}`); await new Promise((r) => setTimeout(r, 20)); } };
const send = async (text: string, taskId?: string) => (await engine.send({ projectId: view.project.id, text, taskId, page: '/' })).taskId;
const find = async (id: string, title: string) => (await engine.messages(id)).findLast((m): m is Extract<Message, { kind: 'ask' }> => m.kind === 'ask' && m.title.includes(title) && !m.picked);
const asked = async (id: string, title: string) => { await until(title, async () => tasks.get(id)?.status === 'waiting' && !!await find(id, title)); return (await find(id, title))!; };
const pick = async (id: string, title: string, choice: string) => { const a = await asked(id, title); await engine.answer(id, a.id, choice); };
const idle = (id: string, status: Task['status']) => until(status, () => tasks.get(id)?.status === status && !tasks.get(id)?.talking);
const said = async (id: string, text: string) => until(text, async () => (await engine.messages(id)).some((m) => m.kind === 'say' && m.text.includes(text)));
/** 说清楚要做什么，确认方案 */
async function begin(items?: string, order = 'start:0,1'): Promise<string> {
  const id = await send(items ? `做功能：${items}` : '让客人排候补'); await idle(id, 'waiting');
  const plan = (await engine.messages(id)).findLast((m) => m.kind === 'plan')!; await engine.answer(id, plan.id, items && !items.includes('、') ? 'start:0' : order); return id;
}

test('完整流程：一个开发、另一个检查，任务一个一个试，只启动一次', async () => {
  const id = await begin(); let a = await asked(id, '请你试一试');
  expect(a.title).toContain('加候补按钮'); expect(tasks.get(id)).toMatchObject({ stage: 2, flow: { state: 'active', at: 0, count: 2 } });
  expect(page()).not.toContain('候补'); expect(opened).toEqual(['Claude看', 'Claude改', 'Codex看']);
  // 试用时提问，进度不变
  await send('现在有多少门课', id); await said(id, '现在有 3 门课'); a = await asked(id, '请你试一试'); expect(tasks.get(id)!.flow!.at).toBe(0);
  // 不满意：改完重新检查，再请用户试
  await send('字再大一点', id); await until('重新检查', async () => (await engine.messages(id)).filter((m) => m.kind === 'act' && m.title === '检查通过').length === 2);
  await pick(id, '请你试一试', 'use');
  await until('第二个', async () => !!(await find(id, '显示排队人数'))); expect(page()).toContain('<p>加候补按钮</p>'); expect(page()).toContain('字再大一点'); expect(page()).not.toContain('显示排队人数'); expect(count()).toBe(2);
  await pick(id, '显示排队人数', 'use'); await idle(id, 'done');
  expect(page()).toContain('显示排队人数'); expect(count()).toBe(3); expect(tasks.get(id)!.flow).toBeUndefined();
  const msgs = await engine.messages(id); expect(msgs.filter((m) => m.kind === 'plan')).toHaveLength(1); expect(msgs.filter((m) => m.kind === 'done')).toHaveLength(2);
  expect(sh(path, 'ls-files')).not.toContain('review.txt'); expect(sh(path, 'status', '--porcelain')).toBe('');
});
test('方案里的任务可以调整先后，也可以去掉', async () => {
  const id = await begin('一、二、三', 'start:2,0'); expect((await asked(id, '请你试一试')).title).toContain('三'); expect(tasks.get(id)!.flow!.count).toBe(2);
});
test('检查发现问题会退回修好', async () => {
  const id = await begin('留错'); await asked(id, '请你试一试');
  const acts = (await engine.messages(id)).flatMap((m) => (m.kind === 'act' ? [m.title] : []));
  expect(acts).toEqual(['做好了', '自动检查通过', '发现 1 个问题', '修好了', '自动检查通过', '检查通过']);
  expect((await find(id, '请你试一试'))!.text).toContain('同时开两个页面'); // 少见的情况只告诉用户，不退回
});
test('退回两次还没修好，请用户决定；意见不一致也请用户决定', async () => {
  let id = await begin('修不好'); expect((await asked(id, '检查还是没有通过')).text).toContain('点候补按钮没有反应');
  expect((await engine.messages(id)).filter((m) => m.kind === 'act' && m.who === 'Claude')).toHaveLength(3);
  await engine.drop(id); await pick(id, '要放弃', 'drop'); await idle(id, 'done'); expect(count()).toBe(1);
  id = await begin('不同意'); await pick(id, '意见不一样', 'keep'); await pick(id, '请你试一试', 'use'); await idle(id, 'done'); expect(page()).toContain('不同意');
});
test('一个 AI 用完额度时，换另一个从做了一半的地方接着做', async () => {
  const id = await begin('额度'), a = await asked(id, '没有做完'); expect(a.text).toContain('额度用完了');
  expect(a.choices.map((c) => c.id)).toEqual(['agent:Claude', 'agent:Codex', 'pause']);
  await engine.answer(id, a.id, 'agent:Codex'); await pick(id, '请你试一试', 'use'); await idle(id, 'done');
  expect(page()).toContain('半成品'); expect(page()).toContain('<p>额度</p>');
});
test('AI 自己停下时不当成用户暂停，可以换另一个', async () => {
  const id = await begin('自己停'), a = await asked(id, '没有做完'); await engine.answer(id, a.id, 'agent:Codex'); await asked(id, '请你试一试');
});
test('AI 用命令写文件时，只列出真的改了的文件', async () => {
  const id = await begin('命令'); await asked(id, '请你试一试');
  const rows = events.flatMap((e) => (e.type === 'message' && e.message.kind === 'act' && e.message.live && e.message.title === '正在开发' ? [e.message.rows.map((r) => r.text)] : [])).at(-1);
  expect(rows).toEqual(['运行命令', '改 new.txt', '改 index.html']);
});
test('只有一个 AI 时，检查用全新的会话', async () => {
  await engine.close(); ready = ['Claude']; await make(); const id = await begin('一'); await asked(id, '请你试一试'); expect(opened).toEqual(['Claude看', 'Claude改', 'Claude看']);
});
test('开发时说的无关小改，单独存成版本，流程接着走', async () => {
  const id = await begin('慢'); await until('开发', () => opened.includes('Claude改'));
  await send('把标题改一下', id); await said(id, '单独存成一个版本'); await until('标题', () => page().includes('青石巷约课')); expect(page()).not.toContain('慢');
  await pick(id, '请你试一试', 'use'); await idle(id, 'done'); expect(page()).toContain('青石巷约课'); expect(page()).toContain('做了一半'); expect(count()).toBe(3);
});
test('试用时说无关小改，做完后接着请用户试', async () => {
  const id = await begin('一'); await asked(id, '请你试一试'); await send('把按钮改成绿色', id); await until('绿色', () => page().includes('#1f7a4d'));
  await pick(id, '请你试一试', 'use'); await idle(id, 'done'); expect(page()).toContain('#1f7a4d'); expect(page()).toContain('<p>一</p>'); expect(count()).toBe(3);
});
test('和项目里新的改动碰到一起时，重新做这个任务', async () => {
  const id = await begin('碰到'); await asked(id, '请你试一试'); await send('把标题改一下', id);
  await pick(id, '碰到了一起', 'redo'); await pick(id, '请你试一试', 'use'); await idle(id, 'done'); expect(page()).toContain('青石巷约课'); expect(page()).toContain('<p>碰到</p>');
});
test('改方案前先说清楚影响；另外的新功能记下来', async () => {
  const id = await begin('一'); await asked(id, '请你试一试');
  await send('另外做个会员', id); await said(id, '记到“以后再说”'); await asked(id, '请你试一试');
  await send('方案换一种', id); expect((await asked(id, '要改已经确认的方案')).text).toContain('第一个任务要重做'); await pick(id, '要改已经确认的方案', 'stay'); await asked(id, '请你试一试');
  await send('方案还是换一种，做功能：新的', id); await pick(id, '要改已经确认的方案', 'replan'); await until('新方案', async () => (await engine.messages(id)).filter((m) => m.kind === 'plan').length === 2);
  await idle(id, 'waiting'); expect(tasks.get(id)!.flow).toBeUndefined(); expect(count()).toBe(1);
});
test('同一个项目一次只走一个流程', async () => {
  const id = await begin('一'); await asked(id, '请你试一试'); // 第二个功能照常给方案；开始后排队，前一个做完就自动开始
  const other = await begin('二'); await idle(other, 'queued'); expect((await engine.messages(other)).at(-1)).toMatchObject({ kind: 'queue', name: '候补' }); expect(tasks.get(other)!.flow).toBeUndefined();
  await pick(id, '请你试一试', 'use'); await asked(other, '请你试一试'); expect(page()).toContain('<p>一</p>'); await pick(other, '请你试一试', 'use'); await idle(other, 'done'); expect(page()).toContain('<p>一</p>'); expect(page()).toContain('<p>二</p>');
});
test('暂停后接着走；关掉再打开也能接着走', async () => {
  const id = await begin('慢'); await until('开发', () => events.some((e) => e.type === 'message' && e.message.kind === 'act' && e.message.rows.length > 0));
  await engine.stop(id); await idle(id, 'stopped'); expect(tasks.get(id)!.flow!.state).toBe('paused'); expect(page()).not.toContain('一半');
  await engine.resume(id); await until('又开始', () => tasks.get(id)!.status === 'running'); await engine.close();
  await make(); expect(tasks.get(id)).toMatchObject({ status: 'stopped', flow: { state: 'paused' } });
  await engine.resume(id); await asked(id, '请你试一试'); await engine.close();
  // 等用户试用时关掉：再打开还能直接用上
  await make(); await pick(id, '请你试一试', 'use'); await idle(id, 'done'); expect(page()).toContain('做了一半'); expect(count()).toBe(2);
});
test('项目里有没存档的改动时，先问再开始', async () => {
  await engine.send({ projectId: view.project.id, text: '改标题', page: '/' }); await until('标题', () => page().includes('青石巷'));
  await until('空闲', () => [...tasks.values()].every((t) => t.status === 'done')); writeFileSync(join(path, 'notes.md'), 'x');
  const id = await begin('一'); await pick(id, '还没有存档', 'keep'); await asked(id, '请你试一试'); writeFileSync(join(path, 'more.md'), 'x');
  await pick(id, '请你试一试', 'use'); await pick(id, '还没存档的改动', 'keep'); await idle(id, 'done'); expect(sh(path, 'ls-files')).toContain('more.md'); expect(page()).toContain('<p>一</p>');
});
test('流程写在文件里，写错时用默认流程', () => {
  const dir = join(root, 'def'); mkdirSync(join(dir, '.waylo/flows'), { recursive: true }); const file = join(dir, '.waylo/flows/feature.json');
  expect(readDef(dir)).toMatchObject({ def: { build: {}, check: { max: 2, review: true, walk: true }, proto: { when: 'auto' }, try: 'each', pr: false } });
  writeFileSync(file, '{"build":{"who":"Codex"},"check":{"who":"Claude","max":1}}'); expect(readDef(dir)).toMatchObject({ def: { build: { who: 'Codex' }, check: { who: 'Claude', max: 1, review: true } } });
  writeFileSync(file, '{"prototype":false}'); expect(readDef(dir).def.proto.when).toBe('never');
  writeFileSync(file, '{"check":{"max":9}}'); expect(readDef(dir)).toMatchObject({ def: { check: { max: 2 } }, problem: '退回次数只能是 1 到 3' });
  writeFileSync(file, '{'); expect(readDef(dir).problem).toBe('文件格式不对');
});
test('读出带嵌套的方案', () => {
  const plan = { title: '候补', do: ['a {b}'], not: [], items: [{ title: '一', do: ['x'], try: '看' }] };
  expect(parse('好。\n```json\n' + JSON.stringify({ kind: 'plan', plan }, null, 2) + '\n```')).toMatchObject({ kind: 'plan', text: '好。', plan });
  expect(parse('{"kind":"plan","plan":{"title":"x","items":[]}}').plan).toBeUndefined();
});

const acts = async (id: string) => (await engine.messages(id)).flatMap((m) => (m.kind === 'act' ? [m.title] : []));
const last = <K extends Message['kind']>(all: Message[], kind: K) => all.findLast((m) => m.kind === kind) as Extract<Message, { kind: K }>;
const fails = (at: number) => async (c: WalkCheck): Promise<WalkResult> => ({ steps: c.steps.slice(0, at + 1).map((_, i) => (i < at ? { ok: true } : { ok: false, why: '没有看到' })), page: '约课', errors: [], shot: 'eA==' });
const passes = async (c: WalkCheck): Promise<WalkResult> => ({ steps: c.steps.map(() => ({ ok: true })), page: '', errors: [] });

test('试用前先操作一遍：确认前不操作，不给开发的 AI 看步骤，付款留给用户', async () => {
  loud(); const id = await begin('一'), a = await asked(id, '先操作一遍'); expect(walks).toHaveLength(0);
  expect(a.steps).toHaveLength(3); expect(a.steps![2]).toMatchObject({ self: true }); expect(tasks.get(id)).toMatchObject({ stage: 1 });
  // 改步骤：重新写，再请用户确认；确认前仍然不操作
  await send('第一步换成填小红', id); await until('新步骤', async () => !!(await find(id, '先操作一遍'))?.steps?.[0]?.text.includes('小红')); expect(walks).toHaveLength(0);
  await pick(id, '先操作一遍', 'go'); const t = await asked(id, '请你试一试');
  expect(walks).toHaveLength(1); expect(walks[0]!.steps).toHaveLength(2); expect(walks[0]!.steps.flatMap((s) => s.acts)).not.toContainEqual({ do: 'click', at: '付款' }); expect(walks[0]!.partition).not.toContain('persist');
  expect(t.text).toContain('都通过了'); expect(t.text).toContain('真的付一次钱');
  // 试用后再提修改：步骤没变，直接重新操作，不再问
  await send('字再大一点', id); await until('再操作', () => walks.length === 2); await asked(id, '请你试一试');
  expect(asks.length).toBeGreaterThan(1); for (const x of asks) expect(x).not.toMatch(/小红|测试小明|第一步|真的付一次钱/);
  await pick(id, '请你试一试', 'use'); await idle(id, 'done'); expect(sh(path, 'ls-files')).not.toContain('.waylo');
});
test('操作没通过时退回修好，再按原来的步骤操作', async () => {
  loud(); walk = async (c) => (walks.length < 2 ? fails(1)(c) : passes(c));
  const id = await begin('一'); await pick(id, '先操作一遍', 'go'); await asked(id, '请你试一试'); expect(walks).toHaveLength(2);
  expect(await acts(id)).toEqual(expect.arrayContaining(['第 2 步没有通过', '修好了', '操作过一遍，2 步都通过'])); expect(asks.at(-1)).toContain('报名后刷新页面，名字不见了');
  expect((await engine.messages(id)).filter((m) => m.kind === 'ask' && m.steps)).toHaveLength(1);
});
test('一直操作不通过，到了次数请用户决定', async () => {
  loud(); walk = fails(0); const id = await begin('一'); await pick(id, '先操作一遍', 'go'); expect((await asked(id, '检查还是没有通过')).text).toContain('名字不见了'); expect(walks).toHaveLength(3);
});
test('步骤写得不准时：只改动作就直接重试，步骤变了要重新确认', async () => {
  loud(); walk = async (c) => (JSON.stringify(c.steps).includes('提交') ? fails(0)(c) : passes(c));
  let id = await begin('写错名字'); await pick(id, '先操作一遍', 'go'); await asked(id, '请你试一试'); expect(walks).toHaveLength(2); expect(asks).toHaveLength(1);
  await engine.drop(id); await pick(id, '要放弃', 'drop'); await idle(id, 'done'); walks = []; walk = async (c) => (c.steps[0]!.text === '新的步骤' ? passes(c) : fails(0)(c));
  id = await begin('换步骤'); await pick(id, '先操作一遍', 'go'); await until('新步骤', async () => (await find(id, '先操作一遍'))?.steps?.[0]?.text === '新的步骤'); expect(walks).toHaveLength(1);
  await pick(id, '先操作一遍', 'go'); await asked(id, '请你试一试'); expect(walks).toHaveLength(2);
});
test('可以选自己试；想不出步骤时直接请用户试', async () => {
  loud(); let id = await begin('一'); await pick(id, '先操作一遍', 'self'); expect((await asked(id, '请你试一试')).text).not.toContain('都通过了');
  await send('字再大一点', id); await until('重新检查', async () => (await acts(id)).filter((x) => x === '检查通过').length === 2); await asked(id, '请你试一试'); expect(walks).toHaveLength(0);
  await engine.drop(id); await pick(id, '要放弃', 'drop'); await idle(id, 'done'); id = await begin('写不出'); await asked(id, '请你试一试'); expect(walks).toHaveLength(0); expect((await engine.messages(id)).some((m) => m.kind === 'note' && m.text.includes('自己多试'))).toBe(true);
});
test('等确认步骤时关掉，再打开还在等，也没有操作过', async () => {
  loud(); const id = await begin('一'); await asked(id, '先操作一遍'); await engine.close(); await make(); expect(walks).toHaveLength(0);
  await pick(id, '先操作一遍', 'go'); await asked(id, '请你试一试'); expect(walks).toHaveLength(1);
});
test('操作时暂停，接着走会重新操作', async () => {
  loud(); walk = (c) => (walks.length === 1 ? new Promise(() => {}) : passes(c)); const id = await begin('一'); await pick(id, '先操作一遍', 'go'); await until('操作', () => walks.length === 1);
  await engine.stop(id); await idle(id, 'stopped'); await engine.resume(id); await asked(id, '请你试一试'); expect(walks).toHaveLength(2);
});

const fresh = async (name = '约课小站') => { view = await engine.createProject(name, join(root, '我的项目')); path = view.project.path; };
test('从零做新项目：方案、原型、逐个任务做完，再接着改', async () => {
  await fresh(); expect(view).toMatchObject({ blank: true, project: { kind: 'other', name: '约课小站' } }); expect(sh(path, 'rev-list', '--count', 'HEAD')).toBe('1'); expect(sh(path, 'status', '--porcelain')).toBe('');
  // 空项目里说“把……”也先给方案，不会当成小改
  const id = await send('把我的想法做成约课网页：能报名、看名单'); await idle(id, 'waiting'); const plan = last(await engine.messages(id), 'plan'); expect(plan.plan).toMatchObject({ look: true, rules: ['名单只存在这台电脑的浏览器里'] });
  await engine.answer(id, plan.id, 'start:0,1'); await asked(id, '看看样子'); expect(tasks.get(id)!.stages.map((s) => s.name)).toEqual(['原型', '开发', '检查', '试用', '用上']);
  const lib = () => engine.library(view.project.id), get = async (id: string) => (await fetch(await engine.openLook(view.project.id, id))).text(); expect(await lib()).toMatchObject({ looks: [{ id: `task:${id}`, name: '约课网页', open: true }], docs: [{ id: `plan:${plan.id}`, name: '约课网页' }] });
  expect(await get(`task:${id}`)).toContain('原型：约课'); expect(await engine.readDoc(view.project.id, `plan:${plan.id}`)).toContain('## 数据规则\n\n- 名单只存在这台电脑的浏览器里'); for (const bad of ['file:../x.md', 'file:.gitignore', 'plan:x']) await expect(engine.readDoc(view.project.id, bad)).rejects.toThrow(); for (const bad of ['file:index.html', 'file:../原型.html', 'task:x']) await expect(engine.openLook(view.project.id, bad)).rejects.toThrow();
  let v = await engine.openProject(path); expect(v.fresh).toBe(true); await engine.openPreview(v.project.id, 'new'); const site = async (side: 'now' | 'new') => { let url = ''; await until(side, async () => { const p = (await engine.openProject(path)).previews.find((x) => x.side === side)!; url = p.url; if (p.status === 'off') await engine.openPreview(v.project.id, side); return p.status === 'up'; }); return (await fetch(url)).text(); };
  expect(await site('new')).toContain('原型：约课'); await send('标题再大一点', id); await until('改原型', async () => (await acts(id)).includes('原型改好了')); await asked(id, '看看样子'); expect(await site('new')).toContain('标题再大一点');
  await pick(id, '看看样子', 'ok'); await pick(id, '先操作一遍', 'go'); const t = await asked(id, '请你试一试'); expect(t.text).toContain('原型在'); expect(t.side).toBe('new'); expect(await site('new')).toContain('拉坯入门');
  expect(tasks.get(id)!.stages[0]!.name).toBe('原型'); expect(asks.find((x) => x.includes('请从头建起来'))).toContain('名单只存在这台电脑的浏览器里');
  await pick(id, '请你试一试', 'use'); await until('第二个', async () => tasks.get(id)!.flow?.at === 1 && !!await find(id, '先操作一遍')); expect(tasks.get(id)!.stages.map((s) => s.name)).toEqual(['开发', '检查', '试用', '用上']);
  await pick(id, '先操作一遍', 'go'); await pick(id, '看名单', 'use'); await idle(id, 'done');
  v = await engine.openProject(path); expect(v).toMatchObject({ blank: false, fresh: false, project: { kind: 'web' } }); expect(sh(path, 'rev-list', '--count', 'HEAD')).toBe('3'); expect(readdirSync(path).filter((f) => !f.startsWith('.')).sort()).toEqual(['app.js', 'index.html']); expect(sh(path, 'status', '--porcelain')).toBe('');
  const done = await lib(); expect(done).toMatchObject({ looks: [{ id: `task:${id}` }], docs: [{ id: `plan:${plan.id}` }] }); expect(done.looks[0]!.open).toBeUndefined(); expect(await get(`task:${id}`)).toContain('标题再大一点'); const url = await engine.openLook(view.project.id, `task:${id}`); await engine.closePreview(view.project.id); await until('原型停掉', () => fetch(url).then(() => false, () => true));
  // 做完以后，小改不再走流程
  await send('把标题改一下', id); await until('小改', async () => (await engine.messages(id)).filter((m) => m.kind === 'done').length === 3); await idle(id, 'done'); expect(page()).toContain('青石巷约课');
});
test('没有写出原型时再要一次；原型还没确认时关掉也能接着看', async () => {
  await fresh(); const id = await send('做约课网页：忘了画'); await idle(id, 'waiting'); await engine.answer(id, last(await engine.messages(id), 'plan').id, 'start:0'); await asked(id, '看看样子');
  const keep = path; await engine.close(); path = keep; await make(); expect(view.fresh).toBe(true); await pick(id, '看看样子', 'ok'); await asked(id, '先操作一遍');
});
test('新建项目：重名、写错名字时说明原因，不动已有的文件', async () => {
  const place = join(root, 'p'); mkdirSync(join(place, '已有'), { recursive: true }); writeFileSync(join(place, '已有', 'a.txt'), 'x'); mkdirSync(join(place, '空的'));
  await expect(engine.createProject('已有', place)).rejects.toThrow('已经有“已有”'); expect(readdirSync(join(place, '已有'))).toEqual(['a.txt']);
  await expect(engine.createProject('a/b', place)).rejects.toThrow('名字里不能有'); await expect(engine.createProject('..', place)).rejects.toThrow('名字里不能有'); await expect(engine.createProject('  ', place)).rejects.toThrow('起个名字');
  writeFileSync(join(root, 'file'), ''); await expect(engine.createProject('x', join(root, 'file'))).rejects.toThrow(); expect((await engine.createProject('空的', place)).blank).toBe(true);
  expect((await engine.init()).place).toBe(place);
});
test('从列表移除：文件和记录都在，重新打开就回来；正在做时不能移除', async () => {
  const id = await send('现在有多少门课'); await idle(id, 'done'); const p = view.project.id, n = readdirSync(path).length;
  await engine.removeProject(p); expect((await engine.init()).projects).toEqual([]); expect(readdirSync(path)).toHaveLength(n); expect(existsSync(join(path, '.git'))).toBe(true);
  view = await engine.openProject(path); expect(view.project.id).toBe(p); expect(view.tasks.map((t) => t.id)).toEqual([id]); expect((await engine.init()).projects).toHaveLength(1);
  const slow = await begin('慢'); await until('开发', () => opened.includes('Claude改')); await expect(engine.removeProject(p)).rejects.toThrow('还在进行'); await asked(slow, '请你试一试');
  // 等用户试用的流程，移除再打开也还在
  await engine.removeProject(p); view = await engine.openProject(path); await pick(slow, '请你试一试', 'use'); await idle(slow, 'done'); expect(page()).toContain('做了一半');
});

/** 像真实界面那样：开着“改之后”的预览，一关掉就要求再打开 */
const watch = () => { const push = events.push.bind(events); events.push = (...x) => { for (const e of x) if (e.type === 'preview' && e.preview.side === 'new' && e.preview.status === 'off') void engine.openPreview(e.projectId, 'new'); return push(...x); }; return engine.openPreview(view.project.id, 'new'); };
test('一直开着新版本的预览，第一个任务用上后能接着做第二个', async () => {
  const id = await begin(); await asked(id, '请你试一试'); await watch(); await until('预览', () => events.some((e) => e.type === 'preview' && e.preview.side === 'new' && e.preview.status === 'up'));
  await pick(id, '加候补按钮', 'use'); await pick(id, '显示排队人数', 'use'); await idle(id, 'done'); expect(page()).toContain('显示排队人数'); expect(count()).toBe(3);
});
test('副本不见了会自己重新做这个任务；项目文件夹不见了用白话说明', async () => {
  const id = await begin('一'); await asked(id, '请你试一试'); const win = process.platform === 'win32';
  // Windows 不让删正在用的文件夹，只可能在 Waylo 关着的时候不见
  if (win) { const keep = path; await engine.close(); path = keep; } rmSync(join(root, 'data/work', id), { recursive: true, maxRetries: 10, retryDelay: 200 }); if (win) await make();
 
  await pick(id, '请你试一试', 'use'); await until('重新做', async () => (await engine.messages(id)).some((m) => m.kind === 'note' && m.text.includes('重新做'))); expect(count()).toBe(1); await asked(id, '请你试一试');
  renameSync(path, path + '2'); await pick(id, '请你试一试', 'use'); const a = await asked(id, 'Waylo 没有做完'); expect(a.text).toContain('找不到文件夹'); expect(a.text).not.toMatch(/ENOENT|dugite/);
  renameSync(path + '2', path); await engine.answer(id, a.id, a.choices[0]!.id); await idle(id, 'done'); expect(page()).toContain('<p>一</p>'); // 已经试用过，直接用上
});
