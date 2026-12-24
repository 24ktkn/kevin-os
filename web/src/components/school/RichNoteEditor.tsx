'use client';

import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { stripLatexToUnicode, stripLeadingLinksHeader } from '@/lib/note-markdown-utils';

export type RichFormatAction =
  | 'bold'
  | 'italic'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'paragraph'
  | 'bullet'
  | 'red'
  | 'highlight'
  | 'callout_tip'
  | 'callout_warning'
  | 'callout_info';

export interface RichNoteEditorHandle {
  applyFormat: (action: RichFormatAction) => void;
  insertImage: (url: string, caption: string) => void;
  insertMarkdownBlock: (mdSnippet: string) => void;
  getMarkdown: () => string;
  focus: () => void;
}

interface RichNoteEditorProps {
  markdown: string;
  /** Increment/change whenever external content replaces the doc (session switch, Pull, Pre-Write, Delete) */
  reloadKey: string;
  placeholder?: string;
  onChange: (nextMarkdown: string) => void;
  onPasteImage?: (file: File) => void;
  onZoomImage?: (img: { url: string; alt: string }) => void;
  onClickSlideRef?: (slideNum: number) => void;
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(raw: string): string {
  return escapeHtml(raw).replace(/'/g, '&#39;');
}

const CALLOUT_META: Record<
  string,
  { icon: string; defaultTitle: string; cls: string; titleCls: string }
> = {
  check: {
    icon: '✅',
    defaultTitle: 'Objectives',
    cls: 'kos-callout kos-callout-check',
    titleCls: 'kos-callout-title',
  },
  tip: {
    icon: '💡',
    defaultTitle: 'Key Distinction',
    cls: 'kos-callout kos-callout-tip',
    titleCls: 'kos-callout-title',
  },
  warning: {
    icon: '⚠️',
    defaultTitle: 'Clinical Warning',
    cls: 'kos-callout kos-callout-warning',
    titleCls: 'kos-callout-title',
  },
  info: {
    icon: '🩺',
    defaultTitle: 'Clinical Relevance',
    cls: 'kos-callout kos-callout-info',
    titleCls: 'kos-callout-title',
  },
};

function inlineMarkdownToHtml(raw: string): string {
  const cleaned = stripLatexToUnicode(raw);
  const tokens = cleaned.split(
    /(<red>[\s\S]+?<\/red>|<mark[^>]*>[\s\S]+?<\/mark>|\*\*[^*]+\*\*|\*[^*]+\*|\[Slide\s+\d+\]|\[[^\]]+\]\(https?:\/\/[^)]+\))/gi
  );

  return tokens
    .map((tok) => {
      if (!tok) return '';
      if (/^<red>[\s\S]+<\/red>$/i.test(tok)) {
        const inner = tok.replace(/^<red>|<\/red>$/gi, '');
        return `<span data-red="true" class="kos-red">${inlineMarkdownToHtml(inner)}</span>`;
      }
      if (/^<mark[^>]*>[\s\S]+<\/mark>$/i.test(tok)) {
        const inner = tok.replace(/^<mark[^>]*>|<\/mark>$/gi, '');
        const kind = /hltr-red/i.test(tok)
          ? 'red'
          : /hltr-green/i.test(tok)
          ? 'green'
          : /hltr-blue/i.test(tok)
          ? 'blue'
          : 'yellow';
        return `<mark data-hl="${kind}" class="kos-hl kos-hl-${kind}">${inlineMarkdownToHtml(inner)}</mark>`;
      }
      if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
        return `<strong>${inlineMarkdownToHtml(tok.slice(2, -2))}</strong>`;
      }
      if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
        return `<em>${inlineMarkdownToHtml(tok.slice(1, -1))}</em>`;
      }
      const slMatch = tok.match(/^\[Slide\s+(\d+)\]$/i);
      if (slMatch) {
        const n = slMatch[1];
        return `<span data-slide-ref="${n}" contenteditable="false" class="kos-slide-chip" title="Jump to Slide ${n}">Slide ${n}</span>`;
      }
      const linkMatch = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
      if (linkMatch) {
        return `<a href="${escapeAttr(linkMatch[2])}" target="_blank" rel="noreferrer" class="kos-link">${escapeHtml(linkMatch[1])}</a>`;
      }
      return escapeHtml(tok);
    })
    .join('');
}

