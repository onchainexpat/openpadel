-- The demo club (OPENPADEL_DEMO=1, docs/setup/demo.md): the mark that this database is one the demo seed built
-- (`openpadel demo seed`). Only the seed writes it: no action, import or app does. With it, and the settings file's
-- OPENPADEL_DEMO=1, practice mode on and no live Stripe key, the server starts as the demo. `people`: who the role
-- pickers sign in as ({owner, desk, coach, members: [...]}), the seed's made-up people.
CREATE TABLE demo_club (
  singleton  boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  seeded_at  timestamptz NOT NULL,
  seed       text NOT NULL,
  people     jsonb NOT NULL
);
-- A demo pick signs in with no code (the second step waived for the demo's own people, and only in the demo). Its
-- sessions say so, so none of them counts as signed in once the demo is off.
ALTER TABLE web_session DROP CONSTRAINT web_session_method_check;
ALTER TABLE web_session ADD CONSTRAINT web_session_method_check CHECK (method IN ('email_code', 'passkey', 'phone_code', 'demo'));
