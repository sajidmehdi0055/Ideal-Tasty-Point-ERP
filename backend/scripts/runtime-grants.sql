-- Run with psql as migration owner, after creating a dedicated non-owner login:
-- psql ... -v runtime_role=inv_s01_runtime -v schema_name=public -f scripts/runtime-grants.sql
-- schema_name is the schema migrations were applied to ("public" for a normal
-- deployment). This is the single authoritative grant source for both real
-- deployment and integration tests: tests pass their own per-run isolated
-- schema name here instead of duplicating these grants inline. Every other
-- statement below references tables unqualified and relies on the running
-- connection's search_path (already scoped to schema_name) to resolve them,
-- so only this one explicit "SCHEMA public" reference needed parameterizing.
-- Role creation/password provisioning is deliberately external; do not embed secrets.
-- This script grants no role membership, ownership, DDL, DELETE or TRUNCATE.
GRANT USAGE ON SCHEMA :"schema_name" TO :"runtime_role";

GRANT SELECT ON item_master, uom_master, brand_master, pack_variant, supplier_master, purchase_record, stock_location, stock_movement, goods_receipt, goods_receipt_line, purchase_order, purchase_order_line TO :"runtime_role";

-- needs_kitchen_approval: ADR-0019 D-01 "Needs approval before sending to a kitchen".
GRANT INSERT (id, branch_id, item_name, primary_item_type, base_uom_id, brand, needs_kitchen_approval)
  ON item_master TO :"runtime_role";
GRANT UPDATE (item_name, primary_item_type, base_uom_id, brand, needs_kitchen_approval, updated_at)
  ON item_master TO :"runtime_role";
GRANT INSERT ON inventory_audit TO :"runtime_role";
GRANT USAGE ON SEQUENCE item_code_seq TO :"runtime_role";

GRANT INSERT (id, name, unit_type) ON uom_master TO :"runtime_role";
GRANT UPDATE (name, unit_type, active, updated_at) ON uom_master TO :"runtime_role";
GRANT INSERT ON uom_audit TO :"runtime_role";

GRANT INSERT (id, name) ON brand_master TO :"runtime_role";
GRANT UPDATE (name, active, updated_at) ON brand_master TO :"runtime_role";
GRANT INSERT ON brand_audit TO :"runtime_role";

GRANT INSERT (id, item_id, brand_id, pack_uom_id, conversion_factor) ON pack_variant TO :"runtime_role";
GRANT UPDATE (conversion_factor, active, updated_at) ON pack_variant TO :"runtime_role";
GRANT INSERT ON pack_variant_audit TO :"runtime_role";

GRANT INSERT (id, name, contact, type) ON supplier_master TO :"runtime_role";
GRANT UPDATE (name, contact, type, active, updated_at) ON supplier_master TO :"runtime_role";
GRANT INSERT ON supplier_audit TO :"runtime_role";

-- Purchase Record is create-only: intentionally no UPDATE grant at all, so
-- even a future application bug cannot edit a purchase record at the DB layer.
GRANT INSERT (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date) ON purchase_record TO :"runtime_role";
GRANT INSERT ON purchase_record_audit TO :"runtime_role";

GRANT INSERT (id, branch_id, name, location_type, parent_id) ON stock_location TO :"runtime_role";
GRANT UPDATE (name, active, updated_at) ON stock_location TO :"runtime_role";
GRANT INSERT ON stock_location_audit TO :"runtime_role";

-- Stock movements are append-only: intentionally no UPDATE grant at all.
-- Corrections are new ADJUSTMENT rows, never edits of existing rows.
GRANT INSERT (id, item_id, location_id, movement_type, quantity_delta, reason) ON stock_movement TO :"runtime_role";
GRANT INSERT ON stock_movement_audit TO :"runtime_role";

-- Goods receipts are create-only: no UPDATE grant. Each line also inserts a
-- purchase_record and a stock_movement through the grants above.
GRANT INSERT (id, supplier_id, location_id, receipt_date, supplier_bill_no, purchase_order_id) ON goods_receipt TO :"runtime_role";
GRANT INSERT (id, goods_receipt_id, line_no, item_id, brand_id, pack_variant_id, pack_quantity, conversion_factor, base_quantity, rate, purchase_record_id, stock_movement_id, purchase_order_line_id) ON goods_receipt_line TO :"runtime_role";
GRANT INSERT ON goods_receipt_audit TO :"runtime_role";

-- Purchase orders (ADR-0010): header columns editable only as the guard
-- trigger allows (edit before any receipt, status changes, cancel/close
-- reason). Lines are insert-only (an edit adds a new revision); no UPDATE or
-- DELETE grant on lines. po_number comes from the sequence via trigger.
GRANT INSERT (id, branch_id, supplier_id, order_date) ON purchase_order TO :"runtime_role";
GRANT UPDATE (supplier_id, order_date, status, status_reason, revision, updated_at) ON purchase_order TO :"runtime_role";
GRANT USAGE ON SEQUENCE purchase_order_no_seq TO :"runtime_role";
GRANT INSERT (id, purchase_order_id, revision, line_no, item_id, brand_id, pack_variant_id, ordered_quantity, rate) ON purchase_order_line TO :"runtime_role";
GRANT INSERT ON purchase_order_audit TO :"runtime_role";

-- Stock transfers (ADR-0011): header status changes only as the guard trigger
-- allows (SENT -> RECEIVED / CANCELLED); lines and settlements are
-- insert-only; transfer_number comes from the sequence via trigger. Each
-- send/receive/cancel also inserts stock_movement rows through the grants above.
GRANT SELECT ON stock_transfer, stock_transfer_line, stock_transfer_settlement TO :"runtime_role";
-- stock_requisition_id / stock_requisition_line_id: a transfer sent from a kitchen demand (ADR-0019 D-03).
GRANT INSERT (id, from_location_id, to_location_id, stock_requisition_id) ON stock_transfer TO :"runtime_role";
GRANT UPDATE (status, status_reason, updated_at) ON stock_transfer TO :"runtime_role";
GRANT USAGE ON SEQUENCE stock_transfer_no_seq TO :"runtime_role";
GRANT INSERT (id, stock_transfer_id, line_no, item_id, sent_quantity, out_movement_id, stock_requisition_line_id) ON stock_transfer_line TO :"runtime_role";
-- ADR-0018: excess_quantity / excess_movement_id record more received than sent
-- (the extra leaves the source as a TRANSFER_EXCESS_OUT movement).
GRANT INSERT (id, stock_transfer_line_id, kind, received_quantity, variance_quantity, variance_reason, movement_id, excess_quantity, excess_movement_id) ON stock_transfer_settlement TO :"runtime_role";
GRANT INSERT ON stock_transfer_audit TO :"runtime_role";

-- Kitchen demands (ADR-0019 D-03): the header changes only its status (as the
-- guard trigger and the commit-time status check allow); lines, decisions and
-- closures are insert-only; requisition_number comes from the sequence via
-- trigger. needs_approval and closed_quantity are set by triggers only (no
-- column grant). No DELETE or TRUNCATE anywhere.
GRANT SELECT ON stock_requisition, stock_requisition_line, stock_requisition_decision,
  stock_requisition_line_closure, stock_requisition_line_progress TO :"runtime_role";
GRANT INSERT (id, kitchen_location_id, needed_by, note, created_by) ON stock_requisition TO :"runtime_role";
GRANT UPDATE (status, status_reason, updated_at) ON stock_requisition TO :"runtime_role";
GRANT USAGE ON SEQUENCE stock_requisition_no_seq TO :"runtime_role";
GRANT INSERT (id, stock_requisition_id, line_no, item_id, requested_quantity, note) ON stock_requisition_line TO :"runtime_role";
GRANT INSERT (id, stock_requisition_line_id, decision, approved_quantity, reason, decided_by) ON stock_requisition_decision TO :"runtime_role";
GRANT INSERT (id, stock_requisition_line_id, reason, closed_by) ON stock_requisition_line_closure TO :"runtime_role";
GRANT INSERT ON stock_requisition_audit TO :"runtime_role";

-- Retry mappings are immutable; no UPDATE, DELETE or TRUNCATE.
GRANT SELECT, INSERT ON goods_receipt_request TO :"runtime_role";

-- Identity 1A (ADR-0014). Users and sessions are never deleted (no DELETE or
-- TRUNCATE grant; triggers reject them too). username, id, branch_id and
-- created_at are not updatable by the API. The rotation history and the
-- security log are append-only; the log is INSERT-only for the API (it can
-- neither read it back nor set occurred_at, which the database stamps).
GRANT SELECT ON app_user, user_session, user_session_refresh_history TO :"runtime_role";
-- ADR-0019 D-02: kitchen_location_id links a Kitchen user to their kitchen
-- (checked by the app_user_kitchen_link trigger and check constraint).
GRANT INSERT (id, username, display_name, role, branch_id, kitchen_location_id, password_hash, must_change_password, password_changed_at)
  ON app_user TO :"runtime_role";
GRANT UPDATE (display_name, role, active, kitchen_location_id, password_hash, must_change_password, failed_login_count, locked_until,
  last_login_at, password_changed_at, updated_at) ON app_user TO :"runtime_role";
GRANT INSERT (id, user_id, refresh_token_hash, created_at, last_used_at, idle_expires_at, absolute_expires_at, user_agent, ip)
  ON user_session TO :"runtime_role";
GRANT UPDATE (refresh_token_hash, last_used_at, idle_expires_at, revoked_at, revoked_reason)
  ON user_session TO :"runtime_role";
GRANT INSERT (token_hash, session_id, rotated_at, grace_allowed) ON user_session_refresh_history TO :"runtime_role";
GRANT INSERT (id, event_type, actor_user_id, actor_role, actor_branch_id, target_user_id, username_attempted, ip, details)
  ON identity_audit TO :"runtime_role";

-- Identity 1B (ADR-0015): permission matrix. DELETE is granted on these two
-- tables only: a permission change replaces rows, and every change writes a
-- PERMISSIONS_CHANGED row (before/after added and removed codes) to the
-- append-only identity_audit in the same transaction. Never on audit tables;
-- TRUNCATE is rejected by triggers. granted_at/set_at are set by the API.
GRANT SELECT, DELETE ON role_permission, user_permission_override TO :"runtime_role";
GRANT INSERT (role, permission_code, granted_at, granted_by) ON role_permission TO :"runtime_role";
GRANT INSERT (user_id, permission_code, effect, set_at, set_by) ON user_permission_override TO :"runtime_role";

