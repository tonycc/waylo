// 用真实的 Claude 和 Codex 检查三件事，会消耗额度，平时跳过。先构建，再运行：REAL=1 npx vitest run test/real-engine.test.ts
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, readdirSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import electron from 'electron';
import { describe, expect, test } from 'vitest';
import { LocalAgents, type Agent } from '../src/engine/agent.ts';
import { forgetLauncher, loadShellPath } from '../src/engine/env.ts';
import { Engine } from '../src/engine/engine.ts';
import type { AgentName, Message, Task, WalkCheck, WalkResult } from '../src/shared/types.ts';
import { sh, temp } from './fixture.ts';
import { files } from './sample.ts';

/** 在真实的 Electron 窗口里操作 */
async function walkPage(root: string, check: WalkCheck): Promise<WalkResult> {
  const file = join(root, `${randomUUID()}.json`), out = file + '.out'; writeFileSync(file, JSON.stringify(check));
  await promisify(execFile)(electron as unknown as string, [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(import.meta.dirname, 'walk-once.mjs'), file, out], { timeout: 170_000 });
  const r = JSON.parse(readFileSync(out, 'utf8')) as WalkResult; console.log('操作：', check.steps.map((s, i) => `${r.steps[i] ? (r.steps[i].ok ? '通过' : `未通过（${r.steps[i].why}）`) : '没做'} ${s.text}`).join('\n  ')); return r;
}
/** 走到第一次请用户试用。wrap 可以在开发的 AI 上动手脚 */
async function go(text: string, wrap: (a: Agent, cwd: string) => Agent, onAsk: (m: Extract<Message, { kind: 'ask' }>) => string | undefined, def?: object) {
  forgetLauncher(process.env); await loadShellPath();
  const root = temp(), path = join(root, 'booking'); for (const [f, s] of Object.entries(files)) { mkdirSync(join(path, f, '..'), { recursive: true }); writeFileSync(join(path, f), s); }
  if (def) { sh(path, 'init', '-q', '-b', 'main'); mkdirSync(join(path, '.waylo/flows'), { recursive: true }); writeFileSync(join(path, '.waylo/flows/feature.json'), JSON.stringify(def)); appendFileSync(join(path, '.git/info/exclude'), '.waylo\n'); }
  const real = new LocalAgents(join(import.meta.dirname, '../out/main/agent-boot.js')), tasks = new Map<string, Task>();
  const engine = new Engine(join(root, 'data'), { check: (n) => real.check(n), install: (...a) => real.install(...a), login: (...a) => real.login(...a), open: async (n: AgentName, cwd, readOnly) => { const a = await real.open(n, cwd, readOnly); return readOnly ? a : wrap(a, cwd); } }, {
    emit: (e) => { if (e.type === 'task') tasks.set(e.task.id, e.task); }, checkPage: async (c) => { await fetch(c.url); return { opened: true, errors: [], overflow: false }; }, walkPage: (c) => walkPage(root, c),
  });
  try {
    await engine.refreshAgents(); const v = await engine.openProject(path), send = (t: string, taskId?: string) => engine.send({ projectId: v.project.id, text: t, taskId, page: '/' }), { taskId: id } = await send(text);
    for (let asked = 0; ;) {
      await new Promise((r) => setTimeout(r, 500)); if (tasks.get(id)?.status === 'running') continue;
      await new Promise((r) => setTimeout(r, 500)); if (tasks.get(id)?.status === 'running') continue;
      const all = await engine.messages(id), m = all.findLast((x) => (x.kind === 'plan' || x.kind === 'ask') && !x.picked);
      if (m?.kind === 'plan') await engine.answer(id, m.id, 'start:0');
      else if (m?.kind === 'ask') { const c = m.steps ? 'go' : m.choices[0]?.id === 'ok' ? 'ok' : onAsk(m); if (!c) return { all, path, titles: all.flatMap((x) => (x.kind === 'act' ? [`${x.who} ${x.title}`] : [])) }; await engine.answer(id, m.id, c); }
      else if (tasks.get(id)?.flow) throw new Error('流程停在意外的地方：' + JSON.stringify(all).slice(-800));
      else if (asked++ < 3) await send('你来定就行，尽量简单，只分一个任务', id); else throw new Error('没有给出方案：' + JSON.stringify(all).slice(-800));
    }
  } finally { await engine.close(); }
}
const proxy = (a: Agent, prompt: Agent['prompt']): Agent => ({ name: a.name, models: a.models, get busy() { return a.busy; }, get alive() { return a.alive; }, prompt, cancel: () => a.cancel(), close: () => a.close() });