function buildImageFigureHtml(url: string, alt: string): string {
  const safeAlt = (alt || 'Slide Figure').trim();
  return [
    `<figure data-note-image="true" data-img-url="${escapeAttr(url)}" data-img-alt="${escapeAttr(safeAlt)}" contenteditable="false" class="kos-fig">`,
    `<div class="kos-fig-bar">`,
    `<span class="kos-fig-cap">${escapeHtml(safeAlt)}</span>`,
    `<span class="kos-fig-actions">`,
    `<button type="button" data-fig-action="zoom" class="kos-fig-btn">Zoom</button>`,
    `<button type="button" data-fig-action="remove" class="kos-fig-btn kos-fig-btn-del">× Remove</button>`,
    `</span>`,
    `</div>`,
    `<div class="kos-fig-body"><img src="${escapeAttr(url)}" alt="${escapeAttr(safeAlt)}" data-fig-action="zoom" class="kos-fig-img" loading="lazy" /></div>`,
    `</figure>`,
  ].join('');
}

/**
 * Converts Kevin's structured Markdown notes into clean WYSIWYG rich HTML
 * (headings, bold/italic, visible slide figures, colored callouts, editable tables, real red highlights).
 */
export function markdownToRichHtml(md: string): string {
  const cleanedMd = stripLatexToUnicode(stripLeadingLinksHeader(md));
  if (!cleanedMd.trim()) return '<p><br></p>';

  const lines = cleanedMd.replace(/\r\n/g, '\n').split('\n');
  const htmlParts: string[] = [];
  let i = 0;

  const renderBulletList = (startIdx: number): { html: string; nextIdx: number } => {
    const items: Array<{ level: number; text: string }> = [];
    let idx = startIdx;
    while (idx < lines.length) {
      const l = lines[idx];
      const m = l.match(/^(\s*)[-*•]\s+([\s\S]+)$/);
      const numM = l.match(/^(\s*)\d+\.\s+([\s\S]+)$/);
      if (m) {
        items.push({ level: Math.min(2, Math.floor(m[1].length / 2)), text: m[2].trim() });
        idx += 1;
      } else if (numM) {
        items.push({ level: Math.min(2, Math.floor(numM[1].length / 2)), text: numM[2].trim() });
        idx += 1;
      } else {
        break;
      }
    }

    const out: string[] = ['<ul class="kos-ul">'];
    for (const it of items) {
      const cls = it.level >= 1 ? ' class="kos-li-nested"' : '';
      out.push(`<li data-level="${it.level}"${cls}>${inlineMarkdownToHtml(it.text)}</li>`);
    }
    out.push('</ul>');
    return { html: out.join(''), nextIdx: idx };
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1. Maggie / Obsidian Callout Box: > [!check|tip|warning|info] Title
    const calloutStart = trimmed.match(
      /^>\s*\[!(check|tip|warning|caution|important|info|note|clinical|danger)\]\s*(.*)$/i
    );
    if (calloutStart) {
      const rawKind = calloutStart[1].toLowerCase();
      const kind =
        rawKind === 'caution' || rawKind === 'danger' || rawKind === 'important'
          ? 'warning'
          : rawKind === 'note' || rawKind === 'clinical'
          ? 'info'
          : rawKind;
      const meta = CALLOUT_META[kind] || CALLOUT_META.info;
      const title = (calloutStart[2] || meta.defaultTitle).trim();
      const bodyLines: string[] = [];
      i += 1;
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        bodyLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }

      const bodyHtmlParts: string[] = [];
      let bi = 0;
      while (bi < bodyLines.length) {
        const bt = bodyLines[bi].trim();
        if (!bt) {
          bi += 1;
          continue;
        }
        const imgM = bt.match(/^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/);
        if (imgM) {
          bodyHtmlParts.push(buildImageFigureHtml(imgM[2], imgM[1]));
          bi += 1;
          continue;
        }
        if (/^#{1,6}\s+/.test(bt)) {
          bodyHtmlParts.push(
            `<h4 class="kos-h4">${inlineMarkdownToHtml(bt.replace(/^#{1,6}\s+/, '').trim())}</h4>`
          );
          bi += 1;
          continue;
        }
        if (/^[-*•]\s+/.test(bt)) {
          const lis: string[] = [];
          while (bi < bodyLines.length && /^[-*•]\s+/.test(bodyLines[bi].trim())) {
            lis.push(`<li>${inlineMarkdownToHtml(bodyLines[bi].trim().replace(/^[-*•]\s+/, ''))}</li>`);
            bi += 1;
          }
          bodyHtmlParts.push(`<ul class="kos-ul">${lis.join('')}</ul>`);
          continue;
        }
        bodyHtmlParts.push(`<p>${inlineMarkdownToHtml(bt)}</p>`);
        bi += 1;
      }

      htmlParts.push(
        `<div data-callout="${kind}" class="${meta.cls}">` +
          `<div data-callout-title="true" class="${meta.titleCls}">${meta.icon} ${inlineMarkdownToHtml(title)}</div>` +
          `<div data-callout-body="true" class="kos-callout-body">${bodyHtmlParts.join('') || '<p><br></p>'}</div>` +
          `</div>`
      );
      continue;
    }

    // 2. Fallback: Legacy flattened emoji callout headings (`**✅ Objectives**`, `<red>**⚠️ ...**</red>`)
    const legacyCallout = trimmed.match(
      /^(?:<red>)?\*{0,2}(✅|💡|⚠️|🩺)\s+(.+?)\*{0,2}(?:<\/red>)?$/
    );
    if (legacyCallout) {
      const emo = legacyCallout[1];
      const kind = emo === '✅' ? 'check' : emo === '💡' ? 'tip' : emo === '⚠️' ? 'warning' : 'info';
      const meta = CALLOUT_META[kind] || CALLOUT_META.info;
      const title = legacyCallout[2].replace(/\*\*/g, '').trim();
      const bodyLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const nxt = lines[i].trim();
        if (!nxt) break;
        if (/^#{1,6}\s+/.test(nxt) || /^!\[/.test(nxt) || /^>\s*\[!/.test(nxt)) break;
        bodyLines.push(lines[i]);
        i += 1;
      }
      const innerHtml = bodyLines.length > 0 ? markdownToRichHtml(bodyLines.join('\n')) : '<p><br></p>';
      htmlParts.push(
        `<div data-callout="${kind}" class="${meta.cls}">` +
          `<div data-callout-title="true" class="${meta.titleCls}">${meta.icon} ${inlineMarkdownToHtml(title)}</div>` +
          `<div data-callout-body="true" class="kos-callout-body">${innerHtml}</div>` +
          `</div>`
      );
      continue;
    }

    // 3. Standard blockquote (> ...)
    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      htmlParts.push(
        `<div data-callout="info" class="${CALLOUT_META.info.cls}">` +
          `<div data-callout-body="true" class="kos-callout-body">${qLines
            .filter(Boolean)
            .map((ql) => `<p>${inlineMarkdownToHtml(ql)}</p>`)
            .join('')}</div>` +
          `</div>`
      );
      continue;
    }

    // 4. Markdown Table
    if (/^\|.+\|$/.test(trimmed)) {
      const rawRows: string[] = [];
      while (i < lines.length && /^\|.+\|$/.test(lines[i].trim())) {
        rawRows.push(lines[i].trim());
        i += 1;
      }
      const parseCells = (r: string) =>
        r
          .slice(1, -1)
          .split('|')
          .map((c) => c.trim());
      const hasSep = rawRows.length >= 2 && /^\|[\s:|-]+\|$/.test(rawRows[1]);
      const header = hasSep ? parseCells(rawRows[0]) : null;
      const bodyRows = (hasSep ? rawRows.slice(2) : rawRows)
        .filter((r) => !/^\|[\s:|-]+\|$/.test(r))
        .map(parseCells);

      const tbl: string[] = ['<div class="kos-table-wrap"><table class="kos-table">'];
      if (header) {
        tbl.push(
          `<thead><tr>${header.map((c) => `<th>${inlineMarkdownToHtml(c)}</th>`).join('')}</tr></thead>`
        );
      }
      tbl.push('<tbody>');
      for (const row of bodyRows) {
        tbl.push(`<tr>${row.map((c) => `<td>${inlineMarkdownToHtml(c)}</td>`).join('')}</tr>`);
      }
      tbl.push('</tbody></table></div>');
      htmlParts.push(tbl.join(''));
      continue;
    }

    // 5. Embedded Image
    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/);
    if (imgMatch) {
      htmlParts.push(buildImageFigureHtml(imgMatch[2], imgMatch[1]));
      i += 1;
      continue;
    }

    // 6. Horizontal rule (skip visual clutter)
    if (/^[-*_]{3,}$/.test(trimmed)) {
      i += 1;
      continue;
    }

    // 7. Headings
    if (/^#{4,6}\s+/.test(trimmed)) {
      const body = trimmed.replace(/^#{4,6}\s+/, '').replace(/^\*\*(.+)\*\*$/, '$1').trim();
      htmlParts.push(`<h4 class="kos-h4">${inlineMarkdownToHtml(body)}</h4>`);
      i += 1;
      continue;
    }
    if (trimmed.startsWith('### ')) {
      const body = trimmed.slice(4).replace(/^\*\*(.+)\*\*$/, '$1').trim();
      htmlParts.push(`<h3 class="kos-h3">${inlineMarkdownToHtml(body)}</h3>`);
      i += 1;
      continue;
    }
    if (trimmed.startsWith('## ')) {
      const body = trimmed.slice(3).replace(/^\*\*(.+)\*\*$/, '$1').trim();
      htmlParts.push(`<h2 class="kos-h2">${inlineMarkdownToHtml(body)}</h2>`);
      i += 1;
      continue;
    }
    if (trimmed.startsWith('# ')) {
      const body = trimmed.slice(2).replace(/^\*\*(.+)\*\*$/, '$1').trim();
      htmlParts.push(`<h2 class="kos-h2">${inlineMarkdownToHtml(body)}</h2>`);
      i += 1;
      continue;
    }

    // 8. Bullet / Numbered list
    if (/^(\s*)[-*•]\s+/.test(line) || /^(\s*)\d+\.\s+/.test(line)) {
      const res = renderBulletList(i);
      htmlParts.push(res.html);
      i = res.nextIdx;
      continue;
    }

    // 9. Standard Paragraph
    htmlParts.push(`<p>${inlineMarkdownToHtml(trimmed)}</p>`);
    i += 1;
  }

  return htmlParts.join('') || '<p><br></p>';
}

function serializeInlineNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.textContent || '').replace(/\u00a0/g, ' ');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  if (tag === 'br') return '\n';

  if (el.dataset.slideRef) {
    return `[Slide ${el.dataset.slideRef}]`;
  }

  const inner = Array.from(el.childNodes).map(serializeInlineNode).join('');
  if (!inner.trim() && tag !== 'img') return inner;

  if (el.dataset.red === 'true' || el.classList.contains('kos-red')) {
    return `<red>${inner.trim()}</red>`;
  }

  // Also detect native browser font/span red coloring if user pasted red text from OneNote/GDocs!
  const colorStyle = (el.style?.color || el.getAttribute('color') || '').toLowerCase();
  if (
    colorStyle &&
    (/rgb\(\s*(?:1[789]\d|2[0-5]\d)\s*,\s*(?:[0-9]|[1-9]\d|1[01]\d)\s*,\s*(?:[0-9]|[1-9]\d|1[0-3]\d)\s*\)/.test(
      colorStyle
    ) ||
      /^#(dc2626|ef4444|f43f5e|fb7185|e11d48|ff0000|c00|cc0000)/i.test(colorStyle) ||
      colorStyle === 'red')
  ) {
    return `<red>${inner.trim()}</red>`;
  }

  if (tag === 'mark') {
    const hl = el.dataset.hl || 'yellow';
    return `<mark class="hltr-${hl}">${inner}</mark>`;
  }
  if (tag === 'strong' || tag === 'b') {
    const t = inner.trim();
    return t ? `**${t}**` : '';
  }
  if (tag === 'em' || tag === 'i') {
    const t = inner.trim();
    return t ? `*${t}*` : '';
  }
  if (tag === 'a') {
    const href = el.getAttribute('href') || '';
    const t = inner.trim() || href;
    return href && /^https?:\/\//i.test(href) ? `[${t}](${href})` : t;
  }
  if (tag === 'img') {
    const src = el.getAttribute('src') || '';
    const alt = el.getAttribute('alt') || 'Image';
    return src && /^https?:\/\//i.test(src) ? `![${alt}](${src})` : '';
  }

  return inner;
}