-- Data import (ADR-0017 D-01): the import log is append-only. The API inserts
-- one row per committed file (created_at is stamped by the database) and may
-- read it back; no UPDATE, DELETE or TRUNCATE (also rejected by triggers).
-- The imported rows themselves are written through the grants above.
GRANT SELECT ON import_batch TO :"runtime_role";
GRANT INSERT (id, branch_id, kind, file_name, file_sha256, rows_total, rows_new, rows_skipped, actor_user_id, actor_role)
  ON import_batch TO :"runtime_role";

-- Stock count (ADR-0019 D-04, slice S3, migration 202612090040_inventory_stock_count).
-- ledger_seq on stock_movement is drawn by the stamp trigger (nextval runs as
-- the caller); there is no column grant on it, so the API can never set it.
-- book_at_count, ledger_seq_at_count and counted_at are set only by the line
-- trigger (no column grant). No DELETE or TRUNCATE anywhere; results and the
-- audit are insert-only; lines are updatable only while the count is COUNTING.
GRANT USAGE ON SEQUENCE stock_movement_ledger_seq TO :"runtime_role";
GRANT SELECT ON stock_count, stock_count_line, stock_count_result TO :"runtime_role";
GRANT INSERT (id, location_id, scope, note, started_by) ON stock_count TO :"runtime_role";
GRANT UPDATE (status, status_reason, recount_reason, round, submitted_by, submitted_at, finalised_by, finalised_at, updated_at)
  ON stock_count TO :"runtime_role";
GRANT USAGE ON SEQUENCE stock_count_no_seq TO :"runtime_role";
GRANT INSERT (id, stock_count_id, line_no, item_id) ON stock_count_line TO :"runtime_role";
GRANT UPDATE (counted_quantity, counted_by, note, recount_round, updated_at) ON stock_count_line TO :"runtime_role";
GRANT INSERT (id, stock_count_line_id, counted_quantity, book_at_count, ledger_seq_at_count, book_at_finalise, difference_quantity, adjustment_movement_id)
  ON stock_count_result TO :"runtime_role";
GRANT INSERT ON stock_count_audit TO :"runtime_role";

-- Notifications P1a (ADR-0020 D-03, migration 202612100010_platform_notifications,
-- design phase-p1-notifications-design.md 11.2). The outbox is written in the
-- business transaction and processed by the worker in the API process; only
-- the processing-state columns are updatable (the guard trigger keeps the
-- event itself fixed and processed_at / resolved_at set once). Notifications
-- are updatable only in the columns a collapse, read, action or resolve
-- changes (guard trigger: change_seq grows, set-once times, frozen when
-- resolved). notification_action is INSERT-only. No DELETE or TRUNCATE on
-- any of them (also rejected by triggers). LISTEN / pg_notify need no grant.
GRANT SELECT, INSERT ON outbox_event, notification_user_cursor, notification, notification_action TO :"runtime_role";
GRANT UPDATE (processed_at, resolved_at, attempts, next_attempt_at, lease_until, last_error) ON outbox_event TO :"runtime_role";
GRANT UPDATE (last_seq) ON notification_user_cursor TO :"runtime_role";
GRANT UPDATE (event_id, entity_seq, title, body, payload, occurrences, escalation_step, change_seq, updated_at,
              read_at, live_delivered_at, acted_at, resolved_at, resolution) ON notification TO :"runtime_role";
GRANT USAGE ON SEQUENCE outbox_entity_seq TO :"runtime_role";

-- Live data events, slice L1 (ADR-0021 D-02, migration 202612110010_platform_live_data,
-- design live-data-events-design.md 13.2). data_change rows are overwritten in
-- place (one per entity; guard: key fixed, seq / live_version grow); no DELETE
-- or TRUNCATE (also rejected by triggers). live_version on the three headers
-- may only be bumped alone and upward (guard first block). outbox_entity_seq:
-- USAGE already granted for P1a.
GRANT SELECT, INSERT ON data_change, data_change_cursor TO :"runtime_role";
GRANT UPDATE (location_ids, view_permission, live_version, seq, op, fields, home_node, changed_at) ON data_change TO :"runtime_role";
GRANT UPDATE (last_seq) ON data_change_cursor TO :"runtime_role";
GRANT UPDATE (live_version) ON stock_transfer, stock_requisition, stock_count TO :"runtime_role";

-- Notifications P1b (migrations 202612110020_identity_approval_phone_session and
-- 202612110030_platform_push; design phase-p1-notifications-design.md 11.2).
-- Approval-phone sessions: the session guard trigger is what makes these
-- column grants safe (absolute life only down except on entering the class,
-- 7-day and 12-hour caps, Owner / Manager only).
GRANT UPDATE (session_class, class_changed_at, absolute_expires_at) ON user_session TO :"runtime_role";
-- Push: subscriptions, deliveries and lock-screen action tokens are never
-- deleted (triggers); only their state columns are updatable (guards).
GRANT SELECT, INSERT ON push_subscription, push_delivery, notification_action_token TO :"runtime_role";
GRANT UPDATE (device_label, session_id, user_agent, lock_screen_ack_at, last_success_at, failure_count, disabled_at, disabled_reason)
  ON push_subscription TO :"runtime_role";
GRANT UPDATE (status, attempts, next_attempt_at, lease_until, http_status, sent_at) ON push_delivery TO :"runtime_role";
GRANT UPDATE (used_at, outcome, http_status, error_code) ON notification_action_token TO :"runtime_role";

-- POS-1 (migration 202612120010_pos_menu_setup, docs/engineering/pos-1-contract.md 2.3).
-- Masters: INSERT and UPDATE of the editable columns only; no DELETE / TRUNCATE
-- (also refused by triggers). kind, item_kind, menu_item_id, addon_group_id,
-- deal_item_id, deal_part_id, menu_item_size_id and created_at are fixed;
-- updated_at, raised_tx, tx_id and changed_at are stamped by triggers.
-- `available` gets its UPDATE grant in POS-2 (menu.availability).
-- Price history and audit are INSERT-only.
GRANT SELECT ON pos_menu_version, pos_department, pos_counter, pos_table, menu_category, menu_item, menu_item_size,
  menu_addon_group, menu_addon, menu_item_addon_group, menu_deal_part, menu_deal_part_option, menu_price_history
  TO :"runtime_role";
GRANT INSERT (branch_id, version), UPDATE (version) ON pos_menu_version TO :"runtime_role";
GRANT INSERT (id, branch_id, name, sort_order), UPDATE (name, sort_order, active)
  ON pos_department, pos_counter, pos_table TO :"runtime_role";
GRANT INSERT (id, branch_id, name, name_ur, sort_order), UPDATE (name, name_ur, sort_order, active)
  ON menu_category, menu_addon_group TO :"runtime_role";
GRANT INSERT (id, branch_id, code, category_id, name, name_ur, kind, department_id, sort_order),
  UPDATE (code, category_id, name, name_ur, department_id, sort_order, active) ON menu_item TO :"runtime_role";
GRANT INSERT (id, branch_id, menu_item_id, name, name_ur, price, sort_order),
  UPDATE (name, name_ur, price, sort_order, active) ON menu_item_size TO :"runtime_role";
GRANT INSERT (id, branch_id, addon_group_id, name, name_ur, price, sort_order),
  UPDATE (name, name_ur, price, sort_order, active) ON menu_addon TO :"runtime_role";
GRANT INSERT (id, branch_id, menu_item_id, addon_group_id, sort_order), UPDATE (sort_order, active)
  ON menu_item_addon_group TO :"runtime_role";
GRANT INSERT (id, branch_id, deal_item_id, label, label_ur, quantity, kind, sort_order),
  UPDATE (label, label_ur, quantity, sort_order, active) ON menu_deal_part TO :"runtime_role";
GRANT INSERT (id, branch_id, deal_part_id, menu_item_size_id, sort_order), UPDATE (sort_order, active)
  ON menu_deal_part_option TO :"runtime_role";
GRANT INSERT (id, branch_id, menu_item_size_id, menu_addon_id, old_price, new_price, source, import_batch_id, actor_id, actor_role)
  ON menu_price_history TO :"runtime_role";
GRANT INSERT (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, menu_version, import_batch_id, before_data, after_data)
  ON menu_audit TO :"runtime_role";

-- POS-2 (migration 202612130010_pos_orders_kds, docs/engineering/pos-2-contract.md 2.3).
-- Identity: the department link of a STATION user; the session class is
-- written at login (INSERT) only, the guards keep it fixed afterwards.
GRANT INSERT (pos_department_id), UPDATE (pos_department_id) ON app_user TO :"runtime_role";
GRANT INSERT (session_class) ON user_session TO :"runtime_role";
-- "Not available today" (POS-1 O-13): menu.availability.
GRANT UPDATE (available) ON menu_item TO :"runtime_role";
-- POS-2 records: insert the columns the service sets; update only what the
-- guards allow to change. created_at / updated_at / opened_at / closed_at /
-- last_batch_tx / occurred_at are stamped by triggers (no grant). No DELETE
-- or TRUNCATE anywhere (also refused by triggers).
GRANT SELECT ON pos_setting, pos_business_day, pos_order_counter, pos_order, kds_ticket, pos_order_line,
  pos_order_line_addon, pos_order_request TO :"runtime_role";
GRANT INSERT (branch_id, late_after_minutes, updated_by), UPDATE (late_after_minutes, updated_by) ON pos_setting TO :"runtime_role";
GRANT INSERT (id, branch_id, business_date, opened_by), UPDATE (status, last_token, closed_by) ON pos_business_day TO :"runtime_role";
GRANT INSERT (branch_id, last_order_number), UPDATE (last_order_number) ON pos_order_counter TO :"runtime_role";
GRANT INSERT (id, branch_id, order_number, business_day_id, token_no, order_type, pos_table_id, customer_name, customer_phone,
  delivery_address, pos_counter_id, taken_by, items_total),
  UPDATE (items_total, last_batch_no, kitchen_status, ready_at, done_by, done_at, live_version) ON pos_order TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, department_id, batch_no),
  UPDATE (status, ready_at, ready_by, live_version) ON kds_ticket TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, batch_no, line_no, line_kind, parent_line_id, menu_item_id, menu_item_size_id, deal_part_id,
  department_id, ticket_id, item_name, item_name_ur, size_name, size_name_ur, part_label, quantity, unit_price, addons_unit_total,
  line_total, instruction, status),
  UPDATE (status, ready_seq, ready_at, ready_by) ON pos_order_line TO :"runtime_role";
GRANT INSERT (id, branch_id, line_id, addon_id, name, name_ur, unit_price, sort_order) ON pos_order_line_addon TO :"runtime_role";
GRANT INSERT (branch_id, actor_id, request_key, request_hash, kind, order_id, batch_no) ON pos_order_request TO :"runtime_role";
GRANT INSERT (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, session_id, before_data, after_data)
  ON pos_order_audit TO :"runtime_role";
