// The demo club's seed (demo_seed.ts): built through the actions only, marked as the demo, the same club whatever day
// it's built on (only the dates move), and never over a club that's already there.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sql } from "kysely";
import { freshDb } from "../../../packages/core/test/helpers.ts";
import { DEMO_RESET_AT, demoMark, localDate, myDay, onDate, type Db } from "@kumi/core";
import { DEMO_SEED_VERSION, seedDemo } from "../src/demo_seed.ts";

const TZ = "America/Los_Angeles";
let a: { db: Db; drop: () => Promise<void> }, b: { db: Db; drop: () => Promise<void> };
let seededA: Awaited<ReturnType<typeof seedDemo>>, seededB: Awaited<ReturnType<typeof seedDemo>>;
// Today, but at the hour the demo is rebuilt every night: the week ahead and today's money are counted from there,
// so the test doesn't depend on the time of day it runs (in the evening today's courts are already past).
const nowA = onDate(localDate(new Date(), TZ), DEMO_RESET_AT, TZ), nowB = new Date(nowA.getTime() + 3 * 864e5);

before(async () => {
  [a, b] = await Promise.all([freshDb({ twoFactor: true, secondStepOff: true }), freshDb({ twoFactor: true, secondStepOff: true })]);
  [seededA, seededB] = await Promise.all([seedDemo(a.db, { now: nowA }), seedDemo(b.db, { now: nowB })]);
});
after(async () => { await Promise.all([a?.drop(), b?.drop()]); });

test("the seed builds the club through the actions: every row it made has its change behind it", async () => {
  const tables: [string, string][] = [["person", "id"], ["court", "id"], ["price_rule", "id"], ["membership_plan", "id"], ["membership", "id"], ["household", "id"], ["coach", "person_id"],
    ["program", "id"], ["enrolment", "id"], ["pair_entry", "id"], ["fixture", "id"], ["booking", "id"], ["booking_player", "id"], ["booking_series", "id"], ["court_block", "id"],
    ["pass", "id"], ["gift_card", "id"], ["question", "id"], ["club_fact", "id"], ["message_template", "id"], ["mirror_booking", "ref"]];
  for (const [table, key] of tables) {
    const r = await a.db.selectFrom(table as "person").select((eb) => [eb.fn.countAll<string>().as("rows"),
      eb.fn.countAll<string>().filterWhere((w) => w.not(w.exists(w.selectFrom("entity_change").select("entity_change.id").where("entity_change.entity", "=", table)
        .where("entity_change.op", "=", "insert").whereRef("entity_change.entity_id", "=", eb.cast(eb.ref(`${table}.${key}` as "person.id"), "text"))))).as("bare")]).executeTakeFirstOrThrow();
    assert.ok(Number(r.rows) > 0, `${table}: the seed made some`);
    assert.equal(Number(r.bare), 0, `${table}: every row was made by an action`);
  }
  // Each change ran as Kumi's setup or as one of the club's own people, and every one was applied.
  const runs = await a.db.selectFrom("action_run").select(["status"]).select((eb) => eb.fn.countAll<string>().as("n")).groupBy("status").execute();
  assert.deepEqual(runs.map((x) => x.status), ["applied"]);
});

test("the mark names the pickers' people: the owner, the desk, a coach, and three members with a plan and this week's courts", async () => {
  const m = (await demoMark(a.db))!;
  assert.equal(m.seed, DEMO_SEED_VERSION);
  assert.deepEqual(m.people, seededA.people);
  const roleOf = async (id: string) => (await a.db.selectFrom("person_role").innerJoin("role", "role.id", "person_role.role_id").select("role.key").where("person_role.person_id", "=", id).where("person_role.active", "=", true).execute()).map((x) => x.key);
  assert.ok((await roleOf(m.people.owner)).includes("owner"));
  assert.ok((await roleOf(m.people.desk)).includes("front_desk"));
  assert.ok((await roleOf(m.people.coach)).includes("coach"));
  assert.equal(m.people.members.length, 3);
  for (const id of m.people.members) {
    assert.ok(await a.db.selectFrom("membership").select("id").where("person_id", "=", id).where("status", "=", "active").executeTakeFirst(), "a member of a plan");
    const week = await a.db.selectFrom("booking_player").innerJoin("court_time", "court_time.booking_id", "booking_player.booking_id").select("booking_player.id")
      .where("booking_player.person_id", "=", id).where("court_time.active", "=", true).where((eb) => eb(eb.fn("lower", [eb.ref("court_time.during")]), ">", nowA)).execute();
    assert.ok(week.length >= 2, "courts this week");
  }
});