function serializeTable(tableEl: HTMLTableElement): string {
  const rows = Array.from(tableEl.querySelectorAll('tr'));
  if (rows.length === 0) return '';

  const mdRows: string[] = [];
  rows.forEach((tr, rIdx) => {
    const cells = Array.from(tr.querySelectorAll('th, td')).map((cell) =>
      Array.from(cell.childNodes)
        .map(serializeInlineNode)
        .join('')
        .replace(/\n+/g, ' ')
        .replace(/\|/g, '/')
        .trim()
    );
    if (cells.length === 0) return;
    mdRows.push(`| ${cells.join(' | ')} |`);
    if (rIdx === 0) {
      mdRows.push(`| ${cells.map(() => '---').join(' | ')} |`);
    }
  });
  return mdRows.join('\n');
}

function serializeList(listEl: HTMLElement, depth = 0): string {
  const lines: string[] = [];
  for (const child of Array.from(listEl.children)) {
    const tag = child.tagName.toLowerCase();
    if (tag === 'li') {
      const li = child as HTMLElement;
      const explicitLevel = li.dataset.level ? parseInt(li.dataset.level, 10) : depth;
      const indent = '  '.repeat(Math.max(0, Math.min(3, explicitLevel)));
      const textParts: string[] = [];
      const nestedBlocks: string[] = [];
      for (const n of Array.from(li.childNodes)) {
        if (n.nodeType === Node.ELEMENT_NODE) {
          const nt = (n as HTMLElement).tagName.toLowerCase();
          if (nt === 'ul' || nt === 'ol') {
            nestedBlocks.push(serializeList(n as HTMLElement, explicitLevel + 1));
            continue;
          }
        }
        textParts.push(serializeInlineNode(n));
      }
      const lineTxt = textParts.join('').replace(/\n+/g, ' ').trim();
      if (lineTxt) lines.push(`${indent}- ${lineTxt}`);
      if (nestedBlocks.length > 0) lines.push(...nestedBlocks);
    }
  }
  return lines.join('\n');
}