GRANT INSERT (id, branch_id, ticket_id, order_id, action, line_ids, actor_id, actor_role, session_id)
  ON kds_ticket_audit TO :"runtime_role";
-- Live data: data_change.department_id is covered by the existing table-level
-- INSERT; it is never updated (the writer's upsert does not set it on conflict,
-- and the guard refuses a change), so it gets no UPDATE grant.
-- POS-3 (migration 202612140010_pos_bills_payments_shifts, docs/engineering/pos-3-contract.md 2.3).
-- Insert the columns the service sets; update only what the guards allow to
-- change. Stamped by triggers (no grant): opened_at, closed_at, reviewed_at,
-- paid_tx, paid_at (bill and order), collected_tx, decided_at, created_at,
-- updated_at, entry_no, balance_after, occurred_at; phone_key is generated. No DELETE or TRUNCATE.
GRANT UPDATE (tax_mode, tax_rate, tax_label, receipt_header, receipt_footer) ON pos_setting TO :"runtime_role";
GRANT SELECT ON pos_payment_method, pos_customer, pos_shift, pos_doc_counter, pos_bill, pos_payment, pos_cash_entry,
  pos_customer_ledger, pos_payment_request, pos_credit_request, pos_credit_collection TO :"runtime_role";
GRANT INSERT (id, branch_id, name, kind, reference_required, sort_order, active, created_by, account_no),
  UPDATE (name, reference_required, sort_order, active, updated_by, account_no) ON pos_payment_method TO :"runtime_role";
-- Mahir 1.9 (202612310150_pos_bank_methods): account_no (BANK only) is written by pos.bill.setup; account_last4 is generated (no grant).
GRANT INSERT (id, branch_id, name, phone, credit_allowed, credit_limit, note, active, created_by, customer_type, alt_phone, landline, email,
  date_of_birth, city, ntn, blacklisted),
  UPDATE (name, phone, credit_allowed, credit_limit, note, active, updated_by, customer_type, alt_phone, landline, email, date_of_birth, city,
  ntn, blacklisted) ON pos_customer TO :"runtime_role";
GRANT INSERT (id, branch_id, business_day_id, pos_counter_id, cashier_id, opening_float),
  UPDATE (status, expected_cash, counted_cash, cash_difference, close_note, closed_by, reviewed_by, review_note) ON pos_shift TO :"runtime_role";
GRANT INSERT (branch_id, doc_kind, last_number), UPDATE (last_number) ON pos_doc_counter TO :"runtime_role";
GRANT INSERT (id, branch_id, bill_number, order_id, business_day_id, shift_id, pos_counter_id, paid_by, subtotal, tax_mode, tax_rate,
  tax_label, tax_amount, total), UPDATE (reprint_count) ON pos_bill TO :"runtime_role";
GRANT INSERT (id, branch_id, bill_id, part_no, shift_id, method_id, method_kind, method_name, amount, reference, tendered, change_due,
  customer_id, received_by) ON pos_payment TO :"runtime_role";
GRANT INSERT (id, branch_id, shift_id, kind, amount, payment_id, collection_id, reason, request_key, request_hash, created_by)
  ON pos_cash_entry TO :"runtime_role";
GRANT INSERT (id, branch_id, customer_id, kind, amount, payment_id, credit_request_id, collection_id, note, created_by)
  ON pos_customer_ledger TO :"runtime_role";
GRANT INSERT (id, branch_id, request_number, order_id, customer_id, shift_id, requested_by, bill_total, credit_amount, outstanding_before,
  credit_limit, parts, note), UPDATE (status, decided_by, decision_note, cancel_reason, bill_id) ON pos_credit_request TO :"runtime_role";
GRANT INSERT (id, branch_id, collection_number, customer_id, shift_id, received_by, method_id, method_kind, method_name, amount, reference,
  tendered, change_due, note, request_key, request_hash) ON pos_credit_collection TO :"runtime_role";
GRANT INSERT (branch_id, actor_id, request_key, request_hash, order_id, bill_id, credit_request_id) ON pos_payment_request TO :"runtime_role";
GRANT INSERT (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, session_id, before_data, after_data)
  ON pos_money_audit TO :"runtime_role";
-- Orders: paid_at is set once (the guard stamps the time).
GRANT UPDATE (paid_at) ON pos_order TO :"runtime_role";

-- POS-4 (migration 202612150010_pos_riders_delivery, docs/engineering/pos-4-contract.md 2.3).
-- Insert the columns the service sets; update only what the guards allow to
-- change. Stamped by triggers (no grant): created_at, updated_at, handed_at,
-- created_tx, due_at, settled_at, change_returned_at, settled_tx, change_no, changed_at. No DELETE or TRUNCATE.
GRANT SELECT ON pos_delivery_area, pos_rider, pos_rider_slip, pos_rider_handover, pos_rider_settlement, pos_delivery_charge_change,
  pos_day_riders_carry TO :"runtime_role";
GRANT INSERT (id, branch_id, name, name_ur, delivery_charge, return_minutes, sort_order, active, created_by),
  UPDATE (name, name_ur, delivery_charge, return_minutes, sort_order, active, updated_by) ON pos_delivery_area TO :"runtime_role";
GRANT INSERT (id, branch_id, name, phone, note, active, created_by),
  UPDATE (name, phone, note, active, updated_by, live_version) ON pos_rider TO :"runtime_role";
GRANT INSERT (id, branch_id, slip_number, business_day_id, rider_id, handed_by, shift_id, change_amount, request_key, request_hash),
  UPDATE (change_settlement_id) ON pos_rider_slip TO :"runtime_role";
GRANT INSERT (id, branch_id, slip_id, rider_id, order_id, business_day_id, delivery_area_id, return_minutes, paid_before, subtotal,
  delivery_charge, tax_mode, tax_rate, tax_label, tax_amount, amount_due),
  UPDATE (status, settlement_id) ON pos_rider_handover TO :"runtime_role";
GRANT INSERT (id, branch_id, receipt_number, rider_id, shift_id, received_by, orders_total, change_total, cash_total, note,
  request_key, request_hash) ON pos_rider_settlement TO :"runtime_role";
-- Orders: the delivery area and the area's charge are set once, at insert;
-- a change of the charge is a row of pos_delivery_charge_change (PKQ-41).
GRANT INSERT (delivery_area_id, area_delivery_charge) ON pos_order TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, old_charge, new_charge, reason, changed_by) ON pos_delivery_charge_change TO :"runtime_role";
-- A day closed with riders out (PKQ-43): the confirmation of what carries over.
GRANT INSERT (business_day_id, branch_id, confirmed_by, handover_count, orders_due, change_count, change_out, out_digest)
  ON pos_day_riders_carry TO :"runtime_role";
GRANT INSERT (delivery_charge, rider_settlement_id) ON pos_bill TO :"runtime_role";
GRANT INSERT (rider_slip_id, rider_settlement_id) ON pos_cash_entry TO :"runtime_role";

-- RCP-1 / PRD-0 (migration 202612160030_inventory_recipes_production,
-- docs/engineering/rcp-1-prd-0-contract.md 2.3). Stamped by triggers (no
-- grant): version_no, proposed_role, proposed_at, created_tx, decided_role,
-- decided_at, effective_from, effective_to, conversion_factor, quantity_base
-- and base_uom_id (lines and batches), batch_number, recorded_role,
-- business_date, created_at. No DELETE or TRUNCATE.
GRANT SELECT ON pos_menu_recipe_target, menu_recipe, menu_recipe_version, menu_recipe_line, production_batch TO :"runtime_role";
GRANT INSERT (id, branch_id, target_kind, menu_item_size_id, menu_addon_id) ON menu_recipe TO :"runtime_role";
GRANT INSERT (id, branch_id, recipe_id, status, base_version_id, line_count, change_note, proposed_by, needs_approval,
  request_key, request_hash),
  UPDATE (status, decided_by, decision_note) ON menu_recipe_version TO :"runtime_role";
GRANT INSERT (id, branch_id, version_id, line_no, item_id, pack_variant_id, quantity) ON menu_recipe_line TO :"runtime_role";
GRANT INSERT (id, branch_id, version_id, recipe_id, action, actor_id, session_id, before_data, after_data)
  ON menu_recipe_audit TO :"runtime_role";
-- POS setup: the department's stock location (R-83).
GRANT UPDATE (stock_location_id) ON pos_department TO :"runtime_role";
-- PRD-0: batches and their audit; the movement itself goes through the stock_movement grant.
GRANT INSERT (id, branch_id, kind, location_id, item_id, pack_variant_id, quantity, note, reversal_of, reason, stock_movement_id,
  request_key, request_hash, recorded_by, session_id) ON production_batch TO :"runtime_role";
GRANT INSERT (id, branch_id, batch_id, action, actor_id, session_id, after_data) ON production_audit TO :"runtime_role";
GRANT USAGE ON SEQUENCE production_batch_no_seq TO :"runtime_role";

-- PUR-1 (migration 202612170010_purchaser_pur1): the item's Urdu name (PKQ-78 / PUR-1 O-2), set on create and edit like the
-- item name. Kept when the Purchaser module was removed (owner 2026-12-15, migration 202612220010_remove_purchaser): it is a
-- general item field; every other PUR-1 / PUR-2 object is dropped, so nothing else of them is granted.
GRANT INSERT (name_ur), UPDATE (name_ur) ON item_master TO :"runtime_role";
-- POS-5 (migration 202612200010_pos_discounts_cancels_refunds, docs/engineering/pos-5-contract.md 2.3).
-- Insert the columns the service sets; update only what the guards allow to
-- change. Stamped by triggers (no grant): created_tx, created_at, removed_at,
-- seen_at, decided_at, decided_tx, closed_at (hand-over, spare), printed_at. No DELETE or TRUNCATE.
GRANT SELECT ON pos_discount, pos_cancellation, pos_cancellation_line, pos_refund, pos_refund_part, pos_approval_request,
  pos_rider_writeoff, pos_rider_writeoff_line, pos_action_request, pos_spare, pos_spare_use, pos_rider_debt_payment,
  pos_unpaid_print TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, line_id, discount_kind, value, base_amount, amount, reason, requested_by, approved_by,
  approval_request_id), UPDATE (status, removed_by, remove_reason) ON pos_discount TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, scope, reason, requested_by, approved_by, approval_request_id, refund_id, amount)
  ON pos_cancellation TO :"runtime_role";
GRANT INSERT (id, branch_id, cancellation_id, line_id, quantity, amount, stage, ready_seq, ticket_id), UPDATE (seen_by)
  ON pos_cancellation_line TO :"runtime_role";
