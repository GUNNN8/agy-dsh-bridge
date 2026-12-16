// Zero-dependency DOM-only Markdown renderer (never uses innerHTML -> immune to XSS).
// Supports headings, paragraphs, fenced code blocks, blockquotes, lists, tables,
// horizontal rules, inline code, bold, italic, strikethrough, and safe http(s) links.

export interface MarkdownOptions {
  onOpenLink?: (url: string) => void;
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function appendInline(parent: Node, text: string, opts: MarkdownOptions) {
  // Tokenize inline code, links, bold, italic, strikethrough in a single linear pass.
  const tokenRe = /(`[^`\n]+`)|(\[([^\]\n]+)\]\(([^)\s]+)\))|(\*\*([^*\n]+)\*\*)|(~~([^~\n]+)~~)|(\*([^*\n]+)\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > last) {
      parent.appendChild(document.createTextNode(text.slice(last, match.index)));
    }
    if (match[1]) {
      const code = document.createElement('code');
      code.textContent = match[1].slice(1, -1);
      parent.appendChild(code);
    } else if (match[2]) {
      const label = match[3] || '';
      const href = match[4] || '';
      if (isSafeHttpUrl(href)) {
        const a = document.createElement('a');
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = label;
        if (opts.onOpenLink) {
          a.addEventListener('click', (e) => {
            e.preventDefault();
            opts.onOpenLink?.(href);
          });
        }
        parent.appendChild(a);
      } else {
        parent.appendChild(document.createTextNode(`${label} (${href})`));
      }
    } else if (match[5]) {
      const strong = document.createElement('strong');
      strong.textContent = match[6] || '';
      parent.appendChild(strong);
    } else if (match[7]) {
      const del = document.createElement('del');
      del.textContent = match[8] || '';
      parent.appendChild(del);
    } else if (match[9]) {
      const em = document.createElement('em');
      em.textContent = match[10] || '';
      parent.appendChild(em);
    }
    last = tokenRe.lastIndex;
  }
  if (last < text.length) {
    parent.appendChild(document.createTextNode(text.slice(last)));
  }
}

function splitTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableCells(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function renderSafeMarkdown(markdown: string, opts: MarkdownOptions = {}): DocumentFragment {
  const frag = document.createDocumentFragment();
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank lines
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = line.match(/^```([\w.+-]*)\s*$/);
    if (fence) {
      const lang = fence[1] || '';
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing fence
      const pre = document.createElement('pre');
      pre.className = 'md-pre';
      const code = document.createElement('code');
      if (lang) code.dataset.lang = lang;
      code.textContent = buf.join('\n');
      pre.appendChild(code);
      frag.appendChild(pre);
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      frag.appendChild(document.createElement('hr'));
      i += 1;
      continue;
    }

    // Heading (# .. ####)
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const level = Math.min(4, heading[1].length);
      const h = document.createElement(`h${level + 2}`); // h3..h6 inside panel
      h.className = `md-h md-h${level}`;
      appendInline(h, heading[2].trim(), opts);
      frag.appendChild(h);
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      const bq = document.createElement('blockquote');
      bq.className = 'md-quote';
      appendInline(bq, quoteLines.join('\n'), opts);
      frag.appendChild(bq);
      continue;
    }

    // Markdown table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableCells(lines[i]));
        i += 1;
      }
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap md-table-wrap';
      const table = document.createElement('table');
      const thead = document.createElement('thead');
      const htr = document.createElement('tr');
      for (const h of headers) {
        const th = document.createElement('th');
        appendInline(th, h, opts);
        htr.appendChild(th);
      }
      thead.appendChild(htr);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      for (const row of rows) {
        const tr = document.createElement('tr');
        for (let c = 0; c < headers.length; c += 1) {
          const td = document.createElement('td');
          appendInline(td, row[c] ?? '', opts);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      frag.appendChild(wrap);
      continue;
    }

    // Unordered or ordered list
    const ulMatch = line.match(/^\s*[-*+]\s+(.+)$/);
    const olMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const listEl = document.createElement(ordered ? 'ol' : 'ul');
      listEl.className = 'md-list';
      while (i < lines.length) {
        const m = ordered
          ? lines[i].match(/^\s*\d+[.)]\s+(.+)$/)
          : lines[i].match(/^\s*[-*+]\s+(.+)$/);
        if (!m) break;
        const li = document.createElement('li');
        appendInline(li, m[1].trim(), opts);
        listEl.appendChild(li);
        i += 1;
      }
      frag.appendChild(listEl);
      continue;
    }

    // Paragraph (coalesce contiguous plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) &&
      !/^\s*([-*_])\1{2,}\s*$/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    const p = document.createElement('p');
    p.className = 'md-p';
    for (let idx = 0; idx < paraLines.length; idx += 1) {
      if (idx > 0) p.appendChild(document.createElement('br'));
      appendInline(p, paraLines[idx], opts);
    }
    frag.appendChild(p);
  }

  return frag;
}
