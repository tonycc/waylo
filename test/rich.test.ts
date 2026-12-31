import { beforeAll, expect, test } from 'vitest';
let blocks: (typeof import('../src/renderer/Rich.tsx'))['blocks'], tidy: (typeof import('../src/renderer/Panel.tsx'))['tidy'];
beforeAll(async () => { (globalThis as { window?: unknown }).window = { waylo: { onEvent() {} } }; ({ blocks } = await import('../src/renderer/Rich.tsx')); ({ tidy } = await import('../src/renderer/Panel.tsx')); });

test('认出标题、段落、列表、表格和代码', () => {
  expect(blocks('## 标题\n第一行\n第二行\n\n- 一\n  - 里面\n- 二\n1. 甲\n\n2. 乙\n\n|a|b|\n|-|--|\n|--|:-:|\n')).toMatchObject([{ k: 'h', text: '标题' }, { k: 'p', text: ['第一行', '第二行'] }, { k: 'list', items: [{ text: ['一'], sub: [{ k: 'list' }] }, { text: ['二'] }] }, { k: 'list', start: 1, items: [{ text: ['甲'] }, { text: ['乙'] }] }, { k: 'table', rows: [['--', ':-:']] }]);
  expect(blocks('| 名 | 值 |\n|---|:-:|\n| 一 |\n| a \\| b | 2 | 3 |')).toEqual([{ k: 'table', head: ['名', '值'], rows: [['一', ''], ['a | b', '2']] }]);
  expect(blocks('看：\n```ts\n# 不是标题\n\n- x\n```\n完')).toEqual([{ k: 'p', text: ['看：'] }, { k: 'code', lang: 'ts', text: '# 不是标题\n\n- x' }, { k: 'p', text: ['完'] }]);
  expect(blocks('```\n没有写完')).toEqual([{ k: 'code', lang: '', text: '没有写完' }]);
});
test('写得再乱也不会卡住，内容不会丢', () => {
  const bits = ['- ', '1. ', '|', '---', '```', '  ', '\n', '\n\n', '# ', '> ', '字', '*', '|-|--|', '    '];
  let seed = 7; const next = () => (seed = (seed * 16807) % 2147483647);
  for (let i = 0; i < 3000; i++) { const s = Array.from({ length: 14 }, () => bits[next() % bits.length]).join(''), out = JSON.stringify(blocks(s)); expect((out.match(/字/g) ?? []).length, JSON.stringify(s)).toBeGreaterThanOrEqual((s.replace(/```[^\n]*/g, '').replace(/\|.*/g, '').match(/字/g) ?? []).length); }
});
test('项目里的文档：去掉网页标记，链接按文档的位置算，代码不动', () => {
  expect(tidy('---\na: 1\n---\n<p align="center"><b>名</b></p>\n<!-- 记 -->![图](a.png) [看](../b%20c.md) [网](https://x.cn/a) [上](#h)\n\n`<p>` `![x](y)`\n```html\n<p>[a](b)</p>\n```\n<br>完', 'docs/a.md'))
    .toBe('名\n（图片：图） [看](b%20c.md) [网](https://x.cn/a) [上](#h)\n\n`<p>` `![x](y)`\n```html\n<p>[a](b)</p>\n```\n完');
});
