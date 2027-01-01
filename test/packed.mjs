// 检查打包好的 Waylo：在一个没有开发工具、没有登录过的环境里启动，并量启动时间和内存
// 用法：node test/packed.mjs <程序文件>。不登录，也不会用到任何账号
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright-core';

const exe = resolve(process.argv[2]), win = process.platform === 'win32', root = realpathSync(mkdtempSync(join(tmpdir(), 'waylo packed '))), home = join(root, 'home'), data = join(root, 'user'); mkdirSync(home);
// 只留系统自带的命令。登录 shell 也不读用户自己的设置
const env = win ? { ...process.env, PATH: [process.env.SystemRoot + '\\System32', process.env.SystemRoot, process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0'].join(';'), /* Claude 的安装程序总是装到真正的用户文件夹 */ ...(!process.env.CLAUDE_INSTALL && { USERPROFILE: home }), CODEX_HOME: join(home, '.codex') } : { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, SHELL: join(root, 'sh'), DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /_proxy$|CA_CERTS|SSL_CERT|ENV_PROXY/i.test(k))), LANG: 'en_US.UTF-8' };
if (win) { for (const k of Object.keys(env)) if (k !== 'PATH' && k.toUpperCase() === 'PATH') delete env[k]; } if (env.CODEX_HOME) mkdirSync(env.CODEX_HOME);
if (!win) writeFileSync(join(root, 'sh'), '#!/bin/sh\nexec /bin/sh -c "$2"\n', { mode: 0o755 }); // 代替登录 shell，不读 /etc/profile
let now; const open = async () => now = await _electron.launch({ executablePath: exe, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), `--user-data-dir=${data}`], env, timeout: 60000 });

