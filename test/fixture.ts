import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PAGE = `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>约课</title>
<style>body{font:16px sans-serif;margin:0;padding:32px;color:#1c1c21}main{width:auto}li{display:flex;justify-content:space-between;padding:16px 0;border-bottom:1px solid #ddd}ul{padding:0}button{background:#1f3c93;color:#fff;border:0;border-radius:8px;padding:8px 20px}</style>

<body>
<main>
<h1>约课</h1><p>选好课，填个名字就能报名</p><ul><li>拉坯入门<button id="a">报名</button></li><li>手捏杯子<button id="b">报名</button></li><li>釉下彩盘<button id="c">报名</button></li></ul></main></body></html>\n`;
export const sh = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' }).trim();
export function temp(): string { return realpathSync(mkdtempSync(join(tmpdir(), 'waylo-'))); }
export function project(root: string, commit = true): string {
  const p = join(root, 'booking'); mkdirSync(p); writeFileSync(join(p, 'index.html'), PAGE);
  if (commit) { sh(p, 'init', '-q', '-b', 'main'); sh(p, 'add', '-A'); sh(p, 'commit', '-qm', 'init'); }
  return p;
}
/** 一个小的 Electron 应用：记下打开过几次，存在自己的数据文件夹里。electron 借用 Waylo 自己的，不用下载 */
export function desktop(root: string, name = '约课桌面版'): string {
  const p = join(root, name), bin = join(p, 'node_modules', '.bin'), electron = dirname(fileURLToPath(import.meta.resolve('electron/package.json'))); mkdirSync(bin, { recursive: true });
  symlinkSync(electron, join(p, 'node_modules', 'electron'), 'junction');
  writeFileSync(join(bin, 'electron'), `#!/bin/sh\nexec node "${join(electron, 'cli.js')}" "$@"\n`); chmodSync(join(bin, 'electron'), 0o755); writeFileSync(join(bin, 'electron.cmd'), `@node "${join(electron, 'cli.js')}" %*\r\n`);
  writeFileSync(join(p, 'package.json'), JSON.stringify({ name: 'booking-desktop', private: true, main: 'main.js', scripts: { start: 'electron .' }, devDependencies: { electron: '45.8.3' } }, null, 2)); writeFileSync(join(p, '.gitignore'), 'node_modules\n');
  writeFileSync(join(p, 'index.html'), PAGE);
  writeFileSync(join(p, 'main.js'), `const { app, BrowserWindow } = require('electron'), { existsSync, readFileSync, writeFileSync } = require('node:fs'), { join } = require('node:path');
if (process.env.BOOKING_DATA) app.setPath('userData', process.env.BOOKING_DATA);
app.whenReady().then(() => {
  const file = join(app.getPath('userData'), 'times.txt'), n = Number(existsSync(file) ? readFileSync(file, 'utf8') : 0) + 1; writeFileSync(file, String(n)); writeFileSync(join(__dirname, 'last-run.txt'), String(process.pid));
  const win = new BrowserWindow({ width: 620, height: 520, title: '约课' }); win.loadFile('index.html');
});
app.on('window-all-closed', () => app.quit());\n`);
  sh(p, 'init', '-q', '-b', 'main'); sh(p, 'add', '-A'); sh(p, 'commit', '-qm', 'init'); return p;
}
/** 测试里的 AI 都装好了 */
export const setup = { install: async () => {}, login: async () => {} };
/** Windows 上启动进程慢，等久一点 */
export const longer = (ms: number) => ms * (process.platform === 'win32' ? 3 : 1);
