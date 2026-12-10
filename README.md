# openPadel

Free and open source software that runs a padel club: bookings, payments, memberships, open matches, clinics and
fair levels, with the club's own app in its name and colour and a staff app that works on a phone.

**[Try the live demo](https://staff.trial.kumi.club)** · [Hosted by Kumi](https://kumi.club) ·
[Set up your club](docs/setup/README.md) · [Releases](https://github.com/onchainexpat/openpadel/releases)

[![Newest release](https://img.shields.io/github/v/release/onchainexpat/openpadel?label=release&color=0f5a4f)](https://github.com/onchainexpat/openpadel/releases)
[![MIT licence](https://img.shields.io/badge/licence-MIT-0f5a4f)](LICENSE)
[![English and Spanish](https://img.shields.io/badge/languages-English%20%7C%20Espa%C3%B1ol-0f5a4f)](packages/i18n)

![The staff app's Today on a laptop, and the members' app on a phone in front of it](docs/images/hero.png)

Members can ask the club questions in the app, and members and staff can connect their own AI assistant (Claude,
ChatGPT), or work from a terminal with the `openpadel` command. A club runs it on its own server, or Kumi, the hosted
service, runs it for them.

## What it does

<table>
<tr>
<td width="67%" valign="top">
<img src="docs/images/staff-today.png" alt="Today: each court right now as a tile, in use or free and what's next, and what's unpaid at the desk with Record payment beside each">
<p><b>Today, the club right now.</b> Each court as it is this minute (in use, free, a walk-in, a clinic) and what
needs a person. Record a payment or approve an ask or a cover right there, previewed first, with Undo after.</p>
</td>
<td width="33%" valign="top">
<img src="docs/images/coach-day.png" alt="A coach's My day on a phone: a lesson starting in 15 minutes, its court and players, one checked in at the desk and first time here">
<p><b>The coach's day.</b> A coach's phone opens on what's on now or next: the court, the players, who checked in at
the desk and who's new. One tap says who's here.</p>
</td>
</tr>
</table>

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/images/staff-schedule.png" alt="The Schedule: six courts for the day, with bookings, open matches, a league night and who's unpaid">
<p><b>Bookings and the schedule.</b> Every court for the day or week, what's on now and next, who has paid.
Move a booking by dragging it. Two things can never hold one court at one time.</p>
</td>
<td width="50%" valign="top">
<img src="docs/images/staff-preview.png" alt="Payments: what's owed to the club, and the preview of recording a cash payment before it's confirmed">
<p><b>Payments, memberships and credit.</b> Cards through the club's own Stripe account, money taken at the desk,
memberships, club credit and gift cards. Every change shows what it will do before anything changes.</p>
</td>
</tr>
</table>

<table>
<tr>
<td width="33%" valign="top">
<img src="docs/images/member-book.png" alt="The members' app: booking a court, a day and a length, then a start time">
<p><b>The members' app, in the club's name and colour.</b> Book a court, pay your part, sign up for clinics and
events. It installs from the club's own address.</p>
</td>
<td width="33%" valign="top">
<img src="docs/images/member-play.png" alt="Open matches: each with its level range, price per player and the places left">
<p><b>Open matches and fair levels.</b> Join a match at your level, or open your own. Each rated game moves the
players' levels, and the score counts, not only who won.</p>
</td>
<td width="33%" valign="top">
<img src="docs/images/staff-phone.png" alt="The staff app on a phone: Today, with each court right now, and the + tab for quick actions">
<p><b>The staff app on a phone.</b> Today, the schedule, check-in and the people, from the desk or the court.
The + tab opens quick actions: book, walk-in, check in, block a court, refund.</p>
</td>
</tr>
</table>

<img src="docs/images/terminal.png" alt="The openpadel command as the desk: a booking cancelled, previewed first, then confirmed, with the refund to the card">

**Your AI agent and the command line.** The club's day runs from a terminal with `openpadel`, or from Claude or
ChatGPT through the club's MCP connector at `/mcp`. Each change previews first, in the same words as the apps, and
an agent can never do more than the person who connected it.

## Why openPadel

- **Your own server, or hosted by Kumi.** The same software either way. A club on its own server follows
  [`docs/setup`](docs/setup/README.md); Kumi runs it for a club that would rather not.
- **No commission.** Card payments go into the club's own Stripe account; openPadel takes nothing from them.
  The money, the payouts and Stripe's own fees are the club's.
- **Your members' data stays yours.** The owner can download everything, sealed with a passphrase, at any time, and
  `openpadel restore` puts it into another install. Nightly backups are kept offsite too, sealed, and the database
  can go back to any minute of the last two weeks.
- **Works with your assistant.** Claude, ChatGPT or any MCP client connects at the club's own `/mcp`, and Claude Code
  or Codex use the `openpadel` command ([docs/agents](docs/agents/README.md), [docs/cli](docs/cli/README.md)).
- **English and US Spanish,** every screen and message, with the club's own currency, formats and tax.

## Status

The newest [release](https://github.com/onchainexpat/openpadel/releases) is the version to run. Self-hosted, or
hosted by Kumi; English and US Spanish; a club's own currency, formats and tax; texts to US and Canadian numbers only.
What it does is in [`CHANGELOG.md`](CHANGELOG.md) (0.1.0, and what each release added since), and its known limits
are under the newest release there.

## Setting up your club

Start at [`docs/setup/README.md`](docs/setup/README.md): the order, who does what, and a guide for
each outside account (server, email, Stripe, Playtomic). It's written so an AI agent such as Claude
Code can do most of it with the owner, under the rules at the top of [`AGENTS.md`](AGENTS.md). On the
server, `openpadel setup plan` and `openpadel setup apply` turn a `club.yaml` (see
[`club.example.yaml`](club.example.yaml)) into the club, and `openpadel doctor` says what still needs
doing.

## Working the club from a terminal

`openpadel login https://staff.yourclub.com` signs an agent (or a person) in, and then the club's day runs from the command
line: `openpadel day`, `openpadel people maria`, `openpadel program create ...`. Each change previews first, and it never does more
than the person could in the app. See [`docs/cli`](docs/cli/README.md); every command is in
[`docs/cli/reference.md`](docs/cli/reference.md).

## The phone apps

The members' app and the staff app install from the club's own address, with the club's name, icon and colour:
on Android from Chrome, on an iPhone with Share, Add to Home Screen. That's free, fast to ship and updated the moment
the club updates, with no store review. Store apps for Google Play and the App Store take more: the club's own
developer accounts in its company's name, their fees and reviews. See [the phone apps](docs/setup/apps.md).

## Layout

| Path | What |
|---|---|
| `packages/core` | Actions, schemas, database types and the permission check, shared by everything |
| `packages/i18n` | English and Spanish catalogs and formatting helpers |
| `apps/server` | The API, the MCP endpoint and background jobs (Hono on Node 24) |
| `apps/member` | The members' installable web app (Preact) |
| `apps/manager` | The staff app for phone and web (Preact) |
| `packages/ui` | What both apps share: sign-in, the preview sheet, the profile page, styles |
| `migrations` | Plain SQL migrations, numbered, each applied once |
| `deploy` | Running it: the one-server script, Docker Compose, and shipping updates |
| `tools` | Scripts for working on openPadel: the command line's reference, the README's pictures (`tools/readme_shots.ts`) |
| `docs` | Setting up a club ([`docs/setup`](docs/setup/README.md)), [every setting](docs/settings.md), [releasing](docs/releasing.md) |

## Stack

TypeScript end to end on Node 24 LTS, Hono, Postgres 17 with Kysely over node-postgres, Zod Mini
schemas shared by the API, the MCP tools and the forms, the official MCP SDK, and Preact. The
reasons and measurements are added to `docs/` as design notes, part by part.

## Development

The rest of this page is for working on openPadel's code on your own machine. On a club's server the same
settings go in `/etc/kumi/kumi.env`; see [`docs/settings.md`](docs/settings.md) and the setup guide.
Needs Node 24 and Docker.

```bash
npm install
docker run -d --rm --name kumi-dev-pg -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55432:5432 postgres:17.9-alpine
docker exec kumi-dev-pg createdb -U postgres kumi
node apps/server/src/seed.ts                                   # a demo club, owner owner@kestrel.test
# or instead of seed.ts: npm run openpadel -- setup apply club.example.yaml
OPENPADEL_PUBLIC_URL=http://localhost:5173 node apps/server/src/main.ts   # API on 8790; emailed codes go to its log
npm run dev -w @kumi/manager                                    # the staff app on http://localhost:5173
npm run dev -w @kumi/member                                     # the members' app on http://localhost:5174
npm test && npm run typecheck
```

Open the staff app at `localhost` (not `127.0.0.1`), so passkeys and the session cookie see one origin.

### Messages and email

openPadel tells people what happened: a place offered from the waitlist, a removal and what happens to the
money, a payment, a sub taking a place, and, for staff, a refund that failed or a clash with Playtomic.
Each lands in the in-app inbox at once; the email copy goes from a job every 30 seconds. Confirmations,
removals and money go straight away; the rest wait out quiet hours (9 pm to 8 am, club time) and are
dropped rather than sent late. Consent is checked at the send.

Without a Resend key, emails (and sign-in codes) only go to the server's log. With one, they go from the
club's own domain, which has to be verified in Resend first:

```bash
OPENPADEL_RESEND_API_KEY=re_… OPENPADEL_MAIL_FROM="Kestrel Padel <hello@kestrelpadel.example>" node apps/server/src/main.ts
# optional: OPENPADEL_MAIL_REPLY_TO=desk@kestrelpadel.example
# outside production, only these get real email; everyone else's is held and logged:
# OPENPADEL_MAIL_TEST_TO=you@example.com,staff@example.com
```

### Card payments (Stripe)

Without Stripe keys the server uses a stand-in, and the members' app shows a "Pay (test)" button.
With a Stripe **test** key it takes real test-mode card payments through Stripe's own card form
(card details go from the browser to Stripe and never reach openPadel), and refunds go back to the card:

```bash
OPENPADEL_STRIPE_SECRET_KEY=sk_test_… OPENPADEL_STRIPE_PUBLISHABLE_KEY=pk_test_… node apps/server/src/main.ts
# optional: OPENPADEL_STRIPE_WEBHOOK_SECRET=whsec_…  (Stripe's webhook, at /webhooks/stripe)
```

A live key (`sk_live_`) is refused unless `NODE_ENV=production`. A payment is recorded however the
news arrives first: the app checking right after the card form, Stripe's webhook, or a job every
30 seconds that asks Stripe about card forms opened in the last two days. Each asks Stripe directly
rather than trusting a message, so the order and repeats don't matter. Test card: 4242 4242 4242 4242,
any future date, any CVC. For webhooks locally: `stripe listen --forward-to 127.0.0.1:8790/webhooks/stripe`.

Payments are cards only. Apple Pay and Google Pay are cards underneath, so every payment refunds the
same way, straight back to the card.

**Stripe Connect, for Kumi, the hosted service** (`OPENPADEL_STRIPE_CONNECT=1`; a club running openPadel
itself leaves it off and uses its own keys): the key is openPadel's platform key, and each
club connects its own Stripe account from the manager's Payments page ("Connect with Stripe", then
Stripe's own setup pages). Every payment is made on the club's account, so the money, the payouts,
Stripe's fees and any dispute are the club's; openPadel takes no commission and never holds the club's key.
No payment is taken until Stripe says the club's account is ready, and none ever lands in the
platform's own account. Only the owner sets the account (a manager can ask), with a passkey sign-in if
they have one. Each payment remembers its account, so a refund goes back through it even after the
club changes accounts. Stripe's webhook should send `account.updated` and `payment_intent.*` events
from connected accounts.

### Going back to a minute

Besides the nightly backup (kept 14 days on the server, and 30 days and 12 months offsite, sealed), Postgres's
log goes to pgBackRest at least once a minute, so `sudo openpadel restore --to="2026-11-03 14:05" --yes` can put the
database back as it was at any minute of the last two weeks (a month, offsite). Nothing the club had already sent
goes out again after a restore, no card is charged or refunded twice, and nothing taken away on request since that
minute comes back (a deleted account, words taken back, a sign-in ended, a no to messages). The target: lose at most about a minute,
back within an hour. See [offsite backups](docs/setup/accounts/offsite-backups.md#going-back-to-a-minute-point-in-time-backups).

### A club can always leave

The owner's "Download everything" (Settings) and `openpadel export` make one file with all of the club's data
and settings, sealed with a passphrase; `openpadel restore <file>` puts it into another install of the same
openPadel or a newer one. A host can make a club read-only (`openpadel read-only on`) when its account isn't paid:
everyone still signs in, cancels and downloads their data, and nothing new is booked or charged. Before a
club's openPadel ends, `openpadel leaving on --date=...` tells the owners at once, and again a week and a day before, to
download everything. On the new server, what was still waiting to go out on the old one is held, so
nobody hears it twice, until `openpadel held send` or `openpadel held drop`. See
[docs/setup](docs/setup/README.md#moving-the-club-and-read-only).

### Running beside Playtomic

A club on Playtomic can keep it for court bookings while openPadel runs its events. openPadel copies the
club's Playtomic bookings in, read-only, so it never puts an event on a court Playtomic has sold.
It never writes to Playtomic. The club creates Third Party API keys in Playtomic (its top two
plans include them) and the server reads them from its environment:

```bash
OPENPADEL_PLAYTOMIC_CLIENT_ID=… OPENPADEL_PLAYTOMIC_SECRET=… OPENPADEL_PLAYTOMIC_TENANT_ID=… node apps/server/src/main.ts
# optional: OPENPADEL_MIRROR_EVERY_MINUTES (10), OPENPADEL_MIRROR_DAYS_AHEAD (30), OPENPADEL_MIRROR_FAR_EVERY_HOURS (6), OPENPADEL_MIRROR_PAGE_SECONDS (60)
```

Then staff link each Playtomic court to an openPadel court on the manager's Playtomic page. What a
copied booking does:

- **On a free court:** it holds the court in openPadel, whatever kind of booking it is.
- **The club's own Playtomic tournament or open play over an openPadel event:** taken as the club
  holding the court for it. An openPadel event can also be added inside one that came first. (Court
  blocks made in Playtomic don't come through its API at all, so they never clash.)
- **Anything else over an openPadel event:** a clash, listed for staff and said once. That's a player's
  booking (one-off, or a recurring one the club made for them), an open or league match, a lesson,
  a class or a course, and any kind of booking openPadel doesn't know (one Playtomic adds later).
- **Cancelled or gone in Playtomic:** the court is free again in openPadel.

It reads the next 30 days every 10 minutes. Further ahead, as far as members can book or openPadel has
anything on a linked court (a year at most), it reads 30 days at a time after each of those reads,
each 30 days again every 6 hours. Pages of bookings stay a minute apart, whichever read they're for.

Every booking it reads is also kept, as Playtomic gave it and with its players, from the first read and three
months back (Playtomic itself keeps no more). **Moving the club off Playtomic** goes in four stages, with upcoming
bookings taken over as openPadel's and a daily comparison of the two for the owner: see
[docs/setup/moving-from-playtomic.md](docs/setup/moving-from-playtomic.md).

### What outside services cost: one monthly cap

AI (the decisions "ask the club" makes, and drafts of the club's words in its other language), texts and
email each cost the club something, so openPadel counts them in the club's month, in dollars, on one meter: the
staff app's Usage page, `openpadel usage` on the server (`--json` for a host's bill), and `openpadel doctor`. The owner
sets one monthly cap ($50 to start) and can allow an amount over it for a busy month; a manager can ask.
At 80% of the cap and at the cap the owner and managers hear once each. Past the cap and what's allowed over
it, what can wait waits until the 1st: no drafts, club news emails go when the month starts, and texts that
can wait reach members in the app and by email instead. Answers from the club's facts, sign-in codes,
confirmations and cancellations keep going, up to twice that, so a bill can pass the cap by cents but never
run away. Prices are list prices unless `OPENPADEL_PRICES` says otherwise (`docs/settings.md`).

### Support access, only when the owner gives it

The owner can let someone from outside the staff in for a while (the club's host, or a contractor) from
Settings, Support access: by email, with a reason, for 24 hours unless they choose otherwise (7 days at
most), to look only or to work like a manager. A manager can ask; the owner says yes. The person signs in
with their own account and always with two steps, whatever the club's own rule, and shows as "Support"
with their name in the change log and wherever staff names show.

- **To look only** reads the staff screens as a manager does and changes nothing.
- **Like a manager** does what a manager does; what a manager asks the owner for still waits for the owner.
- **Never, at either level:** the club's payment account, roles and owners, Download everything, a member's
  data file, deleting people or data, a person's sign-in, the vault, the usage cap, the host's read-only and
  leaving switches, support access itself, money taken or handed back at the desk (only someone standing there
  with it says it happened), anything that needs a strong sign-in, and anything through an assistant (MCP).

Every staff page they open and every change they make is recorded; the owner sees it in Settings, Support
access, and can end it there at once. The owner hears when it's first used and when it ends. It ends by
itself when its time is up, mid-session too, and while it lasts the owner and managers see a note at the top
of the staff app.

## Taking part

[`CONTRIBUTING.md`](CONTRIBUTING.md) for changes, [`SECURITY.md`](SECURITY.md) for security problems,
[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) for how we treat each other, and [`CHANGELOG.md`](CHANGELOG.md)
for what each release changes.

## Licence

MIT. See `LICENSE`.

## The name

openPadel was called Kumi until 7 November 2026. The `kumi` command still works, and the settings, paths and
packages keep their `kumi` names.
