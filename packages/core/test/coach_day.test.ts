// The coach's day and Today's cover (0.11, core coach_day.ts), on a fixed clock: My day's read (now or next, what the
// coach needs to know of each player, later today, a date to cover), one-tap attendance and All here (the date's coach
// and the desk, never another coach), cover suggestions (free, the right level, no clash, none when nobody fits),
// approving a cover (who's told, each the way they chose), the no-show rule (off until the club turns it on, after N
// minutes, never moving money, undoable), and the courts right now in each state.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb } from "./helpers.ts";
import { applyNoShowRule, coverSuggestions, courtsNow, datesNeedingCover, messageHandlers, myDay, plan, processOutbox, rosterNotes, run, runAsSystem, sendEmails, uuidv7,
  KumiError, type Actor, type Db, type Mail } from "../src/index.ts";

let db: Db, drop: () => Promise<void>, owner: Actor, loc: string;
const TZ = "America/Los_Angeles";
const SETUP = new Date("2026-11-25T16:00:00Z");   // Wed 25 Nov, 8 am
const at = (local: string) => new Date(`${local}-08:00`);
const NOW = at("2026-12-07T09:58:00");             // Mon 7 Dec, 9:58 am: the morning clinic starts in 2 minutes
const people: Record<string, string> = {}, courts: Record<string, string> = {}, dates: Record<string, string> = {};
const as = (name: string): Actor => ({ personId: people[name]!, via: "test", lang: "en" });
const when = (d: Date) => ({ now: d });
const mins = (n: number) => new Date(NOW.getTime() + n * 60_000);
async function rejects(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (e: unknown) => { assert.ok(e instanceof KumiError, String(e)); assert.equal(e.code, code); return true; });
}
const runner = (now: Date) => (name: string, input: unknown) => runAsSystem(db, name, input, "jobs", { now });
const money = { yes: async () => true, no: async () => false };
class Box { sent: Mail[] = []; async send(m: Mail) { this.sent.push(m); } }

before(async () => {
  ({ db, drop } = await freshDb());
  const o = when(SETUP);
  const s = await runAsSystem(db, "club.setup", { name: "Kestrel Padel", time_zone: TZ, owner_email: "robin@example.test", owner_name: "Robin Hale" }, "setup");
  owner = { personId: (s.result as any).owner_person_id, via: "test", lang: "en" };
  loc = ((await run(db, "location.create", { name: "Eastside", time_zone: TZ }, owner, o)).result as any).location_id;
  for (const n of [1, 2, 3, 4, 5]) courts[n] = ((await run(db, "court.create", { location_id: loc, name: `Court ${n}` }, owner, o)).result as any).court_id;
  await run(db, "hours.set", { location_id: loc, days: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "07:00", closes: "23:00" })) }, owner, o);
  await run(db, "price.rule_set", { location_id: loc, name: "Standard", cents_per_hour: 4000 }, owner, o);
  await run(db, "club.update", { court_bookings: true }, owner, o);
  for (const name of ["Mo", "Dani", "Lou", "Fay", "Sam", "Rita", "Chen", "Bea"])
    people[name] = ((await run(db, "person.create", { display_name: name, email: `${name.toLowerCase()}@example.test` }, owner, o)).result as any).person_id;
  for (const [who, role] of [["Mo", "coach"], ["Dani", "coach"], ["Lou", "coach"], ["Fay", "front_desk"]] as const) await run(db, "role.assign", { person_id: people[who], role }, owner, o);
  // Mo and Dani coach 3.0 to 3.5 players; Lou coaches beginners only.
  const profile = (who: string, min: number, max: number) => run(db, "coach.set_profile", { person_id: people[who], bio: null, level_min: min, level_max: max, languages: ["en"], rates: [], lessons: false, max_players: 4 }, as(who), o);
  await profile("Mo", 2.5, 4.5); await profile("Dani", 3, 4); await profile("Lou", 1, 2);
  await run(db, "level.set", { person_id: people.Sam, level: 3.2, reason: "Starting level" }, owner, o);
  await run(db, "level.set", { person_id: people.Chen, level: 3.4, reason: "Starting level" }, owner, o);
  // The morning clinic, a date at a time: last Monday's and today's (Mo), and one at 1 pm today (Mo).
  const clinic = ((await run(db, "program.create", { location_id: loc, kind: "clinic", name: "Morning clinic", capacity: 8, price_cents: 0, level_min: 3, level_max: 3.5, sign_up: "per_session" }, owner, o)).result as any).program_id;
  const add = async (program: string, start: string, end: string, court: string, coach?: string) =>
    ((await run(db, "session.add", { program_id: program, starts_at: at(start).toISOString(), ends_at: at(end).toISOString(), court_ids: [courts[court]], ...(coach ? { coach_id: people[coach] } : {}) }, owner, o)).result as any).session_id as string;
  dates.last = await add(clinic, "2026-11-30T10:00:00", "2026-11-30T11:30:00", "3", "Mo");
  dates.morning = await add(clinic, "2026-12-07T10:00:00", "2026-12-07T11:30:00", "3", "Mo");
  dates.one = await add(clinic, "2026-12-07T13:00:00", "2026-12-07T14:00:00", "3", "Mo");
  await run(db, "program.publish", { program_id: clinic }, owner, o);
  const join = (who: string, date: string) => run(db, "enrolment.join", { program_id: clinic, person_id: people[who], session_id: dates[date] }, as(who), o);
  for (const who of ["Sam", "Rita", "Chen"]) { await join(who, "last"); await join(who, "morning"); }
  await join("Bea", "morning");
  await join("Sam", "one"); await join("Bea", "one");
  // Volley drills at 6 pm, Dani's; Dani is off today, so it needs someone to cover it.
  const drills = ((await run(db, "program.create", { location_id: loc, kind: "clinic", name: "Volley drills", capacity: 8, price_cents: 0, level_min: 3, level_max: 3.5 }, owner, o)).result as any).program_id;
  dates.drills = await add(drills, "2026-12-07T18:00:00", "2026-12-07T19:00:00", "5", "Dani");
  await run(db, "program.publish", { program_id: drills }, owner, o);
  for (const who of ["Rita", "Chen"]) await run(db, "enrolment.join", { program_id: drills, person_id: people[who] }, as(who), o);
  await run(db, "coach.time_off_add", { person_id: people.Dani, from: "2026-12-07", to: "2026-12-07", note: "Off sick" }, as("Dani"), o);
  // Rita said no to email about her own bookings and places.
  await db.insertInto("channel_consent").values({ id: uuidv7(), person_id: people.Rita!, channel: "email", purpose: "account", granted: false, source: "test" }).execute();
});
after(async () => drop());

