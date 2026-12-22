# Design system: PromptGuard web console

These are the rules behind [`web/`](web/). The colours, sizes and motion live in `web/style.css`, and the wording lives in `web/explain.js`.

## The idea

PromptGuard should feel calm and in control, like still, deep water. An instruction is a small bead that sinks through five layers of checks. If it is safe, it reaches your AI at the bottom. If not, it stops at the layer that caught it.

The person using it wants one answer: is this safe? Every screen gives that answer first, in plain words. The reasons sit behind "Why?".

## Pages

| Page | Address | What it is for |
|---|---|---|
| Home | `#home` | Try one instruction, watch it pass the checks, see your totals |
| Check | `#check`, `#documents`, `#email`, `#tools` | Check text, files, a sample inbox or an action |
| Activity | `#activity` | Every decision, its report, and proof the record is unchanged |
| Test | `#test` | Attack PromptGuard on purpose |

Settings is a dialog, open from every page. Cmd or Ctrl + K jumps to anything.

## Colour

Each token holds a light and a dark value through `light-dark()`. Light is the default. People can choose dark or match their device in Settings.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#eef5f3` | `#0c1f24` | Page |
| `--panel` | `#fbfdfc` | `#122a30` | Fields, cards, dialogs |
| `--tint` | `#dcecea` | `#183840` | Chosen items, safe answers |
| `--line` | `#cbdeda` | `#24444b` | Dividers |
| `--edge` | `#6d8a86` | `#5c8086` | Field outlines |
| `--ink` | `#12343b` | `#e6f1ef` | Main text |
| `--soft` | `#466369` | `#a3bdbd` | Supporting text |
| `--teal` | `#1c6f6e` | `#7ccac2` | The one accent: buttons, links, focus |
| `--stop` | `#a0433f` | `#eda59f` | Stopped, and errors |
| `--stop-bg` | `#f7e7e4` | `#3a2527` | Behind a stopped answer |

`--water-0` to `--water-5` colour the layers from the surface to the bottom.

- Coral means stopped or wrong. Never use it as decoration.
- Colour never carries meaning alone. A word always goes with it.
- Text needs at least 4.5:1 contrast. Field outlines need 3:1.

## Type, shape and icons

- Albert Sans in weights 400 to 600, served from `web/fonts/`. Body text is 17px and nothing readable is under 14px.
- Reports use the system monospace font.
- Controls have 12px corners. Larger surfaces have 20px corners.
- Buttons and links people tap are at least 40px tall.
- Icons are Phosphor Regular, inlined in `index.html`.

## Motion

- The bead is the signature. It moves only when a check has a real answer, and it stops at the layer that decided.
- Pages, answers and dialogs rise 12px as they fade in, in half a second or less.
- Movement uses only `transform` and `opacity`. Nothing loops.
- With reduced motion on, everything appears in its final place.

## Words

- Say what happened, then what it means: "Stopped before it reached your AI".
- Use the everyday word: "record", not "ledger". "Seal", not "hash". Engine terms belong under "From the engine".
- Buttons name the action. The same action keeps the same name everywhere.
- Errors say what went wrong and what to do next, next to where it happened.
- Every number is real. Never show a sample figure as if it were live.

## Safety rules

- Opening a page never adds to the record. Only pressing a button does.
- Text from a check, file, email or record is untrusted. Escape it before it goes into the page.
- Anything that can't be undone asks first and says so.
- No inline event handlers and no requests to other sites. `src/web.test.ts` checks both.
