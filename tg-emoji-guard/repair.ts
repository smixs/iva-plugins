const TG_OPEN_PREFIX_RE = /^<tg-emoji(?=[\s>/]|$)/i;
const TG_OPEN_VALID_RE = /^<tg-emoji emoji-id="([0-9]+)">/;
const TG_CLOSE_VALID_RE = /^<\/tg-emoji>/;
const TG_CLOSE_ANY_RE = /^<\/tg-emoji\s*>/i;
const VERBATIM_OPEN_RE = /^<(code|pre)(?=[\s>])[^>]*>/i;

const EXTENDED_PICTOGRAPHIC_RE = /\p{Extended_Pictographic}/u;
const REGIONAL_INDICATOR_RE = /\p{Regional_Indicator}/u;
const KEYCAP_RE = /\u20e3/u;

type Grapheme = {
  readonly text: string;
  readonly index: number;
};

function graphemesOf(text: string): Grapheme[] {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segmenter.segment(text), (part) => ({
    text: part.segment,
    index: part.index,
  }));
}

function graphemeAt(graphemes: readonly Grapheme[], index: number): Grapheme | null {
  for (const grapheme of graphemes) {
    if (grapheme.index === index) return grapheme;
    if (grapheme.index > index) return null;
  }
  return null;
}

function isEmojiGrapheme(grapheme: string): boolean {
  return (
    EXTENDED_PICTOGRAPHIC_RE.test(grapheme) ||
    REGIONAL_INDICATOR_RE.test(grapheme) ||
    KEYCAP_RE.test(grapheme)
  );
}

function isLineStart(text: string, index: number): boolean {
  return index === 0 || text[index - 1] === "\n";
}

function lineEnd(text: string, index: number): number {
  const newline = text.indexOf("\n", index);
  return newline === -1 ? text.length : newline + 1;
}

function fencedCodeEnd(text: string, start: number): number {
  if (!isLineStart(text, start)) return 0;
  const firstEnd = lineEnd(text, start);
  const first = text.slice(start, firstEnd);
  const open = /^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)/.exec(first);
  if (!open) return 0;

  const marker = open[1][0];
  const markerLength = open[1].length;
  const closeRe = new RegExp(
    `^ {0,3}${marker}{${markerLength},}[ \\t]*(?:\\r?\\n|$)`,
  );
  let pos = firstEnd;
  while (pos < text.length) {
    const end = lineEnd(text, pos);
    if (closeRe.test(text.slice(pos, end))) return end;
    pos = end;
  }
  return pos;
}

function inlineCodeEnd(text: string, start: number): number {
  let tickCount = 0;
  while (text[start + tickCount] === "`") tickCount++;
  if (tickCount === 0) return 0;

  const ticks = "`".repeat(tickCount);
  let pos = start + tickCount;
  for (;;) {
    const found = text.indexOf(ticks, pos);
    if (found === -1) return 0;
    const before = found === 0 ? "" : text[found - 1];
    const after = text[found + tickCount] ?? "";
    if (before !== "`" && after !== "`") return found + tickCount;
    pos = found + 1;
  }
}

function quotedHtmlOpenEnd(text: string, start: number): number {
  if (!/^<[A-Za-z][A-Za-z0-9-]*/.test(text.slice(start, start + 80))) return 0;
  let quote: string | null = null;
  for (let pos = start + 1; pos < text.length; pos++) {
    const ch = text[pos];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "\"" || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ">") return pos + 1;
  }
  return 0;
}

function verbatimHtmlEnd(text: string, start: number): number {
  const open = VERBATIM_OPEN_RE.exec(text.slice(start));
  if (!open) return 0;
  const tag = open[1].toLowerCase();
  const closeRe = new RegExp(`</${tag}\\s*>`, "ig");
  closeRe.lastIndex = start + open[0].length;
  const close = closeRe.exec(text);
  return close ? close.index + close[0].length : text.length;
}

type TgEmojiOpenScan = {
  readonly end: number;
  readonly closed: boolean;
};

function horizontalSpaceEnd(text: string, index: number): number {
  let pos = index;
  while (text[pos] === " " || text[pos] === "\t") pos++;
  return pos;
}

/**
 * Scan only tag-shaped input after `<tg-emoji`.
 *
 * The scanner consumes the tag name, whitespace and attribute-shaped fragments.
 * It stops before the first character that cannot belong to an opening tag. This
 * distinction matters when a model forgets `>`: the raw markup is stripped, but
 * the emoji and words that were never markup stay in the message.
 */
