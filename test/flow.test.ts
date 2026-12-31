import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AcpAgent, type AgentProvider } from '../src/engine/agent.ts';
import { Engine } from '../src/engine/engine.ts';
import { forgetLauncher } from '../src/engine/env.ts';
import { readDef } from '../src/engine/flow.ts';
import { parse } from '../src/engine/prompts.ts';
import type { AgentName, EngineEvent, Message, PageCheck, ProjectView, Task } from '../src/shared/types.ts';
import { project, sh, temp } from './fixture.ts';

forgetLauncher(process.env); vi.setConfig({ testTimeout: 20_000 });
let root: string, path: string, engine: Engine, events: EngineEvent[], tasks: Map<string, Task>, opened: string[], ready: AgentName[], view: ProjectView;
const provider: AgentProvider = {
  check: async (n) => (ready.includes(n) ? 'ready' : 'missing'),
  open: (n, cwd, readOnly) => { opened.push(`${n}${readOnly ? '看' : '改'}`); return AcpAgent.open(n, cwd, { command: 'node', args: [join(import.meta.dirname, 'mock-agent.mjs')], env: { MOCK_NAME: n }, modes: [], readOnly }); },
};
const checkPage = async (c: PageCheck) => { const html = await (await fetch(c.url)).text(); return { opened: true, errors: html.includes('throw new Error') ? ['坏了'] : [], overflow: false }; };
const make = async () => {
  engine = new Engine(join(root, 'data'), provider, { emit: (e) => { events.push(e); if (e.type === 'task') tasks.set(e.task.id, e.task); }, checkPage });
  await engine.refreshAgents(); view = await engine.openProject(path); for (const t of view.tasks) tasks.set(t.id, t);
};
beforeEach(async () => { root = temp(); path = project(root); events = []; opened = []; tasks = new Map(); ready = ['Claude', 'Codex']; await make(); });
afterEach(() => engine.close());

const page = () => readFileSync(join(path, 'index.html'), 'utf8'), count = () => Number(sh(path, 'rev-list', '--count', 'HEAD'));
const until = async (what: string, fn: () => boolean | Promise<boolean>) => { const t = Date.now(); while (!(await fn())) { if (Date.now() - t > 12000) throw new Error(`等太久了：${what} ${JSON.stringify([...tasks.values()])}\n${JSON.stringify(await engine.messages([...tasks.keys()].at(-1)!)).slice(-1800)}`); await new Promise((r) => setTimeout(r, 20)); } };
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
  const id = await begin('一'); await asked(id, '请你试一试'); const other = await send('让客人排候补'); await idle(other, 'done');
  expect((await engine.openProject(path)).later).toHaveLength(1); expect((await engine.messages(other)).some((m) => m.kind === 'plan')).toBe(false); expect(tasks.get(id)!.flow).toBeDefined();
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
  expect(readDef(dir)).toMatchObject({ def: { build: { who: 'Claude' }, check: { who: 'Codex', max: 2 } } });
  writeFileSync(file, '{"build":{"who":"Codex"},"check":{"who":"Claude","max":1}}'); expect(readDef(dir)).toMatchObject({ def: { build: { who: 'Codex' }, check: { who: 'Claude', max: 1, review: true } } });
  writeFileSync(file, '{"check":{"max":9}}'); expect(readDef(dir)).toMatchObject({ def: { check: { max: 2 } }, problem: '退回次数只能是 1 到 3' });
  writeFileSync(file, '{'); expect(readDef(dir).problem).toBe('文件格式不对');
});
test('读出带嵌套的方案', () => {
  const plan = { title: '候补', do: ['a {b}'], not: [], items: [{ title: '一', do: ['x'], try: '看' }] };
  expect(parse('好。\n```json\n' + JSON.stringify({ kind: 'plan', plan }, null, 2) + '\n```')).toMatchObject({ kind: 'plan', text: '好。', plan });
  expect(parse('{"kind":"plan","plan":{"title":"x","items":[]}}').plan).toBeUndefined();
});
