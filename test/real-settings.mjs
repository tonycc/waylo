// 用电脑上真实的 AI 检查第 4 阶段：选择模型、两个项目同时改、排队、进行中补充。会消耗少量额度。用法：node test/real-settings.mjs [测试目录]
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';
import { PAGE, sh } from './fixture.ts';

const [base = tmpdir()] = process.argv.slice(2), root = realpathSync(mkdtempSync(join(base, 'waylo-set-'))), began = Date.now();
const make = (name) => { const p = join(root, name); mkdirSync(p); writeFileSync(join(p, 'index.html'), PAGE); return p; }, a = make('booking'), b = make('second');
const note = (what, ok, more = '') => { console.log(`${ok ? '通过' : '未通过'} | ${what} | ${more}`); if (!ok) process.exitCode = 1; }, read = (p) => readFileSync(join(p, 'index.html'), 'utf8');
const app = await _electron.launch({ executablePath: electron, args: [join(import.meta.dirname, '..')], env: { ...process.env, WAYLO_DATA: join(root, 'user') } });
let page;
try {
  page = await app.firstWindow(); page.setDefaultTimeout(60_000);
  const call = (m, ...x) => page.evaluate(async ([m, x]) => { const r = await window.waylo.call(m, x); if (!r.ok) throw new Error(r.error); return r.value; }, [m, x]);
  const task = async (id) => (await call('init')).tasks.find((t) => t.id === id), send = async (project, text, taskId) => (await call('send', { projectId: project.id, taskId, text, page: '/' })).taskId;
  const until = async (what, fn, max = 300_000) => { const t = Date.now(); while (!(await fn())) { if (Date.now() - t > max) throw new Error('等太久了：' + what); await page.waitForTimeout(400); } };
  await until('查看 AI', async () => !(await call('init')).agents.some((x) => x.status === 'checking')); const ready = (await call('init')).agents.filter((x) => x.status === 'ready').map((x) => x.name); console.log('能用的 AI：' + ready.join('、'));
  for (const n of ready) { const list = await call('models', n); note(`${n} 的模型列表`, list.length > 0, list.map((x) => `${x.id}=${x.name}`).join('、')); }
  const pb = (await call('openProject', b)).project, pa = (await call('openProject', a)).project;
  const one = await send(pa, '把报名按钮改成绿色'), two = await send(pb, '把报名按钮改成橙色');
  await until('第一个开始改', async () => (await call('messages', one)).some((m) => m.kind === 'act')); await send(pa, '标题也改成“青石巷约课”', one);
  const three = await send(pa, '把“拉坯入门”改成“陶艺拉坯”');
  await until('排队', async () => (await task(three)).status === 'queued', 20_000); note('同一个项目的第二个改动排队', true); note('两个项目同时在做', (await task(one)).status === 'running' && (await task(two)).status === 'running');
  await until('全部做完', async () => (await Promise.all([one, two, three].map(task))).every((t) => !['running', 'queued'].includes(t.status)));
  const all = await Promise.all([one, two, three].map(task)); note('三个会话都做完', all.every((t) => t.status === 'done'), all.map((t) => `${t.title} ${t.status}`).join('；'));
  note('颜色、补充的标题、排队的改动都在', /青石巷约课/.test(read(a)) && /陶艺拉坯/.test(read(a)) && read(a) !== PAGE && read(b) !== PAGE); note('补充的话标为看到', (await call('messages', one)).some((m) => m.seen === 'seen')); note('有会话容量', all.every((t) => t.room >= 0), all.map((t) => `${t.agent} ${t.room}%`).join('；'));
  if (ready.length > 1) { await call('saveSettings', { off: ['Claude'] }); const q = await send(pa, '现在有几门课？'); await until('回答', async () => (await task(q)).status !== 'running'); const t = await task(q), said = (await call('messages', q)).findLast((m) => m.kind === 'say')?.text ?? ''; note('关掉 Claude 后由 Codex 回答', t.agent === 'Codex' && /3|三/.test(said), `容量 ${t.room}%；${said.slice(0, 80)}`); }
  console.log(sh(a, 'log', '--format=%h %s'));
} catch (e) { note('运行', false, e.message.slice(0, 600)); await page?.screenshot({ path: join(root, 'error.png') }).catch(() => {}); } finally { await app.close(); console.log(`总用时 ${((Date.now() - began) / 1000).toFixed(0)} 秒，测试目录：${root}`); }
