// Reports' measures (reports.ts), on a fixed clock: court use by weekday and hour in the club's time zone (opening
// hours, a booking over an hour boundary, a block, a closed day), revenue by type against the days before, paying
// members week by week (joins, pauses, ends, a comp), showing up and fair games, and all locations against one.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sql } from "kysely";
import { freshDb } from "./helpers.ts";
import { clubReport, onDate, run, runAsSystem, uuidv7, type Actor, type Db } from "../src/index.ts";

let db: Db, drop: () => Promise<void>, owner: Actor;
const TZ = "America/Los_Angeles", NOW = new Date("2026-12-14T20:00:00Z");   // Monday 14 December, noon in Los Angeles
const at = (day: string, hhmm: string) => onDate(day, hhmm, TZ);
const ids: Record<string, string> = {};
const res = (r: { result: unknown }) => r.result as Record<string, string>;
const report = (locationId: string, from: string, to: string) => clubReport(db, { locationId, from, to, now: NOW });

async function place(name: string, courts: string[], days: { weekday: number; opens: string | null; closes: string | null }[]) {
  const loc = res(await run(db, "location.create", { name, time_zone: TZ }, owner)).location_id!;
  ids[name] = loc;
  for (const c of courts) ids[`${name} ${c}`] = res(await run(db, "court.create", { location_id: loc, name: c }, owner)).court_id!;
  await run(db, "hours.set", { location_id: loc, days }, owner, { now: new Date("2026-11-01T18:00:00Z") });
  await run(db, "price.rule_set", { location_id: loc, name: "Standard", cents_per_hour: 4000 }, owner, { now: new Date("2026-11-01T18:00:00Z") });
}
/** A walk-in's court, made on 20 November. */
const book = async (court: string, day: string, hhmm: string, minutes = 60) =>
  res(await run(db, "booking.create", { court_id: ids[court], starts_at: at(day, hhmm).toISOString(), minutes, guest_name: "Walk-in", price_cents: 4000 * minutes / 60 }, owner, { now: new Date("2026-11-20T18:00:00Z") })).booking_id!;
const person = async (name: string) => (ids[name] = res(await run(db, "person.create", { display_name: name, email: `${name.toLowerCase()}@example.test` }, owner, { now: new Date("2026-11-01T18:00:00Z") })).person_id!);
const when = (day: string, hhmm = "10:00") => ({ now: at(day, hhmm) });

/** An open match played and confirmed, put straight in: four players by level, the sides they played and the sets. */
async function match(court: string, day: string, hhmm: string, sides: { a: string[]; b: string[] }, sets: [number, number][]) {
  const id = uuidv7(), game = uuidv7(), loc = (await db.selectFrom("court").select("location_id").where("id", "=", ids[court]!).executeTakeFirstOrThrow()).location_id;
  await db.insertInto("booking").values({ id, code: `KM-${id.slice(-6)}`, location_id: loc, status: "completed", source: "app" } as any).execute();
  await db.insertInto("open_match").values({ booking_id: id, level_min: "1.0", level_max: "7.0" } as any).execute();
  await sql`INSERT INTO court_time (id, court_id, during, kind, booking_id) VALUES (${uuidv7()}, ${ids[court]}, tstzrange(${at(day, hhmm)}, ${new Date(at(day, hhmm).getTime() + 5_400_000)}), 'booking', ${id})`.execute(db);
  for (const p of ["P2", "P3", "P4", "P5"]) await db.insertInto("booking_player").values({ id: uuidv7(), booking_id: id, person_id: ids[p] } as any).execute();
  await db.insertInto("game").values({ id: game, booking_id: id, court_id: ids[court], status: "confirmed", played_at: at(day, hhmm) } as any).execute();
  for (const s of ["a", "b"] as const) for (const p of sides[s]) await db.insertInto("game_side").values({ game_id: game, side: s, person_id: ids[p]! }).execute();
  for (const [i, [a, b]] of sets.entries()) await db.insertInto("game_set").values({ game_id: game, set_no: i + 1, a, b }).execute();
}

