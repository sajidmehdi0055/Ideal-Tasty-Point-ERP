# Phase P1 — Notifications design

Date: 2026-12-09. Author: Architect / Database (design only, no code). Branch: `feat/notifications-design`.
Status: **DRAFT — work in progress.** Sections are filled one by one.

Owner decisions this design follows: [ADR-0020](../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md) D-02, D-03 and the update table (Q-040 to Q-042). PROPOSED items are marked and need the owner's confirmation.

## Outline

1. Scope and sources
2. Event model (tables, recipients, privacy, dedupe, retention, action audit)
3. Delivery (live channel, phone push, later WhatsApp / SMS adapter)
4. Actions from a notification
5. Escalation (PROPOSED)
6. First events and producer hooks (transactional outbox)
7. Offline constraints for P4 (local server)
8. API contract
9. Screens
10. Permission codes
11. Migration plan
12. Risks
13. Slice plan and acceptance criteria
14. Owner questions
