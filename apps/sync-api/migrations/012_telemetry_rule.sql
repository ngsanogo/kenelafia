-- The prescription safety rule behind an alert counter.
--
-- The alert counters were kept per role only: a rule that people learn to click through was lost in
-- the average of the others. A workstation now counts each alert once per rule, and the rule is one
-- more dimension of the counter. A workstation older than it sends no rule, and its counters keep
-- the '-' sentinel, as every other dimension does (`ON CONFLICT` never matches a NULL).

ALTER TABLE client_telemetry ADD COLUMN rule TEXT NOT NULL DEFAULT '-';

ALTER TABLE client_telemetry DROP CONSTRAINT client_telemetry_pkey;
ALTER TABLE client_telemetry
  ADD PRIMARY KEY (site_id, device_id, epoch, day, code, module, role, error_name,
                   duration, navigation, app_version, engine, rule);
