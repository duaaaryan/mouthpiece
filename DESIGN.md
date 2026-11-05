# Mouthpiece design standard

Mouthpiece is an instrument. It should feel like a piece of studio hardware, not a web
dashboard. Every rule here is checkable, and the ones marked **[auto]** fail `make check`.

## Sources

| Source | What we take from it |
| --- | --- |
| Dieter Rams, ten principles | As little design as possible. Remove anything that does no job. |
| Nielsen, usability heuristics | Show system status. Match real-world conventions. Let people undo. Prevent errors. |
| Jakob's Law | Producers already know DAWs, so tracks, a bar ruler, a playhead and M buttons work as they do there. |
| Refactoring UI | Hierarchy comes from size, weight and contrast before colour. |
| WCAG 2.2 AA | 4.5:1 text, 3:1 non-text, visible focus, 24px targets, nothing conveyed by colour alone. |

## Layout

1. One surface. The app is a single chassis divided by hairlines. No floating cards, no shadows,
   no stacked panels. **[auto: no box-shadow]** Claude's reply is the one exception: an inverted
   ink strip that rises from the dock, counts down in sixteen steps and leaves by itself.
2. One timeline. All four tracks share a bar ruler, one set of grid lines and one playhead, so a
   kick lines up with the note above it.
3. The loop is the hero. At 1280x800 the whole app fits with no page scroll. **[auto]**
4. Do things where they happen. You record on a track, not in a separate panel. Status appears in
   the lane it refers to.
5. The Mixer is one console. Strips are divided by hairlines, never boxed, and each one reads from
   name to EQ to dynamics to space to fader, the way a desk does.
6. The page itself never scrolls sideways at any width. A long loop scrolls inside the timeline,
   with track headers pinned. **[auto at 375px]**

## Colour has jobs

Colours come only from the tokens in `globals.css`. **[auto: no raw colours outside tokens]**

| Colour | Its one job |
| --- | --- |
| Red | Recording, and nothing else. A Record control is the only red thing at rest. |
| Track colours | Identify a track's notes. Never used on buttons or text labels of other things. |
| Ink | The one primary action, Play. Everything else is outlined. |
| Neutrals | Everything else. A slight blue bias toward aluminium, never warm. |

Light is the default, and dark is designed separately from `prefers-color-scheme`.

## Type

One family, Archivo, with contrast from its width axis: wide for the wordmark, condensed for
silk-screen labels, normal for reading. Sizes come from the scale 11, 13, 15, 22, 34.
**[auto: no raw font sizes]** Digits are always tabular.

## Space and shape

Spacing uses 4, 8, 12, 16, 24. **[auto: no raw padding, margin or gap]** Controls have a 3px
radius and notes 1px. Nothing is pill-shaped.

## Motion

Things only move in time with the music. The playhead tracks the transport. Loading is a one-bar,
16-step sequencer that runs at the loop's own tempo, and the timeline is swept while Claude listens.
Notes land on the grid as Claude writes them.
No spinners, skeletons or shimmer. With reduced motion the animation stops and the words remain.

## Copy

Sentence case. Verbs on buttons. Errors say what happened and what to do next. Use the words a
producer uses: bars, click, take, lane.

## Banned

- Warm cream or warm near-black with a coral or terracotta accent
- Accent bars or rails on rounded cards
- Pill chips, gradients for decoration, glassmorphism, emoji as icons
- Inter, Space Grotesk, JetBrains Mono as a personality
- A saturated button for every action
- Spinners, skeleton screens and shimmer
- Centred hero copy in a tool

Gradients are allowed only to draw the musical grid, because that is data and not decoration.

## Checks

`web/tests/design.test.ts` lints the CSS against this file. `web/e2e/design.spec.ts` runs axe
(WCAG 2.2 AA) in both themes, with the loop empty and full, and checks the viewport rules.