test("the club looks lived in: six courts, about 120 members, a busy week, eight weeks behind it, and the rest", async () => {
  const db = a.db, count = async (q: { executeTakeFirstOrThrow(): Promise<{ n: string | number | bigint }> }) => Number((await q.executeTakeFirstOrThrow()).n);
  const n = (t: "court" | "membership_plan" | "gift_card" | "pass" | "mirror_booking" | "court_block") => count(db.selectFrom(t).select((eb) => eb.fn.countAll().as("n")));
  assert.equal(await n("court"), 6);
  assert.equal(await n("membership_plan"), 2);
  const members = await count(db.selectFrom("person").innerJoin("person_role", "person_role.person_id", "person.id").innerJoin("role", "role.id", "person_role.role_id")
    .where("role.key", "=", "member").where("person.junior", "=", false).select((eb) => eb.fn.count("person.id").distinct().as("n")));
  assert.ok(members >= 115 && members <= 135, `about 120 members (${members})`);
  const emails = await db.selectFrom("person").select("email").where("email", "is not", null).execute();
  assert.ok(emails.every((e) => e.email!.endsWith(".test")), "made-up addresses only");
  const held = (from: Date, to: Date) => count(db.selectFrom("court_time").where("active", "=", true).where("kind", "=", "booking")
    .where((eb) => eb.and([eb(eb.fn("lower", [eb.ref("during")]), ">=", from), eb(eb.fn("lower", [eb.ref("during")]), "<", to)])).select((eb) => eb.fn.countAll().as("n")));
  assert.ok(await held(nowA, new Date(nowA.getTime() + 7 * 864e5)) >= 120, "a busy week ahead");
  assert.ok(await held(new Date(nowA.getTime() - 56 * 864e5), new Date(nowA.getTime() - 7 * 864e5)) >= 300, "eight weeks behind");
  assert.ok(await count(db.selectFrom("open_match").select((eb) => eb.fn.countAll().as("n"))) >= 2, "open matches");
  const clinic = await db.selectFrom("enrolment").innerJoin("program", "program.id", "enrolment.program_id").select(["enrolment.status"]).where("program.name", "=", "Beginners Clinic").execute();
  assert.equal(clinic.filter((e) => e.status === "booked").length, 8);
  assert.ok(clinic.some((e) => e.status === "waitlisted"), "the full clinic has a waitlist");
  assert.ok(await count(db.selectFrom("fixture").where("status", "=", "played").select((eb) => eb.fn.countAll().as("n"))) >= 8, "a league mid-season");
  assert.equal(await n("court_block"), 1);
  assert.ok(await n("gift_card") >= 1 && await n("pass") >= 1);
  assert.equal(await n("mirror_booking"), 6);
  assert.ok(await count(db.selectFrom("member_credit_balance").where("cents", ">", "0").select((eb) => eb.fn.countAll().as("n"))) >= 1, "club credit");
  assert.ok(await count(db.selectFrom("booking_player").where("no_show", "=", true).select((eb) => eb.fn.countAll().as("n"))) >= 1, "no-shows");
  const qs = await db.selectFrom("question").select("status").execute();
  assert.equal(qs.filter((q) => q.status === "open").length, 1, "one question waiting");
  assert.ok(qs.filter((q) => q.status === "closed").length >= 2, "questions answered");
  assert.equal(await count(db.selectFrom("message_template").select((eb) => eb.fn.countAll().as("n"))), 1, "a draft");
});

