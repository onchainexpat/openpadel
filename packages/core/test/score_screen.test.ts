// Members' results (0.12): the score screen's view of a court game (teams pre-filled or set on the screen, each
// player's answer, the level moves once it counts), fixing a score before the other side answers, and who can see a
// member's level (level_privacy.ts): every choice across what one member reads of another, staff and coaches always
// seeing it, and nothing worked out from levels changing. Every clock here is fixed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb } from "./helpers.ts";
import { bookingTeams, checkPayment, hiddenLevels, joinRule, levelOf, levelStakes, messageHandlers, openPayment, plan, processOutbox, run, runAsSystem, scoreScreen, setPaymentProvider,
  KumiError, TestProvider, type Actor, type Db } from "../src/index.ts";

let db: Db, drop: () => Promise<void>, owner: Actor, court: string;
const stripe = new TestProvider();
const TZ = "America/Los_Angeles", NOW = new Date("2026-10-27T16:00:00Z");
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00-07:00`);
const people: Record<string, string> = {};
const as = (name: string, o: Partial<Actor> = {}): Actor => ({ personId: people[name]!, via: "test", lang: "en", ...o });
async function rejects(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (e: unknown) => { assert.ok(e instanceof KumiError, String(e)); assert.equal(e.code, code); return true; });
}
async function pay(paymentId: string, who: string) {
  await openPayment(db, paymentId, people[who]!);
  stripe.settle((await db.selectFrom("payment").select("provider_ref").where("id", "=", paymentId).executeTakeFirstOrThrow()).provider_ref!, "succeeded");
  return checkPayment(db, paymentId, "test", NOW);
}
/** The first of `four` opens a match on Friday 30 October and the others join and pay, all on 27 October. */
async function fullMatch(hhmm: string, rated: boolean, four: string[]) {
  const host = four[0]!;
  const r = await run(db, "booking.request", { court_id: court, starts_at: at("2026-10-30", hhmm).toISOString(), minutes: 90, pay: "split", person_id: people[host], open: { level_min: 2, level_max: 5, rated } }, as(host), { now: NOW });
  const id = (r.result as any).booking_id;
  await pay((r.result as any).payment_id, host);
  for (const who of four.slice(1)) await pay(((await run(db, "booking.join", { booking_id: id, person_id: people[who] }, as(who), { now: NOW })).result as any).payment_id, who);
  return id as string;
}
const AFTER = at("2026-10-30", "21:00"), FOUR = ["Sam", "Priya", "Leo", "Ana"];
const screen = (booking: string, who: string, now = AFTER, o: Partial<Actor> = {}) => scoreScreen(db, booking, { personId: people[who]!, memberOnly: o.memberOnly }, now, "en");

before(async () => {
  ({ db, drop } = await freshDb());
  setPaymentProvider(stripe);
  const opts = { now: NOW };
  const s = await runAsSystem(db, "club.setup", { name: "Kestrel Padel", time_zone: TZ, owner_email: "robin@example.test", owner_name: "Robin Hale" }, "setup");
  owner = { personId: (s.result as any).owner_person_id, via: "test", lang: "en" };
  people.Robin = owner.personId!;
  const loc = ((await run(db, "location.create", { name: "Eastside", time_zone: TZ }, owner, opts)).result as any).location_id;
  court = ((await run(db, "court.create", { location_id: loc, name: "Court 2" }, owner, opts)).result as any).court_id;
  await run(db, "hours.set", { location_id: loc, days: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "07:00", closes: "23:00" })) }, owner, opts);
  await run(db, "price.rule_set", { location_id: loc, name: "Standard", cents_per_hour: 4000 }, owner, opts);
  await run(db, "club.update", { court_bookings: true }, owner, opts);
  for (const [name, lv] of [["Sam", 3.4], ["Priya", 3.4], ["Leo", 3.1], ["Ana", 3.4], ["Mia", 3.3], ["Dani", 4.5]] as const) {
    people[name] = ((await run(db, "person.create", { display_name: name, email: `${name.toLowerCase()}@example.test` }, owner, opts)).result as { person_id: string }).person_id;
    await run(db, "level.set", { person_id: people[name], level: lv, reason: "Starting level" }, owner, opts);
  }
  await run(db, "role.assign", { person_id: people.Dani, role: "coach" }, owner, opts);
});
after(async () => drop());

let rated: string, friendly: string, game: string;

test("the score screen: the booking's own teams pre-filled, only for its players, and nothing to add before it's played", async () => {
  rated = await fullMatch("18:00", true, FOUR);
  // Sam, the organiser, keeps the teams as they joined: Sam and Priya against Leo and Ana.
  await run(db, "booking.set_teams", { booking_id: rated, teams: "joined" }, as("Sam"), { now: NOW });
  const before = (await screen(rated, "Priya", at("2026-10-30", "17:00")))!;
  assert.equal(before.can_enter, false); assert.equal(before.played, false);
  const s = (await screen(rated, "Leo"))!;
  assert.deepEqual([s.court, s.rated, s.can_enter, s.result], ["Court 2", true, true, null]);
  // Leo's own team first, and set: the organiser chose them.
  assert.equal(s.teams!.set, true);
  assert.deepEqual(new Set(s.teams!.a), new Set([people.Leo, people.Ana]));
  assert.equal(await screen(rated, "Mia"), null);   // not on the booking: nothing
  const r = await run(db, "result.enter", { booking_id: rated, person_id: people.Priya, partner_id: people.Sam, sets: [{ us: 6, them: 4 }, { us: 3, them: 6 }, { us: 6, them: 3 }] }, as("Priya"), { now: AFTER });
  assert.match(r.plan.summary.en, /^Enter the score for your match on Court 2, Fri, Oct 30, 6:00 PM: you and Sam won 6-4 3-6 6-3 against Leo and Ana\./);
  game = (r.result as any).game_id;
});

test("teams set on the screen: no teams chosen, the fair ones are a suggestion and the partner picked is the team", async () => {
  friendly = await fullMatch("10:00", false, ["Mia", "Priya", "Leo", "Ana"]);
  const s = (await screen(friendly, "Mia"))!;
  assert.equal(s.teams!.set, false);
  assert.ok(s.teams!.a.includes(people.Mia!));
  // Mia played with Leo, whatever was suggested: one preview, one confirm, and the game has those teams.
  const r = await run(db, "result.enter", { booking_id: friendly, person_id: people.Mia, partner_id: people.Leo, sets: [{ us: 6, them: 2 }, { us: 6, them: 2 }] }, as("Mia"), { now: AFTER });
  const sides = await db.selectFrom("game_side").select(["person_id", "side"]).where("game_id", "=", (r.result as any).game_id).execute();
  assert.deepEqual(new Set(sides.filter((x) => x.side === "a").map((x) => x.person_id)), new Set([people.Mia, people.Leo]));
});

test("each of the four with their answer, and the rule's real times", async () => {
  const leo = (await screen(rated, "Leo"))!.result!;
  const state = (r: typeof leo, who: string) => r.people.find((p) => p.person_id === people[who])!.state;
  assert.deepEqual(["Priya", "Sam", "Leo", "Ana"].map((w) => state(leo, w)), ["confirmed", "confirmed", "confirm_below", "waiting"]);
  assert.deepEqual([leo.can_confirm, leo.can_correct, leo.can_dispute], [true, false, true]);
  assert.equal(leo.confirm_by!.toISOString(), new Date(AFTER.getTime() + 48 * 3600_000).toISOString());
  const priya = (await screen(rated, "Priya"))!.result!;
  assert.deepEqual(["Leo", "Ana"].map((w) => state(priya, w)), ["waiting", "waiting"]);
  assert.deepEqual([priya.can_confirm, priya.can_correct, priya.can_dispute], [false, true, false]);
  assert.equal(priya.levels, null);
});

test("fixing a score: the entering side only, before the lock; the other side's 48 hours start again", async () => {
  const later = at("2026-10-31", "09:00");
  await rejects(plan(db, "result.fix", { game_id: game, person_id: people.Leo, sets: [{ us: 4, them: 6 }] }, as("Leo"), { now: later }), "error.score_fix_side");
  await rejects(plan(db, "result.fix", { game_id: game, person_id: people.Mia, sets: [{ us: 4, them: 6 }] }, as("Mia"), { now: later }), "error.not_in_match");
  await rejects(plan(db, "result.fix", { game_id: game, person_id: people.Sam, sets: [{ us: 6, them: 4 }, { us: 3, them: 6 }, { us: 6, them: 3 }] }, as("Sam"), { now: later }), "error.nothing_changed");
  // Sam, Priya's partner, fixes it: it was two sets, 6-1 6-2.
  const r = await run(db, "result.fix", { game_id: game, person_id: people.Sam, sets: [{ us: 6, them: 1 }, { us: 6, them: 2 }] }, as("Sam"), { now: later });
  assert.equal(r.plan.summary.en, "Fix the score for your match on Court 2, Fri, Oct 30, 6:00 PM from 6-4 3-6 6-3 to 6-1 6-2: you and Priya won against Ana and Leo. Their answer starts over: they have until Mon, Nov 2, 8:00 AM to confirm or dispute the new score; after that it counts as entered, and it counts for levels.");
  assert.match(r.plan.summary.es, /^Corregir el resultado de tu partido en Court 2, .* de 6-4 3-6 6-3 a 6-1 6-2: tú y Priya ganaron contra Ana y Leo\./);
  const g = await db.selectFrom("game").select(["confirm_by", "status"]).where("id", "=", game).executeTakeFirstOrThrow();
  assert.equal(g.confirm_by!.toISOString(), new Date(later.getTime() + 48 * 3600_000).toISOString());
  assert.equal(g.status, "awaiting_confirmation");
  assert.deepEqual((await db.selectFrom("game_set").select(["a", "b"]).where("game_id", "=", game).orderBy("set_no").execute()).map((x) => `${x.a}-${x.b}`), ["6-1", "6-2"]);
  const run_ = await db.selectFrom("action_run").select("undo_kind").where("id", "=", r.runId).executeTakeFirstOrThrow();
  assert.equal(run_.undo_kind, "none");
  // The other side hears it, with the new score and the new time.
  await processOutbox(db, messageHandlers);
  const msg = await db.selectFrom("outbound_message").select(["body", "link"]).where("person_id", "=", people.Leo!).where("kind", "=", "result_fixed").where("channel", "=", "email").executeTakeFirstOrThrow();
  assert.equal(msg.body, "Sam fixed the score for your match on Court 2, Fri, Oct 30, 6:00 PM: Priya and Sam 6-1 6-2 Ana and Leo. Confirm or dispute it in the app; if nobody answers by Mon, Nov 2, 8:00 AM, it counts as entered.");
  // And the score messages open the score screen.
  assert.equal(msg.link, `/match/${rated}/score`);
  assert.equal((await screen(rated, "Leo"))!.result!.confirm_by!.toISOString(), g.confirm_by!.toISOString());
});

test("confirmed and rated: locked, each player's move shown; a friendly moves none", async () => {
  await run(db, "result.confirm", { game_id: game, person_id: people.Ana }, as("Ana"), { now: at("2026-10-31", "10:00") });
  await rejects(plan(db, "result.fix", { game_id: game, person_id: people.Sam, sets: [{ us: 6, them: 0 }] }, as("Sam"), { now: at("2026-10-31", "10:05") }), "error.score_locked");
  const s = (await screen(rated, "Priya", at("2026-10-31", "10:05")))!.result!;
  assert.deepEqual(s.people.map((p) => p.state), ["confirmed", "confirmed", "confirmed", "confirmed"]);
  assert.deepEqual([s.can_confirm, s.can_correct, s.can_dispute], [false, false, true]);
  assert.equal(s.dispute_until!.toISOString(), at("2026-11-01", "10:00").toISOString());
  const moves = new Map(s.levels!.map((l) => [l.person_id, l]));
  assert.equal(moves.get(people.Priya!)!.before, 3.4);
  assert.ok(moves.get(people.Priya!)!.after! > 3.4 && moves.get(people.Leo!)!.after! < 3.1, JSON.stringify(s.levels));
  assert.ok(s.levels!.every((l) => !l.hidden));
  assert.match(s.why!, /^Won 12 to 3 with Sam against (Ana and Leo|Leo and Ana)/);
  // The friendly: confirmed (no answer in 48 hours) and no levels.
  const f = await db.selectFrom("game").select("id").where("booking_id", "=", friendly).executeTakeFirstOrThrow();
  await run(db, "result.confirm", { game_id: f.id, person_id: people.Ana }, as("Ana"), { now: at("2026-10-31", "10:00") });
  const fs = (await screen(friendly, "Ana", at("2026-10-31", "10:05")))!.result!;
  assert.deepEqual([fs.status, fs.levels], ["confirmed", null]);
});

test("who can see my level: the member's own choice, through a preview, never staff's for them", async () => {
  await rejects(plan(db, "level.shown_to", { person_id: people.Leo, shown_to: "me" }, owner, { now: NOW }), "error.level_shown_to_own");
  await rejects(plan(db, "level.shown_to", { person_id: people.Leo, shown_to: "me" }, as("Dani"), { now: NOW }), "error.forbidden_reason");   // a coach: not theirs to choose
  await rejects(plan(db, "level.shown_to", { person_id: people.Leo, shown_to: "club" }, as("Leo"), { now: NOW }), "error.nothing_changed");
  const r = await run(db, "level.shown_to", { person_id: people.Leo, shown_to: "players" }, as("Leo"), { now: NOW });
  assert.equal(r.plan.summary.en, "Show your level to: Players in my games and matches (now: Club members). Staff and the club's coaches always see it, and teams and open matches still use it.");
  assert.equal(r.plan.summary.es, "Mostrar tu nivel a: Quienes juegan en mis partidos (ahora: Miembros del club). El personal y los entrenadores del club siempre lo ven, y los equipos y los partidos abiertos lo siguen usando.");
  const audit = await db.selectFrom("action_run").select(["undo_kind", "status"]).where("id", "=", r.runId).executeTakeFirstOrThrow();
  assert.deepEqual([audit.undo_kind, audit.status], ["reversible", "applied"]);
  for (const text of [r.plan.summary.en, r.plan.summary.es]) assert.ok(!text.includes("—"));
});

test("each choice across readers: players they've played with, only them, and staff and coaches always", async () => {
  const sees = async (who: string, whose: string, o: Partial<Actor> = {}) => !(await hiddenLevels(db, { personId: people[who]!, memberOnly: o.memberOnly }, [people[whose]])).has(people[whose]!);
  // 'players': Leo is set so. Priya played with him; Mia did too (the friendly); Robin (owner) and Dani (coach) are staff.
  assert.deepEqual(await Promise.all([sees("Priya", "Leo"), sees("Mia", "Leo"), sees("Robin", "Leo"), sees("Dani", "Leo")]), [true, true, true, true]);
  // Someone he's never played with: hidden. Dani through a connection held to a member's reach: a member, so hidden too.
  people.Zoe = ((await run(db, "person.create", { display_name: "Zoe", email: "zoe@example.test" }, owner, { now: NOW })).result as { person_id: string }).person_id;
  assert.equal(await sees("Zoe", "Leo"), false);
  await run(db, "level.shown_to", { person_id: people.Leo, shown_to: "me" }, as("Leo"), { now: NOW });
  assert.deepEqual(await Promise.all([sees("Priya", "Leo"), sees("Mia", "Leo"), sees("Zoe", "Leo"), sees("Leo", "Leo")]), [false, false, false, true]);
  assert.deepEqual(await Promise.all([sees("Robin", "Leo"), sees("Dani", "Leo"), sees("Dani", "Leo", { memberOnly: true })]), [true, true, false]);
  // The score screen: Leo's move reads "Level hidden" to his partner, never the numbers; to himself, his own.
  const ana = (await screen(rated, "Ana", at("2026-10-31", "10:05")))!.result!.levels!.find((l) => l.person_id === people.Leo)!;
  assert.deepEqual([ana.hidden, ana.before, ana.after], [true, null, null]);
  const leo = (await screen(rated, "Leo", at("2026-10-31", "10:05")))!.result!.levels!.find((l) => l.person_id === people.Leo)!;
  assert.equal(leo.hidden, false); assert.ok(leo.after! < 3.1);
  // Back to everyone: club members see it again.
  await run(db, "level.shown_to", { person_id: people.Leo, shown_to: "club" }, as("Leo"), { now: NOW });
  assert.equal(await sees("Zoe", "Leo"), true);
});

test("hiding changes what's shown, never what's worked out: bands, teams and stakes are the same", async () => {
  const next = await fullMatch("20:00", true, ["Zoe", "Priya", "Leo", "Ana"].map((x) => x));
  const teamsBefore = JSON.stringify(await bookingTeams(db, next)), stakesBefore = await levelStakes(db, next, people.Zoe!), levelBefore = await levelOf(db, people.Leo!);
  await run(db, "level.shown_to", { person_id: people.Leo, shown_to: "me" }, as("Leo"), { now: NOW });
  assert.equal(JSON.stringify(await bookingTeams(db, next)), teamsBefore);
  assert.deepEqual(await levelStakes(db, next, people.Zoe!), stakesBefore);
  assert.equal(await levelOf(db, people.Leo!), levelBefore);
  assert.equal(joinRule({ level_min: 3, level_max: 3.2, outside_band: "ask" }, await levelOf(db, people.Leo!)), joinRule({ level_min: 3, level_max: 3.2, outside_band: "ask" }, levelBefore));
  await run(db, "level.shown_to", { person_id: people.Leo, shown_to: "club" }, as("Leo"), { now: NOW });
});

test("asking to join: the host reads the asker's level only as the asker lets them, in the preview and the message", async () => {
  // Zoe hides hers; Sam opens a match whose band she's outside, and she asks.
  await run(db, "level.set", { person_id: people.Zoe, level: 2.5, reason: "Starting level" }, owner, { now: NOW });
  await run(db, "level.shown_to", { person_id: people.Zoe, shown_to: "players" }, as("Zoe"), { now: NOW });
  const r = await run(db, "booking.request", { court_id: court, starts_at: at("2026-11-02", "18:00").toISOString(), minutes: 90, pay: "split", person_id: people.Sam, open: { level_min: 3, level_max: 4, rated: true } }, as("Sam"), { now: NOW });
  const id = (r.result as any).booking_id;
  await pay((r.result as any).payment_id, "Sam");
  await run(db, "booking.ask", { booking_id: id, person_id: people.Zoe, note: "Happy to play" }, as("Zoe"), { now: NOW });
  const req = await db.selectFrom("join_request").select("id").where("booking_id", "=", id).executeTakeFirstOrThrow();
  const p = (await plan(db, "booking.answer_ask", { request_id: req.id, approve: true }, as("Sam"), { now: NOW })).plan;
  assert.match(p.summary.en, /^Let Zoe \(level hidden; the band is 3\.00-4\.00\) into your match\./);
  assert.match(p.summary.es, /^Dejar entrar a Zoe \(nivel oculto; la franja es 3\.00-4\.00\)/);
  // Staff answering it see the number.
  assert.match((await plan(db, "booking.answer_ask", { request_id: req.id, approve: true }, owner, { now: NOW })).plan.summary.en, /^Let Zoe \(level 2\.50;/);
  await processOutbox(db, messageHandlers);
  const msg = await db.selectFrom("outbound_message").select("body").where("person_id", "=", people.Sam!).where("kind", "=", "match_ask").where("channel", "=", "email").executeTakeFirstOrThrow();
  assert.match(msg.body, /^Zoe \(level hidden\) asks to join your match/);
});

test("choosing teams and offering a place to a friend: no chances or number worked from a hidden level", async () => {
  // Priya organises; Leo, in it, hides his level from everyone.
  const id = await fullMatch("12:00", true, ["Priya", "Sam", "Leo", "Ana"]);
  await run(db, "level.shown_to", { person_id: people.Leo, shown_to: "me" }, as("Leo"), { now: NOW });
  const p = (await plan(db, "booking.set_teams", { booking_id: id, teams: "joined" }, as("Priya"), { now: NOW })).plan;
  assert.match(p.summary.en, /^Play Court 2, Fri, Oct 30, 12:00 PM as you joined: .* A player's level is hidden from you, so the chances aren't shown\.$/);
  assert.ok(!/\d+\/\d+/.test(p.summary.en));
  // Staff choosing it see the chances.
  assert.match((await plan(db, "booking.set_teams", { booking_id: id, teams: "joined" }, owner, { now: NOW })).plan.summary.en, /\(\d+\/\d+\)\.$/);
  // Ana, in Mia's match (3.20-4.00), offers her place to Leo, her friend, who is below it: the no says he's outside
  // the band, never his number.
  const r = await run(db, "booking.request", { court_id: court, starts_at: at("2026-11-03", "18:00").toISOString(), minutes: 90, pay: "split", person_id: people.Mia, open: { level_min: 3.2, level_max: 4, rated: true } }, as("Mia"), { now: NOW });
  const m = (r.result as any).booking_id;
  await pay((r.result as any).payment_id, "Mia");
  await pay(((await run(db, "booking.join", { booking_id: m, person_id: people.Ana }, as("Ana"), { now: NOW })).result as any).payment_id, "Ana");
  await run(db, "friend.add", { person_id: people.Ana, friend_id: people.Leo }, as("Ana"), { now: NOW });
  await run(db, "friend.add", { person_id: people.Leo, friend_id: people.Ana }, as("Leo"), { now: NOW });
  await assert.rejects(plan(db, "booking.offer_place", { booking_id: m, person_id: people.Ana, to_person_id: people.Leo }, as("Ana"), { now: NOW }), (e: unknown) => {
    assert.ok(e instanceof KumiError); assert.equal(e.code, "error.sub_outside_band_hidden");
    assert.equal(e.text.en, "Leo's level is outside this match's band (3.20-4.00), so they can't take your place."); return true;
  });
  await run(db, "level.shown_to", { person_id: people.Leo, shown_to: "club" }, as("Leo"), { now: NOW });
  await rejects(plan(db, "booking.offer_place", { booking_id: m, person_id: people.Ana, to_person_id: people.Leo }, as("Ana"), { now: NOW }), "error.sub_outside_band");
});
