import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AcpAgent, type AgentProvider } from '../src/engine/agent.ts';
import { portArgs, scriptArgs } from '../src/engine/detect.ts';
import { forgetLauncher } from '../src/engine/env.ts';
import { Engine } from '../src/engine/engine.ts';
import { parse } from '../src/engine/prompts.ts';
import type { EngineEvent, Message, PageCheck, PageResult, ProjectView, Task } from '../src/shared/types.ts';
import { project, sh, temp } from './fixture.ts';

const launch = { command: 'node', args: [join(import.meta.dirname, 'mock-agent.mjs')], env: {}, modes: [] };
const provider: AgentProvider = { check: async (n) => (n === 'Claude' ? 'ready' : 'missing'), open: (n, cwd) => AcpAgent.open(n, cwd, launch) };
/** 用页面内容模拟浏览器检查 */
const checkPage = async (c: PageCheck): Promise<PageResult> => {
  const html = await (await fetch(c.url)).text();
  return { opened: true, errors: html.includes('throw new Error') ? ['坏了'] : [], overflow: html.includes('width:900px') };
};
let root: string, path: string, engine: Engine, events: EngineEvent[], tasks: Map<string, Task>;
const make = () => { engine = new Engine(join(root, 'data'), provider, { emit: (e) => { events.push(e); if (e.type === 'task') tasks.set(e.task.id, e.task); }, checkPage }); };
beforeEach(() => { root = temp(); path = project(root); events = []; tasks = new Map(); make(); });
afterEach(() => engine.close());

const page = () => readFileSync(join(path, 'index.html'), 'utf8');
const until = async (fn: () => boolean | Promise<boolean>) => { const t = Date.now(); while (!(await fn())) { if (Date.now() - t > 15000) throw new Error('等太久了'); await new Promise((r) => setTimeout(r, 20)); } };
async function say(view: ProjectView, text: string, taskId?: string): Promise<{ id: string; msgs: Message[]; task: Task }> {
  const n = events.length, r = await engine.send({ projectId: view.project.id, text, taskId, page: '/' });
  if (!('taskId' in r)) throw new Error('还没准备好');
  await until(() => tasks.get(r.taskId)?.status !== 'running' && events.slice(n).some((e) => e.type === 'view'));
  return { id: r.taskId, msgs: await engine.messages(r.taskId), task: tasks.get(r.taskId)! };
}
const last = (m: Message[], kind: Message['kind']) => m.findLast((x) => x.kind === kind) as any;

