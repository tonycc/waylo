// 测试用的假 agent：按用户的话做固定的改动，通过 ACP 通信
import { readFileSync, readdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline';
let cwd, slow; const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const update = (u) => out({ method: 'session/update', params: { sessionId: 's', update: u } });
const edit = (file, fn) => { const p = `${cwd}/${file}`; update({ sessionUpdate: 'tool_call', toolCallId: file, title: 'Edit', kind: 'edit', status: 'in_progress', locations: [{ path: p }] }); writeFileSync(p, fn(existsSync(p) ? readFileSync(p, 'utf8') : '')); update({ sessionUpdate: 'tool_call_update', toolCallId: file, status: 'completed' }); };
const say = (text, json) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `${text}\n${json ? JSON.stringify(json) : ''}` } });
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l), ok = (result) => out({ id: m.id, result });
  if (m.method === 'initialize') return ok({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } }, authMethods: [] });
  if (m.method === 'session/new') { cwd = m.params.cwd; return ok({ sessionId: 's' }); }
  if (m.method === 'session/cancel') { if (slow) { out({ id: slow, result: { stopReason: 'cancelled' } }); slow = 0; } return; }
  if (m.method !== 'session/prompt') return;
  const all = m.params.prompt[0].text, t = all.match(/用户说：\n“([\s\S]*?)”/)?.[1] ?? '', done = () => ok({ stopReason: 'end_turn' }), small = (title, ...did) => { say('好了。', { kind: 'small', title, did }); done(); };
  if (t.includes('附上的文件')) { say(`图片 ${m.params.prompt.filter((p) => p.type === 'image').length} 张；${/周六上课/.test(all) ? '看到了文字' : '没看到文字'}`, { kind: 'question' }); return done(); }
  if (t.includes('换图标')) { if (all.includes('这一步只看不改')) { say('', { kind: 'small' }); return done(); } edit('logo.png', () => readdirSync(`${cwd}/.waylo/files`).join()); return small('换图标', '换了图标'); }
  // ---- 开发流程 ----
  if (all.includes('你只提问题，不要修改任何文件')) {
    const bug = readFileSync(`${cwd}/index.html`, 'utf8').includes('data-bug'); writeFileSync(`${cwd}/review.txt`, '检查时擅自写的');
    say('看过了。', { kind: 'review', pass: !bug, issues: bug ? ['点候补按钮没有反应'] : [], rare: all.includes('这次只核对两件事') ? [] : ['同时开两个页面时可能不同步'] }); return done();
  }
  if (all.includes('请开发当前任务：')) {
    const item = all.match(/当前任务：(.*)/)[1], note = all.match(/用户又补充了：\n- (.*)/)?.[1], fix = all.includes('检查后发现这些问题'), add = (html) => edit('index.html', (s) => item.includes('碰到') ? s.replace('</main>', html + '</main>') : s.replace('<body>', '<body>\n' + html));
    const built = (o) => { say('做好了。', { kind: 'built', did: [item], how: `看“${item}”`, ...o }); return done(); };
    if (item.includes('额度') && process.env.MOCK_NAME === 'Claude') { add('<i>半成品</i>'); out({ id: m.id, error: { code: -32603, message: '额度用完了' } }); return; }
    if (fix && item.includes('不同意')) return built({ disagree: '这是方案里要求的' });
    if (fix && !item.includes('修不好')) { edit('index.html', (s) => s.replace(' data-bug', '')); return built(); }
    if (item.includes('自己停') && process.env.MOCK_NAME === 'Claude') { ok({ stopReason: 'cancelled' }); return; }
    if (item.includes('命令')) { writeFileSync(`${cwd}/new.txt`, 'x'); update({ sessionUpdate: 'tool_call', toolCallId: 'c', title: 'cat', kind: 'execute', status: 'completed' }); setTimeout(() => { add('<b>好</b>'); built(); }, 300); return; }
    if (item.includes('慢') && !all.includes('已经做了一部分')) { add('<i>做了一半</i>'); setTimeout(() => { if (slow) { slow = 0; built(); } }, 1500); slow = m.id; return; }
    if (note) add(`<em>${note}</em>`); else add(`<p${/留错|不同意|修不好/.test(item) ? ' data-bug' : ''}>${item}</p>`);
    return built();
  }
  if (all.includes('请判断用户这句话属于哪一种')) {
    if (t.includes('多少')) { say('现在有 3 门课。', { kind: 'question' }); return done(); }
    const kind = /标题|绿色/.test(t) ? 'small' : /方案/.test(t) ? 'replan' : /另外/.test(t) ? 'feature' : 'adjust'; say(kind === 'replan' ? '第一个任务要重做。' : '', { kind }); return done();
  }
  if (all.includes('这一步只看不改') && /候补|做功能/.test(t) || all.startsWith('这是一个新功能')) {
    if (all.includes('现在正在做“')) { say('这是另一个新功能。', { kind: 'feature', title: '候补' }); return done(); }
    const names = t.match(/做功能：([^\n]*)/)?.[1].split('、') ?? ['加候补按钮', '显示排队人数'];
    say('先这样安排：', { kind: 'plan', plan: { title: '候补', do: ['报满后可以排候补'], not: ['不发短信'], items: names.map((x) => ({ title: x, do: [`${x}，写清楚 {位置}`], try: `看“${x}”` })) } }); return done();
  }
  if (all.startsWith('你还没有回答')) { say('十点开门。', { kind: 'question', title: '营业时间' }); return done(); }
  if (t.includes('几点')) { say('', { kind: 'question', title: '营业时间' }); return done(); }
  const look = all.includes('这一步只看不改');
  if (look && t.includes('多少')) { say('我先看看。'); update({ sessionUpdate: 'tool_call', toolCallId: 'r', title: 'Read', kind: 'read', status: 'completed', locations: [{ path: `${cwd}/index.html` }] }); say('现在有 3 门课。', { kind: 'question', title: '有几门课' }); return done(); }
  if (look && !/候补|退出/.test(t)) { const kind = /很久|绿色|标题|改坏|登录|没反应/.test(t) ? 'small' : 'unclear'; say(kind === 'small' ? '' : '你想改哪里？', { kind, title: '没说清' }); return done(); }
  if (all.startsWith('Waylo 打开应用检查后发现')) { edit('index.html', (s) => s.replace('<script>throw new Error("坏了")</script>', '').replace('width:900px', 'width:96%')); return small('修好'); }
  if (t.includes('很久')) { slow = m.id; edit('index.html', (s) => s + '<!-- 半成品 -->'); return; }
  if (t.includes('绿色')) { edit('index.html', (s) => s.replace('#1f3c93', '#1f7a4d')); edit('.env', () => 'X=1'); return small('按钮改成绿色', '把报名按钮改成绿色'); }
  if (t.includes('标题')) { edit('index.html', (s) => s.replace('<h1>约课</h1>', '<h1>青石巷约课</h1>')); return small('改标题', '把标题改成“青石巷约课”'); }
  if (t.includes('改坏')) { edit('index.html', (s) => s.replace('</body>', '<script>throw new Error("坏了")</script></body>').replace('width:auto', 'width:900px')); return small('加宽', '加宽了卡片'); }
  if (t.includes('没反应')) { edit('index.html', (s) => s.replace('</body>', '<script>window.reset = () => localStorage.clear()</script></body>')); return small('修按钮', '按钮能点了'); }
  if (t.includes('登录')) { edit('login.html', () => '<h1>登录</h1>'); return small('改登录', '改了登录页'); }
  if (t.includes('多少')) { say('我先看看。'); edit('index.html', (s) => s + '<!-- 擅自改动 -->'); say('现在有 3 门课。', { kind: 'question', title: '有几门课', did: [] }); return done(); }
  if (t.includes('候补')) { say('这需要新的页面和数据。', { kind: 'feature', title: '候补', did: [] }); return done(); }
  if (t.includes('退出')) { rmSync(`${cwd}/x`, { force: true }); process.exit(3); }
  say('你想改哪里？', { kind: 'unclear', title: '没说清', did: [] }); done();
});