GRANT INSERT (id, branch_id, refund_number, bill_id, order_id, business_day_id, shift_id, refunded_by, approved_by, approval_request_id,
  amount, tax_amount, reason) ON pos_refund TO :"runtime_role";
GRANT INSERT (id, branch_id, refund_id, part_no, payment_id, method_kind, method_name, amount, payout_kind, reference, customer_id)
  ON pos_refund_part TO :"runtime_role";
GRANT INSERT (id, branch_id, request_number, kind, order_id, bill_id, shift_id, requested_by, action, amount, bill_total_before,
  bill_total_after, basis, reason), UPDATE (status, decided_by, decision_note) ON pos_approval_request TO :"runtime_role";
GRANT INSERT (id, branch_id, writeoff_number, rider_id, business_day_id, written_by, reason, orders_total, change_total, before_due_confirmed)
  ON pos_rider_writeoff TO :"runtime_role";
GRANT INSERT (id, branch_id, writeoff_id, handover_id, slip_id, amount) ON pos_rider_writeoff_line TO :"runtime_role";
GRANT INSERT (branch_id, actor_id, request_key, request_hash, kind, discount_id, cancellation_id, refund_id, writeoff_id, approval_request_id)
  ON pos_action_request TO :"runtime_role";
-- Bills: the discount (POS-3 hook, now lifted) and the value cancelled before payment.
GRANT INSERT (discount_total, cancelled_total) ON pos_bill TO :"runtime_role";
GRANT INSERT (refund_part_id, rider_debt_payment_id) ON pos_cash_entry TO :"runtime_role";
-- Spares (PKQ-68 / PKQ-69) and their use; rider debt payments (PKQ-70).
GRANT INSERT (id, branch_id, cancellation_line_id, business_day_id, department_id, menu_item_id, menu_item_size_id, quantity),
  UPDATE (status, closed_by, close_reason) ON pos_spare TO :"runtime_role";
GRANT INSERT (id, branch_id, spare_id, line_id, ready_seq, quantity, used_by) ON pos_spare_use TO :"runtime_role";
GRANT INSERT (id, branch_id, payment_number, rider_id, shift_id, received_by, amount, note, request_key, request_hash)
  ON pos_rider_debt_payment TO :"runtime_role";
-- Unpaid-bill prints (Security review M-3).
GRANT INSERT (id, branch_id, order_id, printed_total, printed_by) ON pos_unpaid_print TO :"runtime_role";
GRANT INSERT (refund_part_id) ON pos_customer_ledger TO :"runtime_role";
GRANT INSERT (cancelled_total, discount_total), UPDATE (cancellation_id, writeoff_id) ON pos_rider_handover TO :"runtime_role";

-- POS-6 (migration 202612210010_inventory_stock_from_sales,
-- docs/engineering/pos-6-contract.md 2.3). Stamped by triggers (no grant):
-- actor_role, created_at, created_tx, reversed_role, reversed_at,
-- reversed_tx; the movement audit's actor of a sale movement is overwritten
-- from its consumption. A take-back names only who and which session. No
-- DELETE or TRUNCATE; sale_movement and sale_consumption_part are insert-only.
GRANT SELECT ON sale_consumption, sale_consumption_part, sale_movement TO :"runtime_role";
GRANT INSERT (id, branch_id, order_line_id, ready_seq, kind, cause, location_id, menu_item_size_id, quantity, movement_count, spare_id,
  source_consumption_id, actor_id, session_id),
  UPDATE (reversed_by, reversed_session_id) ON sale_consumption TO :"runtime_role";
GRANT INSERT (consumption_id, part_no, target_kind, target_id, quantity, recipe_version_id) ON sale_consumption_part TO :"runtime_role";
GRANT INSERT (movement_id, branch_id, consumption_id, direction, item_id, location_id, quantity_base, reverses_movement_id)
  ON sale_movement TO :"runtime_role";
-- Contract 17 / 7.4: the day report's department links read menu_audit through this narrow function only.
GRANT EXECUTE ON FUNCTION pos_day_stock_links(uuid, text) TO :"runtime_role";

-- Mahir parity slice 1.2 (migration 202612230010_pos_customer_address_book,
-- docs/engineering/mahir-1.2-customer-address-contract.md 2.5). The customer
-- profile columns are in the POS-3 pos_customer line above; alt_phone_key is
-- generated (no grant). Addresses: branch_id and customer_id only at insert;
-- removed by active = false. An order's customer is set once, at insert.
-- Stamped by triggers (no grant): created_at, updated_at. No DELETE or TRUNCATE.
GRANT SELECT, INSERT (id, branch_id, customer_id, label, address_text, landmark, delivery_area_id, created_by),
  UPDATE (label, address_text, landmark, delivery_area_id, active, updated_by) ON pos_customer_address TO :"runtime_role";
GRANT INSERT (customer_id) ON pos_order TO :"runtime_role";

-- Mahir parity slice 1.3 (migration 202612240010_pos_order_types_reference,
-- docs/engineering/mahir-1.3-order-types-contract.md 3.7). The reference is set once,
-- at insert. The Car Service switch is part of the per-branch POS setting row.
GRANT INSERT (order_reference) ON pos_order TO :"runtime_role";
GRANT INSERT (car_service_enabled), UPDATE (car_service_enabled) ON pos_setting TO :"runtime_role";
GRANT EXECUTE ON FUNCTION pos_order_delivery_like(text) TO :"runtime_role";

-- Mahir parity slice 1.4 (migration 202612250010_pos_waiter_covers,
-- docs/engineering/mahir-1.4-waiter-covers-contract.md 4.5). Waiters are a POS
-- setup list like tables (pos.setup); switched off, never deleted. An order's
-- waiter and covers are set at insert and changed with "Add items" (guarded).
GRANT SELECT ON pos_waiter TO :"runtime_role";
GRANT INSERT (id, branch_id, name, sort_order), UPDATE (name, sort_order, active) ON pos_waiter TO :"runtime_role";
GRANT INSERT (waiter_id, covers), UPDATE (waiter_id, covers) ON pos_order TO :"runtime_role";

-- Mahir parity slice 1.5 (migration 202612260010_pos_remarks,
-- docs/engineering/mahir-1.5-remarks-contract.md 4.4). Ready notes are a POS
-- setup list like tables and waiters (pos.setup); switched off, never deleted.
-- An order's kitchen and bill remarks are set once, at insert.
GRANT SELECT ON pos_ready_note TO :"runtime_role";
GRANT INSERT (id, branch_id, name, name_ur, sort_order), UPDATE (name, name_ur, sort_order, active) ON pos_ready_note TO :"runtime_role";
GRANT INSERT (kitchen_remark, bill_remark) ON pos_order TO :"runtime_role";

-- Mahir parity slice 1.6 (migration 202612270010_pos_order_drafts,
-- docs/engineering/mahir-1.6-hold-drafts-contract.md 4.4). A held order is
-- inserted once; its only change is OPEN -> RESUMED / DISCARDED (guarded,
-- ended_at stamped by the trigger). Never deleted. data_change is already granted.
GRANT SELECT, INSERT (id, branch_id, business_day_id, pos_counter_id, snapshot, created_by, request_key, request_hash),
  UPDATE (status, ended_by) ON pos_order_draft TO :"runtime_role";

-- Mahir parity slice 3.1 (migration 202612280010_menu_variants,
-- docs/engineering/mahir-3.1-variants-categories-contract.md 3). Variants are a
-- MENU record (menu.manage; raise the menu version); switched off, never
-- deleted. A size's variant link and a category's colour are editable columns.
GRANT SELECT ON menu_variant TO :"runtime_role";
GRANT INSERT (id, branch_id, name, name_ur, letter, sort_order), UPDATE (name, name_ur, letter, sort_order, active)
  ON menu_variant TO :"runtime_role";
GRANT INSERT (variant_id), UPDATE (variant_id) ON menu_item_size TO :"runtime_role";
GRANT INSERT (color), UPDATE (color) ON menu_category TO :"runtime_role";

-- Mahir parity slice 5.1 (migration 202612290010_inventory_recipe_line_order_types,
-- docs/engineering/mahir-5.1-packing-order-type-contract.md 2). A recipe line's
-- order types are written with the line (sorted, all five -> NULL by the trigger).
GRANT INSERT (order_types) ON menu_recipe_line TO :"runtime_role";

-- Mahir parity slice 2.8 (migration 202612300010_pos_rider_delivered,
-- docs/engineering/mahir-2-order-lists-contract.md 5, owner answer 4). "Delivered"
-- sets who marked it and the request's Idempotency-Key once, while the hand-over is
-- OUT (guarded); delivered_at is stamped by the guard (no grant).
GRANT UPDATE (delivered_by, delivered_request_key, delivered_request_hash) ON pos_rider_handover TO :"runtime_role";

-- Mahir parity slice 3.2 (migration 202612310010_deal_option_extra,
-- docs/engineering/mahir-3.2-deal-wizard-contract.md 3). A deal choice
-- option's extra amount is an editable column (a price: history required);
-- price history takes the option as its third target. INSERT-only as before.
GRANT INSERT (extra_price), UPDATE (extra_price) ON menu_deal_part_option TO :"runtime_role";
GRANT INSERT (menu_deal_part_option_id) ON menu_price_history TO :"runtime_role";

-- Mahir parity slice 5.3 (migration 202612310020_inventory_batch_recipes,
-- docs/engineering/mahir-5.3-batch-recipe-contract.md 2.2): batch recipes on the
-- menu recipe tables. Stamped / generated (no grant): output_uom_id, quantity_stock_base.
GRANT INSERT (wip_item_id) ON menu_recipe TO :"runtime_role";
GRANT INSERT (output_quantity, extra_cost, instructions) ON menu_recipe_version TO :"runtime_role";
GRANT INSERT (waste_pct) ON menu_recipe_line TO :"runtime_role";

-- Mahir parity slice 4.1 (migration 202612310040_inventory_prices_levels,
-- docs/engineering/mahir-4.1-prices-levels-contract.md 4.5). Categories are a
-- branch list (switched off, never deleted). The average cost is written only
-- by goods receipt lines (history append-only; the current row points at its
-- latest history row). item_stock_alert is the stock-low state. branch_id is in
-- no UPDATE list; no DELETE or TRUNCATE.
GRANT SELECT ON item_category, item_category_audit, item_cost, item_cost_history, item_stock_alert TO :"runtime_role";
GRANT INSERT (id, branch_id, name), UPDATE (name, active, updated_at) ON item_category TO :"runtime_role";
GRANT INSERT ON item_category_audit TO :"runtime_role";
GRANT INSERT (category_id, default_price, alert_qty, reorder_qty, max_qty),
  UPDATE (category_id, default_price, alert_qty, reorder_qty, max_qty) ON item_master TO :"runtime_role";
