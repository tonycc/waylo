import { Fragment, type ReactNode } from 'react';
import { Icon } from './Icon.tsx';
import { fileMenu, toast } from './state.ts';

export function copy(text: string, note: string) { void window.waylo.copy(text).then(() => toast(note)); }

const CODE = 'tsx?|jsx?|mjs|cjs|mts|cts|vue|svelte|astro|html?|css|scss|less|json5?|ya?ml|toml|md|mdx|txt|py|rb|go|rs|java|kt|swift|dart|php|cs|cpp|c|h|sh|sql|prisma|graphql|xml|svg|png|jpe?g|gif|webp|lock';
/** 看起来是项目里的文件，例如 src/App.tsx、index.html:12 */
const FILE = new RegExp(`^(?:\\./)?[^\\s'"()<>:|*?=;,]+\\.(?:${CODE})(?::\\d+(?:[:-]\\d+)?)?$`, 'i');
const bare = (s: string) => s.replace(/^\.\//, '').replace(/:\d+(?:[:-]\d+)?$/, '').replace(/#L\d+.*$/, '');
export function FileLink({ file, children }: { file: string; children?: ReactNode }) { return <button type="button" className="fl" title={`${file}\n打开、显示位置或复制路径`} onClick={(e) => fileMenu(e, file)}><Icon name="file" />{children ?? file}</button>; }

function Link({ to, children }: { to: string; children: ReactNode }) {
  if (/^https?:\/\//i.test(to)) return <a href={to} target="_blank" rel="noreferrer" title={to}>{children}<Icon name="ext" /></a>;
  let file = to.replace(/^file:(\/\/)?/, ''); try { file = decodeURI(file); } catch { /* 按原样处理 */ }
  return FILE.test(file.replace(/#L\d+.*$/, '')) ? <FileLink file={bare(file)}>{children}</FileLink> : <>{children}</>;
}
/** 一行里的加粗、代码、链接和网址 */
export function inline(text: string): ReactNode {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\((?:[^()\s]|\([^()\s]*\))+\)|https?:\/\/[^\s<>"'`，。；：！？、）】》」]+)/).map((p, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{p}</Fragment>;
    if (p.startsWith('**')) return <strong key={i}>{inline(p.slice(2, -2))}</strong>;
    if (p.startsWith('`')) { const c = p.slice(1, -1); return FILE.test(c) ? <FileLink key={i} file={bare(c)}>{c}</FileLink> : <code key={i}>{c}</code>; }
    const l = p.match(/^\[(.+)\]\((.+)\)$/); if (l) return <Link key={i} to={l[2]!}>{l[1]}</Link>;
    const [, url, tail] = p.match(/^(.*?)([.,;:!?)]*)$/)!; return <Fragment key={i}><Link to={url!}>{url}</Link>{tail}</Fragment>;
  });
}
const lines = (text: string[]) => text.map((l, i) => <Fragment key={i}>{i > 0 && <br />}{inline(l)}</Fragment>);

const ITEM = /^(\s*)(?:([-*+·])|(\d{1,3})[.)、])\s+(.*)$/, ROW = /^\s*\|?.*\|.*$/, RULE = /^(?=.*\|)\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

interface Li { text: string[]; sub: Block[] }
type Block = { k: 'p' | 'q'; text: string[] } | { k: 'h'; text: string; /** 第几级标题 */ n: number } | { k: 'code'; lang: string; text: string } | { k: 'table'; head: string[]; rows: string[][] } | { k: 'list'; start?: number; items: Li[] } | { k: 'hr' };

/** 把回复拆成标题、段落、列表、表格和代码。只认常见的写法，其余按原文显示 */
export function blocks(src: string): Block[] {
  const all = src.replace(/\r\n?/g, '\n').split('\n'), out: Block[] = []; let i = 0;
  while (i < all.length) {
    const l = all[i]!, fence = l.match(/^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/), head = l.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/), item = l.match(ITEM);
    if (!l.trim()) { i++; continue; }
    if (fence) {
      const body: string[] = [], pad = l.match(/^\s*/)![0].length; i++;
      while (i < all.length && !new RegExp(`^\\s*${fence[1]![0] === '`' ? '`' : '~'}{${fence[1]!.length},}\\s*$`).test(all[i]!)) body.push(all[i++]!.replace(new RegExp(`^\\s{0,${pad}}`), ''));
      i++; out.push({ k: 'code', lang: fence[2]!, text: body.join('\n') }); continue;
    }
    if (head) { out.push({ k: 'h', text: head[2]!, n: head[1]!.length }); i++; continue; }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(l)) { out.push({ k: 'hr' }); i++; continue; }
    if (ROW.test(l) && RULE.test(all[i + 1] ?? '')) {
      const top = cells(l), rows: string[][] = []; i += 2;
      while (i < all.length && all[i]!.trim() && ROW.test(all[i]!)) { const c = cells(all[i++]!); rows.push(top.map((_, n) => c[n] ?? '')); }
      out.push({ k: 'table', head: top, rows }); continue;
    }
    if (item) {
      const pad = item[1]!.length, num = item[3], items: Li[] = [];
      while (i < all.length) {
        const m = all[i]!.match(ITEM);
        if (m && m[1]!.length <= pad + 1 && !!m[3] === !!num) { i++; items.push({ text: [m[4]!], sub: [] }); }
        else if (!all[i]!.trim()) { const next = all[i + 1] ?? '', n = next.match(ITEM); if ((n && !!n[3] === !!num) || /^\s{2,}\S/.test(next)) { i++; continue; } break; }
        else if (/^\s{2,}\S/.test(all[i]!) && all[i]!.match(/^\s*/)![0].length > pad) {
          const deep: string[] = []; while (i < all.length && (/^\s{2,}\S/.test(all[i]!) && all[i]!.match(/^\s*/)![0].length > pad || (!all[i]!.trim() && deep.some((d) => /^\s*(```|~~~)/.test(d))))) deep.push(all[i++]!);
          const cut = Math.min(...deep.filter((d) => d.trim()).map((d) => d.match(/^\s*/)![0].length)); items.at(-1)!.sub.push(...blocks(deep.map((d) => d.slice(cut)).join('\n')));
        } else break;
      }
      out.push({ k: 'list', ...(num && { start: Number(num) }), items }); continue;
    }
    const quote = /^\s*>/.test(l), text: string[] = [];
    while (i < all.length && all[i]!.trim() && /^\s*>/.test(all[i]!) === quote && !(text.length && (/^\s*(```|~~~)/.test(all[i]!) || /^\s{0,3}#{1,6}\s/.test(all[i]!) || ITEM.test(all[i]!) || RULE.test(all[i + 1] ?? '')))) text.push(all[i++]!.replace(quote ? /^\s*>\s?/ : /^\s*/, ''));
    if (!text.length) text.push(all[i++]!);
    out.push({ k: quote ? 'q' : 'p', text });
  }
  return out;
}

function Show({ list }: { list: Block[] }): ReactNode {
  return list.map((b, i) => {
    if (b.k === 'h') return <h3 className={`hd${b.n}`} key={i}>{inline(b.text)}</h3>;
    if (b.k === 'hr') return <hr key={i} />;
    if (b.k === 'q') return <blockquote key={i}>{lines(b.text)}</blockquote>;
    if (b.k === 'code') return <div className="cd" key={i}><div><span>{b.lang || '代码'}</span><button type="button" className="lk" onClick={() => copy(b.text, '代码已经复制')}><Icon name="copy" />复制</button></div><pre>{b.text}</pre></div>;
    if (b.k === 'table') return <div className="tw1" key={i}><table><thead><tr>{b.head.map((c, n) => <th scope="col" key={n}>{inline(c)}</th>)}</tr></thead><tbody>{b.rows.map((r, n) => <tr key={n}>{r.map((c, m) => <td key={m}>{inline(c)}</td>)}</tr>)}</tbody></table></div>;
    if (b.k === 'list') { const li = b.items.map((x, n) => <li key={n}>{lines(x.text)}{x.sub.length > 0 && <Show list={x.sub} />}</li>); return b.start === undefined ? <ul className="dl" key={i}>{li}</ul> : <ol start={b.start} key={i}>{li}</ol>; }
    return <p key={i}>{lines(b.text)}</p>;
  });
}
export function Rich({ text }: { text: string }) { return <div className="rich"><Show list={blocks(text)} /></div>; }
