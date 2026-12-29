-- Up Migration
-- Preparation time per menu item (docs/engineering/item-preparation-time-contract.md 2;
-- owner PKQ-229, PKQ-233, PKQ-234). Additive: every existing item gets no time
-- of its own and every existing ticket keeps being judged by the general
-- kitchen limit (pos_setting.late_after_minutes), so nothing on a screen or in
-- a report changes until a time is entered. No row is rewritten.
--
-- 1. menu_item.prep_minutes = whole minutes from the ticket reaching the
--    kitchen screen until the item is late, 1 to 240 (the range of the general
--    limit); NULL = the general limit. One time per item, not per size, and it
--    does not grow with the quantity. A deal has none: its parts use their own
--    items'. Written with menu.manage in a menu write (version, audit).
ALTER TABLE menu_item
  ADD COLUMN prep_minutes smallint,
  ADD CONSTRAINT menu_item_prep_minutes CHECK (prep_minutes BETWEEN 1 AND 240),
  ADD CONSTRAINT menu_item_prep_minutes_not_deal CHECK (prep_minutes IS NULL OR kind = 'ITEM');

-- 2. kds_ticket: what a Ready ticket is judged by, for the timing report
--    (Mahir 8.5). Stamped when the ticket becomes Ready, from the items that
--    kept the card open to the end (made last, or cancelled last while still
--    to be made):
--    prep_minutes = the longest time of their own among them, NULL = none has one;
--    prep_general = one of them has no time of its own: the general limit
--    counts too, as it is on the day the report is read (Mahir 8.5, T-5).
--    The ticket is late when it took at least the longer of the two. That is
--    the card's rule: red when every item still to be made is late.
ALTER TABLE kds_ticket
  ADD COLUMN prep_minutes smallint,
  ADD COLUMN prep_general boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT kds_ticket_prep_minutes CHECK (prep_minutes BETWEEN 1 AND 240),
  ADD CONSTRAINT kds_ticket_prep_limit CHECK (prep_general OR prep_minutes IS NOT NULL);

-- Every way a ticket becomes Ready (whole ticket or last line, a cancellation
-- of the last open line, a spare, the hand-over) updates its lines first, then
-- the ticket. A line stops being "still to be made" at its Ready; one cancelled
-- before Ready at its cancellation, the last change of that line (updated_at;
-- a CANCELLED line never changes again). Lines closed with one tap differ by
-- milliseconds: those within one second of the newest count together. Taken
-- back: nothing is stamped. A ticket cancelled after Ready keeps what it had.
CREATE FUNCTION pos_stamp_ticket_prep() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.prep_minutes := NULL;
  NEW.prep_general := true;
  IF NEW.status = 'READY' THEN
    SELECT max(i.prep_minutes), COALESCE(bool_or(i.prep_minutes IS NULL), true)
      INTO NEW.prep_minutes, NEW.prep_general
      FROM (SELECT l.menu_item_id, COALESCE(l.ready_at, l.updated_at) AS closed_at, max(COALESCE(l.ready_at, l.updated_at)) OVER () AS last_at
              FROM pos_order_line l WHERE l.ticket_id = NEW.id AND l.status IN ('READY', 'CANCELLED')) r
      JOIN menu_item i ON i.id = r.menu_item_id
     WHERE r.closed_at > r.last_at - interval '1 second';
  END IF;
  RETURN NEW;
END $$;
-- A fixed search_path (this schema, pg_temp last, as in 202612310620): a TEMP
-- table of the caller never stands in for menu_item or pos_order_line.
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION pos_stamp_ticket_prep() SET search_path = %I, pg_temp', current_schema());
END $$;
CREATE TRIGGER kds_ticket_stamp_prep BEFORE UPDATE OF status ON kds_ticket
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('NEW', 'READY'))
EXECUTE FUNCTION pos_stamp_ticket_prep();

-- Down Migration
-- Refuses (and changes nothing) once any item has a time or any ticket was
-- judged by one: removing the columns would silently drop what was entered and
-- what the report says. Otherwise it removes what Up added. Audit rows are
-- never touched.
LOCK TABLE menu_item, kds_ticket IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_item WHERE prep_minutes IS NOT NULL) OR EXISTS (SELECT 1 FROM kds_ticket WHERE prep_minutes IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of the preparation time refused: items or tickets with a preparation time exist';
  END IF;
END $$;
DROP TRIGGER kds_ticket_stamp_prep ON kds_ticket;
DROP FUNCTION pos_stamp_ticket_prep();
ALTER TABLE kds_ticket
  DROP CONSTRAINT kds_ticket_prep_limit,
  DROP CONSTRAINT kds_ticket_prep_minutes,
  DROP COLUMN prep_general,
  DROP COLUMN prep_minutes;
ALTER TABLE menu_item
  DROP CONSTRAINT menu_item_prep_minutes_not_deal,
  DROP CONSTRAINT menu_item_prep_minutes,
  DROP COLUMN prep_minutes;
