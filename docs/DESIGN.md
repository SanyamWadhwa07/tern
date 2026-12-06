# Tern site: design

**Idea: the product is the page.** The hero is a real Tern session replaying in a terminal, under a
short monospace headline. Everything else is quiet: a near-black ground (paper in light mode), hairline
rules, green for marks and amber for the one action and the bird. Set after a survey of opencode,
Claude Code, Amp, Factory, Warp, Ghostty, Zed, Linear and others (December 2026).

## Colour

| Token | Dark (default) | Light | Use |
|---|---|---|---|
| `--bg` | `#0a0d0c` | `#f2f4f1` | page ground, flat |
| `--edge` | white 9% | ink 10% | hairlines, table rules, borders |
| `--ink` / `--text` | `#f3f6f4` / `#dfe6e2` | `#0f1412` / `#1c2320` | headings / body |
| `--muted` | `#9aa6a0` | `#56615c` | secondary text |
| `--green` | `#3ecf8e` | `#0b6b47` | marks and links; the terminal's sea-green |
| `--amber` | `#f0b43c` | `#9a6500` | Install button, the selected choice, the tern |
| `--term` | `#070a09` | `#0d1210` | terminal panes, dark in both themes |

Glass (blur) only on the sticky nav and the hero terminal. No gradients or colour blobs.

## Type

- **Geist Mono** 500 for h1 and h2, tracking -0.05em: the page reads like the terminal it sells.
- **Geist** 400/500 for body, 16.5px / 1.6.
- Sentence case. No eyebrow pills, no all-caps labels.

## Layout and motion

- Centred hero: headline, one sentence, the install command, Install and GitHub, then the terminal.
- Sections: a label column on the left, content on the right, hairline rows instead of card grids.
- Motion: the terminal replay (each wait shortened to about 1.5 s) and the catch widget, which cycles
  only while on screen and stops once the reader picks an example. Reduced motion shows final states.

## Writing

Plain and specific. Numbers are measured by Tern's own runs and tests, or link to their source.
No results table until the benchmark has run.
