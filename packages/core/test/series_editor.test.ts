// The series editor (0.13, core series_editor.ts, series_rules.ts, programming.ts), on a fixed clock: series.edit's
// itemised effects for each scope (only this date, it and every one after, every one still to come) with a clash in the
// way shown as a "warn" line and refused at apply; Duplicate (a draft with the next run of dates, nobody signed up, a
// date in the way left out); the level band; a backup coach first in cover suggestions; and the booking rules enforced
// on the server (sign-up opens, who can sign up, leaving for credit).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb } from "./helpers.ts";
import { coverSuggestions, creditBalance, plan, run, runAsSystem, KumiError, type Actor, type Db } from "../src/index.ts";

let db: Db, drop: () => Promise<void>, owner: Actor, loc: string, drills: string, morning: string;
const TZ = "America/Los_Angeles";
const at = (local: string) => new Date(`${local}-08:00`);
const SETUP = at("2026-11-23T08:00:00");          // Mon 23 Nov
const NOW = at("2026-12-07T09:00:00");            // Mon 7 Dec, 9 am: Volley drills is tonight at 6
const opts = { now: NOW };
const people: Record<string, string> = {}, courts: Record<string, string> = {}, dates: Record<string, string> = {};
const as = (name: string): Actor => ({ personId: people[name]!, via: "test", lang: "en" });
async function rejects(p: Promise<unknown>, code: string, text?: string | RegExp) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof KumiError, String(e)); assert.equal(e.code, code);
    if (typeof text === "string") assert.equal(e.text.en, text); else if (text) assert.match(e.text.en, text);
    return true;
  });
}
const lines = (r: Awaited<ReturnType<typeof plan>>) => r.plan.effects!.map((e) => `${e.mark === "ok" ? "✓" : e.mark === "warn" ? "!" : "i"} ${e.text.en}`);
const sessionsOf = (programId: string) => db.selectFrom("session").selectAll().where("program_id", "=", programId).where("status", "!=", "cancelled").orderBy("starts_at").execute();

before(async () => {
  ({ db, drop } = await freshDb());
  const o = { now: SETUP };
  const s = await runAsSystem(db, "club.setup", { name: "Kestrel Padel", time_zone: TZ, owner_email: "robin@example.test", owner_name: "Robin Hale" }, "setup");
  owner = { personId: (s.result as any).owner_person_id, via: "test", lang: "en" };
  loc = ((await run(db, "location.create", { name: "Eastside", time_zone: TZ }, owner, o)).result as any).location_id;
  for (const n of [1, 2, 3, 4]) courts[n] = ((await run(db, "court.create", { location_id: loc, name: `Court ${n}` }, owner, o)).result as any).court_id;
  await run(db, "hours.set", { location_id: loc, days: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "07:00", closes: "23:00" })) }, owner, o);
  await run(db, "price.rule_set", { location_id: loc, name: "Standard", cents_per_hour: 4000 }, owner, o);
  await run(db, "club.update", { court_bookings: true }, owner, o);
  for (const name of ["Dani", "Mo", "Lou", "Fay", "Sam", "Chen", "Bea", "Cal", "Hal", "Ann"])
    people[name] = ((await run(db, "person.create", { display_name: name, email: `${name.toLowerCase()}@example.test` }, owner, o)).result as any).person_id;
  for (const [who, role] of [["Dani", "coach"], ["Mo", "coach"], ["Lou", "coach"], ["Fay", "front_desk"]] as const) await run(db, "role.assign", { person_id: people[who], role }, owner, o);
  for (const [who, min, max] of [["Dani", 3, 5], ["Mo", 2.5, 4], ["Lou", 2.5, 4]] as const)
    await run(db, "coach.set_profile", { person_id: people[who], bio: null, level_min: min, level_max: max, languages: ["en"], lessons: false, max_players: 4 }, as(who), o);
  for (const [who, level] of [["Sam", 3.2], ["Chen", 3.4], ["Bea", 2], ["Hal", 3.5], ["Ann", 3.4]] as const) await run(db, "level.set", { person_id: people[who], level, reason: "Starting level" }, owner, o);
  // Volley drills: Mondays 6 to 7 pm on Court 2 with Dani, 30 Nov to 11 Jan; Sam and Chen have places.
  drills = ((await run(db, "program.create", { location_id: loc, kind: "clinic", name: "Volley drills", capacity: 8, price_cents: 0, level_min: 3, level_max: 3.5 }, owner, o)).result as any).program_id;
  await run(db, "session.add", { program_id: drills, starts_at: at("2026-11-30T18:00:00").toISOString(), ends_at: at("2026-11-30T19:00:00").toISOString(), court_ids: [courts[2]], coach_id: people.Dani, weeks: 7 }, owner, o);
  await run(db, "program.publish", { program_id: drills }, owner, o);
  for (const who of ["Sam", "Chen"]) await run(db, "enrolment.join", { program_id: drills, person_id: people[who] }, as(who), o);
  const ds = await sessionsOf(drills);
  for (const [k, d] of ds.entries()) dates[`d${k}`] = d.id;   // d0 30 Nov (over), d1 tonight, d2 14 Dec ... d6 11 Jan
  // An open match on Court 4 tonight at 6, Hal's, with Ann in it.
  const week = { now: at("2026-12-01T08:00:00") };
  const m = (await run(db, "booking.request", { court_id: courts[4], starts_at: at("2026-12-07T18:00:00").toISOString(), minutes: 60, pay: "split", person_id: people.Hal, open: { level_min: 3, level_max: 4 } }, as("Hal"), week)).result as any;
  await runAsSystem(db, "payment.settle", { payment_id: m.payment_id, outcome: "succeeded" }, "test", week);
  const j = (await run(db, "booking.join", { booking_id: m.booking_id, person_id: people.Ann }, as("Ann"), week)).result as any;
  await runAsSystem(db, "payment.settle", { payment_id: j.payment_id, outcome: "succeeded" }, "test", week);
});
after(async () => drop());

