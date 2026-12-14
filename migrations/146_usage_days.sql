-- Usage by day, and the alert the owner chooses (0.14).
--
-- The monthly meter (usage_month, 064) stays what the cap and the bill count. Beside it, each club day's share, by
-- kind and by what used it (`agent`: for Ask openPadel, 'staff' or 'member'; '' for the rest), written in the same
-- statement as the month's: the Usage page's bars, a picked day, and AI by what used it. Days before this
-- migration were never recorded: the page says so rather than guess.
CREATE TABLE usage_day (
  day           date NOT NULL,                       -- the club's date
  kind          text NOT NULL CHECK (kind IN ('ai_decisions', 'ai_drafts', 'ai_assistant', 'texts', 'email')),
  agent         text NOT NULL DEFAULT '' CHECK (agent IN ('', 'staff', 'member')),
  count         int NOT NULL DEFAULT 0,
  input_tokens  bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  segments      int NOT NULL DEFAULT 0,
  cents         numeric(14,4) NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (day, kind, agent)
);
-- From when the days are recorded: this update for a club that's running, its setup for a new one.
ALTER TABLE club ADD COLUMN usage_days_from timestamptz NOT NULL DEFAULT now();

-- The first message: at 50, 80 or 90% of the cap. Every club so far has had 80%, and keeps it.
ALTER TABLE club ADD COLUMN usage_alert_percent int NOT NULL DEFAULT 80 CHECK (usage_alert_percent IN (50, 80, 90));
-- The share the first message was said at (NULL: before this, so 80%): a new choice can say it again, once.
ALTER TABLE usage_alert ADD COLUMN near_percent int;
