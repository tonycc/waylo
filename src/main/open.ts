import { app, shell } from 'electron';
import { accessSync, constants, statSync } from 'node:fs';
import { extname } from 'node:path';
import type { Editor, FileAct } from '../shared/types.ts';

const win = process.platform === 'win32', NAMES = { vscode: 'VS Code', cursor: 'Cursor' } as const;
/** 用默认程序打开时会直接运行的文件 */
const RUNS = /^\.(exe|com|bat|cmd|ps1|msi|scr|lnk|vbs|vbe|jse|wsf|wsh|hta|reg|jar|app|command|tool|scpt|workflow|pkg|desktop|appimage|sh|bash|zsh|py|pyw|rb|pl)$/i;
function runs(path: string): boolean {
  const ext = extname(path); if (RUNS.test(ext) || (win && /^\.js$/i.test(ext))) return true;
  if (win || ext) return false;
  try { accessSync(path, constants.X_OK); return true; } catch { return false; }
}

/** 打开项目里的一个文件或文件夹。返回要告诉用户的话 */
export async function openFile(act: FileAct, path: string, editor: Editor): Promise<string | undefined> {
  const dir = statSync(path).isDirectory();
  if (act === 'show') { if (dir) await shell.openPath(path); else shell.showItemInFolder(path); return undefined; }
  if (editor !== 'system') {
    if (!app.getApplicationNameForProtocol(`${editor}://`)) return `没有找到 ${NAMES[editor]}。装好并打开过一次后再试，或者在设置里换一个。`;
    const full = path.replace(/\\/g, '/'); await shell.openExternal(`${editor}://file${full.startsWith('/') ? '' : '/'}${encodeURI(full).replace(/[?#]/g, encodeURIComponent)}`); return undefined;
  }
  if (!dir && runs(path)) { shell.showItemInFolder(path); return '直接打开这个文件会运行它，所以改为在文件夹里显示。'; }
  const bad = await shell.openPath(path); if (!bad) return undefined;
  shell.showItemInFolder(path); return '没有找到能打开它的软件，已经在文件夹里显示。';
}
