import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Notification, session, shell, utilityProcess, type UtilityProcess } from 'electron';
import { join } from 'node:path';
import type { CallResult, FromEngine, ToEngine } from '../shared/rpc.ts';
import type { AgentInfo, Editor, EngineEvent, FileAct, KeyPress, Task, UpdateAct } from '../shared/types.ts';
import { openFile } from './open.ts';
import { keepLogs, log, saveLogs } from './log.ts';
import { RELEASES, Updates } from './update.ts';
import { checkPage } from './page-check.ts';
import { walkPage } from './walk.ts';

const HERE = import.meta.dirname, mac = process.platform === 'darwin';
if (app.isPackaged) { delete process.env.WAYLO_TEST_AGENT; delete process.env.WAYLO_DATA; }
if (process.env.WAYLO_DATA) app.setPath('userData', process.env.WAYLO_DATA);
if (!app.requestSingleInstanceLock()) app.quit();
keepLogs();

let win: BrowserWindow | undefined, engine: UtilityProcess, ready: Promise<void>, quitting = false, closed: (() => void) | undefined, nextCall = 0, crashes = 0;
const calls = new Map<number, (r: CallResult) => void>();
const send = (m: ToEngine) => engine.postMessage(m);
const tell = (event: EngineEvent) => { if (win && !win.isDestroyed()) win.webContents.send('event', event); };

/** live：正在进行或排队的会话；busy：做过事、还没有提醒的 */
const live = new Set<string>(), busy = new Set<string>(), waits = new Map<string, NodeJS.Timeout>(), notes = new Set<Notification>();
/** 需要用户决定或做完时，如果 Waylo 不在最前面，就用系统通知提醒 */
let notify = true;
function remind(t: Task) {
  clearTimeout(waits.get(t.id));
  if (t.status === 'running' || t.status === 'queued' || t.talking) live.add(t.id); else live.delete(t.id);
  updates.settle();
  if (t.status === 'running' || t.status === 'queued') { busy.add(t.id); return; }
  if (t.status === 'stopped') busy.delete(t.id);
  if (!busy.has(t.id)) return;
  // 流程在两步之间会短暂停一下，等状态稳定了再提醒
  waits.set(t.id, setTimeout(() => {
    busy.delete(t.id); if (!notify || !win || win.isDestroyed() || win.isFocused() || !Notification.isSupported()) return;
    const n = new Notification(t.status === 'waiting' ? { title: `“${t.title}”在等你`, body: '有一件事需要你看一下，再接着做。' } : { title: `“${t.title}”做完了`, body: '打开 Waylo 看看结果。' });
    n.on('click', () => { notes.delete(n); if (win?.isMinimized()) win.restore(); win?.show(); win?.focus(); tell({ type: 'open', projectId: t.projectId, taskId: t.id }); });
    // 系统不让发通知时（例如没有签名的开发版），改为让图标提醒
    n.on('failed', (_e, error) => { notes.delete(n); console.error('[通知] 没有发出去：', error); if (mac) app.dock?.bounce('informational'); else win?.flashFrame(true); });
    n.on('close', () => notes.delete(n)); notes.add(n); n.show();
  }, 1500));
}

let agents: AgentInfo[] = [];
/** 先让引擎关掉 agent 和预览 */
async function leave() {
  if (quitting) return; quitting = true;
  const done = new Promise<void>((r) => { closed = r; }); send({ type: 'close' });
  await Promise.race([done, new Promise((r) => setTimeout(r, 6000))]); engine.kill();
}
const updates = new Updates((update) => tell({ type: 'update', update }), () => !live.size, leave);

