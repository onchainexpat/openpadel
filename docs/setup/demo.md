# Running a demo

For whoever runs a public demo of hosted Kumi (the trial server). Not a step in setting up a club: a club's own server
never turns this on, and refuses to if it's asked by mistake.

A demo server is one club, Kestrel Padel, that looks busy today: six courts, about 120 made-up members, three coaches,
clinics with a waitlist, a league mid-season, open matches looking for a 4th, Playtomic copies on the Schedule, and
eight weeks of history. Anyone can open it, pick a role and look around; nothing they do reaches anyone real, and by
morning it's back as it was.

## What `OPENPADEL_DEMO=1` does

One line in the settings file (`/etc/kumi/kumi.env`), never in the app or club.yaml. With it:

- **Getting in.** The staff app's sign-in shows "Try Kumi as..." with Owner, Desk and Coach; the members' app shows
  "Try it as a member" with a few made-up members. One click signs in as that demo person: no code, no second step.
  The second step is waived only for the demo's own people, and only with the demo on. Everyone who picks Owner is the
  same owner in the same club, and the page says so. The email sign-in stays below the pickers for you.
- **The bar.** Every screen of both apps says it's a demo with made-up people, that nothing is sent or charged, and
  that it resets every night at 4:00 (on the club's clock), with "Get Kumi for your club" linking to
  `OPENPADEL_DEMO_SIGNUP_URL` (no link without it). Demo pages carry `noindex`, so search engines leave them out.
- **Closed, for everyone, the demo owner too** ("Not in the demo"): the vault and every service's keys (Connectors' Set
  up, Change and Remove, `openpadel connect --set`), export and a person's download, club agents and their keys,
  installing or configuring plugins, webhooks, role changes, the people import and moving in, sign-up and adding an
  email or number to a demo person, passkeys and authenticators (they'd lock the next visitor out), deleting an
  account, read-only, moved and leaving, support access, the card payments' account, texting's registration, and
  broadcasts' send step (drafts still work). The assistant's connections are closed too (`/mcp` and its sign-in, device
  login), and Ask is off: its button shows and explains it's part of hosted Kumi.
- **Nothing leaves the server.** Practice mode's guarantees hold, and more: no email at all (each is only noted in the
  server's log, not even to `OPENPADEL_MAIL_TEST_TO`), no texts, no push to a device, no card payments' service (the
  stand-in takes every payment, even with a Stripe test key set), no AI model, no webhooks, no Playtomic account.
- **Sessions.** Each demo sign-in lasts two hours. At most 300 are live at once (the oldest ends first), and one
  address can pick at most 20 times in 15 minutes.
- `/club` and `/health` say `demo: true`, and `openpadel doctor` has a `demo` line.

## What it refuses

The server won't start with `OPENPADEL_DEMO=1` unless all of these hold, and says which one doesn't:

1. Practice mode is on (`OPENPADEL_PRACTICE=1`).
2. No live Stripe key anywhere: not in the settings file, not in the app's settings (the vault).
3. The database is a demo club: `openpadel demo seed` built it and left its mark, which no action, import or app can
   write. So a real club's database can't become a demo, and a demo database pointed at a real club's settings
   doesn't start either.

## Setting one up

On a server set up with `deploy/server-setup.sh` and an empty database:

```bash
sudo kumi demo seed                  # Kestrel Padel, built through the actions (about 20 seconds)
sudo nano /etc/kumi/kumi.env         # add OPENPADEL_DEMO=1, OPENPADEL_PRACTICE=1, OPENPADEL_DEMO_SIGNUP_URL=https://...
sudo systemctl restart kumi
sudo kumi doctor                     # the demo line says ok
```

Then run `deploy/ship.sh` (or `deploy/server-setup.sh` again) once, so the nightly reset's timer is installed: both
install `kumi-demo-reset.timer` only when the settings file has `OPENPADEL_DEMO=1`, and take it away when it doesn't.

The seed is deterministic: the same people, names and structure every time, with only the dates moving, so
screenshots and tests stay stable. Every address is on `kestrel.test`.

## The nightly reset

`openpadel demo reset` drops the club's data the way a restore does, makes the database again with the migrations,
and seeds today's club. Everyone is signed out. It refuses unless the demo is on, with all its conditions, and the
database carries the demo mark. While it runs, the server's jobs wait it out and `/health` keeps answering.

- `kumi-demo-reset.timer` runs `openpadel demo reset --scheduled` hourly; it resets at 4:00 on the club's clock (and
  catches up if the server was off then).
- `deploy/ship.sh` on a demo server resets after the update, so each release is checked against the known club.
- A reset that fails is tried once more. If that fails too, the database is left empty with its mark kept (so
  `sudo kumi demo reset` can run again), the failure is said once (doctor's `demo` line, and the staff alert when
  there's a club to tell), and the log says why.

It takes about 25 seconds on a server with one CPU; the log line says how long each one took.

## Turning it off

Take `OPENPADEL_DEMO=1` out of the settings file and restart: demo sessions stop counting at once, the pickers and the
bar go, and the next `ship.sh` takes the timer away. The database is still Kestrel Padel; doctor's `demo` line says
it's a demo database with the demo off. Don't make it a club's: set up a club on a new database.