function scanTgEmojiOpen(text: string, start: number): TgEmojiOpenScan | null {
  const prefix = TG_OPEN_PREFIX_RE.exec(text.slice(start));
  if (!prefix) return null;

  let pos = start + prefix[0].length;
  if (text[pos] === "/") pos++;

  while (pos < text.length) {
    const ch = text[pos];
    if (ch === ">") return { end: pos + 1, closed: true };
    if (ch === "\n" || ch === "\r" || ch === "<") {
      return { end: pos, closed: false };
    }
    if (ch === " " || ch === "\t") {
      pos++;
      continue;
    }
    if (ch === "/") {
      pos++;
      continue;
    }
    if (!/[A-Za-z_:]/u.test(ch)) return { end: pos, closed: false };

    pos++;
    while (pos < text.length && /[A-Za-z0-9_.:-]/u.test(text[pos])) pos++;
    pos = horizontalSpaceEnd(text, pos);
    if (text[pos] !== "=") continue;

    pos++;
    pos = horizontalSpaceEnd(text, pos);
    const quote = text[pos];
    if (quote === "\"" || quote === "'") {
      pos++;
      while (pos < text.length && text[pos] !== quote) {
        if (text[pos] === "\n" || text[pos] === "\r" || text[pos] === "<") {
          return { end: pos, closed: false };
        }
        pos++;
      }
      if (pos >= text.length) return { end: pos, closed: false };
      pos++;
      continue;
    }

    const valueStart = pos;
    while (
      pos < text.length &&
      text[pos] !== " " &&
      text[pos] !== "\t" &&
      text[pos] !== "\n" &&
      text[pos] !== "\r" &&
      text[pos] !== "<" &&
      text[pos] !== ">"
    ) {
      pos++;
    }
    if (pos === valueStart) return { end: pos, closed: false };
  }

  return { end: pos, closed: false };
}

function protectedElementEnd(text: string, start: number, tag: string): number {
  const openRe = new RegExp(`^<${tag}(?=[\\s>/])`, "i");
  if (!openRe.test(text.slice(start, start + tag.length + 2))) return 0;
  const openEnd = quotedHtmlOpenEnd(text, start);
  if (!openEnd) return 0;
  const closeRe = new RegExp(`</${tag}\\s*>`, "ig");
  closeRe.lastIndex = openEnd;
  const close = closeRe.exec(text);
  return close ? close.index + close[0].length : 0;
}

function protectedMarkupEnd(text: string, start: number): number {
  for (const tag of ["tg-button-row", "tg-button", "tg-widget"]) {
    const end = protectedElementEnd(text, start, tag);
    if (end) return end;
  }
  return 0;
}

function repairInner(input: string): string {
  if (!input.toLowerCase().includes("tg-emoji")) return input;

  const graphemes = graphemesOf(input);
  let out = "";
  let pos = 0;

  while (pos < input.length) {
    const fenceEnd = fencedCodeEnd(input, pos);
    if (fenceEnd) {
      out += input.slice(pos, fenceEnd);
      pos = fenceEnd;
      continue;
    }

    if (input[pos] === "`") {
      const codeEnd = inlineCodeEnd(input, pos);
      if (codeEnd) {
        out += input.slice(pos, codeEnd);
        pos = codeEnd;
      } else {
        out += input[pos];
        pos++;
      }
      continue;
    }

    const verbatimEnd = verbatimHtmlEnd(input, pos);
    if (verbatimEnd) {
      out += input.slice(pos, verbatimEnd);
      pos = verbatimEnd;
      continue;
    }

    const protectedEnd = protectedMarkupEnd(input, pos);
    if (protectedEnd) {
      out += input.slice(pos, protectedEnd);
      pos = protectedEnd;
      continue;
    }

    const openScan = scanTgEmojiOpen(input, pos);
    if (openScan) {
      const openRaw = input.slice(pos, openScan.end);
      const valid =
        openScan.closed && TG_OPEN_VALID_RE.exec(openRaw)?.[0] === openRaw
          ? TG_OPEN_VALID_RE.exec(openRaw)
          : null;
      const afterOpen = openScan.end;
      if (!openScan.closed || !valid) {
        pos = afterOpen;
        continue;
      }

      const grapheme = graphemeAt(graphemes, afterOpen);
      if (!grapheme || !isEmojiGrapheme(grapheme.text)) {
        pos = afterOpen;
        continue;
      }

      let next = afterOpen + grapheme.text.length;
      const close = TG_CLOSE_VALID_RE.exec(input.slice(next));
      out += openRaw + grapheme.text;
      if (close) {
        out += close[0];
        next += close[0].length;
      } else {
        out += "</tg-emoji>";
      }
      pos = next;
      continue;
    }

    const strayClose = TG_CLOSE_ANY_RE.exec(input.slice(pos));
    if (strayClose) {
      pos += strayClose[0].length;
      continue;
    }

    const otherOpenEnd = quotedHtmlOpenEnd(input, pos);
    if (otherOpenEnd) {
      out += input.slice(pos, otherOpenEnd);
      pos = otherOpenEnd;
      continue;
    }

    out += input[pos];
    pos++;
  }

  return out;
}

/**
 * Close unclosed Telegram custom-emoji tags after exactly one emoji grapheme.
 *
 * The function is deliberately conservative: valid input is copied byte for byte,
 * fenced/inline code and <code>/<pre> are verbatim, and ambiguous raw tg-emoji
 * markup is removed rather than reinterpreted. It never throws; if the runtime
 * lacks the standard grapheme segmenter or an internal invariant breaks, the
 * caller receives the original text.
 */
export function repairTgEmojiTags(input: unknown): string {
  const text = String(input);
  try {
    return repairInner(text);
  } catch {
    return text;
  }
}

export const __testing = {
  graphemesOf,
  isEmojiGrapheme,
};