test("My day: the clinic about to start with each player's notes, the rest of the day, and the date Mo is the one to cover", async () => {
  const d = await myDay(db, people.Mo!, NOW, money.no);
  assert.equal(d.current!.id, dates.morning);
  assert.deepEqual([d.current!.title, d.current!.courts, d.current!.level, d.current!.marking.open], ["Morning clinic", ["Court 3"], "3.0-3.5", false]);
  // Bea is new here and has no level; Rita has a place but no level yet; nobody's checked in. A coach reads no money.
  assert.deepEqual(d.current!.players.map((p) => [p.name, p.came, p.first, p.level_check, p.desk_in, "pay" in p]),
    [["Bea", null, true, true, false, false], ["Chen", null, false, false, false, false], ["Rita", null, false, true, false, false], ["Sam", null, false, false, false, false]]);
  assert.deepEqual(d.later.map((x) => [x.title, x.start.toISOString()]), [["Morning clinic", at("2026-12-07T13:00:00").toISOString()]]);
  assert.deepEqual(d.cover.map((x) => [x.title, x.coach, x.why, x.reasons]), [["Volley drills", "Dani", "off", ["level", "kind"]]]);
  assert.equal(d.level_check, null);   // nothing has started yet
  assert.equal(d.no_show_minutes, null);
  // The desk (who reads that money) sees how each place stands: these are free places.
  const desk = await rosterNotes(db, "session", dates.morning!, NOW, true);
  assert.deepEqual(desk.players.map((p) => p.pay?.how), ["free", "free", "free", "free"]);
  // Dani's day has nothing to cover (they're the one off), and Lou isn't suggested.
  assert.deepEqual((await myDay(db, people.Lou!, NOW, money.no)).cover, []);
});

test("cover: who's free and fits, best first; nobody when the only fit is busy then", async () => {
  assert.deepEqual((await datesNeedingCover(db, NOW, mins(24 * 60))).map((x) => [x.program, x.why, x.coach, x.players]), [["Volley drills", "off", "Dani", 2]]);
  const s = await coverSuggestions(db, dates.drills!, NOW);
  assert.deepEqual(s.map((x) => [x.name, x.reasons, x.why.en]), [["Mo", ["level", "kind"], "Mo is free and coaches this level."]]);
  // Mo with a date of their own at 6:30: a clash, so nobody fits.
  const other = ((await run(db, "program.create", { location_id: loc, kind: "social", name: "Friday social", capacity: 8, price_cents: 0 }, owner, when(SETUP))).result as any).program_id;
  const clash = ((await run(db, "session.add", { program_id: other, starts_at: at("2026-12-07T18:30:00").toISOString(), ends_at: at("2026-12-07T19:30:00").toISOString(), court_ids: [courts[1]], coach_id: people.Mo }, owner, when(SETUP))).result as any).session_id;
  assert.deepEqual(await coverSuggestions(db, dates.drills!, NOW), []);
  await run(db, "session.set_coach", { session_id: clash, coach_id: null }, owner, when(SETUP));
  assert.deepEqual((await coverSuggestions(db, dates.drills!, NOW)).map((x) => x.name), ["Mo"]);
});

