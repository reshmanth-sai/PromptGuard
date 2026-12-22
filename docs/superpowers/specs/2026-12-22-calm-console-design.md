# Calm console redesign: design

**Approved:** 2026-12-22, from the clickable preview.

## Why
The console puts four tools, telemetry, a red team panel and the whole ledger on one near-black page. It has 15 menu items that mostly repeat each other, dropdowns that do nothing, and typed-in statistics. A security product should feel calm and be believable.

## Goals
- One clear answer per check, with reasons a click away.
- Four pages: Home, Check, Activity, Test. Settings in a panel.
- Every working feature keeps working. Every number shown is real.
- Smooth motion that explains the check, never decorates it.
- Works on phones, with a keyboard, in light and dark, and with reduced motion.

## Not included
No backend or API change, no framework, no build step, no new package.

## Approaches considered
| Approach | Trade-off |
|---|---|
| Recolour the page | Quick, but the clutter stays |
| Move to React | A build step and a rewrite, with nothing a visitor would notice |
| **Rebuild `web/` in plain HTML, CSS and JS (chosen)** | Larger diff in three files, no new moving parts |

## Look
- Mist background, ink-teal text, one teal accent. Muted red appears only when something is stopped.
- Albert Sans and a few Phosphor icons, both served from `web/` so the console calls no outside service.
- Light by default. Dark and "match device" are in Settings.
- Signature: a bead sinks through five layers of water, one per screening layer, and rests on "Your AI" or on the layer that stopped it.

## Where each feature goes
| Today | New home |
|---|---|
| Instruction screening, presets, pipeline, risk score, de-obfuscation, self-hardening notice | Check > Text ("Why?" holds the detail) |
| Document scan, prompt lists | Check > Documents |
| Gmail inbox scan | Check > Email |
| Tool enclave, Gmail outbound actions, operator signature | Check > Tool actions, as one form |
| Ledger, integrity check, forensic report | Activity |
| Red team wave, mutators, tamper and repair demo | Test |
| Policy posture, decoy, theme | Settings |
| Cmd+K palette | Kept, also in the footer |
| Typed-in statistics | Replaced with ledger totals |
| Model, Context and Policy dropdowns, locked checkboxes | Removed: they were never connected |

## Rules
- Nothing is sent to the server until a person asks. Loading a page never writes to the ledger.
- All text from the server, files or emails is escaped or set as text.
- Errors appear beside the action and say what to do next. No `alert` or `prompt`.
- Animate only `transform` and `opacity`. No loops.

## Corrections made along the way
- Signed `set_risk_threshold` requests were always refused, because the page signed `{tool, amount}` while the enclave checks `{tool, params}`.
- "Restore / Repair" re-seals an altered record; it does not bring the original back. The page now says so and asks first.
