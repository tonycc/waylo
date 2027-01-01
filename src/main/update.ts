import { app } from 'electron';
import type { AppUpdater } from 'electron-updater';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import type { Update } from '../shared/types.ts';

const FIRST = 15_000, EVERY = 6 * 3600_000;
export const RELEASES = 'https://github.com/tonycc/waylo/releases/latest';

/** macOS 只允许正式签名的应用自己更新，没有签名的只能提示去下载 */
const signed = () => new Promise<boolean>((done) => {
  if (process.platform !== 'darwin') { done(true); return; }
  execFile('/usr/bin/codesign', ['-dv', '--verbose=2', resolve(process.execPath, '../../..')], (e, _out, err) => done(!e && /^TeamIdentifier=(?!not set)/m.test(err)));
});

/**
 * 有新版本时在后台下载好，等用户点了、并且没有会话在进行时才重启更新；
 * 不点的话，下次退出 Waylo 时自动装上。
 */
export class Updates {
  state: Update = { state: 'off' };
  private updater?: AppUpdater;
  private asked = false;
  private own = true;
  private timer?: NodeJS.Timeout;
  /** tell：告诉界面；idle：没有会话在进行；leave：先让引擎停好 */
  constructor(private tell: (u: Update) => void, private idle: () => boolean, private leave: () => Promise<void>) {}

  async start(): Promise<void> {
    if (!app.isPackaged) return;
    try {
      const { default: pkg } = await import('electron-updater'), u = this.updater = pkg.autoUpdater;
      u.logger = { info: () => {}, warn: (m) => console.warn('[更新]', m), error: (m) => console.error('[更新]', m) };
      u.autoDownload = this.own = await signed(); u.autoInstallOnAppQuit = this.own;
      u.on('update-available', (i) => this.set(this.own ? { state: 'loading', version: i.version, percent: 0 } : { state: 'found', version: i.version }));
      u.on('update-not-available', () => this.set({ state: 'none' }));
      u.on('download-progress', (p) => { const percent = Math.floor(p.percent / 5) * 5; if (this.state.percent !== percent) this.set({ ...this.state, state: 'loading', percent }); });
      u.on('update-downloaded', (i) => this.set({ state: 'ready', version: i.version }));
      u.on('error', () => { if (this.state.state !== 'ready') this.set({ state: 'failed' }); });
      this.set({ state: 'none' });
      setTimeout(() => void this.check(), FIRST).unref(); setInterval(() => void this.check(), EVERY).unref();
    } catch (e) { console.error('[更新]', e); }
  }
  private set(s: Update) { this.state = s; this.tell(s); }

  async check(): Promise<void> {
    if (!this.updater || ['checking', 'loading', 'ready'].includes(this.state.state)) return;
    this.set({ state: 'checking' });
    // 还没有发布过版本时也会报错，和连不上网一样，只在设置里说明
    await this.updater.checkForUpdates().catch(() => this.set({ state: 'failed' }));
  }
  /** 有会话在进行时先等着 */
  install(yes: boolean): void { if (this.state.state !== 'ready') return; this.asked = yes; this.set({ ...this.state, waiting: yes && !this.idle() }); this.settle(); }
  /** 会话的状态有变化 */
  settle(): void {
    clearTimeout(this.timer); if (!this.asked || !this.idle()) return;
    // 排队的下一个可能马上开始，稳定了再重启
    this.timer = setTimeout(() => { if (this.asked && this.idle()) void this.leave().then(() => this.updater!.quitAndInstall(true, true)); }, 2500);
  }
}
