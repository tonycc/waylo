// 第 4 阶段：同时进行、排队、补充要求、流程设置、AI 工具、会话管理和提交 PR
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AcpAgent, type Agent, type AgentProvider, type OpenAgent } from '../src/engine/agent.ts';
import { forgetLauncher } from '../src/engine/env.ts';
import { Engine } from '../src/engine/engine.ts';
import { freePrompt } from '../src/engine/prompts.ts';
import { repoOf } from '../src/engine/github.ts';
import { FREE } from '../src/shared/types.ts';
import type { AgentName, EngineEvent, FlowDef, Message, PageCheck, ProjectView, Task } from '../src/shared/types.ts';
import { project, sh, temp, setup } from './fixture.ts';

forgetLauncher(process.env); vi.setConfig({ testTimeout: 20_000 });
let root: string, path: string, engine: Engine, events: EngineEvent[], tasks: Map<string, Task>, opened: { name: AgentName; o?: OpenAgent; asks: string[]; agent: Agent }[], view: ProjectView;
const provider: AgentProvider = { ...setup, check: async () => 'ready', open: async (name, cwd, o) => {
  const it = { name, o, asks: [] as string[], agent: undefined as unknown as Agent }; opened.push(it);
  const a = await AcpAgent.open(name, cwd, { command: 'node', args: [join(import.meta.dirname, 'mock-agent.mjs')], env: { MOCK_NAME: name }, modes: [], ...o }), say = a.prompt.bind(a); a.prompt = (t, ...x) => { it.asks.push(t); return say(t, ...x); }; it.agent = a; return a;
} };
const checkPage = async (c: PageCheck) => { await fetch(c.url); return { opened: true, errors: [], overflow: false }; };
const make = async () => {
  engine = new Engine(join(root, 'data'), provider, { emit: (e) => { events.push(e); if (e.type === 'task') tasks.set(e.task.id, e.task); }, checkPage, walkPage: async (c) => ({ steps: c.steps.map(() => ({ ok: true })), page: '', errors: [] }) });
  await engine.refreshAgents(); view = await engine.openProject(path);
};
beforeEach(async () => { root = temp(); path = project(root); events = []; opened = []; tasks = new Map(); await make(); });
afterEach(() => engine.close());

const read = (dir = path) => readFileSync(join(dir, 'index.html'), 'utf8');
const until = async (what: string, fn: () => boolean | Promise<boolean>) => { const t = Date.now(); while (!(await Promise.resolve().then(fn).catch(() => false))) { if (Date.now() - t > 12000) throw new Error(`等太久了：${what} ${JSON.stringify([...tasks.values()].map((x) => [x.title, x.status]))}`); await new Promise((r) => setTimeout(r, 20)); } };
const send = async (text: string, taskId?: string, projectId = view.project.id) => (await engine.send({ projectId, text, taskId, page: '/' })).taskId;
const idle = (id: string, status: Task['status']) => until(status, () => tasks.get(id)?.status === status);
const last = async <K extends Message['kind']>(id: string, kind: K) => (await engine.messages(id)).findLast((m): m is Extract<Message, { kind: K }> => m.kind === kind)!;
const asked = async (id: string, title: string) => { await until(title, async () => tasks.get(id)?.status === 'waiting' && (await last(id, 'ask'))?.title.includes(title) && !(await last(id, 'ask')).picked); return last(id, 'ask'); };
const pick = async (id: string, title: string, choice: string) => engine.answer(id, (await asked(id, title)).id, choice);
const tune = async (change: (d: FlowDef) => void, id = 'feature') => { const { def } = (await engine.flowDefs(view.project.id)).find((f) => f.id === id)!, next = structuredClone(def); change(next); await engine.saveFlowDef(view.project.id, id, next); };
const plan = async (items: string) => { const id = await send(`做功能：${items}`); await idle(id, 'waiting'); return id; };
const go = async (id: string, choice = 'start:0') => engine.answer(id, (await last(id, 'plan')).id, choice);