GRANT INSERT (item_id, branch_id, avg_cost, last_history_id), UPDATE (avg_cost, last_history_id, updated_at) ON item_cost TO :"runtime_role";
GRANT INSERT (id, branch_id, item_id, source, goods_receipt_line_id, purchase_record_id, stock_before, avg_before, quantity, line_value,
  avg_after, actor_id) ON item_cost_history TO :"runtime_role";
GRANT INSERT (item_id, branch_id, below_alert), UPDATE (below_alert, changed_at) ON item_stock_alert TO :"runtime_role";
-- Branch stock (D-1, D-13) adds the open in-transit quantity through this one function.
GRANT EXECUTE ON FUNCTION inventory_item_in_transit(uuid) TO :"runtime_role";
-- Mahir parity slice 3.3 (migration 202612310050_addon_group_rules,
-- docs/engineering/mahir-3.3-addons-studio-contract.md D-1, 3). An add-on
-- group's min / max rule is an editable column (menu.manage; audited).
GRANT INSERT (min_select, max_select), UPDATE (min_select, max_select) ON menu_addon_group TO :"runtime_role";
-- Mahir parity slice 5.5 (migration 202612310070_inventory_wastage, docs/engineering/mahir-5.5-wastage-contract.md 3.2).
-- Stamped (no grant): wastage_number, conversion_factor, quantity_base, base_uom_id, recorded_role, created_at, business_date,
-- decided_role, decided_at, total_cost, unpriced_lines; lines: base_uom_id, cost; audit: actor_role, occurred_at. No DELETE / TRUNCATE.
GRANT SELECT, INSERT (id, branch_id, kind, location_id, item_id, pack_variant_id, menu_item_size_id, order_type, quantity, reason, note,
  recorded_by, session_id, request_key, request_hash) ON wastage_entry TO :"runtime_role";
GRANT UPDATE (status, decided_by, decision_note, decide_key, decide_hash, recipe_version_id, live_version) ON wastage_entry TO :"runtime_role";
GRANT SELECT, INSERT (id, branch_id, wastage_id, line_no, item_id, quantity_base, rate, rate_source, stock_movement_id, covered_by_count_line_id)
  ON wastage_line TO :"runtime_role";
GRANT INSERT (id, branch_id, wastage_id, action, actor_id, session_id, after_data) ON wastage_audit TO :"runtime_role";
GRANT USAGE ON SEQUENCE wastage_no_seq TO :"runtime_role";
GRANT SELECT ON pos_spare_wastage_read TO :"runtime_role";
-- Mahir parity slice 5.2 (migration 202612310090_inventory_recipe_tools,
-- docs/engineering/mahir-5.2-recipe-tools-contract.md 2). Stamped (no grant): menu_recipe_group_assignment.id, actor_role, assigned_at.
GRANT SELECT ON recipe_group, recipe_group_audit, menu_recipe_group_assignment TO :"runtime_role";
GRANT INSERT (id, branch_id, name), UPDATE (name, active, updated_at) ON recipe_group TO :"runtime_role";
GRANT INSERT ON recipe_group_audit TO :"runtime_role";
GRANT INSERT (branch_id, recipe_id, group_id, actor_id) ON menu_recipe_group_assignment TO :"runtime_role";
-- Mahir parity slice 3.4 (migration 202612310110_menu_food_timing,
-- docs/engineering/mahir-3.4-food-timing-contract.md D-1, D-4, 3). A category's
-- or item's selling days and hours are editable columns (menu.manage; audited).
GRANT INSERT (sell_days, sell_from, sell_to), UPDATE (sell_days, sell_from, sell_to) ON menu_category, menu_item TO :"runtime_role";
-- Preparation time per item (migration 202612310710_menu_item_preparation_time,
-- docs/engineering/item-preparation-time-contract.md 2): an editable column (menu.manage; audited). Stamped (no grant):
-- kds_ticket.prep_minutes, prep_general.
GRANT INSERT (prep_minutes), UPDATE (prep_minutes) ON menu_item TO :"runtime_role";
-- Mahir parity slice 5.4 (migration 202612310140_inventory_production, docs/engineering/mahir-5.4-production-contract.md 3.2).
-- Stamped (no grant): scale, updated_at, finalized_role, finalized_at, extra_cost, input_cost, unpriced_lines, total_cost,
-- unit_cost, output_cost, business_date; lines: planned_quantity_base, conversion_factor, quantity_base, base_uom_id, cost;
-- outputs 2 …: conversion_factor, quantity_base, base_uom_id, cost, unit_cost.
GRANT INSERT (mode, recipe_version_id, make_quantity_base, share_pct) ON production_batch TO :"runtime_role";
GRANT UPDATE (pack_variant_id, quantity, note, make_quantity_base, share_pct, revision, status, stock_movement_id, updated_by, finalized_by,
  finalize_key, finalize_hash) ON production_batch TO :"runtime_role";
GRANT SELECT, INSERT (id, branch_id, batch_id, revision, line_no, item_id, recipe_line_id, pack_variant_id, quantity, stock_movement_id,
  reverses_line_id, rate, rate_source), UPDATE (stock_movement_id, rate, rate_source) ON production_batch_line TO :"runtime_role";
GRANT SELECT, INSERT (id, branch_id, batch_id, revision, output_no, item_id, pack_variant_id, quantity, share_pct, stock_movement_id,
  reverses_output_id), UPDATE (stock_movement_id) ON production_batch_output TO :"runtime_role";
-- Mahir parity slice 3.5 (migration 202612310160_menu_change_undo,
-- docs/engineering/mahir-3.5-menu-changes-undo-contract.md D-1, D-5, 3). The
-- "Menu changes" list reads the menu audit (until now written only); an undo
-- row names the change it undid. Both tables stay insert-only (no UPDATE /
-- DELETE / TRUNCATE; triggers refuse them too).
GRANT SELECT ON menu_audit TO :"runtime_role";
GRANT INSERT (undo_of) ON menu_audit, menu_price_history TO :"runtime_role";
-- Mahir parity slice 5.6 (migration 202612310200_inventory_expiry_label, docs/engineering/mahir-5.6-expiry-label-contract.md 3.2).
-- Stamped (no grant): inventory_setting.updated_at; audit: actor_role, occurred_at. No DELETE / TRUNCATE; the audit gets no UPDATE.
GRANT SELECT ON inventory_setting, inventory_setting_audit TO :"runtime_role";
GRANT INSERT (branch_id, expiry_label_enabled, updated_by), UPDATE (expiry_label_enabled, updated_by) ON inventory_setting TO :"runtime_role";
GRANT INSERT (id, branch_id, actor_id, session_id, before_data, after_data) ON inventory_setting_audit TO :"runtime_role";
GRANT INSERT (shelf_life_value, shelf_life_unit), UPDATE (shelf_life_value, shelf_life_unit) ON item_master TO :"runtime_role";
-- Mahir parity slice 1.10 (migration 202612310230_pos_expenses_handover, docs/engineering/mahir-1.10-top-bar-contract.md 5).
-- Stamped (no grant): pos_expense_head.created_at, updated_at. No DELETE or TRUNCATE.
GRANT SELECT, INSERT (id, branch_id, name, sort_order, active, created_by),
  UPDATE (name, sort_order, active, updated_by) ON pos_expense_head TO :"runtime_role";
GRANT INSERT (expense_head_id, expense_head_name, handover_to, corrects_entry_id) ON pos_cash_entry TO :"runtime_role";
-- Mahir parity slice 4.2 (migration 202612310300_inventory_purchase_bill,
-- docs/engineering/mahir-4.2-purchase-bill-contract.md 4.6). Bills, their lines and files are insert-only
-- (generated: balance, payment_status; stamped: created_at). The GR number counter grows by one. No UPDATE on the
-- bill tables; no DELETE or TRUNCATE anywhere.
GRANT SELECT ON inventory_doc_counter, purchase_bill, purchase_bill_line, purchase_bill_file TO :"runtime_role";
GRANT INSERT (branch_id, doc_kind, last_number), UPDATE (last_number) ON inventory_doc_counter TO :"runtime_role";
GRANT INSERT (id, branch_id, goods_receipt_id, supplier_id, receipt_date, bill_number, items_amount, discount_type, discount_value,
  discount_amount, tax_amount, other_charges, bill_total, amount_paid, payment_method, created_by) ON purchase_bill TO :"runtime_role";
GRANT INSERT (goods_receipt_line_id, purchase_bill_id, branch_id, line_amount, discount_share, tax_share, charges_share, landed_amount)
  ON purchase_bill_line TO :"runtime_role";
GRANT INSERT (id, branch_id, purchase_bill_id, media_type, size_bytes, original_size_bytes, sha256, storage_path, uploaded_by, request_key)
  ON purchase_bill_file TO :"runtime_role";
-- Mahir parity slice 3.6b (migration 202612310320_menu_price_groups,
-- docs/engineering/mahir-3.6b-price-groups-contract.md 2). Price groups and
-- their prices per size are MENU records (raise the menu version); switched
-- off / emptied, never deleted. A group price is a price (history required);
-- price history takes it as its fourth target. INSERT-only as before.
GRANT SELECT, INSERT (id, branch_id, name, name_ur, order_types, sort_order, active),
  UPDATE (name, name_ur, order_types, sort_order, active) ON menu_price_group TO :"runtime_role";
GRANT SELECT, INSERT (id, branch_id, price_group_id, menu_item_size_id, price), UPDATE (price) ON menu_price_group_price TO :"runtime_role";
GRANT INSERT (menu_price_group_price_id) ON menu_price_history TO :"runtime_role";
GRANT EXECUTE ON FUNCTION pos_group_prices(uuid), pos_group_price(uuid, text) TO :"runtime_role";
-- Mahir parity slice 3.6c (migration 202612310360_menu_price_group_addons, owner PKQ-135): a group price may be an
-- add-on's (menu_addon_id instead of menu_item_size_id); same rules, still INSERT / UPDATE (price) only.
GRANT INSERT (menu_addon_id) ON menu_price_group_price TO :"runtime_role";
GRANT EXECUTE ON FUNCTION pos_group_addon_prices(uuid), pos_group_addon_price(uuid, text) TO :"runtime_role";
-- Mahir parity slice 1.11 (migration 202612310340_pos_customer_delivery, docs/engineering/mahir-1.11-customer-delivery-contract.md 4).
-- Stamped by triggers (no grant): blacklisted_at, plan_no, created_tx, planned_at, correction_no, corrected_at. No DELETE or TRUNCATE.
-- The pos_order UPDATE on the three delivery columns is accepted by both order guards only with the matching
-- correction row of the same transaction (pos_order_delivery_corrected); any other update of them is refused.
GRANT UPDATE (blacklist_reason, blacklisted_by, blacklist_approved_by, blacklist_request_id) ON pos_customer TO :"runtime_role";
-- Amendment 1 (contract 13.3, PKQ-150): a BLACKLIST approval request names its customer (no order).
GRANT INSERT (customer_id) ON pos_approval_request TO :"runtime_role";
GRANT SELECT, INSERT (id, branch_id, order_id, rider_id, planned_by) ON pos_order_rider_plan TO :"runtime_role";
GRANT SELECT, INSERT (id, branch_id, order_id, old_area_id, new_area_id, old_area_charge, new_area_charge, old_delivery_charge,
  old_address, new_address, reason, corrected_by) ON pos_order_delivery_correction TO :"runtime_role";
