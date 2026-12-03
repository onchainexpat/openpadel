-- The coach's day and Today's cover (0.11).
--
-- The no-show rule: anyone with a place who isn't marked as here this many minutes after a session or lesson starts is
-- marked as not having come, by the club itself (attendance.no_show_rule, a job), unless their coach or the desk marked
-- them first. NULL: off, as every club has it until it says otherwise in Settings (club.update).
ALTER TABLE club ADD COLUMN no_show_after_minutes int CHECK (no_show_after_minutes IS NULL OR no_show_after_minutes BETWEEN 5 AND 120);

-- Covering a date whose coach is off (session.cover): the desk as for choosing who runs a date (034); owners and
-- managers through '*'.
-- Asking for time off from My day (coach.time_off_request): a coach asks for their own, and it waits for a yes from
-- the desk, a manager or the owner (the desk has 'coach.*', 034; owners and managers '*'). Adding it straight away
-- stays as it was (coach.time_off_add), for a club that lets its coaches do that.
INSERT INTO role_grant (id, role_id, pattern, mode, rows_scope) VALUES
  ('00000000-0000-7000-8001-000000014301', '00000000-0000-7000-8000-000000000003', 'session.cover', 'allow', 'any'),
  ('00000000-0000-7000-8001-000000014302', '00000000-0000-7000-8000-000000000004', 'coach.time_off_request', 'ask', 'own');
