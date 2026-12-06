# Tern site: design

**Idea: sea glass at night.** A tern is a seabird that crosses open water on very little. The page is a
dark sea; panels are frosted sea glass over it; amber is the lighthouse, used for the one action that
matters and for the bird. Dark only, by choice: glass reads as glass only against the night.

## Colour

| Token | Hex | Use |
|---|---|---|
| `--night` | `#04100d` | page ground |
| `--glass` | `rgba(16, 48, 39, 0.42)` | panels, with `backdrop-filter: blur(14px)` |
| `--edge` | `rgba(140, 230, 195, 0.16)` | panel borders and table rules |
| `--foam` | `#e8f3ee` | text and headings |
| `--mist` | `#9bb8ad` | secondary text (contrast 8.4:1 on night) |
| `--sea` | `#5ec9a0` | marks, links, success; the same green as the terminal interface |
| `--deep` | `#2e8a68` | the sea lines in the logo and the hero |
| `--lamp` | `#f0b43c` | primary action, the tern, focus ring; nowhere decorative |
| `--coral` | `#ff6b5b` | errors in the terminal replay only |

## Type

- **Schibsted Grotesk** 700 for headings, tight tracking at display sizes.
- **Geist** 400/500 for body, 17px / 1.6, measure under 70 characters.
- **Geist Mono** for commands, the terminal replay and numbers in tables.
- Sentence case everywhere. No eyebrow labels, no all-caps.

## The one memorable thing

The hero's glass terminal replays a recorded Tern session, cast by `--record`, with its colours and the
tern flying over the status line. The page says what drove it. With reduced motion it shows the final
frame and does not animate.

## Writing

Plain and specific. Every number is either measured by Tern's own tests or links to its source.
Results that do not exist yet say "not measured yet".
