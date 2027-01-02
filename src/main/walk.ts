import { BrowserWindow } from 'electron';
import type { Act, WalkCheck, WalkResult } from '../shared/types.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 每个动作最多等多久；全部步骤最多多久 */
const PATIENCE = 6000, TOTAL = 90_000;

/** 提示框会挡住页面，也会弹到用户面前。改成记下文字，并当作点了“确定”。 */
const QUIET = `(() => { const said = window.__wayloSaid = []; window.alert = (m) => { said.push(String(m)); }; window.confirm = (m) => { said.push(String(m)); return true; }; window.prompt = (m, d) => { said.push(String(m)); return d ?? ''; }; window.print = () => {}; window.addEventListener('mousedown', () => { window.__wayloHit = true; }, true); })()`;

/** 在页面里按看得到的名字找东西。返回位置，或者找不到的原因。 */
const FIND = `((kind, at, within) => {
  const flat = (s) => String(s ?? '').replace(/\\s+/g, ''), want = flat(at), near = flat(within);
  const seen = (e) => { const r = e.getBoundingClientRect(), c = getComputedStyle(e); return r.width > 0 && r.height > 0 && c.visibility !== 'hidden' && c.display !== 'none'; };
  const field = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]),textarea,select,[contenteditable=""],[contenteditable=true],[role=textbox],[role=combobox]';
  const click = 'button,a,summary,label,input,select,option,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=menuitem],[role=option],[onclick]';
  const names = (e) => [e.getAttribute('aria-label'), ...(e.getAttribute('aria-labelledby') ?? '').split(/\\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent), ...[...(e.labels ?? [])].map((l) => l.innerText), e.matches(field) ? '' : e.innerText, /^(submit|button|reset)$/.test(e.type) ? e.value : '', e.placeholder, e.title, e.querySelector?.('img[alt]')?.alt, e.name].map(flat).filter(Boolean);
  const score = (e) => { const n = names(e); return n.includes(want) ? 0 : n.some((x) => x.replace(/[*＊:：]+$/, '') === want) ? 1 : n.some((x) => x.includes(want)) ? 2 : 9; };
  const far = (e) => { let n = 0; for (let p = e; p; p = p.parentElement, n++) if (flat(p.innerText).includes(near)) return n; return 999; };
  let all = [...document.querySelectorAll(kind === 'field' ? field : click)].map((e) => ({ e, s: score(e) })).filter((x) => x.s < 9);
  if (!all.length && kind !== 'field') all = [...document.body.querySelectorAll('*')].filter((e) => flat(e.innerText) === want && ![...e.children].some((c) => flat(c.innerText) === want)).map((e) => ({ e, s: 3 }));
  if (!all.length) return { why: '页面上没有找到“' + at + '”' };
  // 自己画的勾选框常把真正的输入框藏起来，这时点它的标签
  all = all.map((x) => (seen(x.e) ? x : { ...x, e: [...(x.e.labels ?? [])].find(seen) ?? x.e })).filter((x) => seen(x.e));
  if (!all.length) return { why: '“' + at + '”没有显示出来' };
  if (near) { all = all.map((x) => ({ ...x, d: far(x.e) })).filter((x) => x.d < 999); if (!all.length) return { why: '页面上没有找到“' + within + '”' }; all.sort((a, b) => a.s - b.s || a.d - b.d); }
  else all.sort((a, b) => a.s - b.s);
  const e = all[0].e;
  if (e.disabled || e.getAttribute('aria-disabled') === 'true') return { why: '“' + at + '”是灰的，不能操作' };
  e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, hit = document.elementFromPoint(x, y);
  if (hit && !e.contains(hit) && !hit.contains(e) && ![...(e.labels ?? [])].some((l) => l.contains(hit))) return { why: '“' + at + '”被别的内容挡住了' };
  window.__wayloAt = e;
  const type = e.tagName === 'SELECT' ? 'select' : e.tagName === 'INPUT' ? e.type : e.isContentEditable ? 'edit' : e.tagName.toLowerCase();
  return { x, y, type, value: e.isContentEditable ? e.innerText : String(e.value ?? '') };
})`;
/** 日期、颜色等不能直接打字的输入框，以及下拉框 */
const PUT = `((text) => {
  const e = window.__wayloAt, flat = (s) => String(s).replace(/\\s+/g, ''); let v = text;
  if (e.tagName === 'SELECT') { const o = [...e.options].find((o) => flat(o.label) === flat(text) || o.value === text) ?? [...e.options].find((o) => flat(o.label).includes(flat(text))); if (!o) return '没有“' + text + '”这个选项'; v = o.value; }
  const own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value'); own?.set ? own.set.call(e, v) : (e.value = v);
  e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return '';
})`;
const TEXT = `((document.body?.innerText ?? '') + '\\n' + (window.__wayloSaid ?? []).join('\\n'))`;
const KEYS: Record<string, { code: string; n: number; text?: string }> = { Enter: { code: 'Enter', n: 13, text: '\r' }, Escape: { code: 'Escape', n: 27 }, Tab: { code: 'Tab', n: 9 }, Backspace: { code: 'Backspace', n: 8 }, Delete: { code: 'Delete', n: 46 }, ArrowUp: { code: 'ArrowUp', n: 38 }, ArrowDown: { code: 'ArrowDown', n: 40 }, ArrowLeft: { code: 'ArrowLeft', n: 37 }, ArrowRight: { code: 'ArrowRight', n: 39 }, ' ': { code: 'Space', n: 32, text: ' ' } };
const flat = (s: string) => s.replace(/\s+/g, '');

