-- P6: a quantity below 0.005 (say 0.004) passed the "more than zero" check,
-- was rounded to 0 when stored, and failed the table's own check with a raw
-- database error. The item limits now say plainly that 0.01 is the smallest.

CREATE OR REPLACE FUNCTION public._purchase_request_item_limits(p_prefix text, p_name text, p_quantity numeric, p_unit text, p_description text)
 RETURNS void
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
declare
  v_prefix text := initcap(left(coalesce(p_prefix, ''), 1)) || substr(coalesce(p_prefix, ''), 2);
begin
  -- Quantities keep two decimals: 0.004 would be stored as 0 and hit the
  -- table's "more than zero" check as a raw database error.
  if p_quantity is not null and p_quantity > 0 and round(p_quantity, 2) = 0 then
    raise exception '%The quantity must be at least 0.01.', v_prefix using errcode = '22023';
  end if;
  if p_quantity is not null and round(p_quantity, 2) > 9999999999.99 then
    raise exception '%The quantity is too big. It can be at most 9,999,999,999.99.', v_prefix using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_name, ''))) > 200 then
    raise exception '%The product name must be 200 characters or fewer.', v_prefix using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_unit, ''))) > 30 then
    raise exception '%The unit must be 30 characters or fewer.', v_prefix using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_description, ''))) > 2000 then
    raise exception '%The details must be 2,000 characters or fewer.', v_prefix using errcode = '22023';
  end if;
end;
$function$

;