function startEngine() {
  engine = utilityProcess.fork(join(HERE, 'engine.js'), [], { serviceName: 'Waylo Engine', stdio: 'pipe' });
  engine.stdout?.on('data', (b: Buffer) => { process.stdout.write(b); });
  engine.stderr?.on('data', (b: Buffer) => { process.stderr.write(b); log(String(b)); });
  ready = new Promise((done) => {
    engine.on('message', (m: FromEngine) => {
      if (m.type === 'ready') done();
      else if (m.type === 'event') { tell(m.event); if (m.event.type === 'task') remind(m.event.task); else if (m.event.type === 'agents') agents = m.event.agents; else if (m.event.type === 'settings') notify = m.event.settings.notify; else if (m.event.type === 'gone') { clearTimeout(waits.get(m.event.taskId)); busy.delete(m.event.taskId); live.delete(m.event.taskId); } }
      else if (m.type === 'reply') { calls.get(m.id)?.(m.error === undefined ? { ok: true, value: m.result } : { ok: false, error: m.error }); calls.delete(m.id); }
      else if (m.type === 'page') ('steps' in m.check ? walkPage(m.check) : checkPage(m.check)).then((result) => send({ type: 'page', id: m.id, result }), (e: Error) => send({ type: 'page', id: m.id, error: e.message }));
      else closed?.();
    });
  });
  engine.once('exit', (code) => {
    for (const done of calls.values()) done({ ok: false, error: '后台意外停止，已经重新启动。你的项目没有受影响。' });
    calls.clear(); closed?.();
    if (quitting) return;
    live.clear(); console.error('[engine] 意外停止', code);
    if (++crashes > 3) { dialog.showErrorBox('Waylo 的后台启动不了', '请重新打开 Waylo。如果还是这样，请到 GitHub 反馈。你的项目没有受影响。'); quitting = true; app.quit(); }
    else { setTimeout(() => { crashes = 0; }, 60_000).unref(); startEngine(); void ready.then(() => win?.webContents.reload()); }
  });
  send({ type: 'start', dataDir: join(app.getPath('userData'), 'data'), toolsDir: join(app.getPath('userData'), 'tools'), bootFile: join(HERE, 'agent-boot.js').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked') });
}

const local = (url: string) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname); } catch { return false; } };
const outside = (url: string) => { if (/^https?:\/\//.test(url)) void shell.openExternal(url); };

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 760, minHeight: 520, show: false, title: 'Waylo', backgroundColor: '#f7f7f9',
    ...(mac ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 18, y: 18 } } : {}),
    webPreferences: { preload: join(HERE, '../preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: true, spellcheck: false },
  });
  win.once('ready-to-show', () => win?.show());
  // 界面自己停掉时重新打开，正在做的事在引擎里，不受影响
  win.webContents.on('render-process-gone', (_e, d) => { if (quitting || d.reason === 'clean-exit') return; console.error('[界面] 停止了', d.reason, d.exitCode); setTimeout(() => { if (win && !win.isDestroyed()) win.webContents.reload(); }, 500); });
  win.webContents.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // 预览运行的是用户自己的应用：没有系统权限，只能打开本机地址
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload; Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true });
    if (!local(params.src ?? '') || !/^persist:app-[\w-]+$/.test(params.partition ?? '')) e.preventDefault();
  });
  win.webContents.on('did-attach-webview', (_e, page) => {
    page.setWindowOpenHandler(({ url }) => { if (local(url)) void page.loadURL(url); else outside(url); return { action: 'deny' }; });
    // 光标在预览里时，Waylo 的快捷键也能用
    page.on('before-input-event', (e, k) => {
      const mod = mac ? k.meta && !k.control : k.control && !k.meta; if (k.type !== 'keyDown' || !mod || k.alt) return;
      if (k.shift ? !['BracketLeft', 'BracketRight', 'KeyB'].includes(k.code) : !['KeyN', 'KeyB', 'Slash'].includes(k.code)) return;
      e.preventDefault(); win?.webContents.send('key', { key: k.key, code: k.code, mod, shift: k.shift, alt: k.alt } satisfies KeyPress);
    });
    page.on('will-navigate', (e) => { if (!local(e.url)) { e.preventDefault(); outside(e.url); } });
  });
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL); else void win.loadFile(join(HERE, '../renderer/index.html'));
}

ipcMain.handle('call', async (e, method: string, args: unknown[]): Promise<CallResult> => {
  if (e.sender !== win?.webContents) return { ok: false, error: '不支持的操作' };
  await ready;
  return new Promise((done) => { const id = ++nextCall; calls.set(id, done); send({ type: 'call', id, method, args }); });
});
ipcMain.handle('pick-folder', async (_e, place?: boolean) => {
  const r = await dialog.showOpenDialog(win!, place ? { title: '新项目放在哪里', buttonLabel: '放在这里', properties: ['openDirectory', 'createDirectory'] } : { title: '选择你的项目所在的文件夹', buttonLabel: '打开', properties: ['openDirectory'] });
  return r.filePaths[0];
});

ipcMain.handle('file', (e, act: FileAct, path: string, editor: Editor) => (e.sender === win?.webContents ? openFile(act, path, editor) : undefined));
ipcMain.handle('copy', (e, text: string) => { if (e.sender === win?.webContents) clipboard.writeText(String(text)); });

const mine = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => e.sender === win?.webContents;
ipcMain.handle('version', () => app.getVersion());
ipcMain.handle('update', (e, act: UpdateAct) => {
  if (mine(e)) { if (act === 'check') void updates.check(); else if (act === 'install' || act === 'later') updates.install(act === 'install'); else if (act === 'page') void shell.openExternal(RELEASES); }
  return updates.state;
});
ipcMain.handle('save-log', async (e) => {
  if (!mine(e)) return undefined;
  const d = new Date(), day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  const r = await dialog.showSaveDialog(win!, { title: '导出日志', buttonLabel: '导出', defaultPath: join(app.getPath('downloads'), `Waylo 日志 ${day}.txt`) }); if (r.canceled || !r.filePath) return undefined;
  try { saveLogs(r.filePath, agents.map((a) => `${a.name}：${a.status}`)); } catch (x) { console.error('[日志]', x); return '没有导出成功，换个位置再试一次'; }
  shell.showItemInFolder(r.filePath); return '日志已经导出';
});
ipcMain.handle('feedback', () => shell.openExternal('https://github.com/tonycc/waylo/issues/new'));
ipcMain.on('oops', (e, text: string) => { if (mine(e)) console.error('[界面]', String(text).slice(0, 4000)); });
process.on('uncaughtException', (e) => { console.error('[main]', e); });

app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus(); });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (e) => {
  if (quitting) return;
  // 先让引擎关掉 agent 和预览，再退出
  e.preventDefault(); void leave().then(() => app.quit());
});
app.on('session-created', (s) => s.setSpellCheckerEnabled(false));
// Windows 需要它才会显示通知
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'io.github.tonycc.waylo' : process.execPath);
void app.whenReady().then(() => {
  session.defaultSession.setSpellCheckerEnabled(false);
  Menu.setApplicationMenu(Menu.buildFromTemplate([...(mac ? [{ role: 'appMenu' as const }] : []), { role: 'editMenu', label: '编辑' }, { label: '显示', submenu: [{ role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' }, { role: 'resetZoom', label: '实际大小' }, { type: 'separator' }, { role: 'togglefullscreen', label: '全屏' }, { role: 'toggleDevTools', label: '开发者工具' }] }, { role: 'windowMenu', label: '窗口' }]));
  startEngine(); createWindow(); void updates.start();
});
