import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AcpAgent, type AgentProvider } from '../src/engine/agent.ts';
import { detect, portArgs, scriptArgs } from '../src/engine/detect.ts';
import { forgetLauncher } from '../src/engine/env.ts';
import { Engine } from '../src/engine/engine.ts';
import { parse } from '../src/engine/prompts.ts';
import { Workspace } from '../src/engine/workspace.ts';
import type { EngineEvent, Message, PageCheck, PageResult, ProjectView, Task, WalkCheck, WalkResult } from '../src/shared/types.ts';
import { project, sh, temp, setup } from './fixture.ts';

vi.setConfig({ testTimeout: 20_000 }); // Windows 上启动进程慢
forgetLauncher(process.env); // npm test 会带上 npm 的设置，和真实启动时一样去掉
const launch = { command: 'node', args: [join(import.meta.dirname, 'mock-agent.mjs')], env: {}, modes: [] };
const provider: AgentProvider = { ...setup, check: async (n) => (n === 'Claude' ? 'ready' : 'missing'), open: (n, cwd, o) => { opened.push(o?.readOnly ? '看' : '改'); return AcpAgent.open(n, cwd, { ...launch, ...o }); } };
let opened: string[] = [];
/** 用页面内容模拟浏览器检查 */
const checkPage = async (c: PageCheck): Promise<PageResult> => {
  const html = await (await fetch(c.url, { headers: { connection: 'close' } })).text();
  return { opened: true, errors: html.includes('throw new Error') ? ['坏了'] : [], overflow: html.includes('width:900px') };
};
/** 用页面内容模拟操作：点了报名，只有修好的版本才会出现“已报名” */
const pretend = async (c: WalkCheck): Promise<WalkResult> => {
  const html = await (await fetch(c.url, { headers: { connection: 'close' } })).text(), act = c.steps[0]!.acts.at(-1)!, want = 'text' in act ? act.text : '', ok = want === '约课' || html.includes("textContent = '已报名'");
  walked.push(`${html.includes('id="fix"') ? '改后' : '改前'}${ok ? '能' : '不能'}${c.quiet ? '' : '（没有限制）'}`);
  return { steps: [ok ? { ok } : { ok, why: `没有看到“${want}”` }], page: '约课', errors: [] };
};
const never = async () => { throw new Error('这种小改不应该操作一遍'); };
let walkPage: (c: WalkCheck) => Promise<WalkResult> = never, walked: string[] = [];
let root: string, path: string, engine: Engine, events: EngineEvent[], tasks: Map<string, Task>;
const make = () => { engine = new Engine(join(root, 'data'), provider, { emit: (e) => { events.push(e); if (e.type === 'task') tasks.set(e.task.id, e.task); }, checkPage, walkPage: (c) => walkPage(c) }); };
beforeEach(() => { root = temp(); path = project(root); events = []; opened = []; walkPage = never; walked = []; tasks = new Map(); make(); });
afterEach(() => engine.close());

const page = () => readFileSync(join(path, 'index.html'), 'utf8');
/** Git 换文件时先删再写，等待时正好读到中间就当作还没好 */
const soon = async (fn: () => boolean | Promise<boolean>) => { try { return await fn(); } catch (e) { if ((e as { code?: string }).code === 'ENOENT') return false; throw e; } };
const until = async (fn: () => boolean | Promise<boolean>) => { const t = Date.now(); while (!(await soon(fn))) { if (Date.now() - t > 15000) throw new Error('等太久了'); await new Promise((r) => setTimeout(r, 20)); } };
async function say(view: ProjectView, text: string, taskId?: string): Promise<{ id: string; msgs: Message[]; task: Task }> {
  const n = events.length, r = await engine.send({ projectId: view.project.id, text, taskId, page: '/' });
  await until(() => tasks.get(r.taskId)?.status !== 'running' && events.slice(n).some((e) => e.type === 'view'));
  return { id: r.taskId, msgs: await engine.messages(r.taskId), task: tasks.get(r.taskId)! };
}
const last = (m: Message[], kind: Message['kind']) => m.findLast((x) => x.kind === kind) as any;

