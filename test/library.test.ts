import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { planText, scan } from '../src/engine/library.ts';
import { temp } from './fixture.ts';

test('只找文档和原型，跳过装的组件、隐藏文件和快捷方式', () => {
  const root = temp(), put = (f: string) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), 'x'); };
  for (const f of ['README.md', 'docs/设计.md', 'docs/a/b.markdown', 'index.html', 'src/page.html', 'prototype/首页.html', 'docs/线框.htm', 'node_modules/x/README.md', 'dist/原型.html', '.waylo/files/waylo-prototype.html', '.git/x.md', 'notes.txt']) put(f);
  const other = temp(); writeFileSync(join(other, '外面.md'), 'x'); symlinkSync(other, join(root, 'link'));
  const r = scan(root);
  expect(r.docs).toEqual(['README.md', 'docs/设计.md', 'docs/a/b.markdown']); expect(r.looks.sort()).toEqual(['docs/线框.htm', 'prototype/首页.html']);
});
test('方案写成文档，没有的部分不写', () => {
  const t = planText({ title: '候补', do: ['报满后排候补'], not: [], items: [{ title: '按钮', do: ['加按钮'], try: '点一下' }] });
  expect(t).toBe('# 候补\n\n## 做什么\n\n- 报满后排候补\n\n## 一次做完\n\n### 1. 按钮\n\n- 加按钮\n\n怎么试：点一下');
});
