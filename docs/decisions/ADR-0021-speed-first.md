# ADR-0021: Speed first — fastest data and notifications, screens update only what changed

Date: 2026-12-09
Status: **APPROVED (owner instruction)**; the targets and techniques below are the Master's technical proposal to carry it out, binding for every slice from now on.
Source: owner in the Claude chat, 2026-12-09, Asia/Karachi 18:48: "hamne data ko tez tareen transfer karna hai. Notification bhi fastest tareen raasta … screenen bhi poori load na hon. Jo data badle wahi screen pe load ho … jo possible scenario ho sakta hai data ko load karne ka, wo hamne karna hai."

## D-01 Rules for every screen and API (all agents)

1. **Never reload a whole screen for a change.** A save updates only the affected row / card from the response. Other users' changes arrive as small live events (D-02) and update only the rows they concern.
2. **One request per screen view where possible.** List and detail answers carry the display fields the screen needs (names, codes, units), not only ids that force more requests. Large lists are paged and filtered on the server; search runs on the server.
3. **Send little.** Responses carry only what the screen shows; compression (gzip / brotli) at the web server; master data (units, brands, locations, permissions) cached in the browser and refreshed by version / ETag or live event, not refetched on every screen.
4. **Load little code.** Each screen's code loads when the screen is opened (route code splitting); the first screen after login must be fast on a mid-range phone.
5. **Feel instant.** Buttons respond at once (pending state, optimistic update where safe, never for money or approvals until the server confirms); no blocking spinners for background refreshes.
6. **Fast database.** Every list / filter / join has a matching index; queries are measured; no query per row (N+1).
7. **Nearest server.** Inside the restaurant, apps talk to the local server over WiFi (ADR-0020 D-02); the hosted server serves outside apps.

## D-02 One live channel

The notifications live channel (P1, SSE) also carries **data-change events** (entity type, id, version, branch, minimal fields), filtered by the same permission and scope rules as the APIs (Kitchen scope, blind count, stock.view). Screens subscribe to what they show and patch rows in place; after a reconnect they catch up from the last event id.

## D-03 Targets (measured, checked by QA)

| What | Target |
|---|---|
| Notification / live update reaching an open app on the restaurant WiFi | under 1 second |
| Phone push (app closed, internet up) | a few seconds (phone-system dependent) |
| API answer for normal screens, inside the restaurant | under 200 ms (95% of requests) |
| A save showing on screen | under 300 ms after tap on the restaurant WiFi |
| First screen after login on a mid-range phone, warm cache | under 2 seconds |

QA measures these on every slice that touches them and reports misses as findings.

## D-04 Order of work

1. Performance audit of what exists (bundle size, requests per screen, slow queries, missing indexes, list endpoints that return only ids, missing paging) → a fix plan.
2. Fixes that do not depend on P1: list endpoints with display fields and paging, code splitting, browser cache for master data, indexes.
3. With P1a (SSE): data-change events and in-place row updates on the busiest screens (transfers, demands, counts, minus stock), then everywhere.
