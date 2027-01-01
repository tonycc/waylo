import { app } from 'electron';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { arch, homedir, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { format, stripVTControlCharacters } from 'node:util';

/** 日志只存在这台电脑上，最多留两份，每份 1 MB。只记出错信息，不记对话和代码 */
const MAX = 1024 * 1024;
const dir = () => join(app.getPath('userData'), 'logs'), file = (old = false) => join(dir(), old ? 'waylo.old.log' : 'waylo.log');

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 去掉密钥、邮箱和电脑用户名 */
export function clean(text: string, home = homedir()): string {
  return stripVTControlCharacters(text)
    .replace(new RegExp(home.split(/[\\/]/).map(esc).join('[\\\\/]+'), 'gi'), '~')
    .replace(/\b(sk|pk|rk|sess|ghp|gho|ghs|ghu|github_pat|xox[a-z])[-_][\w-]{8,}/g, '<密钥>')
    .replace(/\beyJ[\w-]{8,}\.[\w-]+(\.[\w-]+)?/g, '<密钥>')
    .replace(/(bearer|basic)\s+[\w.~+/=-]{8,}/gi, '$1 <密钥>')
    .replace(/((?:api[-_]?key|token|secret|password|passwd)["']?\s*[=:]\s*["']?)[^\s"'&,}]{4,}/gi, '$1<密钥>')
    .replace(/([?&#](?:code|state)=)[^\s&]+/g, '$1<密钥>')
    .replace(/(\w+:\/\/)[^\s/@:]+:[^\s/@]+@/g, '$1<密钥>@')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<邮箱>');
}
export function log(...what: unknown[]): void {
  try {
    mkdirSync(dir(), { recursive: true });
    if (existsSync(file()) && statSync(file()).size > MAX) { rmSync(file(true), { force: true }); renameSync(file(), file(true)); }
    appendFileSync(file(), `${new Date().toISOString()} ${clean(format(...what)).trimEnd().slice(0, 6000)}\n`);
  } catch { /* 磁盘满了等，记不下来就算了 */ }
}
/** 从访达打开时看不到终端，所以同时写进文件 */
export function keepLogs(): void {
  for (const k of ['error', 'warn'] as const) { const say = console[k].bind(console); console[k] = (...a: unknown[]) => { say(...a); log(...a); }; }
  process.on('unhandledRejection', (e) => console.error('[main]', e));
  // 终端关掉后再输出会报错，不能因此退出
  for (const s of [process.stdout, process.stderr]) s.on('error', () => {});
}
/** 导出成一个文字文件，方便反馈问题 */
export function saveLogs(to: string, more: string[]): void {
  const read = (old: boolean) => (existsSync(file(old)) ? readFileSync(file(old), 'utf8') : '');
  writeFileSync(to, ['Waylo 日志', `版本：${app.getVersion()}${app.isPackaged ? '' : '（从代码运行）'}`, `系统：${process.platform} ${process.getSystemVersion()}（${release()}），${arch()}`, `内存：${Math.round(totalmem() / 1024 ** 3)} GB`, ...more, '', read(true) + read(false) || '还没有记录到问题。', ''].join('\n'));
}
