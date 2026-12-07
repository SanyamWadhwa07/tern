// Colours for the control center. A palette has the same shape as the line interface's, so both draw
// tool results and diffs with the same code.
import { truecolor, type Palette } from "../ui.ts";

type Hex = `#${string}`;
export type Theme = { name: string; bg?: string; base: string; fg: string; c: Palette; picked: (s: string) => string };

const channels = (hex: Hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** The nearest of the 256 standard colours, for terminals without 24-bit colour. */
function nearest(hex: Hex): number {
  const [r, g, b] = channels(hex);
  if (Math.max(r, g, b) - Math.min(r, g, b) < 10) return r < 8 ? 16 : r > 248 ? 231 : 232 + Math.min(23, Math.round((r - 8) / 10));
  const step = (v: number) => (v < 48 ? 0 : v < 115 ? 1 : Math.floor((v - 35) / 40));
  return 16 + 36 * step(r) + 6 * step(g) + step(b);
}
const code = (layer: 38 | 48, hex: Hex) => (truecolor ? `\x1b[${layer};2;${channels(hex).join(";")}m` : `\x1b[${layer};5;${nearest(hex)}m`);
const fg = (hex: Hex) => (s: string) => `${code(38, hex)}${s}\x1b[39m`;

type Colours = { bg?: Hex; text?: Hex; pickedBg?: Hex; good: Hex; line: Hex; accent: Hex; bad: Hex; quiet: Hex };
function theme(name: string, k: Colours): Theme {
  const background = k.bg ? code(48, k.bg) : "\x1b[49m";
  return {
    name,
    bg: k.bg,
    base: (k.bg ? background : "") + (k.text ? code(38, k.text) : ""),
    fg: k.text ? code(38, k.text) : "\x1b[39m",
    c: { sea: fg(k.good), deep: fg(k.line), amber: fg(k.accent), coral: fg(k.bad), dim: fg(k.quiet), bold: (s) => `\x1b[1m${s}\x1b[22m` },
    picked: k.pickedBg ? (s) => `${code(48, k.pickedBg!)}${s}${background}` : String,
  };
}

export const THEMES = {
  lighthouse: theme("Lighthouse", { bg: "#071511", text: "#d5e6dd", pickedBg: "#0f2a21", good: "#5ec9a0", line: "#24584a", accent: "#f0b43c", bad: "#ff7a6b", quiet: "#7d9c90" }),
  // No background at all, so a transparent terminal stays transparent.
  glass: theme("Sea glass", { good: "#5ec9a0", line: "#2e8a68", accent: "#f0b43c", bad: "#ff6b5b", quiet: "#86a097" }),
  ice: theme("Ice", { bg: "#0b0d10", text: "#dde3ea", pickedBg: "#171d25", good: "#9ecbff", line: "#2c3642", accent: "#ffffff", bad: "#ff5a5a", quiet: "#7f8b99" }),
  chart: theme("Sea chart", { bg: "#edf3f0", text: "#10241d", pickedBg: "#d8e6df", good: "#0b6b47", line: "#9dbbae", accent: "#8f5600", bad: "#b3261e", quiet: "#567067" }),
};
export type ThemeId = keyof typeof THEMES;