test("series.edit, only this date: what moves, the court free then, who's told, the rest as they are", async () => {
  const r = await plan(db, "series.edit", { session_id: dates.d2, scope: "this", court_ids: [courts[4]] }, owner, opts);
  assert.deepEqual(lines(r), [
    "✓ Mon, Dec 14 moves from Court 2 to Court 4.",
    "✓ Nothing else is on Court 4 then.",
    "i The 2 players signed up get one message each.",
    "i Every other date stays as it is."]);
  // The summary still says it all, for the command line and assistants.
  assert.match(r.plan.summary.en, /^Change one date of Volley drills: Mon, Dec 14, 6:00 PM becomes Mon, Dec 14, 6:00 PM, 60 minutes, on Court 4, with Dani\./);
  assert.match(r.plan.summary.es, /^Cambiar una fecha de Volley drills:/);
  assert.deepEqual(r.plan.effects!.map((e) => e.text.es), [
    "lun, 14 de dic pasa de Court 2 a Court 4.", "No hay nada más en Court 4 a esa hora.", "Las 2 personas inscritas reciben un mensaje cada una.", "Las demás fechas quedan como están."]);
});

test("series.edit, this date and every one after: the count and the range, every date free", async () => {
  const r = await plan(db, "series.edit", { session_id: dates.d2, scope: "following", court_ids: [courts[4]] }, owner, opts);
  assert.deepEqual(lines(r), [
    "✓ 5 dates move from Court 2 to Court 4, Mon, Dec 14 to Mon, Jan 11.",
    "✓ Nothing else is on Court 4 at 6:00 PM on any of the 5 dates.",
    "i The 2 players signed up get one message each.",
    "i Prices, places and sign-ups stay the same. Past dates are untouched."]);
});