test("money looks like one day's: today's courts paid, mostly in the app by card, but for three owed at the desk; later days mostly paid on the day", async () => {
  const db = a.db, today = localDate(nowA, TZ);
  const rows = await db.selectFrom("booking").innerJoin("court_time", "court_time.booking_id", "booking.id").leftJoin("open_match", "open_match.booking_id", "booking.id")
    .select((eb) => ["booking.id", "booking.price_cents", "open_match.booking_id as open", eb.fn("lower", [eb.ref("court_time.during")]).as("starts"),
      eb.selectFrom("payment").innerJoin("booking_player", "booking_player.id", "payment.booking_player_id").whereRef("booking_player.booking_id", "=", "booking.id")
        .where("payment.status", "=", "succeeded").select((x) => x.fn.coalesce(x.fn.sum<string>("payment.amount_cents"), x.lit(0)).as("s")).as("paid"),
      eb.selectFrom("payment").innerJoin("booking_player", "booking_player.id", "payment.booking_player_id").whereRef("booking_player.booking_id", "=", "booking.id")
        .where("payment.status", "=", "succeeded").where("payment.method", "=", "card").select((x) => x.fn.countAll<string>().as("n")).as("card")])
    .where("booking.status", "=", "confirmed").where("booking.kind", "=", "court").where("court_time.active", "=", true).execute();
  const dayOf = (r: { starts: unknown }) => localDate(new Date(r.starts as unknown as string), TZ);
  const todays = rows.filter((r) => dayOf(r) === today), later = rows.filter((r) => dayOf(r) > today);
  assert.ok(todays.length >= 15 && later.length >= 80);
  const unpaid = todays.filter((r) => Number(r.paid ?? 0) === 0);
  assert.equal(unpaid.length, 3, `three owed at the desk today: ${unpaid.length} of ${todays.length}, ${todays.filter((r) => new Date(r.starts as unknown as string) < nowA).length} started`);
  // Short of the price only where an open match still has a place to fill.
  assert.ok(todays.filter((r) => Number(r.paid ?? 0) > 0 && Number(r.paid) < r.price_cents).every((r) => r.open));
  assert.ok(todays.filter((r) => Number(r.card ?? 0) > 0).length > todays.length / 2, "most in the app by card");
  const laterPaid = later.filter((r) => Number(r.paid ?? 0) > 0).length;
  assert.ok(laterPaid > 0 && laterPaid < later.length / 3, `a few later courts paid today (${laterPaid} of ${later.length})`);
  // Today's takings, as Today adds them up: a believable day for a six-court club, not the week's.
  const from = onDate(today, "00:00", TZ);
  const take = await db.selectFrom("ledger_entry").innerJoin("ledger_txn", "ledger_txn.id", "ledger_entry.txn_id").innerJoin("ledger_account", "ledger_account.id", "ledger_entry.account_id")
    .select(sql<string>`coalesce(sum(-ledger_entry.amount_cents), 0)`.as("c")).where("ledger_account.kind", "=", "revenue").where("ledger_txn.at", ">=", from).executeTakeFirstOrThrow();
  assert.ok(Number(take.c) > 50_000 && Number(take.c) < 400_000, `today's takings: $${Number(take.c) / 100}`);
  // And the league's sixteen places aren't owed at the desk every league night (it has no entry fee).
  const owedPlaces = await db.selectFrom("enrolment").innerJoin("program", "program.id", "enrolment.program_id").select((eb) => eb.fn.countAll<string>().as("n"))
    .where("program.kind", "=", "league").where("enrolment.status", "=", "booked").where("enrolment.paid_by", "=", "none").where("enrolment.price_cents", ">", 0).executeTakeFirstOrThrow();
  assert.equal(Number(owedPlaces.n), 0);
});

test("the same club whatever the day: the same people in the same order, the same bookings, only the dates moved", async () => {
  const people = (db: Db) => db.selectFrom("person").select(["display_name", "email", "locale"]).orderBy("id").execute();
  assert.deepEqual(await people(b.db), await people(a.db));
  // Each booking as days from that seed's today and the time on the club's clock: the same lists.
  const shape = async (db: Db, now: Date) => {
    const today = Date.parse(`${localDate(now, TZ)}T12:00:00Z`);
    const rows = await db.selectFrom("court_time").innerJoin("court", "court.id", "court_time.court_id").select(["court.name", "court_time.kind", "court_time.during"]).where("court_time.active", "=", true).execute();
    return rows.map((r) => {
      const start = new Date(String(r.during).match(/^\["?([^",]+)/)![1]!);
      const day = Math.round((Date.parse(`${localDate(start, TZ)}T12:00:00Z`) - today) / 864e5);
      const time = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(start);
      return `${day} ${time} ${r.name} ${r.kind}`;
    }).sort();
  };
  const [sa, sb] = [await shape(a.db, nowA), await shape(b.db, nowB)];
  assert.equal(sb.length, sa.length);
  assert.deepEqual(sb, sa);
  assert.equal(seededB.counts.actions, seededA.counts.actions);
  const first = async (db: Db) => (await db.selectFrom("booking").innerJoin("court_time", "court_time.booking_id", "booking.id").select((eb) => eb.fn.min(eb.fn("lower", [eb.ref("court_time.during")])).as("s")).executeTakeFirstOrThrow()).s as unknown as Date;
  const moved = new Date(await first(b.db)).getTime() - new Date(await first(a.db)).getTime();
  assert.ok(Math.abs(moved - 3 * 864e5) <= 3600_000, "the dates moved by the three days between");
});

test("the demo coach has a class on now or next all day, with players, whenever a visitor picks Coach", async () => {
  for (const [h, min] of [[4, 0], [10, 0], [13, 15], [16, 45], [19, 0], [21, 0]] as const) {
    const at = onDate(localDate(nowA, TZ), `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`, TZ);
    const day = await myDay(a.db, seededA.people.coach, at, async () => false);
    assert.ok(day.current, `a class on now or next at ${h}:${min}`);
    assert.ok(day.current.players.length >= 4, `players on the ${h}:${min} card`);
  }
});

test("the seed refuses a database that already has a club", async () => {
  await assert.rejects(seedDemo(a.db), /no club yet/);
});
