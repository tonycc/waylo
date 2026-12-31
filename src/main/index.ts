import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell, utilityProcess, type UtilityProcess } from 'electron';
import { join } from 'node:path';
import type { CallResult, FromEngine, ToEngine } from '../shared/rpc.ts';
import { checkPage } from './page-check.ts';

const HERE = import.meta.dirname, mac = process.platform === 'darwin';
if (app.isPackaged) { delete process.env.WAYLO_TEST_AGENT; delete process.env.WAYLO_DATA; }
if (process.env.WAYLO_DATA) app.setPath('userData', process.env.WAYLO_DATA);
if (!app.requestSingleInstanceLock()) app.quit();

let win: BrowserWindow | undefined, engine: UtilityProcess, ready: Promise<void>, quitting = false, closed: (() => void) | undefined, nextCall = 0, crashes = 0;
const calls = new Map<number, (r: CallResult) => void>();
const send = (m: ToEngine) => engine.postMessage(m);

function startEngine() {
  engine = utilityProcess.fork(join(HERE, 'engine.js'), [], { serviceName: 'Waylo Engine', stdio: 'inherit' });
  ready = new Promise((done) => {
    engine.on('message', (m: FromEngine) => {
      if (m.type === 'ready') done();
      else if (m.type === 'event') { if (win && !win.isDestroyed()) win.webContents.send('event', m.event); }
      else if (m.type === 'reply') { calls.get(m.id)?.(m.error === undefined ? { ok: true, value: m.result } : { ok: false, error: m.error }); calls.delete(m.id); }
      else if (m.type === 'page') checkPage(m.check).then((result) => send({ type: 'page', id: m.id, result }), (e: Error) => send({ type: 'page', id: m.id, error: e.message }));
      else closed?.();
    });
  });
  engine.once('exit', () => {
    for (const done of calls.values()) done({ ok: false, error: '后台意外停止，已经重新启动。你的项目没有受影响。' });
    calls.clear(); closed?.();
    if (quitting) return;
    if (++crashes > 3) { dialog.showErrorBox('Waylo 的后台启动不了', '请重新打开 Waylo。如果还是这样，请到 GitHub 反馈。你的项目没有受影响。'); quitting = true; app.quit(); }
    else { setTimeout(() => { crashes = 0; }, 60_000).unref(); startEngine(); void ready.then(() => win?.webContents.reload()); }
  });
  send({ type: 'start', dataDir: join(app.getPath('userData'), 'data'), bootFile: join(HERE, 'agent-boot.js').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked') });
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
  win.webContents.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // 预览运行的是用户自己的应用：没有系统权限，只能打开本机地址
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload; Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true });
    if (!local(params.src ?? '') || !/^persist:app-[\w-]+$/.test(params.partition ?? '')) e.preventDefault();
  });
  win.webContents.on('did-attach-webview', (_e, page) => {
    page.setWindowOpenHandler(({ url }) => { if (local(url)) void page.loadURL(url); else outside(url); return { action: 'deny' }; });
    page.on('will-navigate', (e) => { if (!local(e.url)) { e.preventDefault(); outside(e.url); } });
  });
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL); else void win.loadFile(join(HERE, '../renderer/index.html'));
}

ipcMain.handle('call', async (e, method: string, args: unknown[]): Promise<CallResult> => {
  if (e.sender !== win?.webContents) return { ok: false, error: '不支持的操作' };
  await ready;
  return new Promise((done) => { const id = ++nextCall; calls.set(id, done); send({ type: 'call', id, method, args }); });
});
ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win!, { title: '选择你的项目所在的文件夹', buttonLabel: '打开', properties: ['openDirectory'] });
  return r.filePaths[0];
});

app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus(); });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (e) => {
  if (quitting) return;
  // 先让引擎关掉 agent 和预览，再退出
  e.preventDefault(); quitting = true;
  const done = new Promise<void>((r) => { closed = r; }); send({ type: 'close' });
  void Promise.race([done, new Promise((r) => setTimeout(r, 6000))]).then(() => { engine.kill(); app.quit(); });
});
app.on('session-created', (s) => s.setSpellCheckerEnabled(false));
void app.whenReady().then(() => {
  session.defaultSession.setSpellCheckerEnabled(false);
  Menu.setApplicationMenu(Menu.buildFromTemplate([...(mac ? [{ role: 'appMenu' as const }] : []), { role: 'editMenu', label: '编辑' }, { label: '显示', submenu: [{ role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' }, { role: 'resetZoom', label: '实际大小' }, { type: 'separator' }, { role: 'togglefullscreen', label: '全屏' }, { role: 'toggleDevTools', label: '开发者工具' }] }, { role: 'windowMenu', label: '窗口' }]));
  startEngine(); createWindow();
});