/** 在看不见的窗口里，像人一样一步一步操作页面。每一步都要看到该看到的内容才算通过，没通过就停下。 */
export async function walkPage({ url, partition, steps, quiet }: WalkCheck): Promise<WalkResult> {
  const win = new BrowserWindow({ show: false, width: 1280, height: 840, useContentSize: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, partition, backgroundThrottling: false } });
  const page = win.webContents, origin = new URL(url).origin, errors = new Set<string>(), over = Date.now() + TOTAL;
  const own = (u: string) => { try { return new URL(u).origin === origin; } catch { return false; } };
  page.setAudioMuted(true); page.session.setPermissionRequestHandler((_w, _p, done) => done(false));
  page.session.on('will-download', (e) => e.preventDefault());
  // 本机的地址可能是应用自己的后台，不拦
  let blocked = false; const near = (u: string) => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(u).hostname);
  if (quiet) page.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (r, done) => { const cancel = !/^(GET|HEAD|OPTIONS)$/.test(r.method) && !near(r.url); if (cancel) blocked = true; done({ cancel }); });
  page.setWindowOpenHandler(({ url: to }) => { if (own(to)) void page.loadURL(to).catch(() => {}); return { action: 'deny' }; });
  // 不离开用户自己的应用，例如不会真的进到付款网站
  page.on('will-navigate', (e) => { if (!own(e.url)) e.preventDefault(); });
  page.on('will-prevent-unload', (e) => e.preventDefault());
  page.on('console-message', (e) => { if (e.level === 'error') errors.add(e.message.slice(0, 300)); });
  let gone = false; page.on('render-process-gone', () => { gone = true; });

  const cdp = (method: string, params: object = {}) => page.debugger.sendCommand(method, params);
  const js = <T>(code: string): Promise<T> => Promise.race([page.executeJavaScript(code, true) as Promise<T>, wait(3000).then(() => { throw new Error('页面没有反应'); })]);
  const calm = async () => { await wait(150); const until = Date.now() + 10_000; while (page.isLoading() && Date.now() < until) await wait(50); };
  /** 页面内容可能要等一下才出现，所以没有时多看几次 */
  const until = async <T>(look: () => Promise<{ got: T } | { why: string }>): Promise<{ got: T } | { why: string }> => {
    const end = Date.now() + PATIENCE; let last: { got: T } | { why: string } = { why: '' };
    for (;;) { last = await look().catch((e: Error) => ({ why: gone ? '页面崩溃了' : e.message })); if ('got' in last || gone || Date.now() > end) return last; await wait(150); }
  };
  type Spot = { x: number; y: number; type: string; value: string };
  const find = (kind: 'field' | 'click', at: string, within?: string) => until<Spot>(async () => { const r = await js<Spot | { why: string }>(`${FIND}(${JSON.stringify(kind)}, ${JSON.stringify(at)}, ${JSON.stringify(within ?? '')})`); return 'why' in r ? r : { got: r }; });
  const click = async (spot: Spot) => {
    // 页面刚打开、电脑又忙时，点击可能还没送到页面就丢了。页面确实没有收到时才再点，不会点两次
    for (let n = 0; n < 4; n++) {
      await js('window.__wayloHit = false'); await press(spot);
      const got = async () => (await js<boolean | undefined>('window.__wayloHit').catch(() => undefined)) !== false; // 换了页面也算收到
      if (await got()) return; await wait(300); if (await got()) return;
    }
  };
  const press = async ({ x, y }: Spot) => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 }); };
  const key = async (name: string, modifiers = 0) => { const k = KEYS[name]; if (!k) return; await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: k.code, windowsVirtualKeyCode: k.n, modifiers, ...(k.text && { text: k.text }) }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: k.code, windowsVirtualKeyCode: k.n, modifiers }); };

  /** 做一个动作。成功返回 undefined，否则返回原因。 */
  const act = async (a: Act): Promise<string | undefined> => {
    if (a.do === 'reload') { page.reload(); await calm(); return undefined; }
    if (a.do === 'open') { const to = new URL(a.text, url); if (to.origin !== origin) return '只能打开应用自己的页面'; await page.loadURL(to.href).catch(() => {}); await calm(); return undefined; }
    if (a.do === 'press') { if (!KEYS[a.text]) return `不认识“${a.text}”这个键`; await key(a.text); await calm(); return undefined; }
    if (a.do === 'see' || a.do === 'gone') {
      const r = await until<true>(async () => (flat(await js<string>(TEXT)).includes(flat(a.text)) === (a.do === 'see') ? { got: true } : { why: a.do === 'see' ? `没有看到“${a.text}”` : `“${a.text}”还在页面上` }));
      return 'why' in r ? r.why : undefined;
    }
    if (a.do === 'value') { const r = await until<true>(async () => { const f = await js<Spot | { why: string }>(`${FIND}('field', ${JSON.stringify(a.at)}, ${JSON.stringify(a.in ?? '')})`); return 'why' in f ? f : flat(f.value) === flat(a.text) ? { got: true } : { why: `“${a.at}”里是“${f.value}”，不是“${a.text}”` }; }); return 'why' in r ? r.why : undefined; }
    if (a.do !== 'click' && a.do !== 'fill' && a.do !== 'choose') return '不认识的动作';
    const spot = await find(a.do === 'click' ? 'click' : 'field', a.at, a.in); if ('why' in spot) return spot.why;
    if (a.do === 'click') { await click(spot.got); await calm(); return undefined; }
    if (a.do === 'choose' || !/^(text|search|email|password|tel|url|number|textarea|edit|)$/.test(spot.got.type)) { const bad = await js<string>(`${PUT}(${JSON.stringify(a.text)})`); await calm(); return bad || undefined; }
    await click(spot.got);
    await js(`(() => { const e = window.__wayloAt; e.focus(); if (e.select) e.select(); else getSelection().selectAllChildren(e); })()`);
    if (a.text) await cdp('Input.insertText', { text: a.text }); else await key('Backspace');
    await calm(); return undefined;
  };

  try {
    // 还没有打开过页面时，调试命令不会有回应
    await win.loadURL('about:blank'); page.debugger.attach(); await cdp('Page.enable'); await cdp('Page.addScriptToEvaluateOnNewDocument', { source: QUIET }); await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
    const opened = await Promise.race([win.loadURL(url).then(() => true, () => false), wait(30_000).then(() => false)]);
    const done: WalkResult['steps'] = [];
    if (!opened) done.push({ ok: false, why: '应用打不开' });
    else {
      await until<true>(async () => (await js<string>(TEXT)).trim() ? { got: true } : { why: '' });
      for (const s of steps) {
        let why: string | undefined;
        for (const a of s.acts) { why = gone ? '页面崩溃了' : Date.now() > over ? '用的时间太长，停下了' : await act(a).catch((e: Error) => e.message); if (why) break; }
        done.push({ ok: !why, ...(why && { why }) }); if (why) break;
      }
    }
    const text = gone ? '' : await js<string>(TEXT).catch(() => ''), shot = gone ? undefined : await page.capturePage().then((i) => i.resize({ width: 1000, quality: 'good' }).toJPEG(75).toString('base64'), () => undefined);
    return { steps: done, page: text.trim().slice(0, 6000), errors: [...errors].slice(0, 10), ...(shot && { shot }), ...((blocked as boolean) && { blocked: true }) };
  } finally { win.destroy(); }
}