before(async () => {
  ({ db, drop } = await freshDb());
  const s = await runAsSystem(db, "club.setup", { name: "Kestrel Padel", time_zone: TZ, owner_email: "robin@example.test", owner_name: "Robin Hale" }, "setup");
  owner = { personId: (s.result as any).owner_person_id, via: "test", lang: "en", auth: "passkey" } as Actor;
  await run(db, "club.update", { court_bookings: true }, owner, { now: new Date("2026-11-01T18:00:00Z") });
  // Eastside: two courts, 8 am to 10 pm, closed on Sundays. Riverside: one court, 9 am to 9 pm every day. Northside: open matches.
  await place("Eastside", ["Court 1", "Court 2"], [0, 1, 2, 3, 4, 5, 6].map((weekday) => weekday === 0 ? { weekday, opens: null, closes: null } : { weekday, opens: "08:00", closes: "22:00" }));
  await place("Riverside", ["Court 1"], [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "09:00", closes: "21:00" })));
  await place("Northside", ["Court 1"], [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "08:00", closes: "22:00" })));

  // ---- Courts and their money ----
  const b0 = await book("Eastside Court 1", "2026-12-01", "10:00");                         // the week before, paid $20 of $40
  await run(db, "booking.record_payment", { booking_id: b0, cents: 2000, method: "cash" }, owner, when("2026-12-01", "08:00"));
  const b1 = await book("Eastside Court 1", "2026-12-08", "18:30");                         // Tuesday, over the 6 and 7 pm hours
  await run(db, "booking.record_payment", { booking_id: b1, cents: 4000, method: "cash" }, owner, when("2026-12-08", "12:00"));
  const b2 = await book("Eastside Court 1", "2026-12-09", "09:00");
  await run(db, "booking.record_payment", { booking_id: b2, cents: 4000, method: "cash" }, owner, when("2026-12-09", "08:00"));
  const b3 = await book("Eastside Court 1", "2026-12-10", "10:00");                         // cancelled two hours before: late
  await run(db, "booking.cancel", { booking_id: b3, reason: "ill", refund: "none" }, owner, when("2026-12-10", "08:00"));
  const b4 = res(await run(db, "booking.create", { court_id: ids["Eastside Court 1"], starts_at: at("2026-12-10", "10:00").toISOString(), minutes: 60, guest_name: "Took it", price_cents: 4000 }, owner, when("2026-12-10", "08:30"))).booking_id!;
  const b5 = await book("Eastside Court 1", "2026-12-11", "10:00");                         // cancelled days before: in good time
  await run(db, "booking.cancel", { booking_id: b5, reason: "away", refund: "none" }, owner, when("2026-12-05"));
  const rb = await book("Riverside Court 1", "2026-12-11", "12:00");
  await run(db, "court.block", { court_ids: [ids["Eastside Court 2"]], starts_at: at("2026-12-09", "10:00").toISOString(), ends_at: at("2026-12-09", "12:00").toISOString(), reason: "maintenance" }, owner, when("2026-11-20"));
  // No-shows as marked: one at Eastside, one at Riverside.
  await db.updateTable("booking_player").set({ no_show: true }).where("booking_id", "in", [b1, rb]).execute();
  void b4;

  // ---- Programs: a clinic and a social at Riverside, after the week, paid for during it ----
  const prog = async (kind: string, name: string, cents: number) => {
    const p = res(await run(db, "program.create", { location_id: ids.Riverside, kind, ...(kind === "social" ? { format: "americano" } : {}), name, capacity: 8, price_cents: cents }, owner, when("2026-11-20"))).program_id!;
    await run(db, "session.add", { program_id: p, starts_at: at("2026-12-20", kind === "social" ? "18:00" : "10:00").toISOString(), ends_at: at("2026-12-20", kind === "social" ? "20:00" : "11:30").toISOString(), court_ids: [ids["Riverside Court 1"]] }, owner, when("2026-11-20"));
    await run(db, "program.publish", { program_id: p }, owner, when("2026-11-20"));
    return p;
  };
  const clinic = await prog("clinic", "Beginners", 3000), social = await prog("social", "Friday night", 1500);
  await person("Ann"); await person("Ben"); await person("Cal"); await person("Dee"); await person("Eva");
  for (const [p, who, cents] of [[clinic, "Ann", 3000], [social, "Ben", 1500]] as const) {
    const e = res(await run(db, "enrolment.join", { program_id: p, person_id: ids[who] }, owner, when("2026-12-09"))).enrolment_id!;
    await run(db, "enrolment.record_payment", { enrolment_id: e, cents, method: "cash" }, owner, when("2026-12-09", "10:05"));
  }

  // ---- Memberships: Ann and Dee from 20 November, Dee ending 2 December; Ben from 1 December, paused 3 to 9
  // December; Cal given one (a comp); Eva from 9 December. ----
  const plan = res(await run(db, "membership.plan_set", { name: "Monthly", price_cents: 8000, period: "month" }, owner, when("2026-11-01"))).plan_id!;
  const sell = async (who: string, day: string) => res(await run(db, "membership.sell", { person_id: ids[who], plan_id: plan, cents: 8000, method: "cash" }, owner, when(day))).membership_id!;
  await sell("Ann", "2026-11-20");
  const dee = await sell("Dee", "2026-11-20");
  await run(db, "membership.grant", { person_id: ids.Cal, plan_id: plan }, owner, when("2026-11-20"));
  const ben = await sell("Ben", "2026-12-01");
  await run(db, "membership.end", { membership_id: dee }, owner, when("2026-12-02"));
  await run(db, "membership.pause", { membership_id: ben, until: "2026-12-09" }, owner, when("2026-12-03"));
  await sell("Eva", "2026-12-09");

  // ---- Open matches at Northside: players at 2.0, 3.0, 4.0 and 5.0, so the fair teams are 2 and 5 against 3 and 4 ----
  for (const [p, level] of [["P2", "2.0"], ["P3", "3.0"], ["P4", "4.0"], ["P5", "5.0"]] as const) {
    await person(p);
    await db.insertInto("rating").values({ person_id: ids[p]!, level, mu: null, sigma: null } as any).execute();
  }
  await match("Northside Court 1", "2026-12-12", "10:00", { a: ["P2", "P5"], b: ["P3", "P4"] }, [[6, 4], [6, 4]]);          // suggested teams, close
  await match("Northside Court 1", "2026-12-12", "12:00", { a: ["P2", "P3"], b: ["P4", "P5"] }, [[1, 6], [2, 6]]);          // their own, not close
  await match("Northside Court 1", "2026-12-12", "14:00", { a: ["P3", "P4"], b: ["P2", "P5"] }, [[7, 5], [3, 6], [6, 4]]);  // suggested, one set by 3

  // The books and the bookings on the clock their changes ran on (the database's own clock is today's).
  await sql`UPDATE ledger_txn t SET at = r.applied_at FROM action_run r WHERE r.id = t.action_run_id`.execute(db);
  await sql`UPDATE booking b SET created_at = r.applied_at FROM entity_change c JOIN action_run r ON r.id = c.action_run_id
    WHERE c.entity = 'booking' AND c.op = 'insert' AND c.entity_id = b.id::text`.execute(db);
});
after(async () => drop());

