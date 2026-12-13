# Brand

## The mark

An **open C that is also a clock face**, on a blue tile. The white ring is the schedule; the
hands are the job that runs on time; the green dot sitting in the opening of the ring is the
signal of a run that completed. The mark tells the product in one picture: recurring work,
on time, with a visible result.

The file is `docs-site/docs/_shared/assets/logo.svg`; it is also the favicon of the
documentation. Keep clear space around the mark of at least a quarter of its width. Do not
recolour, stretch or rotate it.

## Name and voice

- **Name:** CronForge. Cron is the schedule; the forge is where recurring work is shaped,
  checked and governed.
- **Category:** Enterprise automation and job orchestration.
- **Promise:** From recurring ERP scripts to hybrid cloud and on-prem workflows, on your own
  infrastructure.
- **Voice:** corporate and precise. Short sentences, explicit terms, no superlatives, no
  exclamation marks, no icons or emoji.

## Palette

| Name | Hex | Role | Contrast |
| --- | --- | --- | --- |
| Ink Navy | `#0B1B36` | Header and tabs in both schemes, headings | 17.2:1 with white |
| Deep Navy | `#162E57` | Interactive states on light surfaces | 13.4:1 on white |
| Forge Blue | `#1D4ED8` | Links and accent on light surfaces; the tile of the mark | 6.7:1 on white |
| Sky Blue | `#93C5FD` | Links and accent on dark surfaces | 10.1:1 on Night |
| Signal Green | `#34D399` | The dot of the mark; active tab and navigation item, on navy only | 8.9:1 on Ink Navy |
| Slate | `#475569` | Secondary text | 7.6:1 on white |
| Night | `#0A1628` | Dark backgrounds | |
| Paper | `#F8FAFC` | Light backgrounds | |

## Contrast

Ratios computed with the WCAG 2.1 formula. Text needs at least 4.5:1 (AA).

| Foreground | Background | Ratio | Use |
| --- | --- | --- | --- |
| White | Ink Navy | 17.2:1 | Header and tab text |
| White | Ink Navy with 12% white (`#28364E`) | 12.2:1 | Search field in the header |
| White at 70% (`#B6BBC3`) | Ink Navy | 8.9:1 | Inactive tabs |
| Deep Navy | White | 13.4:1 | Primary buttons in light |
| Forge Blue | White | 6.7:1 | Links and accent in light |
| Sky Blue | Night | 10.1:1 | Links and accent in dark |
| Signal Green | Ink Navy | 8.9:1 | Markers on the header and the navigation |
| Signal Green | White | 1.9:1 | Not for text |

Rules that follow from these numbers:

- Signal Green is never text on a light background. It appears only as a marker on navy: the
  active tab and the active navigation item.
- On light surfaces the accent and link colour is Forge Blue; on dark surfaces it is Sky Blue.
- The header and the tabs are Ink Navy in both schemes, with white text.

## Typography

- **Inter**, the font of the documentation theme: interface and documents.
- A monospaced font for code, identifiers and commands.

## Style

- The documentation follows the visual system shared with Wayloop, Fairmark and PLCLake: navy
  header and tabs, one accent per product, a centred landing hero, two-column feature cards.
- No icons, emoji or decorative symbols in the documentation and in the README; admonitions
  have a title and no icon.
- The values above are defined once in `docs-site/docs/_shared/stylesheets/extra.css`.
