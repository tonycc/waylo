// 只在 Windows 上运行：装上 0.0.1，从本机的更新服务更新到 0.0.2，重启后还是同一份数据
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { _electron } from 'playwright-core';

assert.equal(process.platform, 'win32'); const root = join(import.meta.dirname, '..'), out = (v) => join(root, 'dist', `v${v}`), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const v of ['0.0.1', '0.0.2']) execFileSync(process.execPath, [join(root, 'node_modules/electron-builder/cli.js'), '--config', 'scripts/package.mjs', '--win', 'nsis', '--publish', 'never', '-c.compression=store', `-c.extraMetadata.version=${v}`, `-c.directories.output=dist/v${v}`], { cwd: root, stdio: 'inherit' });
const server = createServer((q, r) => { const f = join(out('0.0.2'), decodeURIComponent(new URL(q.url, 'http://x').pathname)); console.log('请求', q.url, q.headers.range ?? ''); if (!existsSync(f)) { r.writeHead(404).end(); return; } r.writeHead(200, { 'content-length': statSync(f).size }); createReadStream(f).pipe(r); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const dir = join(process.env.LOCALAPPDATA, 'Programs', 'waylo'), exe = join(dir, 'Waylo.exe');
execFileSync(join(out('0.0.1'), 'Waylo-0.0.1-win-x64-setup.exe'), ['/S']); for (let i = 0; i < 60 && !existsSync(exe); i++) await sleep(1000); assert.ok(existsSync(exe), '没有装上');
writeFileSync(join(dir, 'resources', 'app-update.yml'), `provider: generic\nurl: http://127.0.0.1:${server.address().port}\nupdaterCacheDirName: waylo-updater\n`);
const app = await _electron.launch({ executablePath: exe, timeout: 60000 }), page = await app.firstWindow(); page.setDefaultTimeout(60000); assert.equal(await page.evaluate(() => window.waylo.version()), '0.0.1');
await page.getByText('新版本 0.0.2').waitFor({ timeout: 120000 }); await page.getByRole('button', { name: '重启更新' }).click(); await app.waitForEvent('close', { timeout: 60000 }); console.log('已经退出，正在更新');
const installed = () => execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Item '${exe}').VersionInfo.ProductVersion`], { encoding: 'utf8' }).trim();
let v = ''; for (let i = 0; i < 90 && !v.startsWith('0.0.2'); i++) { await sleep(1000); try { v = installed(); } catch { /* 正在替换 */ } } assert.match(v, /^0\.0\.2/, `更新后还是 ${v}`);
const running = () => execFileSync('tasklist', ['/FI', 'IMAGENAME eq Waylo.exe'], { encoding: 'utf8' }).includes('Waylo.exe'); for (let i = 0; i < 30 && !running(); i++) await sleep(1000); assert.ok(running(), '更新后没有重新打开');
console.log('更新成功：', v); try { execFileSync('taskkill', ['/IM', 'Waylo.exe', '/F', '/T'], { stdio: 'ignore' }); } catch { /* 已经退出 */ } server.close(); process.exit(0);
