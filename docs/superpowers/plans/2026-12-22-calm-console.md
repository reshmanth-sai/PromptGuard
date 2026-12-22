# Calm console redesign: plan

Design: [2026-12-22-calm-console-design.md](../specs/2026-12-22-calm-console-design.md). Branch: `redesign/calm-console`, stacked on `feat/ops-portal-upload` because it includes Document Scan.

- [ ] **1. Wording and logic.** `web/explain.js`: pure functions that turn server responses into plain answers, plus ledger paging, disguises and signing payloads. Tested in `src/web.test.ts`.
- [ ] **2. Pages.** `web/index.html`, `web/style.css`, self-hosted font and icons.
- [ ] **3. Behaviour.** `web/app.js`: routing, checks, documents, email, tool actions, activity, test, settings, quick jump.
- [ ] **4. Documents.** Rewrite `DESIGN.md`; update the console lines in `README.md`.
- [ ] **5. Verify.** `npm test`, `npm run build`, then a browser run of every feature against a separate copy of the server with its own ledger: desktop, phone, dark, reduced motion, admin key, server down. Then the web guidelines and motion reviews.
