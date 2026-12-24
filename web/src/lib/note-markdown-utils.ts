/**
 * Clean Markdown & Unicode normalization utilities for Kevin's medical school notes.
 * Ensures zero raw LaTeX ($K^+$, \approx, \text{...}), zero giant Links header clutter,
 * and crisp scannable Unicode typography (Na⁺, K⁺, Ca²⁺, ≈, →, ≥, ≤).
 */

const SUPERSCRIPT_MAP: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
};

const SUBSCRIPT_MAP: Record<string, string> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
};

function toSuperscript(raw: string): string {
  return raw
    .split('')
    .map((ch) => SUPERSCRIPT_MAP[ch] ?? ch)
    .join('');
}

function toSubscript(raw: string): string {
  return raw
    .split('')
    .map((ch) => SUBSCRIPT_MAP[ch] ?? ch)
    .join('');
}

/**
 * Converts accidental LaTeX math snippets like `$K^+$`, `$\approx 140\text{ mEq/L}$`,
 * `$Ca^{2+}$`, `$\mathbf{Na^+/K^+}$` into clean readable Unicode text.
 */
export function stripLatexToUnicode(input: string): string {
  if (!input) return '';
  const convertInner = (expr: string) =>
    expr
      .replace(/\\mathbf\{([^}]*)\}/g, '$1')
      .replace(/\\mathrm\{([^}]*)\}/g, '$1')
      .replace(/\\text\{([^}]*)\}/g, '$1')
      .replace(/\\approx/g, '≈')
      .replace(/\\sim/g, '~')
      .replace(/\\pm/g, '±')
      .replace(/\\rightarrow|\\to/g, '→')
      .replace(/\\leftarrow/g, '←')
      .replace(/\\leftrightarrow/g, '↔')
      .replace(/\\geq|\\ge/g, '≥')
      .replace(/\\leq|\\le/g, '≤')
      .replace(/\\neq|\\ne/g, '≠')
      .replace(/\\times/g, '×')
      .replace(/\\cdot/g, '·')
      .replace(/\\mu/g, 'μ')
      .replace(/\\alpha/g, 'α')
      .replace(/\\beta/g, 'β')
      .replace(/\\gamma/g, 'γ')
      .replace(/\\Delta/g, 'Δ')
      .replace(/\\delta/g, 'δ')
      .replace(/\^\{([0-9+-]+)\}/g, (_m, g1) => toSuperscript(g1))
      .replace(/\^([0-9+-])/g, (_m, g1) => toSuperscript(g1))
      .replace(/_\{([0-9]+)\}/g, (_m, g1) => toSubscript(g1))
      .replace(/_([0-9])/g, (_m, g1) => toSubscript(g1))
      .replace(/\\[,;! ]/g, ' ')
      .replace(/[{}]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

  return input
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, inner) => convertInner(inner))
    .replace(/\$([^$\n]{1,120})\$/g, (_m, inner) => convertInner(inner));
}

/**
 * Removes redundant top `**Links:** [Elentra](...)` metadata lines when loading notes into
 * Kevin's visual editor (those links are managed cleanly in the header and re-attached on GDoc export).
 */
export function stripLeadingLinksHeader(md: string): string {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  let start = 0;
  while (start < lines.length) {
    const t = lines[start].trim();
    if (!t) {
      start += 1;
      continue;
    }
    if (/^\*{0,2}Links:\*{0,2}\s+/i.test(t) || /^\*[^*]+·\s*Week\s+\d+\*$/i.test(t)) {
      start += 1;
      continue;
    }
    break;
  }
  return lines.slice(start).join('\n').trim();
}

/**
 * Cleans Gemini pre-written notes:
 * - Removes wrapping markdown code fences
 * - Converts any accidental LaTeX math into clean Unicode
 * - Collapses excessive blank lines (3+ -> 2)
 * - Removes bold wrappers inside headings (e.g. `## **Heading**` -> `## Heading`)
 */
export function sanitizePrewrittenNoteMarkdown(raw: string, validImageUrls?: Set<string>): string {
  let text = String(raw || '')
    .replace(/\r\n/g, '\n')
    .trim()
    .replace(/^```(?:markdown|md)?\s*\n?/i, '')
    .replace(/\n?```\s*$/i, '')
    .trim();

  text = stripLatexToUnicode(text);

  const lines = text.split('\n').map((line) => {
    const t = line.trim();
    // Clean `## **1. Heading**` -> `## Heading` (keep headings uncluttered)
    const hMatch = t.match(/^(#{1,6})\s+\*\*(.+?)\*\*$/);
    if (hMatch) {
      return `${hMatch[1]} ${hMatch[2].trim()}`;
    }
    return line;
  });

  const filtered = validImageUrls
    ? lines.filter((line) => {
        const mImg = line.trim().replace(/^>\s*/, '').match(/^!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)$/);
        if (!mImg) return true;
        return validImageUrls.has(mImg[1]);
      })
    : lines;

  return filtered
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