/** 所有进程真正占用的内存，单位 MB。Linux 上用不重复计算的 PSS */
async function memory(app) {
  const list = await app.evaluate(({ app: a }) => a.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.name, kb: m.memory.privateBytes ?? m.memory.workingSetSize })));
  if (process.platform === 'linux') for (const m of list) { try { m.kb = Number(readFileSync(`/proc/${m.pid}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+)/m)[1]); } catch { /* 已经结束 */ } }
  if (process.platform === 'darwin') { // 和“活动监视器”里的内存一致，不重复计算共用的部分
    const size = Object.fromEntries([...execFileSync('top', ['-l', '1', '-stats', 'pid,mem'], { encoding: 'utf8' }).matchAll(/^(\d+)\s+([\d.]+)([BKMG])/gm)].map(([, pid, n, u]) => [pid, n * { B: 1 / 1024, K: 1, M: 1024, G: 1048576 }[u]])); for (const m of list) m.kb = size[m.pid] ?? m.kb;
  }
  return { 一共: Math.round(list.reduce((n, m) => n + m.kb, 0) / 1024), ...Object.fromEntries(list.map((m) => [`${m.type}:${m.name ?? ''}`, Math.round(m.kb / 1024)])) };
}
const start = async () => { const t = Date.now(), app = await open(), page = await app.firstWindow(); page.setDefaultTimeout(12000); await page.getByLabel('给项目起个名字').waitFor(); return { app, page, ms: Date.now() - t }; };

try {
  const first = await start(); let { app, page } = first;
  const call = (method, ...args) => page.evaluate(([m, a]) => window.waylo.call(m, a), [method, args]);
  assert.equal(await app.evaluate(({ app: a }) => a.isPackaged), true); assert.equal(await app.evaluate(({ app: a }) => a.getPath('userData')), data);
  // 新电脑：Claude 没装；Codex 是自带的，只差登录
  await page.getByText('先接上一个 AI').waitFor(); await page.getByRole('button', { name: '安装并登录 Claude' }).waitFor(); await page.getByRole('button', { name: '登录 Codex' }).waitFor();
  // AI 的连接程序在安装包里能启动：没有登录时，会明确说还没有登录
  const said = await call('models', 'Codex'); assert.ok(said.ok || /还没有登录/.test(said.error), `Codex 没有启动：${JSON.stringify(said)}`);
  if (process.env.CLAUDE_INSTALL) { // 真的运行一次官方安装程序，走到登录那一步就取消。需要联网
    const row = page.locator('.need .gr', { hasText: 'Claude' }), t = Date.now(); await page.getByRole('button', { name: '安装并登录 Claude' }).click(); await row.getByText('正在安装').waitFor();
    await row.getByText('请在打开的网页上登录').or(row.getByText('没有装好')).waitFor({ timeout: 240000 }); assert.equal(await row.getByText('没有装好').count(), 0, 'Claude Code 没有装好'); console.log('装好 Claude Code 用了', (Date.now() - t) / 1000, '秒');
    await page.waitForTimeout(3000); await row.getByRole('button', { name: '取消' }).click(); await page.getByRole('button', { name: '登录 Claude' }).waitFor();
    const c = await call('models', 'Claude'); assert.ok(c.ok || /还没有登录/.test(c.error), `Claude 没有启动：${JSON.stringify(c)}`);
  }
  // 自带的 Git：新建项目会存下第一个版本
  const made = await call('createProject', '我的 网页', root); assert.ok(made.ok, made.error); const { project } = made.value, where = await call('where', project.id); assert.deepEqual(where.value, { state: 'branch', branch: 'main' });
  writeFileSync(join(project.path, 'index.html'), '<!doctype html><h1>你好</h1>');
  await page.reload(); await page.getByLabel('想做什么、改什么').waitFor();
  await call('openPreview', project.id, 'now'); let up; for (let i = 0; i < 100 && !up; i++) { up = (await call('openProject', project.path)).value.previews.find((p) => p.status === 'up'); await page.waitForTimeout(100); } assert.match(await (await fetch(up.url)).text(), /你好/); await call('closePreview', project.id);
  await page.waitForTimeout(6000); const idle = await memory(app); await app.close();
  // 第二次启动才是平时的样子
  const t = Date.now(); app = await open(); page = await app.firstWindow(); const box = page.getByLabel('想做什么、改什么'); await box.fill('你好', { timeout: 30000 }); const warm = Date.now() - t;
  console.log(JSON.stringify({ 第一次启动秒: first.ms / 1000, 再次启动到能打字秒: warm / 1000, 空闲内存MB: idle }));
  if (process.env.NODE_TOOL) { // 没有 Node.js 的电脑：装组件时自动备好。需要联网
    writeFileSync(join(project.path, 'package.json'), JSON.stringify({ name: 'x', scripts: { dev: 'node s.js' }, dependencies: { 'is-odd': '3.0.1' } })); writeFileSync(join(project.path, 's.js'), "require('http').createServer((q,r)=>r.end('odd '+require('is-odd')(3)+' '+process.version)).listen(process.env.PORT,'127.0.0.1')");
    const go = (m, ...a) => page.evaluate(([x, y]) => window.waylo.call(x, y), [m, a]); await go('openPreview', project.id, 'now'); let p; for (let i = 0; i < 400; i++) { p = (await go('openProject', project.path)).value.previews.find((x) => x.side === 'now'); if (p?.status === 'up' || p?.status === 'failed') break; await page.waitForTimeout(300); }
    assert.equal(p?.status, 'up', p?.detail); console.log('自动备好的 Node.js：', await (await fetch(p.url)).text()); assert.ok(existsSync(join(data, 'tools', 'node')));
  }
  await app.close(); const log = join(data, 'logs', 'waylo.log'); if (existsSync(log)) console.log('日志：\n' + readFileSync(log, 'utf8').slice(0, 3000));
} catch (e) { console.error(e); process.exitCode = 1; const log = join(data, 'logs', 'waylo.log'); if (existsSync(log)) console.log('日志：\n' + readFileSync(log, 'utf8').slice(-4000)); } finally { await now?.close().catch(() => {}); try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch (e) { console.log('临时文件夹没有删掉：', e.code); } }
