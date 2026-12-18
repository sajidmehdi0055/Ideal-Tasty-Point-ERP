-- Up Migration
-- Mahir parity slice 1.7 update, Quick Order (docs/engineering/mahir-1.7-place-order-contract.md 13 Q-2;
-- owner answer PKQ-109 "2a"): a Market Delivery order may be sent unpaid. This replaces slice 1.3 D-6
-- ("never sent unpaid"): the deferred check pos_check_market_delivery_sent (202612240010, 5c) goes.
-- Everything else of 1.3 stays as it is: the customer is required and allowed credit
-- (pos_guard_order_customer), its bill (or credit request) is one CREDIT part for the order's own customer
-- (pos_guard_market_delivery_credit), and it goes with a rider only once its bill is on credit
-- (pos_guard_rider_handover). No row is read or rewritten.
DROP TRIGGER pos_order_market_delivery_sent ON pos_order;
DROP FUNCTION pos_check_market_delivery_sent();

-- Down Migration
-- Refuses (and changes nothing) while a Market Delivery order exists that the restored check would not have
-- let commit: unpaid (paid_at IS NULL) and without a PENDING credit request. Such an order is received on
-- the customer's credit first. Otherwise it restores the function and the deferred constraint trigger exactly
-- as 202612240010 made them.
LOCK TABLE pos_order, pos_credit_request IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_order o WHERE o.order_type = 'MARKET_DELIVERY' AND o.paid_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM pos_credit_request r WHERE r.order_id = o.id AND r.status = 'PENDING')) THEN
    RAISE EXCEPTION 'Rollback of the Market Delivery unpaid send refused: unpaid Market Delivery orders without a pending credit request exist';
  END IF;
END $$;

CREATE FUNCTION pos_check_market_delivery_sent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_order o WHERE o.id = NEW.id AND o.paid_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM pos_credit_request r WHERE r.order_id = NEW.id AND r.status = 'PENDING') THEN
    RAISE EXCEPTION 'A Market Delivery order is sent with its bill on credit (Pay & Send) (PKQ-104)';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_order_market_delivery_sent AFTER INSERT ON pos_order
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.order_type = 'MARKET_DELIVERY') EXECUTE FUNCTION pos_check_market_delivery_sent();