test('不同项目同时改；同一个项目排队，前一个结束后自动开始', async () => {
  const other = join(root, 'b'); mkdirSync(other); const second = await engine.openProject(project(other)); await engine.openProject(path);
  const a = await send('把按钮等一会改成绿色'), b = await send('把按钮等一会改成绿色', undefined, second.project.id), c = await send('把标题改成青石巷');
  await idle(c, 'queued'); expect(await last(c, 'queue')).toMatchObject({ name: tasks.get(a)!.title });
  await until('两个项目同时在改', () => engine.runs.get(a)?.holds === true && engine.runs.get(b)?.holds === true);
  // 只看不改的提问不用排队
  const q = await send('现在有多少门课'); await idle(q, 'done'); expect(tasks.get(c)!.status).toBe('queued');
  await Promise.all([a, b, c].map((x) => idle(x, 'done')));
  for (const x of ['#1f7a4d', '青石巷约课']) expect(read()).toContain(x);
  expect(read(join(other, 'booking'))).toContain('#1f7a4d'); expect((await last(c, 'queue')).over).toBe(true); expect(sh(path, 'log', '--format=%s').split('\n')).toEqual(['改标题', '按钮改成绿色', 'init']);
});
test('排队时可以补充，也可以不做了；关掉再打开不会卡在排队', async () => {
  const a = await send('把按钮等一会改成绿色'), b = await send('把标题改一下'); await idle(b, 'queued');
  await send('标题要大一点', b); expect(await last(b, 'me')).toMatchObject({ seen: 'queue' });
  await idle(b, 'done'); expect(await last(b, 'me')).toMatchObject({ seen: 'seen' }); expect(opened.flatMap((x) => x.asks).some((t) => t.includes('把标题改一下\n另外：标题要大一点'))).toBe(true); expect(tasks.get(a)!.status).toBe('done');
  const c = await send('把很久的改掉'), d = await send('把标题换成别的'); await idle(d, 'queued'); await engine.stop(d); expect(tasks.get(d)!.status).toBe('stopped'); expect((await last(d, 'queue')).over).toBe(true);
  const e = await send('把标题改回来'); await idle(e, 'queued'); await engine.close(); await make();
  expect((await engine.init()).tasks.filter((t) => [c, e].includes(t.id)).map((t) => t.status)).toEqual(['stopped', 'stopped']);
});
test('进行中补充的要求做完手上这一步就看，不会漏', async () => {
  const id = await send('把按钮等一会改成绿色'); await until('开始改', async () => engine.runs.get(id)?.holds === true && opened.some((x) => x.asks.length > 0));
  await send('把标题也改一下', id); expect(await last(id, 'me')).toMatchObject({ seen: 'wait' });
  await idle(id, 'done'); expect(await last(id, 'me')).toMatchObject({ seen: 'seen' }); expect(read()).toContain('#1f7a4d'); expect(read()).toContain('青石巷约课');
  expect((await engine.messages(id)).filter((m) => m.kind === 'done')).toHaveLength(1);
  // 中途只是提问：回答它，改好的照常用上
  const b = await send('把按钮等一会改成绿色好看点'); await until('开始改', () => engine.runs.get(b)?.holds === true); await send('现在有多少门课', b); await idle(b, 'done'); expect((await engine.messages(b)).some((m) => m.kind === 'say' && m.text.includes('3 门课'))).toBe(true);
});
test('停下后说“继续”，接着做刚才的事，补充的要求也在', async () => {
  const id = await send('把标题改很久'); await until('开始改', () => engine.runs.get(id)?.holds === true); await send('把字放大', id); await until('有半成品', async () => !!(await last(id, 'act'))); await engine.stop(id); await idle(id, 'stopped');
  for (const word of ['继续', '再试一次。']) { opened = []; await send(word, id); await until('接着做', () => opened.some((x) => x.asks.some((t) => t.includes('把标题改很久\n另外：把字放大')))); await engine.stop(id); await idle(id, 'stopped'); }
});
test('不带项目的会话：只聊不动手，选好项目后移过去接着做', async () => {
  const free = await engine.openFree(); expect(free.project.id).toBe(FREE); expect((await engine.init()).projects.map((p) => p.path)).toEqual([path]);
  const id = await send('开课前要准备什么', undefined, FREE); await idle(id, 'done'); expect((await last(id, 'say')).text).toContain('时间和人数'); expect(readdirSync(join(root, 'data', 'free'))).toEqual([]);
  await send('以后把按钮改成绿色', id, FREE); await idle(id, 'waiting'); const old = await last(id, 'place'); // 没有项目，不能记到“以后再说”
  await send('把按钮改成绿色', id, FREE); await until('新的选择', async () => (await last(id, 'place')).id !== old.id && tasks.get(id)!.status === 'waiting'); expect((await engine.messages(id)).find((m) => m.id === old.id)).toMatchObject({ picked: '-' });
  await engine.close(); await make(); // 重新打开后还可以选
  await engine.placeTask(id, (await last(id, 'place')).id, view.project.id); await until('改好', async () => !!(await last(id, 'done'))); await idle(id, 'done');
  expect(tasks.get(id)!.projectId).toBe(view.project.id); expect(read()).toContain('#1f7a4d'); expect(await last(id, 'place')).toMatchObject({ picked: 'booking' }); expect((await engine.openProject(path)).tasks.map((t) => t.id)).toContain(id); expect((await engine.openFree()).tasks).toEqual([]);
});
test('流程暂停时，别的会话可以改；接着走时排队', async () => {
  const id = await plan('慢'); await go(id); await until('开发', async () => (await last(id, 'act'))?.rows.length > 0);
  const s = await send('把按钮等一会改成绿色'); await idle(s, 'queued'); await engine.stop(id); await idle(id, 'stopped');
  await until('轮到小改', () => tasks.get(s)!.status === 'running'); await send('继续', id); await idle(id, 'queued'); await idle(s, 'done');
  await asked(id, '试用前，我先操作一遍'); expect(read()).toContain('#1f7a4d');
});
test('流程设置：换 AI、去掉检查、恢复默认，存在项目里但不打扰用户', async () => {
  await tune((d) => { d.build = { who: 'Codex', note: '保持配色' }; d.check = { ...d.check, review: false, walk: false }; d.plan = { who: 'Codex', note: '写短一点' }; d.split = { when: 'never' }; });
  expect((await engine.flowDefs(view.project.id))[0]).toMatchObject({ id: 'feature', changed: true }); expect(await engine.unsaved(engine.project(view.project.id))).toEqual([]);
  const id = await plan('一、二'); expect(opened[0]!.name).toBe('Codex'); expect(opened[0]!.asks[0]).toContain('写短一点'); expect((await last(id, 'plan')).plan.items).toHaveLength(1);
  await go(id); await asked(id, '请你试一试'); expect(opened.map((x) => x.name)).toEqual(['Codex', 'Codex']); expect(opened[1]!.asks[0]).toContain('保持配色');
  await tune((d) => { d.name = 'x'; }); // 正在走的流程不受影响，设置也不会被当成用户的改动
  await pick(id, '请你试一试', 'use'); await idle(id, 'done'); expect(sh(path, 'log', '--format=%s').split('\n')).toEqual(['候补', '调整 Waylo 的工作方式', 'init']); expect(sh(path, 'status', '--porcelain')).toBe('');
  // 回退不会把设置也退回去
  await engine.goBack(id, (await last(id, 'done')).id); expect(read()).not.toContain('一、二'); expect((await engine.flowDefs(view.project.id))[0]!.def.build.who).toBe('Codex');
  await engine.resetFlowDef(view.project.id, 'feature', true); expect((await engine.flowDefs(view.project.id))[0]).toMatchObject({ changed: false, def: { build: {} } }); expect(existsSync(join(path, '.waylo/flows/feature.json'))).toBe(false);
});
test('可以复制一套流程，改名字，用它来做；写错时用白话说明', async () => {
  const p = view.project.id, id = await engine.copyFlowDef(p, 'feature'); await tune((d) => { d.name = '只改文案'; d.check = { max: 1, review: false, walk: false }; }, id);
  expect((await engine.flowDefs(p)).map((f) => f.def.name)).toEqual(['加新功能', '做新项目', '只改文案']);
  const t = await plan('一'); await go(t, `start:0@${id}`); await asked(t, '请你试一试'); expect(opened.map((x) => x.name)).toEqual(['Claude', 'Claude']); await engine.stop(t);
  writeFileSync(join(path, `.waylo/flows/${id}.json`), '{"check":{"max":9}}'); expect((await engine.flowDefs(p))[2]!.problem).toBe('退回次数只能是 1 到 3');
  await engine.resetFlowDef(p, id, false); expect(await engine.flowDefs(p)).toHaveLength(2); await expect(engine.saveFlowDef(p, '../x', view as never)).rejects.toThrow('没有找到');
});
test('全部做完再试一次：前面的任务检查通过就用上', async () => {
  await tune((d) => { d.try = 'end'; d.check.walk = false; }); const id = await plan('一、二'); await go(id, 'start:0,1');
  const a = await asked(id, '全部做好了'); expect(a.text).toContain('1. 一'); expect(a.text).toContain('2. 二'); expect(read()).toContain('<p>一</p>'); expect(read()).not.toContain('<p>二</p>');
});
test('AI 工具：关掉一个、指定模型、沿用个人设置、显示容量', async () => {
  await expect(engine.saveSettings({ off: ['Claude', 'Codex'] })).rejects.toThrow('至少要留一个');
  expect((await engine.models('Codex')).map((m) => m.id)).toEqual(['default', 'fast']);
  await engine.saveSettings({ off: ['Claude'], models: { Codex: 'fast' }, personal: true }); opened = [];
  const id = await send('现在用的模型是什么'); await idle(id, 'done'); expect((await last(id, 'say')).text).toBe('现在用 fast。'); expect(opened[0]).toMatchObject({ name: 'Codex', o: { personal: true, readOnly: true } }); expect(tasks.get(id)!.room).toBe(25);
  await engine.saveSettings({ models: { Codex: '已经没有的' } }); const b = await send('现在用的模型是什么'); await idle(b, 'done'); expect((await last(b, 'say')).text).toBe('现在用 default。');
  // 只剩一个时，开发和检查分两次对话
  await tune((d) => { d.check.walk = false; }); opened = []; const f = await plan('一'); await go(f); await asked(f, '请你试一试'); expect(opened.map((x) => [x.name, !!x.o?.readOnly])).toEqual([['Codex', true], ['Codex', false], ['Codex', true]]);
  await engine.close(); await make(); expect((await engine.init()).settings).toMatchObject({ off: ['Claude'], personal: true });
});
test('会话可以重命名和删除，代码不受影响', async () => {
  const id = await send('把按钮改成绿色'); await engine.renameTask(id, ' 改 颜色 '); await idle(id, 'done'); expect(tasks.get(id)!.title).toBe('改 颜色'); await expect(engine.renameTask(id, ' ')).rejects.toThrow('还没有写名字');
  const p = await plan('一'); await go(p); await expect(engine.removeTask(p)).rejects.toThrow('开发流程还没有结束');
  await engine.removeTask(id); expect((await engine.init()).tasks.map((t) => t.id)).toEqual([p]); expect(await engine.messages(id)).toEqual([]); expect(read()).toContain('#1f7a4d'); expect(events.some((e) => e.type === 'gone' && e.taskId === id)).toBe(true);
});
test('只给出项目里面的文件位置', async () => {
  const p = view.project.id; expect(await engine.fileAt(p, 'index.html')).toBe(join(path, 'index.html')); expect(await engine.fileAt(p, '')).toBe(path);
  writeFileSync(join(root, 'out.txt'), 'x'); for (const f of ['../out.txt', join(root, 'out.txt'), 'none.js']) await expect(engine.fileAt(p, f)).rejects.toThrow('没有找到');
});
test('提交 PR：先问，推到新分支；没有连 GitHub 时说明', async () => {
  expect(['https://github.com/a/b.git', 'git@github.com:a/b.git', 'ssh://git@github.com/a/b', 'https://u:t@github.com/a/b.c'].map(repoOf)).toEqual(['a/b', 'a/b', 'a/b', 'a/b.c']); expect(repoOf('https://gitlab.com/a/b')).toBeUndefined(); expect(repoOf('https://evil.com/github.com/a/b')).toBeUndefined();
  await tune((d) => { d.pr = true; d.check.walk = false; }); let id = await plan('一'); await go(id); expect((await asked(id, '请你试一试'), tasks.get(id)!).stages.map((s) => s.name)).toEqual(['开发', '检查', '试用', '用上', '提交 PR']);
  await pick(id, '请你试一试', 'use'); await idle(id, 'done'); expect((await last(id, 'note')).text).toContain('还没有和 GitHub');
  const far = join(root, 'far'), bin = join(root, 'bin'), gh = join(bin, 'gh'); sh(root, 'init', '-q', '--bare', '-b', 'main', far); sh(path, 'push', '-q', far, 'main'); sh(path, 'config', `url.${far}.insteadOf`, 'https://github.com/a/b.git'); sh(path, 'remote', 'add', 'origin', 'https://github.com/a/b.git'); sh(path, 'fetch', '-q', 'origin');
  mkdirSync(bin); writeFileSync(join(bin, 'gh.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(join(root, 'gh.txt'))}, process.argv.slice(2).join('\\n')); console.log('https://github.com/a/b/pull/7');`);
  writeFileSync(gh, '#!/bin/sh\nexec node "$(dirname "$0")/gh.mjs" "$@"\n'); writeFileSync(gh + '.cmd', '@node "%~dp0gh.mjs" %*\r\n'); chmodSync(gh, 0o755); const old = process.env.PATH; process.env.PATH = bin + delimiter + old;
  try {
    id = await plan('二'); await go(id); await pick(id, '请你试一试', 'use'); const a = await asked(id, '交到 GitHub'); expect(a.text).toContain('· 二'); expect(a.text).not.toContain('· 一'); expect(sh(far, 'branch', '--format=%(refname:short)')).toBe('main');
    await engine.answer(id, a.id, 'send'); await idle(id, 'done'); expect((await engine.messages(id)).some((m) => m.kind === 'say' && m.text.includes('https://github.com/a/b/pull/7'))).toBe(true);
    const made = sh(far, 'branch', '--format=%(refname:short)').split('\n').find((b) => b.startsWith('waylo/'))!; expect(sh(far, 'rev-parse', made)).toBe(sh(path, 'rev-parse', 'HEAD')); expect(readFileSync(join(root, 'gh.txt'), 'utf8')).toContain('--title\n候补');
  } finally { process.env.PATH = old; }
});

test('连续聊天用同一个会话，只补上它不知道的事', async () => {
  const id = await send('这是第几句'); await idle(id, 'done'); expect((await last(id, 'say')).text).toBe('这是第 1 句。');
  await send('那这是第几句', id); await idle(id, 'done'); expect((await last(id, 'say')).text).toBe('这是第 2 句。');
  expect(opened).toHaveLength(1); const two = opened[0]!.asks[1]!; expect(two).toContain('接着刚才的对话'); expect(two).not.toContain('这是第 1 句'); expect(two).not.toContain('在这期间');
  // 小改由另一个会话做，聊天的会话要知道改了什么
  await send('把按钮改成绿色', id); await idle(id, 'done'); await send('现在是第几句', id); await idle(id, 'done');
  expect((await last(id, 'say')).text).toBe('这是第 3 句。'); expect(opened.map((x) => !!x.o?.readOnly)).toEqual([true, false]); expect(opened[0]!.asks[2]).toContain('把报名按钮改成绿色');
  // 换了模型就重新打开，并带上之前的对话
  await engine.saveSettings({ models: { Claude: 'fast' } }); await send('又是第几句', id); await idle(id, 'done');
  expect(opened).toHaveLength(3); expect(opened[2]!.asks[0]).toContain('这是第 3 句。'); expect((await last(id, 'say')).text).toBe('这是第 1 句。');
});

test('别的会话开始聊天后，只留最近的一个；会话断了就换新的再说', async () => {
  const a = await send('这是第几句'); await idle(a, 'done'); const b = await send('这是第几句'); await idle(b, 'done');
  await until('关掉前一个', () => !opened[0]!.agent.alive); expect(opened[1]!.agent.alive).toBe(true);
  const prompt = opened[1]!.agent.prompt; opened[1]!.agent.prompt = async () => { opened[1]!.agent.prompt = prompt; throw new Error('断了'); };
  await send('还是第几句', b); await idle(b, 'done'); expect(opened).toHaveLength(3); expect((await last(b, 'say')).text).toBe('这是第 1 句。'); expect(opened[2]!.asks[0]).toContain('这个任务之前的对话');
  await engine.removeTask(b); expect(opened[2]!.agent.alive).toBe(false);
});

test('带给 AI 的对话：留最早的要求和最近的话，写明用户的选择和改动', () => {
  const at = { taskId: 't' }, say = Array.from({ length: 40 }, (_, i): Message => ({ ...at, id: `s${i}`, kind: 'say', text: `第 ${i} 条${'长'.repeat(500)}` }));
  const before: Message[] = [{ ...at, id: 'm', kind: 'me', text: '最早的要求' }, ...say, { ...at, id: 'a', kind: 'ask', title: '怎么处理', text: '', choices: [{ id: 'x', name: '按检查的意见改', sub: '' }], picked: 'x' }, { ...at, id: 'd', kind: 'done', title: '做好了', name: '改颜色', commit: '', rows: ['按钮改成绿色'] }];
  const text = freePrompt({ dir: '/', agent: 'Codex', text: '继续', page: '/', before });
  for (const x of ['最早的要求', '中间省略了', '第 39 条', '用户选了“按检查的意见改”', '按钮改成绿色']) expect(text).toContain(x); expect(text).not.toContain('第 1 条'); expect(text.length).toBeLessThan(14_000);
});
