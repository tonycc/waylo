// 用打包好的 Waylo 和真实的 Claude、Codex 各做一次小改动，会消耗少量额度。用法：node test/real-packed.mjs <程序文件> [测试目录] [只测 Claude 或 Codex]
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright-core';
import { sh } from './fixture.ts';
import { files } from './sample.ts';

const [exe, base = tmpdir(), only] = process.argv.slice(2), root = realpathSync(mkdtempSync(join(base, 'waylo-packed-'))), path = join(root, 'booking'), data = join(root, 'user');
for (const [f, s] of Object.entries(files)) { mkdirSync(join(path, f, '..'), { recursive: true }); writeFileSync(join(path, f), s); }
const note = (what, ok, more = '') => { console.log(`${ok ? '通过' : '未通过'} | ${what} | ${more}`); if (!ok) process.exitCode = 1; }, secs = (t) => `${((Date.now() - t) / 1000).toFixed(1)} 秒`;
const app = await _electron.launch({ executablePath: resolve(exe), args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), `--user-data-dir=${data}`], timeout: 60_000 });
try {
  const page = await app.firstWindow(); page.setDefaultTimeout(60_000);
  const call = async (m, ...a) => { const r = await page.evaluate(([x, y]) => window.waylo.call(x, y), [m, a]); if (!r.ok) throw new Error(r.error); return r.value; };
  const settled = async (id) => { for (const t = Date.now(); Date.now() - t < 300_000; await page.waitForTimeout(500)) { const s = (await call('init')).tasks.find((x) => x.id === id)?.status; if (s && s !== 'running' && s !== 'queued') return s; } throw new Error('等太久了'); };
  note('是打包后的程序', await app.evaluate(({ app: a }) => a.isPackaged));
  let agents; for (let i = 0; i < 60; i++) { agents = (await call('init')).agents; if (agents.length > 1 && agents.every((a) => a.status !== 'checking')) break; await page.waitForTimeout(500); } console.log('    ' + JSON.stringify(agents));
  const { project: { id } } = await call('openProject', path);
  for (const [name, text, done] of [['Claude', '把报名按钮改成绿色，其他都不要动', () => !readFileSync(join(path, 'src/app.css'), 'utf8').includes('#1f3c93')], ['Codex', '把页面标题改成“青石巷约课”，其他都不要动', () => readFileSync(join(path, 'src/App.jsx'), 'utf8').includes('青石巷约课')]].filter(([n]) => !only || n === only)) {
    await call('saveSettings', { off: [name === 'Claude' ? 'Codex' : 'Claude'] }); await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].blur()); // 不在最前面，做完时才会发系统通知
    const t = Date.now(), { taskId } = await call('send', { projectId: id, text, page: '/' }); let s = await settled(taskId); const ask = (await call('messages', taskId)).findLast((m) => m.kind === 'ask' && !m.picked);
    note(`${name} 做完一次小改动`, s === 'done' && done() && sh(path, 'status', '--porcelain') === '', `${secs(t)}，${s}${ask ? '，在问：' + ask.text.slice(0, 300) : ''}`); await page.waitForTimeout(3000);
  }
  const log = join(data, 'logs', 'waylo.log'); if (existsSync(log)) { const all = readFileSync(log, 'utf8'); note('系统通知没有报错', !all.includes('[通知]')); console.log('日志：\n' + all.slice(-2500)); }
} catch (e) { note('运行', false, e.message.slice(0, 500)); } finally { await app.close(); console.log('测试目录：' + root); }