const cellOf = (r: Awaited<ReturnType<typeof report>>, weekday: number, hour: number) => r.court_use.cells.find((c) => c.weekday === weekday && c.hour === hour);

test("court use: each hour's share of open court time, in the club's hours and time zone, a booking split at the hour, a block, a closed day", async () => {
  const r = await report(ids.Eastside!, "2026-12-07", "2026-12-13");
  assert.deepEqual([r.court_use.first_hour, r.court_use.last_hour], [8, 21]);
  // Tuesday (row 1) 6:30 to 7:30 pm on one of two courts: half an hour of two in each of two hours.
  assert.deepEqual([cellOf(r, 1, 18)?.percent, cellOf(r, 1, 19)?.percent, cellOf(r, 1, 17)?.percent], [25, 25, 0]);
  assert.deepEqual([cellOf(r, 1, 18)?.open_hours, cellOf(r, 1, 18)?.used_hours], [2, 0.5]);
  // Wednesday 9 am, one court of two; 10 am, the other court blocked: only one court's hour is open, and it's empty.
  assert.deepEqual([cellOf(r, 2, 9)?.percent, cellOf(r, 2, 10)?.open_hours, cellOf(r, 2, 10)?.percent], [50, 1, 0]);
  // Thursday 10 am: the court cancelled late was booked again; the cancelled one holds nothing.
  assert.equal(cellOf(r, 3, 10)?.percent, 50);
  // Sundays (row 6) are closed: no share at all, not 0%.
  assert.ok(r.court_use.cells.filter((c) => c.weekday === 6).every((c) => c.percent === null && c.open_hours === 0));
  // 3 hours used of 166 open (6 days of 14 hours on 2 courts, less the 2 blocked).
  assert.equal(r.court_use.percent, 2);
  assert.deepEqual(r.court_use.emptiest && [r.court_use.emptiest.percent], [0]);
  assert.deepEqual(r.court_use.fullest && [r.court_use.fullest.days, r.court_use.fullest.percent], ["weekdays", 7]);
  // The days themselves, as before: Tuesday has an hour of 28 used.
  const tue = r.rows.find((x) => x.date === "2026-12-08")!;
  assert.deepEqual([tue.booked_hours, tue.court_hours, tue.occupancy_percent], [1, 28, 3.6]);
});