GRANT UPDATE (delivery_area_id, area_delivery_charge, delivery_address) ON pos_order TO :"runtime_role";
GRANT INSERT (correction_id) ON pos_delivery_charge_change TO :"runtime_role";
-- Mahir parity slice 4.3 (migration 202612310370_inventory_purchase_demand_return,
-- docs/engineering/mahir-4.3-purchase-demand-return-contract.md 4.9). Demands, their lines, cancels, rejections,
-- PO links, returns, their lines and both audit tables are insert-only. Stamped by triggers (no grant):
-- created_role, cancelled_role, rejected_role, rejected_quantity_base, return_date, base_quantity, actor_role,
-- created_at, occurred_at. No UPDATE, DELETE or TRUNCATE on any 4.3 table.
GRANT SELECT ON purchase_demand, purchase_demand_line, purchase_demand_cancel, purchase_demand_line_rejection,
  purchase_demand_order_link, purchase_demand_line_progress, purchase_demand_audit, purchase_return, purchase_return_line,
  purchase_return_audit TO :"runtime_role";
GRANT INSERT (id, branch_id, demand_number, location_id, needed_by, note, created_by, request_key, request_hash) ON purchase_demand TO :"runtime_role";
GRANT INSERT (id, purchase_demand_id, branch_id, line_no, item_id, brand_id, pack_variant_id, quantity, conversion_factor, quantity_base, note)
  ON purchase_demand_line TO :"runtime_role";
GRANT INSERT (purchase_demand_id, branch_id, reason, cancelled_by) ON purchase_demand_cancel TO :"runtime_role";
GRANT INSERT (id, demand_line_id, branch_id, reason, rejected_by) ON purchase_demand_line_rejection TO :"runtime_role";
GRANT INSERT (id, demand_line_id, branch_id, purchase_order_id, purchase_order_line_id, quantity_base, created_by)
  ON purchase_demand_order_link TO :"runtime_role";
GRANT INSERT (id, branch_id, return_number, goods_receipt_id, purchase_bill_id, supplier_id, location_id, goods_amount, discount_amount,
  tax_amount, return_value, created_by, request_key, request_hash) ON purchase_return TO :"runtime_role";
GRANT INSERT (id, purchase_return_id, branch_id, line_no, goods_receipt_line_id, item_id, pack_quantity, goods_amount, discount_amount,
  tax_amount, return_value, cost_value, reason, stock_movement_id) ON purchase_return_line TO :"runtime_role";
GRANT INSERT (id, purchase_demand_id, branch_id, actor_id, action, demand_line_id, after_data) ON purchase_demand_audit TO :"runtime_role";
GRANT INSERT (id, purchase_return_id, branch_id, actor_id, action, after_data) ON purchase_return_audit TO :"runtime_role";
GRANT INSERT (purchase_return_line_id) ON item_cost_history TO :"runtime_role";
-- Mahir parity slice 4.4 Part A (migration 202612310390_inventory_supplier_ledger,
-- docs/engineering/mahir-4.4-supplier-ledger-contract.md 4). Payments, reversals, decisions, cheque events and opening
-- balances are insert-only. Stamped by triggers (no grant): bank_name, payment_date, supplier_id (reversal, decision,
-- cheque event), version_no, created_role, created_at. supplier_ledger_audit is written by the database (no grant).
-- No UPDATE, DELETE or TRUNCATE on any 4.4 table.
GRANT SELECT ON supplier_payment, supplier_payment_reversal, supplier_payment_decision, supplier_cheque_event, supplier_opening_balance,
  supplier_payment_state, supplier_ledger_line, pos_bank_account_read TO :"runtime_role";
GRANT INSERT (id, branch_id, payment_number, direction, supplier_id, amount, method, bank_method_id, reference, note, created_by, request_key,
  request_hash) ON supplier_payment TO :"runtime_role";
GRANT INSERT (id, branch_id, payment_id, reason, created_by, request_key, request_hash) ON supplier_payment_reversal TO :"runtime_role";
GRANT INSERT (id, branch_id, payment_id, reversal_id, decision, reason, via_password, created_by, request_key, request_hash)
  ON supplier_payment_decision TO :"runtime_role";
GRANT INSERT (id, branch_id, payment_id, purchase_bill_id, outcome, reason, created_by, request_key, request_hash)
  ON supplier_cheque_event TO :"runtime_role";
GRANT INSERT (id, branch_id, supplier_id, amount, as_of_date, note, reason, created_by, request_key, request_hash)
  ON supplier_opening_balance TO :"runtime_role";
-- Mahir parity slice 4.4 Part B (migration 202612310400_inventory_supplier_price_list,
-- docs/engineering/mahir-4.4b-price-list-contract.md 4). Agreed rate versions are insert-only. Stamped by the guard
-- (no grant): item_id, created_role, created_at. supplier_price_audit is written by the database (no grant).
-- No UPDATE, DELETE or TRUNCATE.
GRANT SELECT ON supplier_price, supplier_price_period TO :"runtime_role";
GRANT INSERT (id, branch_id, supplier_id, pack_variant_id, version_no, rate, start_date, note, created_by, request_key, request_hash)
  ON supplier_price TO :"runtime_role";
-- Mahir parity slice 7.1 (migration 202612310410_identity_custom_roles, docs/engineering/mahir-7.1-custom-roles-contract.md 2).
-- Custom roles are never deleted; DELETE is granted on their list only (rows are replaced like role_permission, always with a
-- PERMISSIONS_CHANGED row). base_role and created_* are never updatable (also refused by the guard). No TRUNCATE.
GRANT SELECT ON custom_role, custom_role_permission, role_permission_change TO :"runtime_role";
GRANT INSERT (id, name, description, base_role, created_by, updated_by), UPDATE (name, description, active, updated_at, updated_by)
  ON custom_role TO :"runtime_role";
GRANT INSERT (custom_role_id, permission_code, granted_at, granted_by), DELETE ON custom_role_permission TO :"runtime_role";
GRANT INSERT (role, changed_at, changed_by), UPDATE (changed_at, changed_by) ON role_permission_change TO :"runtime_role";
GRANT INSERT (custom_role_id), UPDATE (custom_role_id) ON app_user TO :"runtime_role";
-- Mahir parity slice 4.4 Part C (migration 202612310420_inventory_repeating_order,
-- docs/engineering/mahir-4.4c-repeating-order-contract.md 3). Orders, versions, lines, drafts and decisions are
-- insert-only. Stamped by triggers (no grant): created_at, created_role, item_id, brand_id (line), version_id and
-- business_date (draft). Drafts are made only through inventory_make_repeat_drafts. repeat_order_audit is written by
-- the database (no grant). No UPDATE, DELETE or TRUNCATE.
GRANT SELECT ON repeat_order, repeat_order_version, repeat_order_line, repeat_order_current, repeat_order_draft, repeat_order_draft_line,
  repeat_order_draft_decision, repeat_order_draft_state TO :"runtime_role";
GRANT INSERT (id, branch_id, supplier_id, created_by) ON repeat_order TO :"runtime_role";
GRANT INSERT (id, repeat_order_id, branch_id, version_no, stopped, days_mask, reason, created_by, request_key, request_hash)
  ON repeat_order_version TO :"runtime_role";
GRANT INSERT (id, version_id, branch_id, line_no, pack_variant_id, quantity, rate) ON repeat_order_line TO :"runtime_role";
GRANT INSERT (id, branch_id, repeat_order_id) ON repeat_order_draft TO :"runtime_role";
GRANT INSERT (draft_id, branch_id, decision, purchase_order_id, reason, created_by) ON repeat_order_draft_decision TO :"runtime_role";
GRANT EXECUTE ON FUNCTION inventory_make_repeat_drafts(text), inventory_repeat_order_block(uuid, date) TO :"runtime_role";
-- Mahir parity slice 4.5 (migration 202612310430_inventory_station_stock_categories,
-- docs/engineering/mahir-4.5-issuance-contract.md 3). Station category sets are insert-only versions. Stamped by the
-- guard (no grant): created_role, created_at. No UPDATE, DELETE or TRUNCATE.
GRANT SELECT ON station_stock_category_version, station_stock_category_line, station_stock_category_current TO :"runtime_role";
GRANT INSERT (id, branch_id, pos_department_id, version_no, category_count, created_by, session_id)
  ON station_stock_category_version TO :"runtime_role";
