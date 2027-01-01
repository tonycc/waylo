// 用电脑上真实的 AI 检查：不带项目的会话、换模型、改“工作方式”后走完整流程。会消耗额度。
// 用法：node test/real-rest.mjs [测试目录] [只做哪几部分，例如 free,model,way]
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';
import { PAGE, sh } from './fixture.ts';

const [base = tmpdir(), only = 'free,model,way'] = process.argv.slice(2), root = realpathSync(mkdtempSync(join(base, 'waylo-rest-'))), began = Date.now(), parts = only.split(',');
const make = (name) => { const p = join(root, name); mkdirSync(p); writeFileSync(join(p, 'index.html'), PAGE); return p; }, read = (p) => readFileSync(join(p, 'index.html'), 'utf8');
const note = (what, ok, more = '') => { console.log(`${ok ? '通过' : '未通过'} | ${what} | ${more}`); if (!ok) process.exitCode = 1; }, short = (s = '') => s.replace(/\s+/g, ' ').slice(0, 160);
/** AI 自己的记录里写着真正用了哪个模型。只看这次测试留下的记录，只取模型名 */
const used = (name, since) => {
  const dir = name === 'Claude' ? join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects') : join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions'); if (!existsSync(dir)) return [];
  const files = readdirSync(dir, { recursive: true }).map((f) => join(dir, String(f))).filter((f) => f.endsWith('.jsonl') && statSync(f).mtimeMs >= since).map((f) => readFileSync(f, 'utf8')).filter((s) => s.includes(root));
  return [...new Set(files.flatMap((s) => [...s.matchAll(/"model":"([^"<]+)"/g)].map((m) => m[1])))];
};
const app = await _electron.launch({ executablePath: electron, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(import.meta.dirname, '..')], env: { ...process.env, WAYLO_DATA: join(root, 'user') } });
let page;
try {
  page = await app.firstWindow(); page.setDefaultTimeout(60_000);
  const call = (m, ...x) => page.evaluate(async ([m, x]) => { const r = await window.waylo.call(m, x); if (!r.ok) throw new Error(r.error); return r.value; }, [m, x]);
  const task = async (id) => (await call('init')).tasks.find((t) => t.id === id), all = (id) => call('messages', id), last = async (id, kind) => (await all(id)).findLast((m) => m.kind === kind);
  /** 说一句话，等到 AI 停下来 */
  const say = async (projectId, text, { agent, taskId } = {}) => { const id = (await call('send', { projectId, taskId, text, agent, page: '/' })).taskId; await calm(id); return id; };
  const calm = async (id, max = 900_000) => { const t = Date.now(); let n = 0; while (n < 3) { if (Date.now() - t > max) throw new Error('等太久了'); await page.waitForTimeout(500); const x = await task(id); n = ['running', 'queued'].includes(x.status) || x.talking ? 0 : n + 1; } };
  for (let t = Date.now(); (await call('init')).agents.some((x) => x.status === 'checking') && Date.now() - t < 60_000;) await page.waitForTimeout(300);
  const ready = (await call('init')).agents.filter((x) => x.status === 'ready').map((x) => x.name); console.log(`能用的 AI：${ready.join('、')}`);
  const booking = (await call('openProject', make('booking'))).project;

  if (parts.includes('free')) {
    console.log('—— 不带项目的会话'); await call('openFree');
    for (const agent of ready) for (const [text, act] of [['第一次开陶艺体验课，要准备什么？简单说', false], ['我在犹豫要不要做一个约课网页，你觉得有必要吗？', false], ['把这句话翻译成英文：周六上课', false], ['帮我做一个记账的小网页，能记一笔、看总数', true]]) {
      const id = await say('free', text, { agent }), card = !!await last(id, 'place'); note(`${agent}：“${text}”${act ? '请用户选项目' : '直接回答'}`, card === act && (act || (await task(id)).status !== 'stopped') && !!await last(id, 'say'), short((await last(id, 'say'))?.text));
    }
    note('没有在空文件夹里留下文件', readdirSync(join(root, 'user/data/free')).length === 0);
    // 先聊，再要求动手，放进已有的项目
    const id = await say('free', '约课网页的报名按钮用什么颜色好？我的页面是蓝色的'); note('先聊颜色，不问项目', !await last(id, 'place'));
    await say('free', '好，就把报名按钮改成绿色', { taskId: id }); const card = await last(id, 'place'); note('要动手时才问放在哪个项目', !!card);
    if (card) { await call('placeTask', id, card.id, booking.id); await calm(id); const t = await task(id); note('放进项目后接着改好', t.projectId === booking.id && t.status === 'done' && !!await last(id, 'done') && read(booking.path) !== PAGE, `${t.title}；${short((await last(id, 'say'))?.text)}`); console.log(sh(booking.path, 'show', '--format=%s', '-U0', 'HEAD').slice(0, 700)); }
    // 放进刚新建的项目：应该先给方案或问一个问题，不直接动手
    const n = await say('free', '帮我做一个记账的小网页，能记一笔、看总数，你来定，尽量简单'), c = await last(n, 'place');
    if (c) { const p = (await call('createProject', '记账', root)).project; await call('placeTask', n, c.id, p.id); await calm(n); const plan = await last(n, 'plan'); note('放进新项目后给出方案', (await task(n)).projectId === p.id && (!!plan || (await task(n)).status === 'waiting'), plan ? `${plan.plan.title}：${plan.plan.items.map((x) => x.title).join('、')}` : short((await last(n, 'say'))?.text)); } else note('放进新项目后给出方案', false, '没有问放在哪个项目');
  }

  if (parts.includes('model')) {
    console.log('—— 换模型');
    for (const [name, want, text, sign] of [['Claude', 'haiku', '把标题“约课”改成“青石巷约课”', '青石巷约课'], ['Codex', '', '把“拉坯入门”改成“陶艺拉坯”', '陶艺拉坯']]) if (ready.includes(name)) {
      const list = await call('models', name), was = used(name, began), pick = list.find((m) => m.id === want) ?? list.findLast((m) => !was.includes(m.id)) ?? list.at(-1), since = Date.now(); await call('openProject', booking.path);
      await call('saveSettings', { models: { [name]: pick.id } }); const id = await say(booking.id, text, { agent: name }), real = used(name, since);
      note(`${name} 换成 ${pick.name} 后改好`, (await task(id)).status === 'done' && read(booking.path).includes(sign), short((await last(id, 'done'))?.rows?.join('；')));
      note(`${name} 真的用了这个模型`, real.length > 0 && real.every((m) => m.includes(pick.id)), `之前 ${was.join('、') || '没有记录'}；选了 ${pick.id}；记录里是 ${real.join('、') || '没有找到'}`);
    }
    await call('saveSettings', { models: {} });
  }

  if (parts.includes('way')) {
    console.log('—— 改工作方式后走完整流程'); const p = (await call('openProject', make('flow'))).project, two = ready.length > 1;
    const defs = () => call('flowDefs', p.id), def = async (id) => (await defs()).find((x) => x.id === id).def, title = '【收藏】';
    await call('saveFlowDef', p.id, 'feature', { ...await def('feature'), plan: { who: ready.at(-1), note: `方案的名字以“${title}”开头` }, split: { when: 'never' }, proto: { when: 'never' } });
    const own = await call('copyFlowDef', p.id, 'feature'), d = await def(own);
    await call('saveFlowDef', p.id, own, { ...d, name: '测试流程', build: { who: ready.at(-1), note: '新加的按钮，文字颜色用 #b91c1c' }, check: { ...d.check, who: 'Claude', max: 3, review: true, walk: true }, try: 'end' });
    const t0 = Date.now(), id = await say(p.id, process.env.WAYLO_ASK ?? '做收藏功能：每门课旁边加一个“收藏”按钮，点了变成“已收藏”，再点取消，刷新后还在'); for (let i = 0; i < 2 && !await last(id, 'plan'); i++) { console.log('    问：' + short((await last(id, 'say'))?.text)); await say(p.id, '你来定就行，尽量简单', { taskId: id }); }
    const plan = await last(id, 'plan'); note('方案由指定的 AI 给出，照特别要求写，不拆任务', plan?.plan.title.includes('收藏】') && plan.plan.items.length === 1 && (await task(id)).agent === ready.at(-1), `${(await task(id)).agent}；${plan?.plan.title}；${plan?.plan.items.length} 个任务`);
    await call('answer', id, plan.id, `start:${plan.plan.items.map((_, i) => i).join(',')}@${own}`); await calm(id);
    const stages = (await task(id)).stages.map((s) => `${s.name}（${s.who}）`).join('、'); note('用的是自己的流程', two ? /开发（Codex）/.test(stages) && /检查（Waylo 和 Claude）/.test(stages) && !/原型/.test(stages) : !/原型/.test(stages), stages);
    let walked = false, tried = 0, fixed = 0;
    for (let i = 0; i < 8; i++) {
      const a = (await all(id)).findLast((m) => m.kind === 'ask' && !m.picked); if (!a) break;
      console.log(`    问：${a.title}｜${short(a.text)}${a.steps ? `｜${a.steps.map((x) => x.text).join(' / ').slice(0, 500)}` : ''}`);
      walked ||= a.title.includes('操作一遍'); if (a.title.includes('请你试一试')) tried++;
      // 一直没通过时只再修一次，免得反复消耗额度
      const stuck = a.title === '检查还是没有通过'; await call('answer', id, a.id, (stuck && fixed++ ? a.choices.find((c) => c.id === 'try') : a.choices[0]).id); await calm(id);
    }
    const acts = (await all(id)).filter((m) => m.kind === 'act').map((m) => `${m.who} ${m.title}`), html = sh(p.path, 'grep', '-hi', '收藏\\|b91c1c', 'HEAD', '--', ':!.waylo');
    console.log('    ' + acts.join('；')); note('试用前操作过一遍，试用一次', walked && tried === 1, `试用 ${tried} 次`);
    note('全部做完并用上', (await task(id)).status === 'done' && !(await task(id)).flow && /收藏/.test(html), `${((Date.now() - t0) / 1000).toFixed(0)} 秒`); note('开发的特别要求做到了', /b91c1c/i.test(html));
    await call('resetFlowDef', p.id, 'feature', false); const back = await call('resetFlowDef', p.id, own, false); note('恢复默认', back.every((x) => !x.changed && !x.own), back.map((x) => x.def.name).join('、'));
    note('没有留下没存的应用改动', !sh(p.path, 'status', '--porcelain').split('\n').some((l) => l && !l.includes('.waylo'))); console.log(sh(p.path, 'log', '--format=%h %s'));
  }
} catch (e) { note('运行', false, e.message.slice(0, 600)); await page?.screenshot({ path: join(root, 'error.png') }).catch(() => {}); } finally { await app.close(); console.log(`总用时 ${((Date.now() - began) / 1000).toFixed(0)} 秒，测试目录：${root}`); }
