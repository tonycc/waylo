// 测试用的假 agent：按用户的话做固定的改动，通过 ACP 通信
import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline';
let said = 0, cwd, slow, model = 'default', task = '', broken = ''; const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const update = (u) => out({ method: 'session/update', params: { sessionId: 's', update: u } });
const edit = (file, fn) => { const p = `${cwd}/${file}`; update({ sessionUpdate: 'tool_call', toolCallId: file, title: 'Edit', kind: 'edit', status: 'in_progress', locations: [{ path: p }] }); writeFileSync(p, fn(existsSync(p) ? readFileSync(p, 'utf8') : '')); update({ sessionUpdate: 'tool_call_update', toolCallId: file, status: 'completed' }); };
const say = (text, json) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `${text}\n${json ? JSON.stringify(json) : ''}` } });
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l), ok = (result) => out({ id: m.id, result });
  if (m.method === 'initialize') return ok({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } }, authMethods: [] });
  if (m.method === 'session/new') { cwd = m.params.cwd; return ok({ sessionId: 's', configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'default', options: [{ value: 'default', name: '默认' }, { value: 'fast', name: '快一点的' }] }] }); }
  if (m.method === 'session/set_config_option') { model = m.params.value; return ok({ configOptions: [] }); }
  if (m.method === 'session/cancel') { if (slow) { out({ id: slow, result: { stopReason: 'cancelled' } }); slow = 0; } return; }
  if (m.method !== 'session/prompt') return;
  update({ sessionUpdate: 'usage_update', used: 50000, size: 200000 });
  const all = m.params.prompt[0].text, t = all.match(/用户说：\n“([\s\S]*?)”/)?.[1] ?? '', done = () => ok({ stopReason: 'end_turn' }), small = (title, ...did) => { say('好了。', { kind: 'small', title, did }); done(); };
  if (all.includes('这个会话没有选项目')) { if (/准备/.test(t)) say('先想好时间和人数。', { kind: 'question', title: '开课准备' }); else say('明白了。', { kind: 'project', title: '动手做' }); return done(); }
  if (t.includes('第几句')) { say(`这是第 ${++said} 句。`, { kind: 'question', title: '第几句' }); return done(); }
  if (t.includes('用的模型')) { say(`现在用 ${model}。`, { kind: 'question', title: '模型' }); return done(); }
  if (t.includes('附上的文件')) { say(`图片 ${m.params.prompt.filter((p) => p.type === 'image').length} 张；${/周六上课/.test(all) ? '看到了文字' : '没看到文字'}`, { kind: 'question' }); return done(); }
  if (t.includes('排版')) { say('## 现在的课程\n\n有 **3 门课**：\n\n| 课程 | 时间 |\n|---|---|\n| 拉坯入门 | 周六 |\n| 手捏杯子 | 周日 |\n\n- 页面在 `index.html`\n- 说明见 [官网](https://example.com/a)\n\n1. 先报名\n2. 再上课\n\n```js\nconst a = 1 < 2;\n```', { kind: 'question', title: '课程' }); return done(); }
  if (t.includes('换图标')) { if (all.includes('这一步只看不改')) { say('', { kind: 'small' }); return done(); } edit('logo.png', () => readdirSync(`${cwd}/.waylo/files`).join()); return small('换图标', '换了图标'); }
  // ---- 开发流程 ----
  if (all.includes('先不要写真实的功能')) {
    if (all.includes('忘了画') && !all.includes('没有找到')) { say('画好了。', { kind: 'look' }); return done(); }
    const note = all.match(/用户看过原型后说：\n- (.*)/)?.[1]; mkdirSync(`${cwd}/.waylo/files`, { recursive: true }); writeFileSync(`${cwd}/.waylo/files/waylo-prototype.html`, `<!doctype html><meta name="viewport" content="width=device-width"><h1>原型：约课</h1><button>报名</button><p>${note ?? ''}</p>`); writeFileSync(`${cwd}/stray.txt`, '不该留下');
    say('画好了。', { kind: 'look', did: ['首页'], how: '看看首页的布局' }); return done();
  }
  if (all.includes('写出操作步骤') || all.startsWith('刚才的步骤不能用')) {
    const item = task = all.match(/当前任务：(.*)/)?.[1] ?? task, note = all.match(/用户看过步骤后说：\n- (.*)/)?.[1];
    if (item.includes('写不出')) { say('', { kind: 'steps', steps: [{ text: '看一下', acts: [{ do: 'click', at: '报名' }] }] }); return done(); }
    say('这样试：', { kind: 'steps', steps: [
      { text: `姓名填“${note ? '小红' : '测试小明'}”，点“拉坯入门”的报名，出现“已报名”`, acts: [{ do: 'fill', at: '姓名', text: note ? '小红' : '测试小明' }, { do: 'click', at: item.includes('写错名字') ? '提交' : '报名', in: '拉坯入门' }, { do: 'see', text: '已报名' }] },
      { text: '刷新页面，名单里还有这个人', acts: [{ do: 'reload' }, { do: 'see', text: note ? '小红' : '测试小明' }] },
      { text: '点“付款”，真的付一次钱', self: true, acts: [{ do: 'click', at: '付款' }] },
    ] }); return done();
  }
  if (all.includes('条没有通过：')) {
    const old = [...all.matchAll(/^\d+\. (.*)\n   (\[.*\])$/gm)].map((x) => ({ text: x[1], acts: JSON.parse(x[2]) }));
    if (all.includes('写错名字')) { const steps = old.map((s) => ({ ...s, acts: s.acts.map((a) => (a.at === '提交' ? { ...a, at: '报名' } : a)) })); say('', { kind: 'steps', steps: [...steps, { text: '点“付款”，真的付一次钱', self: true }] }); return done(); }
    if (all.includes('换步骤')) { say('', { kind: 'steps', steps: [{ text: '新的步骤', acts: [{ do: 'see', text: '好' }] }] }); return done(); }
    say('没有存下来。', { kind: 'broken', issues: ['报名后刷新页面，名字不见了'] }); return done();
  }
  if (all.includes('你只提问题，不要修改任何文件')) {
    const bug = readFileSync(`${cwd}/index.html`, 'utf8').includes('data-bug'); writeFileSync(`${cwd}/review.txt`, '检查时擅自写的');
    say('看过了。', { kind: 'review', pass: !bug, issues: bug ? ['点候补按钮没有反应'] : [], rare: all.includes('这次只核对两件事') ? [] : ['同时开两个页面时可能不同步'] }); return done();
  }
  if (all.includes('请开发当前任务：')) {
    const item = all.match(/当前任务：(.*)/)[1], note = all.match(/用户又补充了：\n- (.*)/)?.[1], fix = all.includes('检查后发现这些问题'), add = (html) => edit('index.html', (s) => item.includes('碰到') ? s.replace('</main>', html + '</main>') : s.replace('<body>', '<body>\n' + html));
    const scratch = all.includes('请从头建起来') || existsSync(`${cwd}/app.js`);
    const built = (o) => { say('做好了。', { kind: 'built', did: [item], how: `看“${item}”`, ...o }); return done(); };
    if (scratch) {
      const keep = !item.includes('忘存') || fix;
      if (!existsSync(`${cwd}/index.html`)) edit('index.html', () => '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>约课</title><body><main><h1>约课</h1><label>姓名 <input id="n"></label><ul><li>拉坯入门 <button>报名</button></li><li>手捏杯子 <button>报名</button></li></ul><h2>名单</h2><ul id="l"></ul></main><script src="app.js"></script></body></html>');
      edit('app.js', () => `const l = document.querySelector('#l'), show = (x) => { const e = document.createElement('li'); e.textContent = x; l.append(e); };\nconst all = JSON.parse(localStorage.getItem('names') ?? '[]'); all.forEach(show);\nfor (const b of document.querySelectorAll('button')) b.onclick = () => { const x = document.querySelector('#n').value + ' 已报名'; show(x); all.push(x); ${keep ? "localStorage.setItem('names', JSON.stringify(all));" : ''} };\n// ${item} ${note ?? ''}`);
      return built({ how: `原型${existsSync(`${cwd}/.waylo/files/waylo-prototype.html`) ? '在' : '不在'}` });
    }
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
    const kind = /第.步/.test(t) && all.includes('- steps（') ? 'steps' : /标题|绿色/.test(t) ? 'small' : /方案/.test(t) ? 'replan' : /另外/.test(t) ? 'feature' : 'adjust'; say(kind === 'replan' ? '第一个任务要重做。' : '', { kind }); return done();
  }
  if (all.includes('刚新建的空项目') && /约课/.test(t)) {
    const names = t.match(/：(.*)/)?.[1].split('、') ?? ['能报名'];
    say('先这样安排：', { kind: 'plan', plan: { title: '约课网页', do: ['客人能自己报名'], not: ['不收款'], rules: ['名单只存在这台电脑的浏览器里'], look: true, items: names.map((x) => ({ title: x, do: [x], try: `看“${x}”` })) } }); return done();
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
  if (look && !/候补|退出/.test(t)) { const kind = /很久|等一会|绿色|标题|改坏|登录|没反应/.test(t) ? 'small' : 'unclear'; say(kind === 'small' ? '' : '你想改哪里？', { kind, title: '没说清' }); return done(); }
  if (!broken && all.startsWith('Waylo 打开应用检查后发现')) { edit('index.html', (s) => s.replace('<script>throw new Error("坏了")</script>', '').replace('width:900px', 'width:96%')); return small('修好'); }
  if (t.includes('很久')) { slow = m.id; edit('index.html', (s) => s + '<!-- 半成品 -->'); return; }
  if (t.includes('等一会')) { setTimeout(() => { edit('index.html', (s) => s.replace('#1f3c93', '#1f7a4d')); small('按钮改成绿色', '把报名按钮改成绿色'); }, 700); return; }
  if (t.includes('绿色')) { edit('index.html', (s) => s.replace('#1f3c93', '#1f7a4d')); edit('.env', () => 'X=1'); return small('按钮改成绿色', '把报名按钮改成绿色'); }
  if (t.includes('标题')) { edit('index.html', (s) => s.replace('<h1>约课</h1>', '<h1>青石巷约课</h1>')); return small('改标题', '把标题改成“青石巷约课”'); }
  if (t.includes('改坏')) { edit('index.html', (s) => s.replace('</body>', '<script>throw new Error("坏了")</script></body>').replace('width:auto', 'width:900px')); return small('加宽', '加宽了卡片'); }
  // 修“报名没反应”：第一次修得对不对、步骤能不能重现，由用户的话决定
  if (t.includes('点报名') || (broken && all.startsWith('Waylo 打开应用检查后发现'))) {
    broken = t || broken;
    const again = all.includes('请修好这些问题'), good = !broken.includes('修不动') && (again || !broken.includes('先修错')), see = /步骤(总是)?不准/.test(broken) && !(again && !broken.includes('总是')) ? '约课' : '已报名';
    edit('index.html', (s) => s.replace(/<script id="fix">.*?<\/script>/, '').replace('</body>', `<script id="fix">${good ? "document.querySelector('#a').onclick = () => { document.querySelector('p').textContent = '已报名'; }" : `// 没改对 ${Math.random()}`}</script></body>`));
    say('好了。', { kind: 'small', title: '修好报名', did: ['点报名后会出现“已报名”'], fix: true, steps: broken.includes('没法操作') ? [] : [{ text: `点“拉坯入门”的报名，出现“${see}”`, acts: [{ do: 'click', at: '报名', in: '拉坯入门' }, { do: 'see', text: see }] }] }); return done();
  }
  if (t.includes('没反应')) { edit('index.html', (s) => s.replace('</body>', '<script>window.reset = () => localStorage.clear()</script></body>')); return small('修按钮', '按钮能点了'); }
  if (t.includes('登录')) { edit('login.html', () => '<h1>登录</h1>'); return small('改登录', '改了登录页'); }
  if (t.includes('多少')) { say('我先看看。'); edit('index.html', (s) => s + '<!-- 擅自改动 -->'); say('现在有 3 门课。', { kind: 'question', title: '有几门课', did: [] }); return done(); }
  if (t.includes('候补')) { say('这需要新的页面和数据。', { kind: 'feature', title: '候补', did: [] }); return done(); }
  if (t.includes('退出')) { rmSync(`${cwd}/x`, { force: true }); process.exit(3); }
  say('你想改哪里？', { kind: 'unclear', title: '没说清', did: [] }); done();
});