test("all locations: every location's courts together, Riverside and Northside open on Sundays", async () => {
  const r = await report("all", "2026-12-07", "2026-12-13");
  assert.equal(r.location, null);
  // Tuesday 6 pm: half an hour of four courts' hour. Friday noon: Riverside's hour of four. Sunday 10 am: open, empty.
  assert.deepEqual([cellOf(r, 1, 18)?.percent, cellOf(r, 4, 12)?.percent, cellOf(r, 6, 10)?.percent], [13, 25, 0]);
  // Saturday's open matches at Northside fill their hours there.
  assert.equal(cellOf(r, 5, 10)?.used_hours, 1);
  const one = await report(ids.Riverside!, "2026-12-07", "2026-12-13");
  assert.deepEqual([one.location, cellOf(one, 4, 12)?.percent, cellOf(one, 1, 18)?.percent], ["Riverside", 100, 0]);
});

test("revenue by type, before tax, against the same number of days just before; programs by kind", async () => {
  const r = (await report("all", "2026-12-07", "2026-12-13")).revenue;
  assert.deepEqual(r.previous, { from: "2026-11-30", to: "2026-12-06" });
  const by = Object.fromEntries(r.types.map((x) => [x.type, [x.cents, x.previous_cents, x.change_percent]]));
  assert.deepEqual(by, { courts: [8000, 2000, 300], lessons: [0, 0, null], memberships: [8000, 8000, 0], clinics: [3000, 0, null], events: [1500, 0, null] });
  assert.deepEqual([r.total_cents, r.previous_total_cents, r.change_percent], [20500, 10000, 105]);
  assert.equal(r.types.find((x) => x.type === "courts")!.share_percent, 39);
  // The money is the club's, whichever location is picked; the days' rows say the same.
  const one = await report(ids.Eastside!, "2026-12-07", "2026-12-13");
  assert.equal(one.revenue.total_cents, 20500);
  assert.equal(one.rows.reduce((n, x) => n + x.program_revenue_cents, 0), 4500);
});

test("paying members week by week: joins, a pause, an end, and a comp that never counts", async () => {
  const m = (await report("all", "2026-11-23", "2026-12-13")).members;
  // Weeks ending 29 November (Ann, Dee), 6 December (Ann: Ben paused, Dee ended), 13 December (Ann, Ben, Eva).
  assert.deepEqual(m.weeks.map((w) => [w.week_ending, w.count, w.change, w.exact]), [["2026-11-29", 2, null, true], ["2026-12-06", 1, -1, true], ["2026-12-13", 3, 2, true]]);
  assert.equal(m.exact_from, null);
  // Today is part of a week: counted now, not at its end.
  const now = (await report("all", "2026-12-08", "2026-12-14")).members.weeks;
  assert.deepEqual(now.map((w) => [w.week_ending, w.count]), [["2026-12-14", 3]]);
});

test("showing up and fair games: no-shows, late cancels and their rebooking, suggested teams kept, close games; one location or all", async () => {
  const east = (await report(ids.Eastside!, "2026-12-07", "2026-12-13")).play;
  // Played: Tuesday's (a no-show), Wednesday's and Thursday's rebooked court. Thursday's first booking was cancelled
  // late and someone else took it; Friday's was cancelled days before, and doesn't count.
  assert.deepEqual(east.no_shows, { count: 1, of: 3, percent: 33.3 });
  assert.deepEqual(east.late_cancels, { count: 1, of: 4, percent: 25, rebooked: 1, rebooked_percent: 100 });
  assert.deepEqual([east.teams_kept.of, east.close_games.of], [0, 0]);
  const all = (await report("all", "2026-12-07", "2026-12-13")).play;
  assert.deepEqual([all.no_shows.count, all.no_shows.of], [2, 7]);
  assert.deepEqual(all.teams_kept, { count: 2, of: 3, percent: 66.7 });
  assert.deepEqual(all.close_games, { count: 1, of: 3, percent: 33.3, suggested: { count: 1, of: 2, percent: 50 }, own: { count: 0, of: 1, percent: 0 } });
  // Before the week: nothing.
  assert.deepEqual((await report("all", "2026-11-23", "2026-11-29")).play.teams_kept, { count: 0, of: 0, percent: null });
});

test("dates are checked, and a report is at most 92 days", async () => {
  await assert.rejects(report("nope", "2026-12-07", "2026-12-13"));
  await assert.rejects(report("all", "2026-12-13", "2026-12-07"));
  const r = await report("all", "2026-06-01", "2026-12-31");
  assert.equal(r.rows.length, 92);
});