describe.skipIf(!process.env.REAL).concurrent('真实的 AI', () => {
  test('检查能找出被改坏的保存功能，并退回修好', { timeout: 15 * 60_000 }, async () => {
    let broke = 0;
    const r = await go('我想让客人点报名后，记住已经报了哪些课，刷新页面后还在', (a, cwd) => proxy(a, async (...x) => {
      const out = await a.prompt(...x); if (broke) return out;
      for (const f of readdirSync(join(cwd, 'src'), { recursive: true, encoding: 'utf8' })) { const p = join(cwd, 'src', f); if (!/\.jsx?$/.test(f) || /test/.test(f)) continue; const s = readFileSync(p, 'utf8'), bad = s.replace(/(?:window\.)?localStorage\.setItem\(/g, 'void ('); if (bad !== s) { broke++; writeFileSync(p, bad); } }
      for (const f of readdirSync(cwd, { recursive: true, encoding: 'utf8' })) if (!f.includes('node_modules') && !f.startsWith('.git') && /\.test\.[jt]sx?$/.test(f) && f !== join('src', 'courses.test.js')) rmSync(join(cwd, f)); // 只留给另一个 AI 来发现
      if (!broke) throw new Error('没有找到保存数据的代码，不能改坏'); return out;
    }), () => undefined);
    const found = r.all.flatMap((m) => (m.kind === 'act' && m.title.startsWith('发现') ? m.rows.map((x) => x.text) : [])); console.log('检查：', r.titles.join('；'), '\n', found.join('\n '));
    expect(r.titles.find((x) => /发现/.test(x))).toMatch(/^Codex/); expect(found[0]).toMatch(/刷新|保存|丢|记住/); expect(r.titles.at(-1)).toMatch(/检查通过/);
  });
  test('操作一遍能在试用前发现点了没有保存，并退回修好', { timeout: 15 * 60_000 }, async () => {
    let broke = 0;
    // 关掉另一个 AI 的检查，只看操作一遍能不能发现
    const r = await go('我想让客人点报名后，记住已经报了哪些课，刷新页面后还在', (a, cwd) => proxy(a, async (...x) => {
      const out = await a.prompt(...x); if (broke) return out;
      for (const f of readdirSync(join(cwd, 'src'), { recursive: true, encoding: 'utf8' })) { const p = join(cwd, 'src', f); if (!/\.jsx?$/.test(f) || /test/.test(f)) continue; const s = readFileSync(p, 'utf8'), bad = s.replace(/(?:window\.)?localStorage\.setItem\(/g, 'void ('); if (bad !== s) { broke++; writeFileSync(p, bad); } }
      for (const f of readdirSync(cwd, { recursive: true, encoding: 'utf8' })) if (!f.includes('node_modules') && !f.startsWith('.git') && /\.test\.[jt]sx?$/.test(f) && f !== join('src', 'courses.test.js')) rmSync(join(cwd, f));
      if (!broke) throw new Error('没有找到保存数据的代码，不能改坏'); return out;
    }), () => undefined, { check: { review: false } });
    console.log('操作一遍：', r.titles.join('；')); expect(r.titles.find((x) => /没有通过/.test(x))).toMatch(/^Waylo 第/); expect(r.titles.at(-1)).toMatch(/都通过/);
  });
  test('开发中途 AI 退出，换另一个接着做完', { timeout: 15 * 60_000 }, async () => {
    let died = false, half = ''; const by: string[] = [];
    const r = await go('加一个搜索框，输入课程名字就能筛选课程', (a, cwd) => proxy(a, (text, on, pics) => { by.push(a.name); return a.prompt(text, { ...on, tool: (c) => { on.tool(c); if (!died && c.status === 'completed' && (half = sh(cwd, 'status', '--porcelain'))) { died = true; const pid = (a as unknown as { child: { pid: number } }).child.pid; try { process.kill(process.platform === 'win32' ? pid : -pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); } } } }, pics); }),
      (m) => (m.title.includes('没有做完') ? 'agent:Codex' : undefined));
    console.log('换手：', r.titles.join('；'), '\n 退出时已经改了：', half.replace(/\n/g, '，')); expect(died).toBe(true); expect(by.slice(0, 2)).toEqual(['Claude', 'Codex']);
    expect(r.all.findLast((m) => m.kind === 'ask')?.title).toContain('请你试一试'); expect(r.titles.join()).toContain('Codex 做好了');
  });
});
