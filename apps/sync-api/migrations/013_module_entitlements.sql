-- An offer names every module it turns on. Before modules were sold apart, an offer listed only
-- its options and the consultation practice went without saying; "apply the offer" would now
-- describe a set the validator refuses (an option without the chart). Facilities are not touched:
-- a config that does not say `explicit` still reads as the consultation practice.

UPDATE plans
SET modules = (
  SELECT ARRAY(
    SELECT DISTINCT m
    FROM unnest(
      modules || ARRAY['record', 'agenda', 'portal', 'prescription', 'reports', 'billing']::text[]
    ) AS m
  )
);
