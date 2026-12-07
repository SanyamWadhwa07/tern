// A small full-screen renderer. A frame is a list of strings with colour codes, one per row. Only rows
// that changed since the last frame are written, inside a synchronized update, so nothing flickers.
import { stripVTControlCharacters } from "node:util";
import type { Theme } from "./themes.ts";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const WIDE = /\p{Emoji_Presentation}|️|[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦\u{20000}-\u{3FFFD}]/u;
const ASCII = /^[\x20-\x7e]*$/;
const cellsOf = (g: string) => (WIDE.test(g) ? 2 : /^\p{M}/u.test(g) ? 0 : 1);

/** How many terminal cells a string takes, colour codes not counted. */
export function width(s: string): number {
  const text = stripVTControlCharacters(s);
  if (ASCII.test(text)) return text.length;
  let n = 0;
  for (const { segment } of graphemes.segment(text)) n += cellsOf(segment);
  return n;
}

/** Cuts or pads a string to exactly `cells`, keeping its colour codes. A cut ends in "…". */
export function fit(s: string, cells: number): string {
  if (cells <= 0) return "";
  const w = width(s);
  if (w <= cells) return s + " ".repeat(cells - w);
  let out = "";
  let used = 0;
  for (const part of s.split(/(\x1b\[[\d;]*m)/)) {
    if (part.startsWith("\x1b[")) out += part; // also after the cut, so every colour is closed
    else if (used < cells)
      for (const { segment } of graphemes.segment(part)) {
        const n = cellsOf(segment);
        if (used + n > cells - 1) {
          out += "…" + " ".repeat(cells - 1 - used);
          used = cells;
          break;
        }
        out += segment;
        used += n;
      }
  }
  return out;
}

/** Left and right text on one row, the right one kept whole. */
export const spread = (left: string, right: string, cells: number): string => fit(left, cells - width(right)) + right;

/** Plain text broken at spaces to rows of at most `cells`. */
export function wrap(text: string, cells: number): string[] {
  const rows: string[] = [];
  for (const para of text.replace(/\t/g, "  ").split("\n")) {
    let row = "";
    for (const word of para.split(/(?<= )/)) {
      if (row && width(row + word.trimEnd()) > cells) rows.push(row.trimEnd()), (row = "");
      row += word;
      while (width(row.trimEnd()) > cells) rows.push(row.slice(0, cells)), (row = row.slice(cells));
    }
    rows.push(row.trimEnd());
  }
  return rows;
}

export class Screen {
  private out: NodeJS.WriteStream;
  private last: string[] = [];
  theme: Theme;

  constructor(out: NodeJS.WriteStream, theme: Theme) {
    this.out = out;
    this.theme = theme;
  }

  start() {
    this.out.write("\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[?2004h"); // second screen, no cursor, no line wrap, pastes marked as such
  }

  stop() {
    this.out.write(`\x1b[0m\x1b]111\x07\x1b[?2004l\x1b[?7h\x1b[?25h\x1b[?1049l`);
  }

  /** Draw everything again: after a resize or a theme change. */
  reset() {
    this.last = [];
  }

  /** The window's own background, so the margin around the text matches the theme. stop() puts it back. */
  private margin() {
    this.out.write(this.theme.bg ? `\x1b]11;${this.theme.bg}\x07` : "\x1b]111\x07");
  }

  /** Writes the rows that changed and returns what it wrote. */
  draw(rows: string[]): string {
    const { base, fg } = this.theme;
    if (!this.last.length) this.margin();
    let changed = "";
    rows.forEach((row, i) => {
      if (row === this.last[i]) return;
      // "Back to the default colour" means the theme's colour, not the terminal's.
      changed += `\x1b[${i + 1};1H\x1b[0m${base}${row.replaceAll("\x1b[39m", fg)}\x1b[0m`;
    });
    this.last = rows;
    if (!changed) return "";
    const frame = `\x1b[?2026h${changed}\x1b[?2026l`;
    this.out.write(frame);
    return frame;
  }
}