test("approving a cover: the plan says who's told, the players hear it the way they chose, and the coach does too", async () => {
  await rejects(plan(db, "session.cover", { session_id: dates.drills, coach_id: people.Mo }, as("Lou"), when(NOW)), "error.forbidden_reason");
  const r = await run(db, "session.cover", { session_id: dates.drills, coach_id: people.Mo }, as("Fay"), when(NOW));
  assert.equal(r.plan.summary.en, "Mo runs Volley drills, Mon, Dec 7, 6:00 PM, in place of Dani. The 2 players are told, one message each, the way each chose (in the app, by email or by text), and so is Mo.");
  assert.deepEqual(r.plan.rows!.map((x) => x.label.en), ["Coach", "Messages", "Money"]);
  assert.equal(r.plan.rows![2]!.text.en, "No money moves.");
  assert.equal((await db.selectFrom("session").select("coach_id").where("id", "=", dates.drills!).executeTakeFirstOrThrow()).coach_id, people.Mo);
  await processOutbox(db, messageHandlers);
  const told = await db.selectFrom("outbound_message").select(["person_id", "kind", "channel"]).where("kind", "in", ["session_coach_changed", "session_cover_staff"]).where("channel", "=", "inbox").execute();
  assert.deepEqual(told.map((x) => [Object.keys(people).find((k) => people[k] === x.person_id), x.kind]).sort(),
    [["Chen", "session_coach_changed"], ["Mo", "session_cover_staff"], ["Rita", "session_coach_changed"]]);
  // Rita said no to email: hers isn't sent, Chen's is.
  const box = new Box();
  await sendEmails(db, box, new Date(Date.now() + 24 * 3600_000));
  assert.ok(box.sent.some((m) => m.to === "chen@example.test" && m.subject.startsWith("New coach for Volley drills")));
  assert.ok(!box.sent.some((m) => m.to === "rita@example.test" && m.subject.startsWith("New coach")));
  // Covered, it no longer needs anyone.
  assert.deepEqual(await datesNeedingCover(db, NOW, mins(24 * 60)), []);
});

test("one tap: the date's coach and the desk say who's here; another coach can't; undo takes a mark back; All here marks the rest", async () => {
  const t = when(mins(7));   // 10:05
  await rejects(plan(db, "attendance.mark", { session_id: dates.morning, marks: [{ person_id: people.Sam, came: true }] }, as("Lou"), t), "error.forbidden_reason");
  const tap = await run(db, "attendance.mark", { session_id: dates.morning, marks: [{ person_id: people.Sam, came: true }] }, as("Mo"), t);
  await run(db, "attendance.mark", { session_id: dates.morning, marks: [{ person_id: people.Chen, came: true }] }, as("Fay"), t);
  let notes = await rosterNotes(db, "session", dates.morning!, mins(7), false);
  assert.deepEqual(notes.players.map((p) => [p.name, p.came, p.desk_in]), [["Bea", null, false], ["Chen", true, true], ["Rita", null, false], ["Sam", true, false]]);
  // Undo the coach's tap: as if never marked.
  await run(db, "action.undo", { run_id: tap.runId }, as("Mo"), when(mins(8)));
  notes = await rosterNotes(db, "session", dates.morning!, mins(8), false);
  assert.equal(notes.players.find((p) => p.name === "Sam")!.came, null);
  // All here: everyone not marked yet.
  const rest = notes.players.filter((p) => p.came !== true).map((p) => ({ person_id: p.person_id, came: true }));
  await run(db, "attendance.mark", { session_id: dates.morning, marks: rest }, as("Mo"), when(mins(9)));
  assert.deepEqual((await rosterNotes(db, "session", dates.morning!, mins(9), false)).players.map((p) => p.came), [true, true, true, true]);
  // Once it's started, My day offers its level check.
  assert.equal((await myDay(db, people.Mo!, mins(9), money.no)).level_check?.session_id, dates.morning);
});

