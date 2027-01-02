// 在真实窗口里测试“按步骤操作”：能操作常见的界面，也能发现点了没反应。用法：npx electron test/walk.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { app } from 'electron';
import { walkPage } from '../src/main/walk.ts';

const PAGE = `<!doctype html><meta charset="utf-8"><body style="height:2600px"><h1>约课</h1>
<label>姓名 <input id="n"></label><input placeholder="手机号" id="p" type="tel"><label for="d">日期</label><input type="date" id="d">
<label>时段 <select id="s"><option value="a">上午</option><option value="b">下午</option></select></label>
<label><input type="checkbox" id="c" style="position:absolute;width:0;height:0;opacity:0">同意规则</label><textarea aria-label="备注"></textarea>
<ul><li>拉坯入门 <button onclick="join('拉坯入门')">报名</button></li><li>手捏杯子 <button onclick="join('手捏杯子')">报名</button></li></ul>
<button disabled>灰按钮</button><button id="dead">没反应</button><div style="position:relative;width:90px"><button>挡住的</button><div style="position:absolute;inset:0;background:#eee"></div></div>
<button onclick="if(confirm('真的清空吗'))l.textContent=''">清空</button><button onclick="setTimeout(()=>{late.textContent='晚一点出现'},1200)">等一下</button><p id="late"></p>
<button onclick="fetch('https://example.com/send',{method:'POST',body:'x'}).then(()=>{far.textContent='发出去了'},()=>{far.textContent='没有发出去'})">发到外面</button><button onclick="fetch('/save',{method:'POST',body:'x'}).then(()=>{far.textContent='存好了'})">存到自己这里</button><a href="/two">第二页</a><a href="/two" target="_blank">新窗口</a><a href="https://example.com/pay">去付款</a><form onsubmit="event.preventDefault();q.textContent='搜到了'+k.value"><input name="k" id="k" placeholder="搜索"></form><p id="q"></p>
<p style="display:none">藏起来的字</p><div style="margin-top:1500px"><button onclick="far.textContent='到底了'">最下面</button><p id="far"></p></div><ul id="l"></ul>
<script>const show=(x)=>{const e=document.createElement('li');e.textContent=x;l.append(e)};(JSON.parse(localStorage.x??'[]')).forEach(show);
const join=(c)=>{const x=[n.value,p.value,d.value,s.value,window.c.checked].join('/')+' '+c+' 已报名';show(x);localStorage.x=JSON.stringify([x])};</script>`;
const server = createServer((q, r) => { r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(q.url === '/two' ? '<h1>这是第二页</h1>' : PAGE); });
app.on('window-all-closed', () => {});
const main = async () => {
await new Promise((r) => server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${server.address().port}/`;
let n = 0; const walk = (...steps) => walkPage({ url, partition: `t${++n}`, steps: steps.map((acts) => ({ text: '', acts })) });
const c = (at, near) => ({ do: 'click', at, ...(near && { in: near }) }), see = (text) => ({ do: 'see', text }), fill = (at, text) => ({ do: 'fill', at, text });
const why = async (...acts) => (await walk(acts)).steps[0].why;
let code = 0;
try {
  // 互不影响，同时做
  const [ok, clean, more, ...bad] = await Promise.all([
    walk([fill('姓名', '测试小明'), fill('手机号', '123'), fill('日期', '2027-01-02'), { do: 'choose', at: '时段', text: '下午' }, c('同意规则'), { do: 'value', at: '姓名', text: '测试小明' }, c('报名', '手捏杯子'), see('测试小明/123/2027-01-02/b/true 手捏杯子 已报名')], [{ do: 'reload' }, see('测试小明'), { do: 'value', at: '姓名', text: '' }], [c('清空'), see('真的清空吗'), { do: 'gone', text: '手捏杯子 已报名' }]),
    walk([{ do: 'gone', text: '已报名' }]),
    walk([c('等一下'), see('晚一点出现')], [fill('搜索', '杯子'), { do: 'press', text: 'Enter' }, see('搜到了杯子')], [fill('姓名', '一'), fill('姓名', '二'), { do: 'value', at: '姓名', text: '二' }], [c('最下面'), see('到底了')], [c('去付款'), see('约课')], [c('新窗口'), see('这是第二页')], [{ do: 'open', text: '/' }, see('约课'), c('第二页'), see('这是第二页')]),
    why(c('没反应'), see('已报名')), why(c('灰按钮')), why(c('挡住的')), why(c('不存在')), why(see('藏起来的字')), why({ do: 'open', text: 'https://example.com' }),
  ]);
  assert.deepEqual(ok.steps, [{ ok: true }, { ok: true }, { ok: true }]); assert.ok(ok.shot.length > 1000);
  assert.deepEqual(clean.steps, [{ ok: true }], '每次都应该从全新的浏览器开始');
  assert.deepEqual(more.steps, Array(7).fill({ ok: true }));
  assert.deepEqual(bad, ['没有看到“已报名”', '“灰按钮”是灰的，不能操作', '“挡住的”被别的内容挡住了', '页面上没有找到“不存在”', '没有看到“藏起来的字”', '只能打开应用自己的页面']);
  const stop = await walk([see('没有的字')], [see('约课')]); assert.equal(stop.steps.length, 1, '没通过就停下');
  // 没有先问过用户时，不向外面的网站提交内容，自己的后台不受影响
  const quiet = await walkPage({ url, partition: 'quiet', quiet: true, steps: [{ text: '', acts: [c('存到自己这里'), see('存好了'), c('发到外面'), see('没有发出去')] }] }); assert.deepEqual([quiet.steps, quiet.blocked], [[{ ok: true }], true]);
  console.log('按步骤操作：测试通过');
} catch (e) { console.error(e); code = 1; }
server.closeAllConnections(); server.close(); app.exit(code);
};
void app.whenReady().then(main); // 在最外层等 ready 会一直等不到
