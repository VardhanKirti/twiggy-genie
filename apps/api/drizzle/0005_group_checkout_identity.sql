ALTER TABLE "carts" ADD COLUMN "checkout_group_id" text;
--> statement-breakpoint
-- Older carts lacked a group ID. Associate only an exact item/quantity match.
WITH cart_contents AS (
  SELECT cart_id, jsonb_object_agg(dish_id, quantity) AS items
  FROM cart_items GROUP BY cart_id
), group_contents AS (
  SELECT group_id, jsonb_object_agg(dish_id, quantity) AS items
  FROM (SELECT group_id, dish_id, sum(quantity) AS quantity
        FROM group_items GROUP BY group_id, dish_id) totals GROUP BY group_id
), matches AS (
  SELECT c.id, min(g.id) AS group_id, count(*) AS candidates
  FROM carts c JOIN cart_contents cc ON cc.cart_id = c.id
  JOIN group_orders g ON g.host_user_id = c.user_id AND g.status = 'checkout'
  JOIN group_contents gc ON gc.group_id = g.id AND gc.items = cc.items
  GROUP BY c.id
)
UPDATE carts c SET checkout_group_id = CASE WHEN matches.candidates = 1 THEN matches.group_id
  ELSE 'ambiguous-legacy-group' END, version = c.version + 1
FROM matches WHERE c.id = matches.id;
