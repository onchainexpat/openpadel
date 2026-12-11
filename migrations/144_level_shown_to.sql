-- Members' results and who sees a level (0.12).
--
-- Who can see a member's level, their own choice (level.shown_to): 'club', every member of the club, as it always
-- was; 'players', only people they've played with or are in a game with (a booking, a scored game, a league or
-- tournament match); 'me', nobody else. Staff and the club's coaches always see it, whatever it says: they set teams
-- and run levels. It changes what members are shown, never what's worked out (teams, bands, odds).
ALTER TABLE person ADD COLUMN level_shown_to text NOT NULL DEFAULT 'club' CHECK (level_shown_to IN ('club', 'players', 'me'));

-- A member sets their own: the action refuses anyone but the person, and the desk's and coaches' 'level.*' is
-- narrowed so it doesn't reach it (their member role still lets them choose for their own level). And the side that
-- entered a score can fix it before the other side answers (result.fix), as they entered it (025); the club itself
-- decides a disputed one (result.resolve).
INSERT INTO role_grant (id, role_id, pattern, mode, rows_scope) VALUES
  ('00000000-0000-7000-8001-000000014401', '00000000-0000-7000-8000-000000000006', 'level.shown_to', 'allow', 'own'),
  ('00000000-0000-7000-8001-000000014403', '00000000-0000-7000-8000-000000000003', 'level.shown_to', 'no', 'any'),
  ('00000000-0000-7000-8001-000000014404', '00000000-0000-7000-8000-000000000004', 'level.shown_to', 'no', 'any'),
  ('00000000-0000-7000-8001-000000014402', '00000000-0000-7000-8000-000000000006', 'result.fix', 'allow', 'own');

-- A player fixing their side's score before the other side answers is kept as its own answer ('fixed'), apart from
-- the club correcting a disputed one ('corrected').
ALTER TABLE result_answer DROP CONSTRAINT result_answer_answer_check,
  ADD CONSTRAINT result_answer_answer_check CHECK (answer IN ('entered', 'confirm', 'dispute', 'auto', 'kept', 'corrected', 'set_aside', 'fixed'));
