// 随用户的桌面应用一起启动（通过 NODE_OPTIONS），把窗口的情况告诉 Waylo，并接收“切到最前面”“退出”。
// 检查时不显示窗口，也不弹提示。只在 Electron 的主进程里起作用，不改用户的任何文件。
'use strict';
(() => {
  const env = process.env, port = Number(env.WAYLO_APP_PORT), key = env.WAYLO_APP_KEY, data = env.WAYLO_APP_DATA, quiet = env.WAYLO_APP_MODE === 'check';
  if (!port || !process.versions.electron || process.type !== 'browser') return;
  // 应用自己再启动别的程序时，不带上这些设置
  if (env.WAYLO_APP_OPTIONS) env.NODE_OPTIONS = env.WAYLO_APP_OPTIONS; else delete env.NODE_OPTIONS;
  for (const k of Object.keys(env)) if (k.startsWith('WAYLO_APP_')) delete env[k];

  const Module = require('node:module'), line = require('node:net').connect(port, '127.0.0.1');
  line.on('error', () => {}); line.unref();
  const tell = (m) => { try { line.write(JSON.stringify(m) + '\n'); } catch { /* Waylo 已经关了 */ } };
  tell({ key }); const t0 = Date.now(), tr = (x) => tell({ trace: x, ms: Date.now() - t0 });
  const oops = (e) => tell({ error: String((e && e.stack) || e).split('\n').slice(0, 4).join('\n') });
  if (quiet) { process.on('uncaughtException', oops); process.on('unhandledRejection', oops); }
  // 平时出错由应用自己处理。窗口还没出现就出错时，由 Waylo 说明原因，不再弹 Electron 的英文提示
  else { process.on('uncaughtExceptionMonitor', oops); process.on('uncaughtException', oops); }
  const opened = () => { process.off('uncaughtException', oops); tell({ window: true }); };

  let electron, shown;
  /** 应用第一次用到 electron 时，先改好再给它 */
  const ready = (real) => {
    if (shown) return shown;
    electron = real; const { app } = real, swap = {};
    if (data) {
      // 用单独的一份数据，应用自己改位置也不行，这样不会动到用户平时的内容
      const put = app.setPath.bind(app); for (const k of ['appData', 'userData', 'sessionData']) try { put(k, data); } catch { /* 旧版本没有这一项 */ }
      app.setPath = (k, to) => { if (!['appData', 'userData', 'sessionData'].includes(k)) put(k, to); };
    }
    tr('electron'); app.whenReady().then(() => tr('ready')); if (quiet) hush(real, swap); tr('hushed');
    app.on('web-contents-created', (_e, page) => watch(page));
    app.on('browser-window-created', (_e, win) => {
      if (quiet) { if (win.isVisible()) win.hide(); return; }
      const up = () => { opened(); app.focus({ steal: true }); };
      if (win.isVisible()) up(); else win.once('show', up);
    });
    shown = new Proxy(real, { get: (t, k) => (k in swap ? swap[k] : Reflect.get(t, k)) });
    return shown;
  };

  const nothing = () => {};
  /** 检查时：窗口不显示，不弹提示，不打开浏览器，不抢快捷键 */
  function hush(real, swap) {
    for (const name of ['BaseWindow', 'BrowserWindow']) {
      const Real = real[name]; if (!Real) continue;
      for (const k of ['show', 'showInactive', 'focus', 'maximize', 'restore', 'moveTop', 'setFullScreen', 'setKiosk', 'setSimpleFullScreen']) if (Real.prototype[k]) Real.prototype[k] = nothing;
      const Quiet = class extends Real { constructor(o = {}) { super({ ...o, show: false, fullscreen: false, kiosk: false, ...(name === 'BrowserWindow' && { webPreferences: { ...o.webPreferences, backgroundThrottling: false } }) }); } };
      Object.defineProperty(Quiet, 'name', { value: name }); swap[name] = Quiet;
    }
    const { app, dialog, shell, globalShortcut, Notification } = real;
    dialog.showErrorBox = (title, text) => oops(`${title}：${text}`);
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }); dialog.showMessageBoxSync = () => 0;
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); dialog.showOpenDialogSync = () => undefined;
    dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' }); dialog.showSaveDialogSync = () => '';
    shell.openExternal = async () => {}; shell.openPath = async () => ''; shell.beep = nothing;
    globalShortcut.register = () => true; globalShortcut.registerAll = nothing;
    if (Notification) Notification.prototype.show = nothing;
    app.focus = nothing; app.setLoginItemSettings = nothing; app.setAsDefaultProtocolClient = () => true;
    if (app.setActivationPolicy) { app.setActivationPolicy('accessory'); app.setActivationPolicy = nothing; }
    if (app.dock) { app.dock.show = async () => {}; app.dock.bounce = () => 0; }
  }

  // ---------- 检查时看窗口里的内容 ----------
  const pages = new Set(); let timer, over = false;
  function watch(page) {
    page.once('destroyed', () => pages.delete(page));
    if (!['window', 'browserView'].includes(page.getType())) return;
    // 平时藏在菜单栏里的应用没有显示窗口，内容加载好也算启动了
    if (!quiet) { page.once('did-finish-load', () => setTimeout(opened, 1500)); return; }
    page.openDevTools = nothing; page.setAudioMuted(true); pages.add(page);
    // 新旧版本的参数不同
    page.on('console-message', (...a) => { if (a[1] === 3 || a[0].level === 'error') tell({ error: String(a[0].message ?? a[2]) }); });
    page.on('preload-error', (_e, _file, x) => oops(x));
    page.on('render-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') tell({ error: `窗口崩溃了（${d.reason}）` }); });
    page.on('did-fail-load', (_e, code, text, url, main) => { if (main && code !== -3) tell({ failed: `打不开 ${url}（${text || code}）` }); });
    page.on('did-finish-load', () => { clearTimeout(timer); timer = setTimeout(() => void look(), 800); });
    tell({ window: true }); tr('page'); page.on('did-finish-load', () => tr('loaded'));
  }
  const LOOK = `(() => { const b = document.body, o = document.querySelector('vite-error-overlay'); return { seen: !!b && (b.innerText.trim().length > 0 || !!b.querySelector('img,svg,canvas,video,input,button,webview')), overlay: o ? (o.shadowRoot?.querySelector('.message-body')?.textContent ?? '代码有错误').trim() : '', size: innerWidth * innerHeight }; })()`;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  /** 内容可能晚一点才画出来；启动画面会先出现再关掉。所以多看几次，看最大的那个窗口 */
  async function look() {
    const until = Date.now() + 8000;
    for (;;) {
      const all = (await Promise.all([...pages].map(async (page) => ({ page, ...await Promise.race([page.executeJavaScript(LOOK).catch(() => ({})), wait(2000)]) })))).filter((x) => x.size > 0).sort((a, b) => b.size - a.size);
      if (over) return; tr({ n: all.length, seen: all[0]?.seen, size: all[0]?.size, loading: all[0]?.page.isLoading() });
      const main = all[0], good = main && main.seen && !main.page.isLoading();
      if (!good && !main?.overlay && Date.now() < until) { await wait(200); continue; }
      over = true; await wait(600);
      if (main?.overlay) tell({ error: main.overlay });
      const image = main && await Promise.race([main.page.capturePage(undefined, { stayHidden: true }).catch(() => undefined), wait(4000)]);
      tr({ captured: !!image, empty: image?.isEmpty() });
      const shot = image && !image.isEmpty() ? image.resize({ width: 704, quality: 'good' }).toJPEG(78).toString('base64') : undefined;
      tell({ done: { opened: !!good && !main.overlay, shot: shot && `data:image/jpeg;base64,${shot}` } }); return;
    }
  }

  // ---------- Waylo 的要求 ----------
  let rest = '';
  line.on('data', (b) => {
    const all = (rest + b).split('\n'); rest = all.pop();
    for (const say of all) {
      if (!electron) continue;
      const { app, BrowserWindow } = electron;
      if (say === 'quit') app.quit();
      if (say === 'front') {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
        if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); app.focus({ steal: true }); } else app.emit('activate', {}, false);
      }
    }
  });

  // ---------- 在应用拿到 electron 之前先经过这里 ----------
  let load = Module._load;
  const ours = (name) => name === 'electron' || name === 'electron/main';
  const through = function (name, ...rest) { const got = load.call(this, name, ...rest); return ours(name) && got && got.app ? ready(got) : got; };
  Object.defineProperty(Module, '_load', { configurable: true, get: () => through, set: (f) => { load = f; } });
  // import 的写法走另一条路。旧版本没有这个方法，窗口会先闪一下再藏起来
  if (Module.registerHooks) {
    const from = Module.createRequire(__filename), url = 'waylo-electron:main';
    Module.registerHooks({
      resolve: (name, at, next) => (ours(name) && !at.conditions?.includes('require') ? { url, shortCircuit: true } : next(name, at)),
      load: (to, at, next) => {
        if (to !== url) return next(to, at);
        const all = from('electron'), names = Object.keys(all).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== 'default');
        globalThis[Symbol.for('waylo.electron')] = all;
        return { format: 'module', shortCircuit: true, source: `const e = globalThis[Symbol.for('waylo.electron')]; export default e;\n${names.map((k) => `export const ${k} = e.${k};`).join('\n')}` };
      },
    });
  } else setImmediate(() => { try { Module.createRequire(__filename)('electron'); } catch { /* 还没有准备好 */ } });
})();