test('小改：改好、检查、合并、撤销、恢复', async () => {
  const v = await engine.openProject(path); expect(v.needs).toEqual([]); expect(v.project.kind).toBe('web');
  const r = await say(v, '把按钮改成绿色');
  expect(r.task).toMatchObject({ status: 'done', title: '按钮改成绿色' });
  expect(page()).toContain('#1f7a4d'); expect(existsSync(join(path, '.env'))).toBe(false);
  expect(sh(path, 'branch', '--format=%(refname:short)')).toBe('main'); expect(sh(path, 'status', '--porcelain')).toBe(''); expect(sh(path, 'rev-list', '--count', 'HEAD')).toBe('2');
  expect((await engine.diff(r.id))[0]).toMatchObject({ file: 'index.html' });
  const done = last(r.msgs, 'done');
  // 之后又改了别的地方，撤销第一次改动时不影响它
  await say(v, '改标题', r.id); expect(page()).toContain('青石巷约课');
  await engine.toggle(r.id, done.id); expect(page()).toContain('#1f3c93'); expect(page()).toContain('青石巷约课');
  await engine.toggle(r.id, done.id); expect(page()).toContain('#1f7a4d');
  const w = await engine.openProject(path); expect(w.versions).toHaveLength(5); expect(w.live).toHaveLength(2);
  await engine.restore(v.project.id, w.versions.at(-1)!.id); expect(page()).toContain('#1f3c93'); expect(page()).not.toContain('青石巷'); expect((await engine.openProject(path)).live).toEqual([]);
});
test('检查发现问题后退回修改，修好才用上', async () => {
  const r = await say(await engine.openProject(path), '改坏它');
  expect(r.msgs.filter((m) => m.kind === 'act')).toHaveLength(4); expect(r.msgs.some((m) => m.kind === 'act' && m.bad)).toBe(true);
  expect(r.task.status).toBe('done'); expect(page()).not.toContain('throw');
});
test('提问不改代码，新功能记到以后再说，说不清时追问', async () => {
  const v = await engine.openProject(path), q = await say(v, '现在有多少门课');
  expect(last(q.msgs, 'say').text).toBe('现在有 3 门课。');
  await say(v, '让客人排候补'); const u = await say(v, '改一下'); expect(u.task.status).toBe('waiting');
  const l = await say(v, '以后想加老师介绍'); expect(l.task.status).toBe('done');
  expect((await engine.openProject(path)).later.map((x) => x.text)).toEqual(['让客人排候补', '加老师介绍']);
  expect(sh(path, 'rev-list', '--count', 'HEAD')).toBe('1');
  await say(v, '改成绿色', u.id); expect(page()).toContain('#1f7a4d');
});
test('动到登录时先问用户', async () => {
  const v = await engine.openProject(path), r = await say(v, '改登录'), ask = last(r.msgs, 'ask');
  expect(r.task.status).toBe('waiting'); expect(existsSync(join(path, 'login.html'))).toBe(false);
  await expect(engine.send({ projectId: v.project.id, text: '改标题', page: '/' })).rejects.toThrow('等你决定');
  await engine.answer(r.id, ask.id, 'use'); await until(() => tasks.get(r.id)?.status === 'done'); expect(existsSync(join(path, 'login.html'))).toBe(true);
});
test('中途停下不留下半成品', async () => {
  const v = await engine.openProject(path), s = await engine.send({ projectId: v.project.id, text: '改很久', page: '/' }) as { taskId: string };
  await until(async () => (await engine.messages(s.taskId)).some((m) => m.kind === 'act' && m.rows.length > 0));
  await engine.stop(s.taskId); await until(() => tasks.get(s.taskId)?.status === 'stopped');
  expect(sh(path, 'status', '--porcelain')).toBe(''); expect(page()).not.toContain('半成品'); await until(() => !existsSync(join(root, 'data/work', s.taskId)));
});
test('agent 意外退出时说明情况，可以不做', async () => {
  const r = await say(await engine.openProject(path), '退出'), ask = last(r.msgs, 'ask');
  expect(ask.title).toContain('没有做完'); await engine.answer(r.id, ask.id, 'drop'); expect(tasks.get(r.id)?.status).toBe('done');
});
test('用户同时改了项目：不同位置自动合并，没存档时等用户处理', async () => {
  const v = await engine.openProject(path), r = await say(v, '改登录'), ask = last(r.msgs, 'ask');
  writeFileSync(join(path, 'about.html'), 'x'); await engine.answer(r.id, ask.id, 'use');
  await until(async () => last(await engine.messages(r.id), 'ask').title.includes('没存档'));
  sh(path, 'add', '-A'); sh(path, 'commit', '-qm', 'mine');
  await engine.answer(r.id, last(await engine.messages(r.id), 'ask').id, 'save'); await until(() => tasks.get(r.id)?.status === 'done');
  expect(existsSync(join(path, 'about.html'))).toBe(true); expect(existsSync(join(path, 'login.html'))).toBe(true);
});
test('没有存档的项目先准备好，.env 不进版本', async () => {
  const p = join(root, 'plain'); mkdirSync(p); writeFileSync(join(p, 'index.html'), '<h1>x</h1>'); writeFileSync(join(p, '.env'), 'SECRET=1');
  const v = await engine.openProject(p); expect(v.needs).toEqual(['archive']);
  expect(await engine.send({ projectId: v.project.id, text: '改标题', page: '/' })).toEqual({ needs: ['archive'] });
  expect((await engine.prepare(v.project.id)).needs).toEqual([]); expect(sh(p, 'ls-files')).toBe('index.html');
});
test('重新打开后，没做完的任务变成已停下', async () => {
  const v = await engine.openProject(path), s = await engine.send({ projectId: v.project.id, text: '改很久', page: '/' }) as { taskId: string };
  await until(async () => (await engine.messages(s.taskId)).some((m) => m.kind === 'act' && m.rows.length > 0));
  await engine.close(); make(); expect((await engine.openProject(path)).tasks[0]?.status).toBe('stopped');
});
test('识别启动参数和回复格式', () => {
  expect(portArgs('vite')(5000)).toContain('--strictPort'); expect(portArgs('next dev --turbopack')(5000)).toEqual(['-H', '127.0.0.1', '-p', '5000']);
  expect(portArgs('node server.js & vite')(1)).toEqual([]); expect(portArgs('vite --port 3000')(1)).toEqual([]);
  expect(scriptArgs('npm', 'dev', ['--port', '1'])).toEqual(['run', 'dev', '--', '--port', '1']); expect(scriptArgs('pnpm', 'dev', ['-p', '1'])).toEqual(['run', 'dev', '-p', '1']);
  expect(parse('改好了\n```json\n{"kind":"small","title":"a","did":["b"]}\n```')).toEqual({ kind: 'small', title: 'a', did: ['b'], text: '改好了' });
  expect(parse('没有格式')).toEqual({ did: [], text: '没有格式' });
});
test('从 npm run 启动时，不把 npm 的设置带给用户的项目', () => {
  const env: NodeJS.ProcessEnv = { npm_lifecycle_event: 'dev', npm_config_allow_scripts: 'electron', NPM_CONFIG_REGISTRY: 'x', INIT_CWD: '/w', PATH: ['/w/node_modules/.bin', '/usr/bin'].join(delimiter) };
  forgetLauncher(env); expect(env).toEqual({ NPM_CONFIG_REGISTRY: 'x', PATH: '/usr/bin' });
  const own: NodeJS.ProcessEnv = { npm_config_registry: 'y', PATH: '/a' }; forgetLauncher(own); expect(own).toEqual({ npm_config_registry: 'y', PATH: '/a' });
});