GRANT INSERT (version_id, branch_id, item_category_id) ON station_stock_category_line TO :"runtime_role";
-- 4.1a "sent by" on the transfer list: only who created a transfer (the CREATE row's actor), never before/after data.
GRANT SELECT (stock_transfer_id, action, actor_id) ON stock_transfer_audit TO :"runtime_role";

-- Mahir parity slice 6.3 (migration 202612310440_inventory_stock_day_snapshot,
-- docs/engineering/mahir-6.3-daily-movement-contract.md 3.1). The day-end snapshot is derived data written only by
-- the SECURITY DEFINER refresh: SELECT on both tables, no INSERT, UPDATE, DELETE or TRUNCATE; EXECUTE on the refresh
-- only (not on inventory_stock_snapshot_diff, inventory_stock_snapshot_settled or inventory_stock_snapshot_rebuild_from).
GRANT SELECT ON stock_snapshot_day, stock_day_snapshot TO :"runtime_role";
GRANT EXECUTE ON FUNCTION inventory_stock_snapshot_refresh(text, integer) TO :"runtime_role";

-- Mahir parity slice 4.6 (migration 202612310450_inventory_stock_adjustment, docs/engineering/mahir-4.6-adjustment-contract.md 3).
-- Insert-only: document, lines, decision, posting (no UPDATE / DELETE / TRUNCATE). Stamped (no grant): adjustment_number,
-- created_role, created_at, business_date; lines: conversion_factor, quantity_base, base_uom_id; decision: decided_role,
-- decided_at; posting: branch_id, adjustment_id, unit_cost, cost_source, value, balance_after; reasons: seed_code,
-- created_at, updated_at. stock_adjustment_reason_audit is written by the database (no grant). Reasons are never deleted.
GRANT SELECT ON stock_adjustment_reason, stock_adjustment, stock_adjustment_line, stock_adjustment_decision, stock_adjustment_posting
  TO :"runtime_role";
GRANT INSERT (id, branch_id, name, direction, note_required, sort_order, created_by),
  UPDATE (name, direction, note_required, sort_order, active, updated_by) ON stock_adjustment_reason TO :"runtime_role";
GRANT EXECUTE ON FUNCTION inventory_seed_adjustment_reasons(text) TO :"runtime_role";
GRANT INSERT (id, branch_id, location_id, line_count, created_by, session_id, request_key, request_hash) ON stock_adjustment TO :"runtime_role";
GRANT INSERT (id, branch_id, adjustment_id, line_no, item_id, pack_variant_id, direction, quantity, reason_id, note)
  ON stock_adjustment_line TO :"runtime_role";
GRANT INSERT (id, branch_id, adjustment_id, decision, reason, decided_by, session_id, request_key, request_hash)
  ON stock_adjustment_decision TO :"runtime_role";
GRANT INSERT (line_id, stock_movement_id) ON stock_adjustment_posting TO :"runtime_role";

-- Mahir parity slice 10.1 (migration 202612310500_accounts_ledger_core, docs/engineering/mahir-10.1-ledger-core-contract.md 3).
-- Entries, lines, decisions and files are insert-only: no UPDATE, DELETE or TRUNCATE. Stamped by the guards (no grant):
-- series, entry_number, event_date, needs_decision, created_role, created_tx, created_at, an account's active /
-- updated_* at insert. Not granted in 10.1: the source columns of an automatic entry, rule, settles_line_id,
-- acc_source_skip (10.3 / 10.4), acc_year.status (10.9). Months are created and acc_audit is written by the database.
GRANT SELECT ON acc_account, acc_year, acc_month, acc_doc_counter, acc_entry, acc_entry_line, acc_entry_decision, acc_entry_file,
  acc_entry_state, acc_ledger_line TO :"runtime_role";
GRANT INSERT (id, branch_id, code, name, account_group, system_key, hand_allowed, party_kind, created_by),
  UPDATE (code, name, account_group, active, updated_by) ON acc_account TO :"runtime_role";
GRANT INSERT (id, branch_id, name, start_date, end_date, created_by) ON acc_year TO :"runtime_role";
GRANT UPDATE (status, changed_by, reason) ON acc_month TO :"runtime_role";
GRANT INSERT (branch_id, series, last_number), UPDATE (last_number) ON acc_doc_counter TO :"runtime_role";
GRANT INSERT (id, branch_id, kind, entry_date, narration, reference, reverses_entry_id, created_by, request_key, request_hash)
  ON acc_entry TO :"runtime_role";
GRANT INSERT (id, branch_id, entry_id, line_no, account_id, debit, credit, customer_id, supplier_id, rider_id, staff_id, remark)
  ON acc_entry_line TO :"runtime_role";
GRANT INSERT (id, branch_id, entry_id, decision, reason, created_by, request_key, request_hash) ON acc_entry_decision TO :"runtime_role";
GRANT INSERT (id, branch_id, entry_id, media_type, size_bytes, original_size_bytes, sha256, storage_path, uploaded_by, request_key)
  ON acc_entry_file TO :"runtime_role";

-- Mahir parity slice 9.1 (migration 202612310600_pos_complaints_reviews, docs/engineering/mahir-9.1-complaints-reviews-contract.md 3).
-- Reviews, complaint items and complaint history are insert-only; of a complaint only its working state changes (always with a
-- history row, checked at COMMIT). Stamped by triggers (no grant): created_at, updated_at, created_tx. No DELETE or TRUNCATE.
GRANT SELECT ON pos_review, pos_complaint, pos_complaint_line, pos_complaint_event TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, customer_id, contact_name, contact_phone, food, delivery, staff, remark, request_key, request_hash,
  created_by) ON pos_review TO :"runtime_role";
GRANT INSERT (id, branch_id, complaint_number, order_id, customer_id, review_id, contact_name, contact_phone, category, received_via, subject,
  description, request_key, request_hash, priority, assigned_to, due_at, created_by),
  UPDATE (status, priority, assigned_to, due_at, version) ON pos_complaint TO :"runtime_role";
GRANT INSERT (id, branch_id, complaint_id, order_id, order_line_id, created_by) ON pos_complaint_line TO :"runtime_role";
GRANT INSERT (id, branch_id, complaint_id, event_no, note, status, priority, assigned_to, due_at, created_by)
  ON pos_complaint_event TO :"runtime_role";


-- Mahir parity slice 9.2 (migration 202612310610_pos_halls_bookings, docs/engineering/mahir-9.2-halls-bookings-contract.md 5).
-- Halls and a waiter's halls are setup lists (switched off, never deleted). A booking changes only together with a history row
-- (checked at COMMIT); the history is insert-only and its after_data is written by the database. Stamped by triggers (no grant):
-- created_at, updated_at, ends_at, seated_at. No DELETE or TRUNCATE.
GRANT SELECT ON pos_hall, pos_waiter_hall, pos_booking, pos_booking_table, pos_booking_event TO :"runtime_role";
GRANT INSERT (id, branch_id, name, sort_order), UPDATE (name, sort_order, active) ON pos_hall TO :"runtime_role";
GRANT INSERT (hall_id, seats), UPDATE (hall_id, seats) ON pos_table TO :"runtime_role";
GRANT INSERT (id, branch_id, waiter_id, hall_id), UPDATE (active) ON pos_waiter_hall TO :"runtime_role";
GRANT INSERT (id, branch_id, status, starts_at, stay_minutes, guests, guest_name, guest_phone, customer_id, kind, request, request_key,
  request_hash, created_by),
  UPDATE (status, starts_at, stay_minutes, guests, guest_name, guest_phone, customer_id, kind, request, released_at, version)
  ON pos_booking TO :"runtime_role";
GRANT INSERT (id, branch_id, booking_id, pos_table_id, position, chosen, held, hold_from, hold_until),
  UPDATE (position, chosen, held, hold_from, hold_until) ON pos_booking_table TO :"runtime_role";
GRANT INSERT (id, branch_id, booking_id, event_no, action, note, created_by) ON pos_booking_event TO :"runtime_role";

-- Mahir parity slice 4.7 (migration 202612310620_inventory_closing_reconciliation, docs/engineering/mahir-4.7-closing-contract.md 4).
-- Count type and business date are given at start only (no UPDATE). Results stay insert-only; their reason and Rs
-- columns (reason_id, reason_note, unit_cost, cost_source, difference_value) are stamped by the database (no grant).
-- The finaliser's reason per line is saved / changed while SUBMITTED (stamped: stock_count_id, branch_id, chosen_at).
-- Reasons: seed_code, created_at, updated_at stamped; daily list: created_at, updated_at stamped. stock_count_setup_audit
-- is written by the database (no grant). No DELETE or TRUNCATE.
GRANT INSERT (count_type, business_date) ON stock_count TO :"runtime_role";
GRANT SELECT ON stock_count_reason, stock_count_line_reason, stock_count_daily_item TO :"runtime_role";
GRANT INSERT (id, branch_id, name, direction, note_required, sort_order, created_by),
  UPDATE (name, direction, note_required, sort_order, active, updated_by) ON stock_count_reason TO :"runtime_role";
GRANT EXECUTE ON FUNCTION inventory_seed_count_reasons(text) TO :"runtime_role";
GRANT INSERT (line_id, reason_id, note, chosen_by), UPDATE (reason_id, note, chosen_by) ON stock_count_line_reason TO :"runtime_role";
GRANT INSERT (id, branch_id, location_id, item_id, created_by, updated_by), UPDATE (active, updated_by)
  ON stock_count_daily_item TO :"runtime_role";

-- Mahir slice 6.5 (migration 202612310630_inventory_food_cost_target, docs/engineering/mahir-6.5-food-cost-contract.md 3).
-- Targets are insert-only. Stamped (no grant): id, actor_role, created_at. No UPDATE, DELETE or TRUNCATE.
GRANT SELECT ON pos_menu_price_read, pos_department_read, food_cost_target TO :"runtime_role";
GRANT INSERT (branch_id, department_id, target_pct, actor_id) ON food_cost_target TO :"runtime_role";

-- Mahir parity slice 6.9 (migration 202612310680_inventory_kitchen_levels,
-- docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 3). Levels per kitchen: cleared, never deleted. below_alert is
-- not insertable (a new row starts false). Item, kitchen, branch and created_at are never updatable. No DELETE or TRUNCATE.
GRANT SELECT ON item_kitchen_level TO :"runtime_role";
GRANT INSERT (item_id, location_id, branch_id, alert_qty, reorder_qty, max_qty),
  UPDATE (alert_qty, reorder_qty, max_qty, below_alert, updated_at) ON item_kitchen_level TO :"runtime_role";


-- Mahir parity slice 9.4 (migration 202612310660_pos_customer_groups_levels, docs/engineering/mahir-9.4-groups-levels-contract.md 4).
-- Setup lists: switched off, never deleted. created_at, updated_at are stamped by triggers (no grant). The seed function
-- pos_seed_customer_levels() belongs to the migration owner only. No DELETE or TRUNCATE.
GRANT SELECT ON pos_customer_group, pos_customer_level TO :"runtime_role";
GRANT INSERT (id, branch_id, name, sort_order), UPDATE (name, sort_order, active) ON pos_customer_group TO :"runtime_role";
GRANT INSERT (id, branch_id, name, colour, rank, min_spend, min_orders, window_days, hold_days),
  UPDATE (name, colour, rank, min_spend, min_orders, window_days, hold_days, active) ON pos_customer_level TO :"runtime_role";
GRANT UPDATE (group_id) ON pos_customer TO :"runtime_role";

-- Mahir parity slice 8.5 (migration 202612310690_pos_delivery_time_limit,
-- docs/engineering/mahir-8.5-timing-waiter-contract.md 3). The delivery time limit (starts at 40) is part
-- of the per-branch POS setting row (SELECT on pos_setting is granted above).
GRANT INSERT (delivery_limit_minutes), UPDATE (delivery_limit_minutes) ON pos_setting TO :"runtime_role";