test("series.edit, every date still to come: tonight's open match is a clash, a warn line, and apply is refused", async () => {
  const r = await plan(db, "series.edit", { session_id: dates.d2, scope: "all", court_ids: [courts[4]] }, owner, opts);
  assert.deepEqual(lines(r), [
    "! Clash: Court 4 has an open match at Mon, Dec 7, 6:00 PM with 2 players.",
    "✓ 6 dates move from Court 2 to Court 4, Mon, Dec 7 to Mon, Jan 11.",
    "✓ The other 5 dates are free on Court 4.",
    "i The 2 players signed up get one message each.",
    "i Prices, places and sign-ups stay the same. Past dates are untouched.",
    "i Pick another court or time for the date in the way, or apply the change to fewer dates."]);
  // The clash line names its date, so the editor marks that session.
  assert.equal(r.plan.effects![0]!.at, at("2026-12-07T18:00:00").toISOString());
  assert.match(r.plan.summary.en, /Can't be applied until this is fixed: Court 4 has an open match at Mon, Dec 7, 6:00 PM with 2 players\.$/);
  await rejects(run(db, "series.edit", { session_id: dates.d2, scope: "all", court_ids: [courts[4]] }, owner, opts), "error.dates_clash", /Court 4 has an open match/);
  // Nothing moved; the scope without tonight applies.
  assert.equal((await db.selectFrom("court_time").select("court_id").where("session_id", "=", dates.d1!).where("active", "=", true).executeTakeFirstOrThrow()).court_id, courts[2]);
  await run(db, "series.edit", { session_id: dates.d2, scope: "following", court_ids: [courts[4]] }, owner, opts);
  const now = await db.selectFrom("court_time").select(["session_id", "court_id"]).where("session_id", "in", [dates.d1!, dates.d2!, dates.d6!]).where("active", "=", true).execute();
  assert.deepEqual([dates.d1, dates.d2, dates.d6].map((id) => now.find((x) => x.session_id === id)!.court_id), [courts[2], courts[4], courts[4]]);
});

test("Duplicate: a draft copy with the next run of dates, nobody signed up, a date in the way left out", async () => {
  // The series runs 30 Nov to 11 Jan (seven Mondays), so the next run starts seven weeks on: 18 Jan to 1 Mar. Something
  // is on Court 4 on 8 Feb, so that date is left out.
  await run(db, "court.block", { court_ids: [courts[4]], starts_at: at("2027-02-08T17:00:00").toISOString(), ends_at: at("2027-02-08T20:00:00").toISOString(), reason: "maintenance" }, owner, opts);
  const r = await run(db, "program.duplicate", { program_id: drills }, owner, opts);
  assert.equal(r.plan.summary.en, "A draft copy of Volley drills (clinic) with the same price, places, level, minimum, coach and booking rules, and the next run of dates: 6, Mon, Jan 18, 6:00 PM to Mon, Mar 1, 6:00 PM. "
    + "Nobody is signed up: members see it once you publish it. 1 date is left out, since something else is on then: Court 4 is blocked at Mon, Feb 8, 6:00 PM.");
  const copy = (r.result as any).program_id as string;
  const p = await db.selectFrom("program").selectAll().where("id", "=", copy).executeTakeFirstOrThrow();
  assert.deepEqual([p.status, p.name, p.kind, p.capacity, Number(p.level_min), Number(p.level_max)], ["draft", "Volley drills", "clinic", 8, 3, 3.5]);
  assert.equal((await db.selectFrom("enrolment").select("id").where("program_id", "=", copy).execute()).length, 0);
  const ds = await sessionsOf(copy);
  assert.deepEqual(ds.map((d) => d.starts_at.toISOString()), ["2027-01-18", "2027-01-25", "2027-02-01", "2027-02-15", "2027-02-22", "2027-03-01"].map((d) => at(`${d}T18:00:00`).toISOString()));
  assert.ok(ds.every((d) => d.coach_id === people.Dani));
  // Taken back: the draft and its court time go.
  await run(db, "action.undo", { run_id: r.runId }, owner, opts);
  assert.equal((await db.selectFrom("program").select("status").where("id", "=", copy).executeTakeFirstOrThrow()).status, "cancelled");
  assert.equal((await db.selectFrom("court_time").select("id").where("session_id", "in", ds.map((d) => d.id)).where("active", "=", true).execute()).length, 0);
});

test("the level band, and a backup coach who comes first when its coach is off", async () => {
  const l = await run(db, "program.set_level", { program_id: drills, level_min: 3.3, level_max: 3.5 }, owner, opts);
  assert.equal(l.plan.summary.en, "Volley drills is for levels 3.3 to 3.5. 1 player signed up is outside it and keeps their place.");
  await rejects(plan(db, "program.set_level", { program_id: drills, level_min: 3.3, level_max: null }, owner, opts), "error.band_both");
  await rejects(plan(db, "program.set_backup", { program_id: drills, backup_coach_id: people.Dani }, owner, opts), "error.backup_is_coach", "Dani already runs it: pick someone else as the backup.");
  await rejects(plan(db, "program.set_backup", { program_id: drills, backup_coach_id: people.Mo }, as("Dani"), opts), "error.forbidden_reason");   // a coach doesn't
  // Dani is off on the 14th: Lou and Mo both fit the level; without a backup, Lou comes first by name.
  await run(db, "coach.time_off_add", { person_id: people.Dani, from: "2026-12-14", to: "2026-12-14" }, owner, opts);
  assert.deepEqual((await coverSuggestions(db, dates.d2!, NOW)).map((x) => x.name), ["Lou", "Mo"]);
  const b = await run(db, "program.set_backup", { program_id: drills, backup_coach_id: people.Mo }, owner, opts);
  assert.equal(b.plan.summary.en, "Mo backs up Volley drills: the first one suggested to cover a date its coach is off. No date changes until someone says yes to a cover.");
  const s = await coverSuggestions(db, dates.d2!, NOW);
  assert.deepEqual(s.map((x) => [x.name, x.reasons[0], x.why.en]), [["Mo", "backup", "Mo is its backup coach and is free then."], ["Lou", "level", "Lou is free and coaches this level."]]);
});

test("booking rules: sign-up opens a week before each date, who can sign up, and leaving for credit, enforced on the server", async () => {
  morning = ((await run(db, "program.create", { location_id: loc, kind: "clinic", name: "Morning clinic", capacity: 8, price_cents: 2000, level_min: 3, level_max: 3.5, sign_up: "per_session" }, owner, { now: SETUP })).result as any).program_id;
  for (const d of ["2026-12-09", "2026-12-16", "2026-12-21"])
    await run(db, "session.add", { program_id: morning, starts_at: at(`${d}T10:00:00`).toISOString(), ends_at: at(`${d}T11:00:00`).toISOString(), court_ids: [courts[1]] }, owner, { now: SETUP });
  await run(db, "program.publish", { program_id: morning }, owner, opts);
  const [m1, m2, m3] = (await sessionsOf(morning)).map((d) => d.id);
  const r = await run(db, "program.set_rules", { program_id: morning, sign_up_opens_hours: 168, refund_window_hours: 24, refund_before_window: "credit", refund_inside_window: "none", who_can_join: "in_level_or_coach" }, owner, opts);
  assert.equal(r.plan.summary.en, "Booking rules for Morning clinic: Sign-up opens 168 hours before each date. Leaving: club credit until 24 hours before, then nothing. "
    + "Players at levels 3.0 to 3.5 can sign up; anyone else when the coach says yes and the desk signs them up.");
  await rejects(plan(db, "program.set_rules", { program_id: morning, who_can_join: "in_level_or_coach" }, owner, opts), "error.nothing_changed");
  // Sign-up opens: the 16th's opens on the 9th at 10 am; the 9th's is open.
  await rejects(plan(db, "enrolment.join", { program_id: morning, person_id: people.Sam, session_id: m2 }, as("Sam"), opts), "error.sign_up_not_open", "Sign-up opens Wed, Dec 9, 10:00 AM.");
  await rejects(plan(db, "enrolment.join_dates", { program_id: morning, person_id: people.Sam, session_ids: [m1, m3] }, as("Sam"), opts), "error.sign_up_not_open", "Sign-up opens Mon, Dec 14, 10:00 AM.");
  const sam = (await run(db, "enrolment.join", { program_id: morning, person_id: people.Sam, session_id: m1 }, as("Sam"), opts)).result as any;
  await runAsSystem(db, "payment.settle", { payment_id: sam.payment_id, outcome: "succeeded" }, "test", opts);
  // Who can sign up: Bea (2.00) asks the club; the desk signs her up, and its preview says so.
  await rejects(plan(db, "enrolment.join", { program_id: morning, person_id: people.Bea, session_id: m1 }, as("Bea"), opts), "error.outside_level_ask",
    "It's for levels 3.0 to 3.5, and Bea's level is 2.00. Ask the club: the coach or the desk can sign Bea up.");
  const bea = await plan(db, "enrolment.join", { program_id: morning, person_id: people.Bea, session_id: m1 }, as("Fay"), opts);
  assert.match(bea.plan.summary.en, / Bea is outside its levels \(3\.0 to 3\.5; Bea's is 2\.00\): you're saying yes to it\.$/);
  await run(db, "program.set_rules", { program_id: morning, who_can_join: "in_level" }, owner, opts);
  await rejects(plan(db, "enrolment.join", { program_id: morning, person_id: people.Cal, session_id: m1 }, as("Fay"), opts), "error.outside_level",
    "Cal can't sign up: it's for levels 3.0 to 3.5, and Cal's level is no level yet.");
  // Leaving two days before: club credit, by the credit path, never a card refund.
  const e = (await db.selectFrom("enrolment").select("id").where("program_id", "=", morning).where("person_id", "=", people.Sam!).executeTakeFirstOrThrow()).id;
  const leave = await run(db, "enrolment.leave", { enrolment_id: e }, as("Sam"), opts);
  assert.match(leave.plan.summary.en, /\$20\.00 back as club credit \(leaving more than 24 hours before\)\./);
  assert.equal(await creditBalance(db, people.Sam!), 2000);
  assert.equal((await db.selectFrom("enrolment").select("refund_outcome").where("id", "=", e).executeTakeFirstOrThrow()).refund_outcome, "credit");
});