test('小改：改好、检查、合并、回退', async () => {
  const v = await engine.openProject(path); expect(v.project.kind).toBe('web');
  const r = await say(v, '把按钮改成绿色');
  expect(r.task).toMatchObject({ status: 'done', title: '按钮改成绿色' });
  expect(page()).toContain('#1f7a4d'); expect(existsSync(join(path, '.env'))).toBe(false);
  expect(sh(path, 'branch', '--format=%(refname:short)')).toBe('main'); expect(sh(path, 'status', '--porcelain')).toBe(''); expect(sh(path, 'rev-list', '--count', 'HEAD')).toBe('2');
  expect((await engine.diff(r.id))[0]).toMatchObject({ file: 'index.html' });
  const done = last(r.msgs, 'done');
  // 之后又改了别的地方，回退第一次改动时先列出来，同意后一起去掉
  const b = await say(v, '改标题', r.id), second = last(b.msgs, 'done'); expect(page()).toContain('青石巷约课');
  await engine.goBack(r.id, done.id); let ask = last(await engine.messages(r.id), 'ask'); expect(ask.text).toContain('改标题'); expect(page()).toContain('#1f7a4d');
  await engine.answer(r.id, ask.id, 'cancel'); expect(page()).toContain('青石巷约课');
  await engine.goBack(r.id, done.id); ask = last(await engine.messages(r.id), 'ask');
  // 问完以后又有新改动，要重新问
  writeFileSync(join(path, 'about.html'), 'x'); await engine.answer(r.id, ask.id, 'back'); expect(page()).toContain('#1f7a4d');
  ask = last(await engine.messages(r.id), 'ask'); expect(ask.text).toContain('about.html'); await engine.answer(r.id, ask.id, 'back');
  expect(page()).toContain('#1f3c93'); expect(page()).not.toContain('青石巷'); expect(existsSync(join(path, 'about.html'))).toBe(false); expect(sh(path, 'show', 'HEAD^:about.html')).toBe('x');
  expect((await engine.openProject(path)).live).toEqual([]); expect(sh(path, 'status', '--porcelain')).toBe('');
  const head = sh(path, 'rev-parse', 'HEAD'); await engine.goBack(r.id, second.id); expect(sh(path, 'rev-parse', 'HEAD')).toBe(head);
});
test('副本还在准备时，也能打开项目', async () => {
  const { project: { id } } = await engine.openProject(path), r = await engine.send({ projectId: id, text: '把按钮改成绿色', page: '/' });
  // 只在准备副本时反复打开。之后合并时，Git 会先删再写项目里的文件，正好读到中间就不准
  const copy = join(root, 'data/work', r.taskId, 'ws/index.html'); let n = 0;
  do { expect((await engine.openProject(path)).ways.now).toBe('page'); n++; } while (!existsSync(copy) && tasks.get(r.taskId)?.status === 'running');
  expect(n).toBeGreaterThan(1); await until(() => tasks.get(r.taskId)?.status === 'done'); expect(page()).toContain('#1f7a4d');
});
test('没有后来的改动时直接回退，之前的改动还在用', async () => {
  const v = await engine.openProject(path), a = await say(v, '把按钮改成绿色'), b = await say(v, '改标题');
  await engine.goBack(b.id, last(b.msgs, 'done').id); expect(page()).toContain('#1f7a4d'); expect(page()).not.toContain('青石巷');
  expect((await engine.openProject(path)).live).toEqual([last(a.msgs, 'done').commit]);
  // 换到没有这次改动的代码后不能回退
  sh(path, 'reset', '-q', '--hard', 'HEAD~3'); await expect(engine.goBack(a.id, last(a.msgs, 'done').id)).rejects.toThrow('没有这次改动');
});
test('项目的位置和代码分支跟着实际情况走', async () => {
  const { project: { id } } = await engine.openProject(path);
  expect(await engine.where(id)).toEqual({ state: 'branch', branch: 'main' });
  sh(path, 'switch', '-qc', 'feature/候补'); expect(await engine.where(id)).toMatchObject({ branch: 'feature/候补' });
  sh(path, 'switch', '-q', '--detach'); expect((await engine.where(id)).state).toBe('loose');
  rmSync(join(path, '.git'), { recursive: true }); expect((await engine.where(id)).state).toBe('none');
  rmSync(path, { recursive: true }); expect((await engine.where(id)).state).toBe('none');
});
test('检查发现问题后退回修改，修好才用上', async () => {
  const r = await say(await engine.openProject(path), '改坏它');
  const acts = r.msgs.filter((m) => m.kind === 'act'); expect(acts).toHaveLength(1); expect(acts[0]).toMatchObject({ title: '改好了', live: false }); expect(JSON.stringify(acts[0])).toContain('检查发现 2 个问题');
  expect(r.task.status).toBe('done'); expect(page()).not.toContain('throw');
});
test('截图和文件一起交给 AI，要用时放进副本，不留在项目里', async () => {
  const v = await engine.openProject(path), files = [{ name: '图标.png', data: new Uint8Array([137, 80, 78, 71, 0]) }, { name: '../说明.txt', data: new TextEncoder().encode('周六上课') }];
  const { taskId: id } = await engine.send({ projectId: v.project.id, text: '', page: '/', files }); await until(() => tasks.get(id)?.status === 'done');
  const msgs = await engine.messages(id); expect(last(msgs, 'say').text).toBe('图片 1 张；看到了文字'); expect(msgs[0]).toMatchObject({ text: '看一下我附上的文件', files: [{ name: '图标.png' }, { name: '__说明.txt' }] });
  // 之前给过的文件，后面动手时还能用
  await say(v, '用刚才的图换图标', id); expect(readFileSync(join(path, 'logo.png'), 'utf8')).toBe('__说明.txt,图标.png'); expect(sh(path, 'ls-files')).not.toContain('.waylo'); expect(existsSync(join(path, '.waylo'))).toBe(false);
  await expect(engine.send({ projectId: v.project.id, text: '看', page: '/', files: [{ name: 'a', data: new Uint8Array(21 * 1024 * 1024) }] })).rejects.toThrow('太大了');
});
test('提问不改代码，新功能先给方案，说不清时追问', async () => {
  const v = await engine.openProject(path), q = await say(v, '现在有多少门课');
  expect(last(q.msgs, 'say').text).toBe('现在有 3 门课。'); expect(q.msgs.map((m) => m.kind)).toEqual(['me', 'say']); expect(opened).toEqual(['看']);
  const f = await say(v, '让客人排候补'); expect(f.task).toMatchObject({ status: 'waiting', title: '候补' }); expect(last(f.msgs, 'plan').plan.items).toHaveLength(2); expect(page()).not.toContain('候补'); const u = await say(v, '改一下'); expect(u.task.status).toBe('waiting');
  const l = await say(v, '以后想加老师介绍'); expect(l.task.status).toBe('done');
  expect((await engine.openProject(path)).later.map((x) => x.text)).toEqual(['加老师介绍']);
  expect(sh(path, 'rev-list', '--count', 'HEAD')).toBe('1');
  await say(v, '改成绿色', u.id); expect(page()).toContain('#1f7a4d');
});
test('只聊天时什么都不准备，也没有流程', async () => {
  writeFileSync(join(path, 'about.html'), 'x'); writeFileSync(join(path, 'package.json'), JSON.stringify({ name: 'x', dependencies: { a: '1' } }));
  const v = await engine.openProject(path), all = () => sh(path, 'status', '--porcelain', '--ignored'), was = all(), r = await say(v, '现在有多少门课'); expect(r.task).toMatchObject({ status: 'done', stage: -1, stages: [] });
  for (let i = 0; i < 9; i++) await say(v, '现在有多少门课', r.id); expect(all()).toBe(was);
  expect(r.msgs.map((m) => m.kind)).toEqual(['me', 'say']); expect(existsSync(join(path, 'node_modules'))).toBe(false); expect(existsSync(join(root, 'data/work'))).toBe(false); expect(sh(path, 'rev-list', '--count', 'HEAD')).toBe('1');
  const n = join(root, 'plain'); mkdirSync(n); writeFileSync(join(n, 'index.html'), 'x'); await say(await engine.openProject(n), '现在有多少门课'); expect(existsSync(join(n, '.git'))).toBe(false);
});
test('只写了分类、没有回答时，再问一次', async () => {
  const r = await say(await engine.openProject(path), '几点开门'); expect(last(r.msgs, 'say').text).toBe('十点开门。'); expect(opened).toEqual(['看']);
});
test('关闭后不再启动预览', async () => {
  const v = await engine.openProject(path); await engine.openPreview(v.project.id, 'now'); await engine.close();
  const n = events.length; await engine.openPreview(v.project.id, 'now'); await new Promise((r) => setTimeout(r, 200)); expect(events.length).toBe(n); make();
});
test('说得明白的小改直接改，说得含糊的先看再改', async () => {
  const v = await engine.openProject(path); const a = await say(v, '把按钮改成绿色'); expect(opened).toEqual(['改']); expect(a.task.stage).toBe(-1);
  await say(v, '改标题'); expect(opened).toEqual(['改', '看', '改']);
  opened = []; await say(v, '把按钮改成绿色好不好？现在多少'); expect(opened).toEqual(['看']);
  opened = []; await say(v, '把按钮改成绿色，其他都不要动'); expect(opened).toEqual(['改']);
  opened = []; await say(v, '把按钮改成绿色会怎样，先不要动手'); expect(opened[0]).toBe('看');
});
test('修小问题走小改，会删除数据时先问', async () => {
  const r = await say(await engine.openProject(path), '按钮点了没反应'); expect(r.task.status).toBe('waiting'); expect(last(r.msgs, 'ask').text).toContain('删除数据'); expect(page()).not.toContain('reset');
});
test('修小问题：改之前做不到、改之后做到了，才说修好', async () => {
  walkPage = pretend; const r = await say(await engine.openProject(path), '直接改：点报名没反应'), done = last(r.msgs, 'done');
  expect(walked).toEqual(['改后能', '改前不能']); expect(done.title).toBe('改好了，已经用上'); expect(done.rows.join()).toContain('改之前没有看到“已报名”，改之后正常'); expect(page()).toContain("textContent = '已报名'"); expect(sh(path, 'status', '--porcelain')).toBe('');
});
/** 启动时就读好内容的应用：改了代码，要重新启动才看得到 */
const remembers = () => {
  writeFileSync(join(path, 'package.json'), JSON.stringify({ name: 'x', scripts: { dev: 'node server.cjs' } }));
  writeFileSync(join(path, 'server.cjs'), "const html = require('fs').readFileSync('index.html'); const s = require('http').createServer((q, r) => r.end(html)).listen(process.env.PORT, '127.0.0.1', () => console.log('http://127.0.0.1:' + s.address().port));");
  sh(path, 'add', '-A'); sh(path, 'commit', '-qm', 'server');
};
test('应用启动后会记住旧内容时，退回修改后检查的是新代码', async () => {
  remembers(); const r = await say(await engine.openProject(path), '改坏一下'); expect(last(r.msgs, 'done').title).toBe('改好了，已经用上');
});
test('应用启动后会记住旧内容、预览也一直开着时，能分清改之前和改之后', async () => {
  remembers(); walkPage = pretend; const v = await engine.openProject(path);
  // 和界面一样：预览开着时，一关掉就马上重新打开
  const push = events.push.bind(events); events.push = (...x) => { for (const e of x) if (e.type === 'preview' && e.preview.side === 'new' && e.preview.status === 'off') void engine.openPreview(v.project.id, 'new'); return push(...x); };
  // 电脑慢时，切换版本要花一会儿
  const swap = Workspace.prototype.atBase, slow = vi.spyOn(Workspace.prototype, 'atBase').mockImplementation(async function (this: Workspace, fn) { await new Promise((r) => setTimeout(r, 400)); return swap.call(this, fn) as never; });
  const r = await say(v, '直接改：点报名没反应，先修错'); slow.mockRestore(); expect(walked).toEqual(['改后不能', '改后能', '改前不能']); expect(last(r.msgs, 'done').title).toBe('改好了，已经用上');
});
test('没有真的修好时退回修改，修好才用上', async () => {
  walkPage = pretend; const r = await say(await engine.openProject(path), '直接改：点报名没反应，先修错');
  expect(walked).toEqual(['改后不能', '改后能', '改前不能']); expect(last(r.msgs, 'done').title).toBe('改好了，已经用上');
});
test('一直没修好时不用上，由用户决定', async () => {
  walkPage = pretend; const was = page(), r = await say(await engine.openProject(path), '直接改：点报名没反应，修不动'), ask = last(r.msgs, 'ask');
  expect(walked).toEqual(['改后不能', '改后不能', '改后不能']); expect(ask.title).toBe('照着操作了一遍，问题还在'); expect(ask.text).toContain('没有看到“已报名”'); expect(page()).toBe(was);
  await engine.answer(r.id, ask.id, 'use'); await until(() => tasks.get(r.id)?.status === 'done'); const done = last(await engine.messages(r.id), 'done');
  expect(done.rows.join()).toContain('是你试过后决定用上的'); expect(done.rows.join()).not.toContain('改之后正常'); expect(page()).toContain('没改对');
});
test('步骤没有重现问题时重写一次，还不行就请用户试', async () => {
  walkPage = pretend; const v = await engine.openProject(path), a = await say(v, '直接改：点报名没反应，步骤不准');
  expect(walked).toEqual(['改后能', '改前能', '改后能', '改前不能']); expect(last(a.msgs, 'done').title).toBe('改好了，已经用上');
  await engine.goBack(a.id, last(a.msgs, 'done').id); walked = [];
  const b = await say(v, '直接改：点报名没反应，步骤总是不准'), done = last(b.msgs, 'done'); expect(walked).toEqual(['改后能', '改前能', '改后能', '改前能']);
  expect(done.title).toBe('改好了，请你试一下'); expect(done.rows.join()).toContain('没能重现这个问题');
});
test('没法操作、操作出错、要向外提交时，不说已经确认', async () => {
  const v = await engine.openProject(path), a = await say(v, '直接改：点报名没反应，没法操作'); expect(last(a.msgs, 'done')).toMatchObject({ title: '改好了，请你试一下' });
  await engine.goBack(a.id, last(a.msgs, 'done').id); const b = await say(v, '直接改：点报名没反应'); expect(last(b.msgs, 'done').title).toBe('改好了，请你试一下');
  await engine.goBack(b.id, last(b.msgs, 'done').id); walkPage = async () => ({ steps: [{ ok: false, why: 'x' }], page: '', errors: [], blocked: true });
  const c = await say(v, '直接改：点报名没反应'); expect(last(c.msgs, 'done').rows.join()).toContain('要向外面的网站提交内容');
});
test('等用户决定时提问，回答后接着等', async () => {
  const v = await engine.openProject(path), r = await say(v, '改登录'), q = await say(v, '现在有多少门课', r.id);
  expect(q.task.status).toBe('waiting'); expect(last(q.msgs, 'say').text).toBe('现在有 3 门课。'); const ask = last(q.msgs, 'ask'); expect(ask).toMatchObject({ title: '这次的改动比较大，要用上吗？' }); expect(ask.picked).toBeUndefined();
  await engine.answer(r.id, ask.id, 'use'); await until(() => tasks.get(r.id)?.status === 'done'); expect(existsSync(join(path, 'login.html'))).toBe(true);
});
test('动到登录时先问用户', async () => {
  const v = await engine.openProject(path), r = await say(v, '改登录'), ask = last(r.msgs, 'ask');
  expect(r.task.status).toBe('waiting'); expect(existsSync(join(path, 'login.html'))).toBe(false);
  const next = await engine.send({ projectId: v.project.id, text: '改标题', page: '/' }); await until(() => tasks.get(next.taskId)?.status === 'queued'); await engine.stop(next.taskId); expect(tasks.get(next.taskId)?.status).toBe('stopped');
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
test('用户同时改了项目：不同位置自动合并，没存档时先问再存', async () => {
  const v = await engine.openProject(path), r = await say(v, '改登录'), ask = last(r.msgs, 'ask');
  writeFileSync(join(path, 'about.html'), 'x'); await engine.answer(r.id, ask.id, 'use');
  await until(async () => last(await engine.messages(r.id), 'ask').title.includes('没存档'));
  expect(last(await engine.messages(r.id), 'ask').text).toContain('about.html');
  await engine.answer(r.id, last(await engine.messages(r.id), 'ask').id, 'save'); await until(() => tasks.get(r.id)?.status === 'done');
  expect(existsSync(join(path, 'about.html'))).toBe(true); expect(existsSync(join(path, 'login.html'))).toBe(true);
});
test('没有存档的项目先准备好，.env 不进版本', async () => {
  const p = join(root, 'plain'); mkdirSync(p); writeFileSync(join(p, 'index.html'), '<h1>x</h1>'); writeFileSync(join(p, '.env'), 'SECRET=1');
  const r = await say(await engine.openProject(p), '改标题'); expect(r.task.status).toBe('done');
  expect(r.msgs.some((m) => m.kind === 'note' && m.text.includes('存了一个版本'))).toBe(true); expect(sh(p, 'ls-files')).toBe('index.html');
});
test('有没存档的改动时在对话里问，同意后才存', async () => {
  writeFileSync(join(path, 'about.html'), 'x'); writeFileSync(join(path, '.env'), 'SECRET=1');
  const v = await engine.openProject(path), a = await say(v, '把按钮改成绿色'), ask = last(a.msgs, 'ask');
  expect(a.task.status).toBe('waiting'); expect(ask.text).toContain('about.html'); expect(ask.text).not.toContain('.env'); expect(sh(path, 'rev-list', '--count', 'HEAD')).toBe('1');
  await engine.answer(a.id, ask.id, 'cancel'); expect(tasks.get(a.id)?.status).toBe('done'); expect(sh(path, 'rev-list', '--count', 'HEAD')).toBe('1');
  const b = await say(v, '把按钮改成绿色'); await engine.answer(b.id, last(b.msgs, 'ask').id, 'keep'); await until(() => tasks.get(b.id)?.status === 'done');
  expect(page()).toContain('#1f7a4d'); expect(sh(path, 'log', '--format=%s').split('\n').slice(1)).toEqual(['保存之前的改动', 'init']); expect(sh(path, 'ls-files')).not.toContain('.env');
});
test('缺少组件时自动安装，装不上时在对话里说明', async () => {
  mkdirSync(join(root, 'dep')); writeFileSync(join(root, 'dep/package.json'), '{"name":"dep","version":"1.0.0"}');
  writeFileSync(join(path, '.gitignore'), 'node_modules\n'); writeFileSync(join(path, 'package.json'), JSON.stringify({ name: 'x', private: true, dependencies: { dep: 'file:../dep' } }));
  sh(path, 'add', '-A'); sh(path, 'commit', '-qm', 'pkg');
  const v = await engine.openProject(path), r = await say(v, '把按钮改成绿色');
  expect(r.msgs.some((m) => m.kind === 'act' && m.title === '准备好了')).toBe(true); expect(page()).toContain('#1f7a4d');
  expect(existsSync(join(path, 'node_modules/dep'))).toBe(true); expect(sh(path, 'status', '--porcelain')).toBe(''); expect(sh(path, 'log', '--skip=1', '-1', '--format=%s')).toBe('更新组件清单');
  rmSync(join(path, 'node_modules'), { recursive: true }); rmSync(join(path, 'package-lock.json')); writeFileSync(join(path, 'package.json'), JSON.stringify({ name: 'x', private: true, dependencies: { dep: 'workspace:nope' } })); sh(path, 'add', '-A'); sh(path, 'commit', '-qm', 'bad');
  const b = await say(v, '改标题'); expect(last(b.msgs, 'ask').title).toBe('应用需要的组件没有装好'); expect(existsSync(join(path, 'node_modules'))).toBe(false);
}, 60_000);
test('预览打开才启动，关掉就停', async () => {
  const v = await engine.openProject(path);
  const seen = () => events.findLast((e) => e.type === 'preview' && e.preview.side === 'now') as any;
  await new Promise((r) => setTimeout(r, 100)); expect(seen()).toBeUndefined();
  await engine.openPreview(v.project.id, 'now'); await until(() => seen()?.preview.status === 'up');
  await say(v, '把按钮改成绿色'); expect(seen().preview.status).toBe('up');
  await engine.closePreview(v.project.id); await until(() => seen().preview.status === 'off');
  await say(v, '改标题'); await until(() => seen().preview.status === 'off');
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
test('认出桌面应用怎样启动', () => {
  const dir = join(root, 'app'); mkdirSync(dir); const app = (scripts: Record<string, string>, more = {}) => { writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts, devDependencies: { electron: '45.8.3' }, ...more })); const r = detect(dir); expect(r.kind).toBe('desktop'); expect(r.dev).toBeUndefined(); return r.app; };
  expect(app({ start: 'electron .' })).toEqual({ script: 'start', ports: [] });
  expect(app({ start: 'electron-vite preview', dev: 'electron-vite dev', 'build:win': 'electron-builder --win' })).toEqual({ script: 'dev', ports: [] });
  expect(app({ start: 'electron-forge start', make: 'electron-forge make' })).toEqual({ script: 'start', ports: [] });
  expect(app({ start: 'electron-forge start' }, { devDependencies: { electron: '1', '@electron-forge/plugin-webpack': '7' } })).toEqual({ script: 'start', ports: [3000, 9000] });
  // 只启动网页的脚本不算；要等固定的端口时记下来
  expect(app({ dev: 'vite', 'electron:dev': 'concurrently "vite" "wait-on http://localhost:3344 && electron ."' })).toEqual({ script: 'electron:dev', ports: [3344] });
  expect(app({ dev: 'concurrently "npm run web" "npm:app"', web: 'vite', app: 'cross-env NODE_ENV=development electron .' })).toEqual({ script: 'dev', ports: [5173] });
  expect(app({ dev: 'vite' }, { devDependencies: { electron: '1', 'vite-plugin-electron': '1' } })).toEqual({ script: 'dev', ports: [] });
  // 只有打包命令时，直接用 electron 打开；连入口都没有就启动不了
  expect(app({ build: 'electron-builder' })).toBeUndefined(); writeFileSync(join(dir, 'main.js'), ''); expect(app({ build: 'electron-builder' }, { main: 'main.js' })).toEqual({ ports: [] });
  writeFileSync(join(dir, 'package.json'), '{"scripts":{"dev":"vite"},"devDependencies":{"@tauri-apps/cli":"2"}}'); expect(detect(dir)).toMatchObject({ kind: 'desktop', app: undefined });
});
test('从 npm run 启动时，不把 npm 的设置带给用户的项目', () => {
  const env: NodeJS.ProcessEnv = { npm_lifecycle_event: 'dev', npm_config_allow_scripts: 'electron', NPM_CONFIG_REGISTRY: 'x', INIT_CWD: '/w', PATH: ['/w/node_modules/.bin', '/usr/bin'].join(delimiter) };
  forgetLauncher(env); expect(env).toEqual({ NPM_CONFIG_REGISTRY: 'x', PATH: '/usr/bin' });
  const own: NodeJS.ProcessEnv = { npm_config_registry: 'y', PATH: '/a' }; forgetLauncher(own); expect(own).toEqual({ npm_config_registry: 'y', PATH: '/a' });
});
