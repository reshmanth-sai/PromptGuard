# Design System: PromptGuard Decision Security Console

## 1. Visual Theme & Atmosphere

A signals-room console, not a marketing dashboard: warm-dark and clinical, built for
someone watching a stream of decisions and needing to spot the one that's wrong in
under a second. The reference point is an analog instrument panel re-drawn for a
screen — phosphor-amber readouts on a warm charcoal ground, not the cold blue-on-navy
"fintech at night" look every AI-generated security dashboard defaults to. Nothing
glows. Nothing is centered for its own sake. Density is high (8/10) because the
content is genuinely dense — ledger hashes, layer scores, invariant checks — but the
type scale and hairline structure keep it legible rather than cramped. Variance is
moderate-high (6/10): an asymmetric sidebar + content split, never a symmetric grid
of equal cards. Motion is restrained (3/10) — this is instrumentation, not a product
tour; animation exists only to confirm cause and effect (a row updates, a chain
re-verifies), never to perform.

## 2. Color Palette & Roles

- **Instrument Black** (`#141210`) — primary background. Warm, not navy, not pure
  black — closer to an unlit control panel than a phone screen.
- **Panel Graphite** (`#1E1B18`) — raised surface for the sidebar and section
  separation; distinguished from the background by warmth, not by a border or shadow.
- **Signal Ink** (`#F3EFE7`) — primary text. A warm off-white, never pure `#FFFFFF`.
- **Instrument Dust** (`#948B7C`) — secondary/muted text: metadata, timestamps,
  helper copy.
- **Hairline** (`rgba(243,239,231,0.08)`) — the only structural divider in the
  system. No card borders, no drop shadows — sections are separated by this line and
  by the Instrument Black / Panel Graphite tone shift alone.
- **Phosphor Amber** (`#C97C3D`) — the single accent. Desaturated copper-amber, not a
  saturated brand orange: used for the active nav item, focus rings, primary buttons,
  and the risk-meter needle. Nothing else on the page competes with it for attention.
- **Verified Moss** (`#7A9B74`) — semantic success/allow. Desaturated, not a
  saturated "go" green.
- **Breach Clay** (`#B8564F`) — semantic danger/block. A muted brick red, not a
  siren red — reads as serious without shouting.

Exactly one accent (Phosphor Amber). Success/danger are semantic states, not
accents, and never compete with the amber for the eye. No purple, no neon, no
saturated primary blue — the "trustworthy fintech navy" look is banned here
precisely because it's as overused as the purple AI glow.

## 3. Typography Rules

- **Display & body:** `Geist` — a controlled, slightly technical grotesque with real
  character, used at a track-tight, restrained scale. Headings gain hierarchy from
  weight (500/600) and the Signal Ink / Instrument Dust color split, never from
  oversized display sizes.
- **Data & mono:** `Geist Mono` — every number, hash, score, timestamp, and latency
  value is set in mono with tabular figures, full stop. This is the detail that
  makes a security console read as instrumentation instead of a web page.
- **Banned:** Inter (the default "safe" AI choice), any generic serif (Times New
  Roman, Georgia, Garamond) — this is a dashboard, serif has no role here at all.

## 4. Component Stylings

- **Buttons:** flat fills, no outer glow. Primary action uses Phosphor Amber fill
  with dark text on top (never white-on-amber — the contrast reads chalky). Active
  state is a 1px downward translate, not a scale or shadow change. Secondary actions
  are ghost/outline in Instrument Dust, never a second competing color.
- **Cards: none.** At this density, cards read as an AI-bento default. Every section
  is separated by a hairline top border and a slight tone shift between Instrument
  Black and Panel Graphite — elevation is expressed through warmth, not through
  boxes with shadows.
- **Tables/ledger rows:** border-top dividers only, right-aligned mono figures,
  a persistent left accent bar (2px, Phosphor Amber) on the active/selected row only
  — this is the one place a rounded or colored accent is allowed, and it's earned by
  meaning (this row is selected) rather than decoration.
- **Risk meter:** a single horizontal track with tick marks at the policy thresholds
  and a filled bar in the semantic state color (moss/amber/clay depending on band) —
  not a circular gauge, not a gradient fill.
- **Inputs:** label above, mono value display, focus ring in Phosphor Amber at 2px.
  No floating labels, no placeholder-as-label.
- **Loading states:** a single thin indeterminate bar in Phosphor Amber along the
  active row's top hairline — no spinners, no skeleton shimmer (the data volume here
  doesn't warrant it; a screening call resolves in single-digit milliseconds).

## 5. Layout Principles

Sidebar (fixed, Panel Graphite) + main content (Instrument Black), never a
symmetric multi-column card grid. Section order within main content follows
reading priority — verdict first, meter second, pipeline trace third, ledger last
— not a bento arrangement of equal-weight blocks. Max content width constrained
(~960px) even on wide monitors so the mono columns stay aligned and readable;
excess width becomes margin, not stretched content. Wide tables (the ledger) get
their own horizontal-scroll container — the page itself never scrolls sideways.

## 6. Motion & Interaction

Deliberately quiet. State changes (a new ledger row, a verdict update) fade/slide
in over 150-200ms with a simple ease-out — no spring bounce, no stagger theatrics.
The one perpetual micro-interaction in the whole system is the risk-meter fill
transition when a new score lands, because that's the one moment where motion
actually communicates something (the score moving from its old position to its
new one). Everything else is static once rendered. `prefers-reduced-motion`
disables even that.

## 7. Anti-Patterns (Banned)

- No Inter, no default system-font fallback presented as a real choice
- No purple, no neon glow, no saturated "trustworthy blue" fintech navy
- No pure black (`#000000`) or pure white (`#FFFFFF`) text/background
- No card grids, no bento layout, no three-equal-column feature rows
- No drop shadows, no glassmorphism, no gradient text
- No emoji anywhere, no circular spinners
- No centered hero-style treatment for a dashboard screen
- No AI copywriting clichés in labels ("Seamless," "Next-gen," "Unleash")
- No fake round numbers in sample data (e.g. "100.0%" for a 14-sample eval) —
  show the real, slightly imperfect figures the system actually produces
