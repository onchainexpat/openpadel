-- Coaches and the series editor (0.13).
--
-- Lesson prices for members: what a member pays for each lesson length with a coach, beside the price everyone else
-- pays (coach.rates). Cents by length in minutes, like rates: {"60": 8000}. A length with no member price is the same
-- price for everyone. Only owners and managers set either (coach.set_rates).
ALTER TABLE coach ADD COLUMN member_rates jsonb NOT NULL DEFAULT '{}';

-- Coach pay, a report and an export (nothing here pays anyone): what a coach is paid an hour for the group sessions
-- they run, and the share of what players paid for a lesson that is theirs (theirs, or else the club's), and the day of
-- the month the club runs pay. NULL: not set, and the report says so. Owners and managers set them (coach.set_pay,
-- coach.set_pay_rules); a coach reads their own.
ALTER TABLE coach ADD COLUMN group_rate_cents int CHECK (group_rate_cents IS NULL OR group_rate_cents BETWEEN 0 AND 100000),
  ADD COLUMN lesson_share_pct int CHECK (lesson_share_pct IS NULL OR lesson_share_pct BETWEEN 0 AND 100);
ALTER TABLE club ADD COLUMN coach_lesson_share_pct int CHECK (coach_lesson_share_pct IS NULL OR coach_lesson_share_pct BETWEEN 0 AND 100),
  ADD COLUMN coach_pay_day int CHECK (coach_pay_day IS NULL OR coach_pay_day BETWEEN 1 AND 28);
-- A session nobody checked in to is held from the pay report until its coach or a manager says it ran (session.confirm_pay).
ALTER TABLE session ADD COLUMN pay_confirmed_at timestamptz, ADD COLUMN pay_confirmed_by uuid REFERENCES person;

-- A series' backup coach (the first one suggested to cover a date its coach is off), and its booking rules: how long
-- before each date sign-up opens (NULL: as soon as it's published); leaving before the refund window gives the money
-- back ('full', as before) or club credit ('credit', never a card refund); and who can sign up ('anyone', as before;
-- 'in_level', only players whose level is in its band; 'in_level_or_coach', those, and anyone else the coach or the desk
-- signs up).
ALTER TABLE program ADD COLUMN backup_coach_id uuid REFERENCES person,
  ADD COLUMN sign_up_opens_hours int CHECK (sign_up_opens_hours IS NULL OR sign_up_opens_hours BETWEEN 1 AND 2160),
  ADD COLUMN refund_before_window text NOT NULL DEFAULT 'full' CHECK (refund_before_window IN ('full', 'credit')),
  ADD COLUMN who_can_join text NOT NULL DEFAULT 'anyone' CHECK (who_can_join IN ('anyone', 'in_level', 'in_level_or_coach'));

-- Rates and pay are owners' and managers' ('*'): the coach's and the desk's 'coach.*' (034) is narrowed so it doesn't
-- reach them. A coach confirms their own held session; owners and managers through '*'.
INSERT INTO role_grant (id, role_id, pattern, mode, rows_scope) VALUES
  ('00000000-0000-7000-8001-000000014501', '00000000-0000-7000-8000-000000000004', 'coach.set_rates', 'no', 'any'),
  ('00000000-0000-7000-8001-000000014502', '00000000-0000-7000-8000-000000000003', 'coach.set_rates', 'no', 'any'),
  ('00000000-0000-7000-8001-000000014503', '00000000-0000-7000-8000-000000000004', 'coach.set_pay', 'no', 'any'),
  ('00000000-0000-7000-8001-000000014504', '00000000-0000-7000-8000-000000000003', 'coach.set_pay', 'no', 'any'),
  ('00000000-0000-7000-8001-000000014505', '00000000-0000-7000-8000-000000000004', 'coach.set_pay_rules', 'no', 'any'),
  ('00000000-0000-7000-8001-000000014506', '00000000-0000-7000-8000-000000000003', 'coach.set_pay_rules', 'no', 'any'),
  ('00000000-0000-7000-8001-000000014507', '00000000-0000-7000-8000-000000000004', 'session.confirm_pay', 'allow', 'own');