function serializeBlockNodes(container: HTMLElement): string[] {
  const blocks: string[] = [];

  for (const node of Array.from(container.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = (node.textContent || '').trim();
      if (t) blocks.push(t);
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;

    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();

    // Embedded Figure Card
    if (el.dataset.noteImage === 'true') {
      const url = el.dataset.imgUrl || el.querySelector('img')?.getAttribute('src') || '';
      const alt = el.dataset.imgAlt || el.querySelector('img')?.getAttribute('alt') || 'Slide Figure';
      if (url && /^https?:\/\//i.test(url)) {
        blocks.push(`![${alt}](${url})`);
      }
      continue;
    }

    // Maggie Callout Box
    if (el.dataset.callout) {
      const kind = el.dataset.callout;
      const titleEl = el.querySelector('[data-callout-title="true"]') as HTMLElement | null;
      const bodyEl = el.querySelector('[data-callout-body="true"]') as HTMLElement | null;
      const rawTitle = titleEl
        ? Array.from(titleEl.childNodes)
            .map(serializeInlineNode)
            .join('')
            .replace(/^(?:✅|💡|⚠️|🩺)\s*/, '')
            .trim()
        : CALLOUT_META[kind]?.defaultTitle || 'Note';
      const innerLines = bodyEl ? serializeBlockNodes(bodyEl).join('\n').split('\n') : [];
      const calloutLines = [`> [!${kind}] ${rawTitle}`];
      for (const il of innerLines) {
        if (il.trim()) calloutLines.push(`> ${il}`);
      }
      blocks.push(calloutLines.join('\n'));
      continue;
    }

    // Table wrapper or table
    if (el.classList.contains('kos-table-wrap')) {
      const tbl = el.querySelector('table');
      if (tbl) {
        const mdTbl = serializeTable(tbl);
        if (mdTbl) blocks.push(mdTbl);
      }
      continue;
    }
    if (tag === 'table') {
      const mdTbl = serializeTable(el as HTMLTableElement);
      if (mdTbl) blocks.push(mdTbl);
      continue;
    }

    if (tag === 'h1') {
      const t = Array.from(el.childNodes).map(serializeInlineNode).join('').trim();
      if (t) blocks.push(`# ${t}`);
      continue;
    }
    if (tag === 'h2') {
      const t = Array.from(el.childNodes).map(serializeInlineNode).join('').trim();
      if (t) blocks.push(`## ${t}`);
      continue;
    }
    if (tag === 'h3') {
      const t = Array.from(el.childNodes).map(serializeInlineNode).join('').trim();
      if (t) blocks.push(`### ${t}`);
      continue;
    }
    if (tag === 'h4' || tag === 'h5' || tag === 'h6') {
      const t = Array.from(el.childNodes).map(serializeInlineNode).join('').trim();
      if (t) blocks.push(`#### ${t}`);
      continue;
    }
    if (tag === 'ul' || tag === 'ol') {
      const listMd = serializeList(el, 0);
      if (listMd) blocks.push(listMd);
      continue;
    }
    if (tag === 'p' || tag === 'div') {
      // Check if browser nested block elements inside a div when user pressed Enter
      const hasBlockChild = Array.from(el.children).some((c) =>
        ['p', 'div', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'table', 'figure'].includes(
          c.tagName.toLowerCase()
        )
      );
      if (hasBlockChild) {
        blocks.push(...serializeBlockNodes(el));
      } else {
        const t = Array.from(el.childNodes).map(serializeInlineNode).join('').trim();
        if (t) blocks.push(t);
      }
      continue;
    }

    const fallback = serializeInlineNode(el).trim();
    if (fallback) blocks.push(fallback);
  }

  return blocks;
}

export function richHtmlToMarkdown(rootEl: HTMLElement): string {
  return serializeBlockNodes(rootEl)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const RichNoteEditor = forwardRef<RichNoteEditorHandle, RichNoteEditorProps>(function RichNoteEditor(
  { markdown, reloadKey, placeholder, onChange, onPasteImage, onZoomImage, onClickSlideRef },
  ref
) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const lastLoadedKeyRef = useRef<string>('');

  // Load rich HTML ONLY when reloadKey changes (never mid-typing so cursor never jumps!)
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    if (lastLoadedKeyRef.current === reloadKey) return;
    lastLoadedKeyRef.current = reloadKey;
    el.innerHTML = markdownToRichHtml(markdown);
  }, [markdown, reloadKey]);

  const emitChange = () => {
    const el = editorRef.current;
    if (!el) return;
    onChange(richHtmlToMarkdown(el));
  };

  const toggleRedOnSelection = () => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;

    const range = sel.getRangeAt(0);
    if (!el.contains(range.commonAncestorContainer)) return;

    // Check if selection is already inside a <span data-red="true"> -> toggle OFF!
    const anchorEl =
      range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? (range.commonAncestorContainer as HTMLElement)
        : range.commonAncestorContainer.parentElement;
    const existingRed = anchorEl?.closest('span[data-red="true"]') as HTMLElement | null;

    if (existingRed && el.contains(existingRed)) {
      const parent = existingRed.parentNode;
      if (parent) {
        while (existingRed.firstChild) {
          parent.insertBefore(existingRed.firstChild, existingRed);
        }
        parent.removeChild(existingRed);
        emitChange();
      }
      return;
    }

    if (range.collapsed) {
      // No selection -> wrap the ENTIRE current paragraph / bullet line in RED (fast in-class shortcut!)
      const block = anchorEl?.closest('p, li, h2, h3, h4, td, th') as HTMLElement | null;
      if (block && el.contains(block) && block.textContent?.trim()) {
        const span = document.createElement('span');
        span.dataset.red = 'true';
        span.className = 'kos-red';
        while (block.firstChild) span.appendChild(block.firstChild);
        block.appendChild(span);
        emitChange();
      }
      return;
    }

    const span = document.createElement('span');
    span.dataset.red = 'true';
    span.className = 'kos-red';
    try {
      range.surroundContents(span);
    } catch {
      const frag = range.extractContents();
      span.appendChild(frag);
      range.insertNode(span);
    }
    sel.removeAllRanges();
    const afterRange = document.createRange();
    afterRange.setStartAfter(span);
    afterRange.collapse(true);
    sel.addRange(afterRange);
    emitChange();
  };

  const toggleYellowHighlightOnSelection = () => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!el.contains(range.commonAncestorContainer) || range.collapsed) return;

    const anchorEl =
      range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? (range.commonAncestorContainer as HTMLElement)
        : range.commonAncestorContainer.parentElement;
    const existingMark = anchorEl?.closest('mark') as HTMLElement | null;
    if (existingMark && el.contains(existingMark)) {
      const parent = existingMark.parentNode;
      if (parent) {
        while (existingMark.firstChild) parent.insertBefore(existingMark.firstChild, existingMark);
        parent.removeChild(existingMark);
        emitChange();
      }
      return;
    }

    const mark = document.createElement('mark');
    mark.dataset.hl = 'yellow';
    mark.className = 'kos-hl kos-hl-yellow';
    try {
      range.surroundContents(mark);
    } catch {
      const frag = range.extractContents();
      mark.appendChild(frag);
      range.insertNode(mark);
    }
    emitChange();
  };

  const insertHtmlAtCursor = (html: string) => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const temp = document.createElement('div');
      temp.innerHTML = html;
      const frag = document.createDocumentFragment();
      let lastNode: Node | null = null;
      while (temp.firstChild) {
        lastNode = frag.appendChild(temp.firstChild);
      }
      range.insertNode(frag);
      if (lastNode) {
        const nextRange = document.createRange();
        nextRange.setStartAfter(lastNode);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
      }
    } else {
      el.insertAdjacentHTML('beforeend', html);
    }
    emitChange();
  };

  useImperativeHandle(ref, () => ({
    applyFormat(action: RichFormatAction) {
      const el = editorRef.current;
      if (!el) return;
      el.focus();

      if (action === 'bold') {
        document.execCommand('bold');
        emitChange();
      } else if (action === 'italic') {
        document.execCommand('italic');
        emitChange();
      } else if (action === 'bullet') {
        document.execCommand('insertUnorderedList');
        emitChange();
      } else if (action === 'h2') {
        document.execCommand('formatBlock', false, 'h2');
        emitChange();
      } else if (action === 'h3') {
        document.execCommand('formatBlock', false, 'h3');
        emitChange();
      } else if (action === 'h4') {
        document.execCommand('formatBlock', false, 'h4');
        emitChange();
      } else if (action === 'paragraph') {
        document.execCommand('formatBlock', false, 'p');
        emitChange();
      } else if (action === 'red') {
        toggleRedOnSelection();
      } else if (action === 'highlight') {
        toggleYellowHighlightOnSelection();
      } else if (action === 'callout_tip' || action === 'callout_warning' || action === 'callout_info') {
        const kind = action.replace('callout_', '');
        const meta = CALLOUT_META[kind] || CALLOUT_META.info;
        insertHtmlAtCursor(
          `<div data-callout="${kind}" class="${meta.cls}">` +
            `<div data-callout-title="true" class="${meta.titleCls}">${meta.icon} ${meta.defaultTitle}</div>` +
            `<div data-callout-body="true" class="kos-callout-body"><p>Type key pearl here...</p></div>` +
            `</div><p><br></p>`
        );
      }
    },
    insertImage(url: string, caption: string) {
      insertHtmlAtCursor(`${buildImageFigureHtml(url, caption)}<p><br></p>`);
    },
    insertMarkdownBlock(mdSnippet: string) {
      insertHtmlAtCursor(`${markdownToRichHtml(mdSnippet)}<p><br></p>`);
    },
    getMarkdown() {
      return editorRef.current ? richHtmlToMarkdown(editorRef.current) : markdown;
    },
    focus() {
      editorRef.current?.focus();
    },
  }));

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    // Clickable [Slide N] jump chip
    const slideChip = target.closest('[data-slide-ref]') as HTMLElement | null;
    if (slideChip && onClickSlideRef) {
      e.preventDefault();
      const n = parseInt(slideChip.dataset.slideRef || '0', 10);
      if (n > 0) onClickSlideRef(n);
      return;
    }

    // Embedded Figure Zoom or Remove action
    const figBtn = target.closest('[data-fig-action]') as HTMLElement | null;
    if (figBtn) {
      e.preventDefault();
      e.stopPropagation();
      const fig = figBtn.closest('figure[data-note-image="true"]') as HTMLElement | null;
      if (!fig) return;
      const act = figBtn.dataset.figAction;
      if (act === 'remove') {
        fig.remove();
        emitChange();
      } else if (act === 'zoom' && onZoomImage) {
        onZoomImage({
          url: fig.dataset.imgUrl || '',
          alt: fig.dataset.imgAlt || 'Slide Figure',
        });
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const items = e.clipboardData?.items;
    if (items && onPasteImage) {
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            onPasteImage(file);
            return;
          }
        }
      }
    }
    // Clean plain-text paste (prevents ugly white-background HTML pasted from external sites!)
    const plain = e.clipboardData?.getData('text/plain');
    if (plain !== undefined && plain !== null) {
      e.preventDefault();
      document.execCommand('insertText', false, plain);
      emitChange();
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[#0C0D14] px-6 py-5">
      <style>{`
        .kos-rich-editor {
          font-family: 'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif;
          font-size: 14px;
          line-height: 1.68;
          color: #e2e8f0;
          outline: none;
          min-height: 100%;
          max-width: 78ch;
          margin: 0 auto;
        }
        .kos-rich-editor:empty::before {
          content: attr(data-placeholder);
          color: #64748b;
          pointer-events: none;
        }
        .kos-rich-editor p {
          margin: 0.45rem 0;
        }
        .kos-rich-editor h1,
        .kos-rich-editor h2,
        .kos-rich-editor .kos-h2 {
          font-size: 1.18rem;
          font-weight: 750;
          color: #e0f2fe;
          margin: 1.45rem 0 0.55rem;
          padding-bottom: 0.3rem;
          border-bottom: 1px solid rgba(56, 189, 248, 0.22);
          letter-spacing: -0.01em;
        }
        .kos-rich-editor h3,
        .kos-rich-editor .kos-h3 {
          font-size: 0.98rem;
          font-weight: 700;
          color: #c7d2fe;
          margin: 1.05rem 0 0.35rem;
        }
        .kos-rich-editor h4,
        .kos-rich-editor .kos-h4 {
          font-size: 0.9rem;
          font-weight: 700;
          color: #7dd3fc;
          margin: 0.85rem 0 0.25rem;
        }
        .kos-rich-editor strong,
        .kos-rich-editor b {
          color: #ffffff;
          font-weight: 700;
        }
        .kos-rich-editor em,
        .kos-rich-editor i {
          color: #cbd5e1;
          font-style: italic;
        }
        .kos-rich-editor ul,
        .kos-rich-editor .kos-ul {
          margin: 0.35rem 0 0.6rem;
          padding-left: 1.35rem;
          list-style-type: disc;
        }
        .kos-rich-editor li {
          margin: 0.22rem 0;
        }
        .kos-rich-editor li.kos-li-nested {
          margin-left: 1.15rem;
          list-style-type: circle;
          color: #cbd5e1;
        }
        .kos-rich-editor .kos-red {
          color: #fb7185;
          background: rgba(244, 63, 94, 0.14);
          border-bottom: 1px solid rgba(244, 63, 94, 0.55);
          padding: 0 3px;
          border-radius: 4px;
          font-weight: 500;
        }
        .kos-rich-editor .kos-hl {
          padding: 0 3px;
          border-radius: 4px;
        }
        .kos-rich-editor .kos-hl-yellow {
          background: rgba(250, 204, 21, 0.22);
          color: #fef08a;
        }
        .kos-rich-editor .kos-hl-green {
          background: rgba(16, 185, 129, 0.22);
          color: #a7f3d0;
        }
        .kos-rich-editor .kos-hl-blue {
          background: rgba(34, 211, 238, 0.22);
          color: #a5f3fc;
        }
        .kos-rich-editor .kos-hl-red {
          background: rgba(244, 63, 94, 0.22);
          color: #fecdd3;
        }
        .kos-rich-editor .kos-link {
          color: #38bdf8;
          text-decoration: underline;
        }
        .kos-rich-editor .kos-slide-chip {
          display: inline-flex;
          align-items: center;
          padding: 0 6px;
          margin: 0 2px;
          border-radius: 5px;
          background: rgba(34, 211, 238, 0.14);
          border: 1px solid rgba(34, 211, 238, 0.35);
          color: #a5f3fc;
          font-family: ui-monospace, Consolas, monospace;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
          user-select: none;
        }
        .kos-rich-editor .kos-callout {
          margin: 0.85rem 0;
          border-radius: 12px;
          border: 1px solid rgba(148, 163, 184, 0.22);
          border-left-width: 4px;
          padding: 0.7rem 0.95rem;
        }
        .kos-rich-editor .kos-callout-check {
          background: rgba(16, 185, 129, 0.08);
          border-color: rgba(16, 185, 129, 0.3);
          border-left-color: #34d399;
        }
        .kos-rich-editor .kos-callout-tip {
          background: rgba(6, 182, 212, 0.08);
          border-color: rgba(6, 182, 212, 0.3);
          border-left-color: #22d3ee;
        }
        .kos-rich-editor .kos-callout-warning {
          background: rgba(245, 158, 11, 0.1);
          border-color: rgba(245, 158, 11, 0.35);
          border-left-color: #fb7185;
        }
        .kos-rich-editor .kos-callout-info {
          background: rgba(99, 102, 241, 0.09);
          border-color: rgba(99, 102, 241, 0.32);
          border-left-color: #818cf8;
        }
        .kos-rich-editor .kos-callout-title {
          font-size: 0.85rem;
          font-weight: 750;
          color: #f8fafc;
          margin-bottom: 0.35rem;
        }
        .kos-rich-editor .kos-callout-body p {
          margin: 0.25rem 0;
        }
        .kos-rich-editor .kos-table-wrap {
          margin: 0.9rem 0;
          overflow-x: auto;
          border-radius: 10px;
          border: 1px solid rgba(148, 163, 184, 0.2);
          background: #10121c;
        }
        .kos-rich-editor .kos-table {
          width: 100%;
          border-collapse: collapse;
          font-size: 12.5px;
        }
        .kos-rich-editor .kos-table th {
          background: #171b2d;
          color: #a5f3fc;
          font-weight: 700;
          text-align: left;
          padding: 7px 10px;
          border-bottom: 1px solid rgba(148, 163, 184, 0.25);
        }
        .kos-rich-editor .kos-table td {
          padding: 6px 10px;
          border-bottom: 1px solid rgba(148, 163, 184, 0.12);
          vertical-align: top;
          color: #e2e8f0;
        }
        .kos-rich-editor .kos-table tbody tr:nth-child(even) {
          background: rgba(255, 255, 255, 0.025);
        }
        .kos-rich-editor .kos-fig {
          margin: 0.95rem 0;
          border-radius: 12px;
          overflow: hidden;
          border: 1px solid rgba(148, 163, 184, 0.22);
          background: #141622;
          user-select: none;
        }
        .kos-rich-editor .kos-fig-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 5px 10px;
          background: #191c2b;
          border-bottom: 1px solid rgba(148, 163, 184, 0.16);
          font-size: 11px;
        }
        .kos-rich-editor .kos-fig-cap {
          color: #67e8f9;
          font-weight: 600;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .kos-rich-editor .kos-fig-actions {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-shrink: 0;
        }
        .kos-rich-editor .kos-fig-btn {
          background: none;
          border: none;
          color: #94a3b8;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
          padding: 1px 4px;
        }
        .kos-rich-editor .kos-fig-btn:hover {
          color: #ffffff;
        }
        .kos-rich-editor .kos-fig-btn-del {
          color: #fda4af;
        }
        .kos-rich-editor .kos-fig-btn-del:hover {
          color: #fb7185;
        }
        .kos-rich-editor .kos-fig-body {
          background: rgba(255, 255, 255, 0.96);
          padding: 6px;
          display: flex;
          justify-content: center;
        }
        .kos-rich-editor .kos-fig-img {
          max-height: 360px;
          max-width: 100%;
          width: auto;
          border-radius: 6px;
          object-fit: contain;
          cursor: zoom-in;
        }
      `}</style>
      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        data-placeholder={
          placeholder ||
          'Click Pre-Write to generate clean Maggie-style notes with visual diagrams, or start typing directly here...'
        }
        onInput={emitChange}
        onBlur={emitChange}
        onClick={handleClick}
        onPaste={handlePaste}
        className="kos-rich-editor"
      />
    </div>
  );
});

export default RichNoteEditor;