-- Mahir parity slice 10.2 (migration 202612310720_accounts_opening_balances, docs/engineering/mahir-10.2-opening-balances-contract.md).
-- The opening entry's cut-off and the mark of a money account; the read functions of POS and Inventory are SELECT only.
GRANT INSERT (cut_off_at) ON acc_entry TO :"runtime_role";
GRANT INSERT (money_kind), UPDATE (money_kind) ON acc_account TO :"runtime_role";
GRANT EXECUTE ON FUNCTION acc_writers_settled(), pos_accounts_last_close_read(text, date), pos_accounts_opening_read(text, date, timestamptz),
  inventory_accounts_supplier_read(text, date, timestamptz), inventory_accounts_stock_read(text, date, timestamptz) TO :"runtime_role";

-- Mahir parity slice 10.3 (migration 202612310750_accounts_counter_entries, docs/engineering/mahir-10.3-counter-entries-contract.md).
-- Automatic entries are written by acc_post_counter_day (SECURITY DEFINER) only: still no INSERT on the source columns of
-- acc_entry, on acc_entry_line.rule or on acc_source_skip, and no EXECUTE on the functions it calls inside.
GRANT SELECT ON acc_link, acc_to_sort_line, acc_source_skip TO :"runtime_role";
GRANT INSERT (id, branch_id, expense_head_id, payment_method_id, method_kind, account_id, updated_by), UPDATE (account_id, updated_by)
  ON acc_link TO :"runtime_role";
GRANT INSERT (settles_line_id) ON acc_entry_line TO :"runtime_role";
GRANT EXECUTE ON FUNCTION acc_link_fits(uuid, boolean), acc_books_start(text), acc_pending_days(text), pos_accounts_days_read(text, date),
  acc_post_counter_day(text, uuid) TO :"runtime_role";

-- Two servers, stage 3 (migration 202612310730_platform_sync_heartbeat, ADR-0028): one row, overwritten. No DELETE or TRUNCATE.
GRANT SELECT, INSERT, UPDATE ON sync_heartbeat TO :"runtime_role";

-- CRM-2 (migration 202612310740_pos_customer_lists, docs/engineering/crm-2-customer-lists-contract.md 3). Allergy and
-- preference of a customer; the limits of the customer lists on the per-branch POS setting row (a new row takes the start
-- values of the columns, so no INSERT; SELECT on both tables is granted above).
GRANT INSERT (allergy, preference), UPDATE (allergy, preference) ON pos_customer TO :"runtime_role";
GRANT UPDATE (crm_new_days, crm_regular_days, crm_regular_orders, crm_not_seen_days, crm_lost_days, crm_top_days, crm_top_count,
  crm_complaint_days) ON pos_setting TO :"runtime_role";

-- Mahir parity slice 10.4a (migration 202612310770_inventory_supplier_payment_parts, docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 2).
-- Parts are insert-only and written with their payment or bill. Stamped by triggers (no grant): supplier_id, account_kind, account_name, created_at.
-- How a new payment or bill was paid stands in its parts: the guards refuse a value in the old columns (method, bank_method_id, reference,
-- purchase_bill.payment_method), so their older grants above give nothing.
GRANT SELECT ON pos_money_account_read, supplier_payment_part, supplier_payment_leg, supplier_payment_head, supplier_payment_part_state TO :"runtime_role";
GRANT INSERT (id, branch_id, payment_id, purchase_bill_id, part_no, amount, method, cash_from, account_method_id, reference) ON supplier_payment_part TO :"runtime_role";
GRANT INSERT (payment_part_id) ON supplier_cheque_event TO :"runtime_role";

-- Mahir parity slice 11.1 (migration 202612310790_activity_log_read, docs/engineering/mahir-11.1-activity-contract.md 2).
-- The Activity screen reads audit rows only through these SECURITY DEFINER functions (one branch, at most 31 days, a row
-- limit, personal values hidden). No SELECT on the view activity_log or on any audit table; the audit tables stay
-- insert-only. activity_hide(), activity_deal_extras() and activity_check_range() are called by them only (no grant).
GRANT EXECUTE ON FUNCTION
  activity_log_page(text, timestamptz, timestamptz, text[], text[], text[], boolean, text, uuid[], timestamptz, uuid, integer),
  activity_log_counts(text, timestamptz, timestamptz, text[], text[], text[], text), activity_order_events(text, uuid) TO :"runtime_role";

-- Mahir parity slice 11.3 (migration 202612310820_pos_tax_by_payment_method, docs/engineering/mahir-11.3-tax-bill-number-contract.md).
-- The second tax rate, the bill mark and the tax invoice lines are written once, with their row: no UPDATE of them on a bill, a
-- payment, a hand-over or a refund. pos_bill_tax and the other functions of the CHECKs run as before.
GRANT UPDATE (digital_tax_rate, bill_mark, tax_invoice_on, tax_invoice_authority, tax_registered_name, tax_registration_no) ON pos_setting TO :"runtime_role";
GRANT INSERT (tax_group), UPDATE (tax_group) ON pos_payment_method TO :"runtime_role";
GRANT INSERT (tax_group, digital_tax_rate, digital_amount, digital_tax_amount, bill_mark, tax_invoice_authority, tax_registered_name,
  tax_registration_no) ON pos_bill TO :"runtime_role";
GRANT INSERT (tax_group) ON pos_payment TO :"runtime_role";
GRANT INSERT (digital_tax_rate, digital_due) ON pos_rider_handover TO :"runtime_role";
GRANT INSERT (digital_amount, digital_tax_amount) ON pos_refund TO :"runtime_role";
GRANT SELECT ON pos_tax_line TO :"runtime_role";
GRANT EXECUTE ON FUNCTION pos_price_before_tax(text, numeric) TO :"runtime_role";

-- CRM-3 (migration 202612310760_pos_follow_up_call, docs/engineering/crm-3-follow-up-calls-contract.md 3). A call changes only
-- together with a step (checked at COMMIT); steps are insert-only. Stamped by triggers (no grant): created_at, no_contact_at.
-- No DELETE or TRUNCATE.
GRANT SELECT ON pos_follow_up_call, pos_follow_up_event TO :"runtime_role";
GRANT INSERT (id, branch_id, customer_id, kind, subject, assigned_to, due_date, request_key, request_hash, created_by),
  UPDATE (assigned_to, due_date, status, version) ON pos_follow_up_call TO :"runtime_role";
GRANT INSERT (id, branch_id, call_id, event_no, action, answer, note, status, assigned_to, due_date, created_by)
  ON pos_follow_up_event TO :"runtime_role";
GRANT UPDATE (no_contact_via, no_contact_by) ON pos_customer TO :"runtime_role";

-- CRM-4 (migration 202612310800_pos_customer_special_days, docs/engineering/crm-4-special-days-contract.md 3). The special
-- days of a customer; a call keeps the special day it was made for (INSERT only).
GRANT INSERT (birthday, special_day_1, special_day_1_name, special_day_2, special_day_2_name),
  UPDATE (birthday, special_day_1, special_day_1_name, special_day_2, special_day_2_name) ON pos_customer TO :"runtime_role";
GRANT INSERT (special_date) ON pos_follow_up_call TO :"runtime_role";

-- Mahir parity slice 10.4b (migration 202612310830_accounts_purchase_stock_entries, docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 3 to 5).
-- As 10.3: entries are written by acc_post_event and acc_close_month (SECURITY DEFINER) only. No EXECUTE on inventory_accounts_event_read and acc_event_lines, which they
-- call inside, no write on acc_month_close, and still none on the source columns, acc_entry_line.rule and acc_source_skip.
-- Migration 202612310960_accounts_late_opening_stock (docs/engineering/late-opening-stock-contract.md 4) makes acc_month_figures anew and adds inventory_accounts_late_opening_read and inventory_accounts_rate_without_average: without this block after it opening balances, preview and close fail. After its Down run the script of the release before.
GRANT SELECT ON acc_purchase_tax_setting, acc_month_close TO :"runtime_role";
GRANT INSERT (id, branch_id, claimed_back, created_by) ON acc_purchase_tax_setting TO :"runtime_role";
GRANT EXECUTE ON FUNCTION acc_purchase_tax_claimed(text, timestamptz), acc_event_day(text, date, date), acc_pending_events(text), acc_post_event(text, text, uuid, text),
  acc_sort_pairs(text), acc_month_figures(text, uuid, timestamptz), acc_check_month_lock(text, date, date), acc_close_month(text, uuid, uuid, uuid[]),
  inventory_accounts_events_read(text, date, timestamptz), inventory_accounts_month_read(text, date, date, timestamptz),
  inventory_accounts_supplier_days_read(text, date, date, timestamptz), inventory_accounts_stock_days_read(text, date, date),
  inventory_accounts_late_opening_read(text, date, date, timestamptz, uuid[]), inventory_accounts_rate_without_average(text, uuid, timestamptz) TO :"runtime_role";

-- UI Counter 7 (migration 202612310850_pos_due_orders, docs/engineering/ui-counter-7-due-order-contract.md). A press of "Due" and its
-- end: the amounts and both times are stamped by the guard (no grant). No DELETE or TRUNCATE.
GRANT SELECT ON pos_order_due, pos_order_slip TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, customer_name, customer_phone, marked_by), UPDATE (removed_by) ON pos_order_due TO :"runtime_role";

-- Mahir parity slice 11.5 (migration 202612310900_staff_record, docs/engineering/mahir-11.5-staff-contract.md 2). Staff and
-- positions are never deleted. Stamped by triggers (no grant): version, created_at, updated_at and, on a new row, updated_by.
-- staff_audit is written by the database and read through the activity functions only (no grant). No DELETE or TRUNCATE.
GRANT SELECT ON staff_position, staff_member TO :"runtime_role";
GRANT INSERT (id, branch_id, name, created_by), UPDATE (name, active, updated_by) ON staff_position TO :"runtime_role";
GRANT INSERT (id, branch_id, name, phone, position_id, department, joined_on, note, user_id, rider_id, waiter_id, request_key, request_hash,
  created_by), UPDATE (name, phone, position_id, department, joined_on, left_on, note, user_id, rider_id, waiter_id, updated_by)
  ON staff_member TO :"runtime_role";
GRANT EXECUTE ON FUNCTION staff_seed_positions(text) TO :"runtime_role";

-- UI Counter 8 (migration 202612310950_pos_rider_return, docs/engineering/ui-counter-8-rider-return-contract.md). Who wrote a rider's
-- return; the time is stamped by the guard (no grant).
GRANT UPDATE (returned_by) ON pos_rider_handover TO :"runtime_role";
