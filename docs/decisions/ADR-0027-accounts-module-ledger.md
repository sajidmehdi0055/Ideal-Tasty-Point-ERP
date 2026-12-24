# ADR-0027: Accounts module with a double-entry ledger

Date: 2026-12-24
Status: **Proposed** (Architect, Mahir parity slice 10.1). It rests on the owner's answers of 2026-12-24 (PKQ-190). The Master marks it Accepted when slice 10.1 merges.
Source: ERP-ROADMAP section 4a Phase 10; contract [mahir-10.1-ledger-core-contract.md](../engineering/mahir-10.1-ledger-core-contract.md).

- **D-01** A new module `accounts` (`backend/src/accounts`, tables `acc_*`, routes `/api/accounts/*`) owns the chart of accounts, years, month locks and entries. Boundary record: contract section 1.
- **D-02** Every entry is balanced (checked in the database), insert-only, and corrected only by a reversal. A locked month and a closed year take no entry.
- **D-03** Posting rules use a fixed system key of an account, never its code or name.
- **D-04** Automatic entries (10.3, 10.4) are made by a worker that compares source records with entries. One source event has one unique key. POS and Inventory never call or wait for Accounts.
- **D-05** Accounts keeps no second supplier, customer or rider balance; names stand on the entry lines and are checked against their owners' figures.

Rejected: posting inside POS / Inventory transactions (a fault in accounting would stop the counter); the notification outbox as the source (contract 5.1); one account per customer or supplier (a chart of thousands of rows).
