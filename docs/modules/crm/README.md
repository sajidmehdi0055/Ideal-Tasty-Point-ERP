# CRM

Status: **in development** since 2026-12-30, as part of the POS module (customers). Owner answers PKQ-340 to PKQ-349 in [OWNER-QUESTIONS.md](../../engineering/OWNER-QUESTIONS.md); design in [docs/design/crm](../../design/crm/).

| Slice | What | State |
|---|---|---|
| CRM-1 | One customer page ([contract](../../engineering/crm-1-customer-page-contract.md)) | Built |
| CRM-2 | Automatic lists and their limits; allergy and preference on the record ([contract](../../engineering/crm-2-customer-lists-contract.md)) | Built |
| CRM-3 | Follow-up calls, "do not contact" ([contract](../../engineering/crm-3-follow-up-calls-contract.md)) | Built |
| CRM-4 | Birthday and special days ([contract](../../engineering/crm-4-special-days-contract.md)) | Built |
| CRM-5 | Reports ([contract](../../engineering/crm-5-reports-contract.md)) | Branch `feat/crm-5-reports` |
| CRM-6 | Counter and kitchen: customer on dine-in, allergy, preference | Planned; on main only after the store trial week or on the owner's separate yes (PKQ-347) |

Already on main and extended, not rebuilt: customer record and addresses (1.2), blacklist (1.11), credit (POS-3), complaints and reviews (9.1), bookings (9.2), groups and levels (9.4). Discount rules, vouchers and wallet belong to 9.5, after the trial (PKQ-247).
