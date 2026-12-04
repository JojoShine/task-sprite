/**
 * Zero-dependency safe Markdown-to-HTML renderer.
 * Every raw text segment is HTML-escaped before formatting is applied, and only
 * explicit http(s) URLs are allowed in hyperlinks (blocking javascript:, data:, vbscript:, etc.).
 */

const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

/**
 * Allows only explicit http:// and https:// URLs.
 * Returns null for javascript:, data:, vbscript:, file:, relative or malformed links.
 */
export function sanitizeHref(rawUrl: string): string | null {
  const cleaned = rawUrl.replace(/[\u0000-\u001F\u007F]+/g, "").trim();
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function renderInline(raw: string): string {
  // 1. Extract inline code spans first so their contents are escaped and never further formatted.
  const codeTokens: string[] = [];
  const withCodePlaceholders = raw.replace(/`([^`\n]+)`/g, (_match, code: string) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code class="lib-md-inline-code">${escapeHtml(code)}</code>`);
    return `\u0000CODE_${idx}\u0000`;
  });

  // 2. Escape all remaining HTML characters so raw tags can never execute.
  let text = escapeHtml(withCodePlaceholders);

  // 3. Extract Markdown links [label](url) with strict http(s) protocol check.
  const linkTokens: string[] = [];
  text = text.replace(
    /\[([^\]]+)\]\(([^)\s]+(?:\s+"[^"]*")?)\)/g,
    (_match, label: string, rawTarget: string) => {
      const targetPart = rawTarget.trim().split(/\s+/)[0] ?? "";
      // Unescape &amp; in URL query strings before URL validation, then escape again for href attribute.
      const unescapedTarget = targetPart
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
      const safe = sanitizeHref(unescapedTarget);
      const formattedLabel = applyEmphasis(label);
      const idx = linkTokens.length;
      if (!safe) {
        linkTokens.push(formattedLabel);
      } else {
        linkTokens.push(
          `<a class="lib-md-link" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${formattedLabel}</a>`,
        );
      }
      return `\u0000LINK_${idx}\u0000`;
    },
  );

  // 4. Apply bold, italic, and strikethrough emphasis.
  text = applyEmphasis(text);

  // 5. Restore safe link and inline-code placeholders.
  text = text.replace(/\u0000LINK_(\d+)\u0000/g, (_m, idx: string) => linkTokens[Number(idx)] ?? "");
  text = text.replace(/\u0000CODE_(\d+)\u0000/g, (_m, idx: string) => codeTokens[Number(idx)] ?? "");
  return text;
}

function applyEmphasis(escaped: string): string {
  let out = escaped;
  out = out.replace(/\*\*\*([^*\n]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  out = out.replace(/___([^_\n]+)___/g, "<strong><em>$1</em></strong>");
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  out = out.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  out = out.replace(/(^|[^_\w])_([^_\n]+)_(?![_\w])/g, "$1<em>$2</em>");
  return out;
}

function isHorizontalRule(line: string): boolean {
  return /^\s*(?:[-]{3,}|[*]{3,}|[_]{3,})\s*$/.test(line);
}

function parseTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
  const cells = parseTableCells(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

export function renderSafeMarkdown(source: string): string {
  const normalized = source.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (/^\s*$/.test(line)) {
      i += 1;
      continue;
    }

    // Fenced code block ```
    const fenceMatch = line.match(/^\s*```([a-zA-Z0-9_+-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing fence
      const langAttr = lang ? ` data-lang="${escapeHtml(lang)}"` : "";
      blocks.push(
        `<pre class="lib-md-pre"><code class="lib-md-code"${langAttr}>${escapeHtml(codeLines.join("\n"))}</code></pre>`,
      );
      continue;
    }

    // ATX Heading (# to ######)
    const headingMatch = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      blocks.push(`<h${level} class="lib-md-h${level}">${renderInline(headingMatch[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (isHorizontalRule(line)) {
      blocks.push('<hr class="lib-md-hr" />');
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push(
        `<blockquote class="lib-md-blockquote">${quoteLines.map((l) => renderInline(l)).join("<br />")}</blockquote>`,
      );
      continue;
    }

    // GFM Pipe Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = parseTableCells(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
        bodyRows.push(parseTableCells(lines[i]));
        i += 1;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead>`;
      const tbody =
        bodyRows.length > 0
          ? `<tbody>${bodyRows
              .map(
                (row) =>
                  `<tr>${headers
                    .map((_, idx) => `<td>${renderInline(row[idx] ?? "")}</td>`)
                    .join("")}</tr>`,
              )
              .join("")}</tbody>`
          : "";
      blocks.push(`<div class="lib-md-table-wrap"><table class="lib-md-table">${thead}${tbody}</table></div>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
        i += 1;
      }
      blocks.push(
        `<ul class="lib-md-list">${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i += 1;
      }
      blocks.push(
        `<ol class="lib-md-list lib-md-list-ordered">${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ol>`,
      );
      continue;
    }

    // Paragraph (collect consecutive non-special lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^\s*```/.test(lines[i]) &&
      !/^\s*#{1,6}\s+/.test(lines[i]) &&
      !isHorizontalRule(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(`<p class="lib-md-p">${paraLines.map((l) => renderInline(l)).join("<br />")}</p>`);
  }

  return blocks.join("\n");
}
