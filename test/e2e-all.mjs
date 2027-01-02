// 几个真实窗口的测试互不影响，同时运行；Windows 上启动进程慢，一次只跑两个；Mac 上全部一起跑时应用要十几秒才打开，一次只跑三个。先构建（npm run e2e 会自动构建）
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import electron from 'electron';

const here = import.meta.dirname, box = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
const run = (name, command, args) => new Promise((done) => {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] }); let out = '';
  child.stdout.on('data', (b) => { out += b; }); child.stderr.on('data', (b) => { out += b; });
  child.once('close', (code) => { console.log(`${code ? '未通过' : '通过'}：${name}\n${out.split('\n').filter((l) => code || !/ERROR:|^\s*$/.test(l)).join('\n')}`); done(code === 0); });
});
const jobs = [
  () => run('对话、小改和新功能', process.execPath, [join(here, 'e2e.mjs')]),
  () => run('新建和移除项目', process.execPath, [join(here, 'e2e-new.mjs')]),
  () => run('设置、排队和快捷键', process.execPath, [join(here, 'e2e-settings.mjs')]),
  () => run('新电脑第一次使用', process.execPath, [join(here, 'e2e-start.mjs')]),
  () => run('桌面应用', process.execPath, [join(here, 'e2e-desktop.mjs')]),
  () => run('按步骤操作', electron, [...box, join(here, 'walk.mjs')]),
];
const all = [], line = async () => { for (let j; (j = jobs.shift());) all.push(await j()); };
await Promise.all(Array.from({ length: { win32: 2, darwin: 3 }[process.platform] ?? jobs.length }, line));
process.exit(all.every(Boolean) ? 0 : 1);
