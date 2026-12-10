# ADR-0022: Local server first — the ERP runs on one restaurant PC; hosting (VPS) later

Date: 2026-12-10
Status: **APPROVED (owner decisions)**; the technical approach is the Master's proposal.
Source: owner in the Claude chat, 2026-12-10, Asia/Karachi 11:11–11:20:
- "mery pass ups laga hua ha" (a UPS is already installed).
- "filhal ham is ko local pc pr chalen gy bd ma online vps pr shift kr den gay mukammal hony pr" — for now the ERP runs on a local PC; it moves to an online VPS once complete.
- Which computer: "Restaurant ka alag PC"; "resturent ma 10 pc hain in ma say ik ko server bna len gay" — the restaurant has 10 PCs; one becomes the server, the others (and staff devices on the restaurant network) open the ERP in a browser.
- Hostinger: the owner has Hostinger website hosting (plan unknown). Website hosting cannot run the ERP (PostgreSQL is VPS-only at Hostinger; Node apps there are stopped when idle); it can host the restaurant website later.

## D-01 Where the ERP runs now

- One restaurant PC is the **ERP server** (on the UPS, always on, fixed LAN address). It runs PostgreSQL, the API (with the notifications worker) and serves the built frontend.
- The other PCs, and phones / tablets on the restaurant WiFi, open the ERP in a browser at the server's LAN address. Nothing is installed on them.
- No internet access to the ERP from outside the restaurant in this phase (no port forwarding).

## D-02 What this changes in the plan (ADR-0020)

- ADR-0020 D-02 (hosted server + local server with sync) stays the target; this ADR moves the **hosted part later**: P3 (hosting) and P4 (sync) wait until the owner says the ERP is complete enough to go online. The local server built now is the same stack, so moving to a VPS later is a copy + restore, not a rewrite.
- **Works on the LAN now:** everything built so far, including live screens and in-app notifications (bell, approve inside the app).
- **Waits for HTTPS hosting:** phone push when the app is closed and lock-screen Approve (P1b is built and tested with stubs; real phones need HTTPS), installable phone app, access from outside the restaurant, customer website / app.
- Backups: the existing backup scripts run nightly on the server PC to a second disk / USB; a weekly copy goes off-site (owner's choice of USB taken home or a cloud folder; Q-022 remains open for the details).

## D-03 Next work

1. Local server installation package for Windows (install, start on boot, LAN access, nightly backup task, health check, update from a bundle, restore guide), with owner approval before anything is installed on a restaurant PC.
2. Store pilot on the local server.
3. P3 / P4 when the owner decides to go online.

## Open: plain HTTP on the restaurant network — owner acceptance pending

Raised by the security review of the installation package (2026-12-10). **Not decided yet; the Master asks the owner.**

- On the LAN the ERP is served over plain `http://` (D-01, ADR-0014 `AUTH_COOKIE_SECURE=false`). Every password, session token and page travels unencrypted: anyone on the same network can capture an Owner login or alter pages.
- Until HTTPS, the protection is the network itself. Requirements proposed in [LOCAL-SERVER.md section 4](../engineering/LOCAL-SERVER.md): guest / customer WiFi separate from the ERP network, WPA2 or WPA3 with a staff-only password, changed router admin password, no port forwarding.
- HTTPS later: with the VPS (D-02), or earlier on the LAN with a local certificate authority (a separate task needing owner approval).
- The owner's acceptance of this risk for the pilot period (or the choice of LAN HTTPS first) is to be recorded here when given.

## Update 2026-12-10: customers are not given WiFi

- Asked: "customers aur staff ka WiFi alag hai ya ek hi?" Owner's answer, 2026-12-10: "Customers ko WiFi nahi dete" — customers are not given WiFi.
- Effect on the plain-HTTP risk above: Master's reading: customers are not given the WiFi password, so normally only staff devices join. The risk is smaller, not gone: any device or person that has the staff WiFi password can still read or change plain-HTTP traffic. The other network requirements (WPA2 / WPA3, staff-only password, router admin password changed, no port forwarding) still apply.
- **The owner's acceptance of the plain-HTTP risk is still pending.** This answer is a fact about the network, not that acceptance.