test("the no-show rule: off until the club turns it on, then N minutes after the start, only those nobody marked, no money, undoable", async () => {
  const one = at("2026-12-07T13:00:00"), plus = (n: number) => new Date(one.getTime() + n * 60_000);
  assert.deepEqual(await applyNoShowRule(db, plus(20), runner(plus(20))), { marked: 0, items: 0 });
  await run(db, "club.update", { no_show_after_minutes: 15 }, owner, when(plus(1)));
  assert.equal((await myDay(db, people.Mo!, plus(1), money.no)).no_show_minutes, 15);
  await run(db, "attendance.mark", { session_id: dates.one, marks: [{ person_id: people.Sam, came: true }] }, as("Mo"), when(plus(5)));
  assert.deepEqual(await applyNoShowRule(db, plus(10), runner(plus(10))), { marked: 0, items: 0 });   // too early
  const counts = async () => Promise.all(["payment", "refund", "ledger_txn"].map(async (x) => Number((await db.selectFrom(x as "payment").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n)));
  const before_ = await counts();
  assert.deepEqual(await applyNoShowRule(db, plus(16), runner(plus(16))), { marked: 1, items: 1 });
  const marks = await db.selectFrom("attendance").innerJoin("person", "person.id", "attendance.person_id").select(["person.display_name", "attendance.came", "attendance.marked_by"])
    .where("attendance.session_id", "=", dates.one!).orderBy("person.display_name").execute();
  assert.deepEqual(marks.map((m) => [m.display_name, m.came, m.marked_by === null]), [["Bea", false, true], ["Sam", true, false]]);
  assert.deepEqual(await counts(), before_, "no money moved");
  const ran = await db.selectFrom("action_run").select(["id", "plan", "actor_person_id"]).where("action", "=", "attendance.no_show_rule").executeTakeFirstOrThrow();
  assert.equal((ran.plan as any).summary.en, "Nobody marked Bea as here 15 minutes after Morning clinic, Mon, Dec 7, 1:00 PM, started, so the club marks them as not having come and tells them. No money moves: a no-show fee or lost credit is a separate decision for staff.");
  assert.equal(ran.actor_person_id, null);
  // Run again: nobody left to mark. Undone, Bea's mark is taken back and the rule leaves it so.
  assert.deepEqual(await applyNoShowRule(db, plus(17), runner(plus(17))), { marked: 0, items: 0 });
  await run(db, "action.undo", { run_id: ran.id }, owner, when(plus(18)));
  assert.equal((await rosterNotes(db, "session", dates.one!, plus(18), false)).players.find((p) => p.name === "Bea")!.came, null);
  assert.deepEqual(await applyNoShowRule(db, plus(19), runner(plus(19))), { marked: 0, items: 0 });
  await run(db, "club.update", { no_show_after_minutes: null }, owner, when(plus(20)));
});

test("courts right now: in use, a walk-in, a program date, blocked with its reason, and free with what's next", async () => {
  const t = mins(7);   // 10:05
  const early = await run(db, "booking.create", { court_id: courts[1], starts_at: at("2026-12-07T09:30:00").toISOString(), minutes: 90, person_id: people.Sam }, as("Fay"), when(at("2026-12-07T08:00:00")));
  const walk = await run(db, "booking.create", { court_id: courts[4], starts_at: at("2026-12-07T10:00:00").toISOString(), minutes: 60, person_id: people.Chen }, as("Fay"), when(at("2026-12-07T09:58:00")));
  // Booked at 8 am, and at the desk two minutes before it starts (a row's own time is the database's clock, so both are set here).
  await db.updateTable("booking").set({ created_at: at("2026-12-07T08:00:00") }).where("id", "=", (early.result as any).booking_id).execute();
  await db.updateTable("booking").set({ created_at: at("2026-12-07T09:58:00") }).where("id", "=", (walk.result as any).booking_id).execute();
  await run(db, "court.block", { court_ids: [courts[2]], starts_at: at("2026-12-07T09:00:00").toISOString(), ends_at: at("2026-12-07T12:00:00").toISOString(), reason: "fault" }, owner, when(at("2026-12-07T08:00:00")));
  const c = await courtsNow(db, t, { people: true });
  assert.equal(c.date, "2026-12-07");
  const by = Object.fromEntries(c.locations[0]!.courts.map((x) => [x.name, x]));
  assert.deepEqual([by["Court 1"]!.now!.state, by["Court 1"]!.now!.who, by["Court 1"]!.now!.end.toISOString()], ["in_use", "Sam", at("2026-12-07T11:00:00").toISOString()]);
  assert.equal(by["Court 4"]!.now!.state, "walk_in");
  assert.deepEqual([by["Court 3"]!.now!.state, by["Court 3"]!.now!.program, by["Court 3"]!.now!.program_kind], ["program", "Morning clinic", "clinic"]);
  assert.deepEqual([by["Court 2"]!.now!.state, by["Court 2"]!.now!.reason], ["blocked", "fault"]);
  assert.deepEqual([by["Court 5"]!.now, by["Court 5"]!.next!.state, by["Court 5"]!.next!.program], [null, "program", "Volley drills"]);
  // Who booked only for those who read people.
  assert.equal((await courtsNow(db, t, { people: false })).locations[0]!.courts.find((x) => x.name === "Court 1")!.now!.who, null);
});
