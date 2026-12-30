import { BrowserWindow } from 'electron';
import type { PageCheck, PageResult } from '../shared/types.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 每次都会变的内容（端口、时间戳）不参与比较，否则改之前后的同一个错误会被当成两个 */
const tidy = (s: string) => s.replace(/https?:\/\/(localhost|127\.0\.0\.1):\d+/g, '').replace(/[?&][tv]=\w+/g, '').replace(/\s+/g, ' ').trim().slice(0, 300);

/** 在看不见的窗口里打开页面：能不能打开、有没有报错、手机宽度下会不会超出屏幕，并截一张图。 */
export async function checkPage({ url, partition }: PageCheck): Promise<PageResult> {
  const win = new BrowserWindow({ show: false, width: 1280, height: 840, useContentSize: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, partition, backgroundThrottling: false } });
  const page = win.webContents, errors = new Set<string>(), origin = new URL(url).origin;
  page.setAudioMuted(true); page.setWindowOpenHandler(() => ({ action: 'deny' }));
  page.on('will-navigate', (e) => { if (new URL(e.url).origin !== origin) e.preventDefault(); });
  page.on('console-message', (e) => { if (e.level === 'error') errors.add(tidy(e.message)); });
  let gone = false; page.on('render-process-gone', () => { gone = true; });
  let status = 200; page.on('did-navigate', (_e, _u, code) => { status = code; });
  try {
    const loaded = await Promise.race([win.loadURL(url).then(() => true, () => false), wait(30_000).then(() => false)]);
    if (!loaded || gone) return { opened: false, errors: [...errors], overflow: false };
    const look = () => page.executeJavaScript(`(() => {
      const b = document.body, overlay = document.querySelector('vite-error-overlay');
      const seen = !!b && (b.innerText.trim().length > 0 || !!b.querySelector('img,svg,canvas,video,input,button'));
      return { seen, overlay: overlay ? (overlay.shadowRoot?.querySelector('.message-body')?.textContent ?? '代码有错误').trim() : '' };
    })()`) as Promise<{ seen: boolean; overlay: string }>;
    // 页面内容通常在加载完成后才画出来，等到有内容为止
    let r = await look(); const until = Date.now() + 8000;
    while (!r.seen && !r.overlay && Date.now() < until && !gone) { await wait(200); r = await look(); }
    await wait(600); r = await look();
    if (r.overlay) errors.add(tidy(r.overlay));
    const shot = (await page.capturePage()).resize({ width: 704, quality: 'good' }).toJPEG(78);
    win.setContentSize(390, 840); await wait(400);
    const overflow = await page.executeJavaScript('document.documentElement.scrollWidth > window.innerWidth + 4') as boolean;
    return { opened: r.seen && !r.overlay && status < 500 && !gone, errors: [...errors], overflow, shot: `data:image/jpeg;base64,${shot.toString('base64')}` };
  } finally { win.destroy(); }
}
