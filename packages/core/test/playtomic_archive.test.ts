// Moving from Playtomic, the bookings side (playtomic_archive.ts): the archive kept from the first read, taking upcoming
// bookings over (stage 3), and the owner's daily comparison. Playtomic is never called: a stand-in serves its feed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb } from "./helpers.ts";
import { sql } from "kysely";
import { archiveBookings, archiveOf, comparePlaytomic, comparison, diffMirror, normalize, exportData, issueReceipts, plan, processOutbox, messageHandlers, run, runAsSystem, syncMirror, syncMirrorFar, uuidv7, KumiError,
  PlaytomicClient, type Actor, type Db } from "../src/index.ts";

let db: Db, drop: () => Promise<void>, owner: Actor, court1: string, court2: string, locationId: string;
const people: Record<string, string> = {};
const as = (personId: string): Actor => ({ personId, via: "test", lang: "en" });
const H = 3600_000;
/** Noon in the club's time zone, a day or two from now: "later the same club day" and "the next day" below stay on the
 *  days they mean whenever the suite runs (a base that followed the clock put "two hours on" past midnight there when
 *  it ran between 9 and 11 pm Pacific). */
const hourThere = (t: number) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(new Date(t)));
const base = (() => { let t = Math.ceil(Date.now() / H) * H + 24 * H; while (hourThere(t) !== 12) t += H; return t; })();
/** Noon there `days` on, across a change of clocks too. */
const noonOn = (days: number) => { let t = base + days * 24 * H; while (hourThere(t) > 12) t -= H; while (hourThere(t) < 12) t += H; return t; };
/** `h` hours from base by the club's clock: at(24 * 12 + 9) is 9 pm there twelve days on, whatever the clocks did. */
const at = (h: number) => { const d = Math.floor(h / 24); return new Date(noonOn(d) + (h - 24 * d) * H); };
async function rejects(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (e: unknown) => { assert.ok(e instanceof KumiError, String(e)); assert.equal(e.code, code); return true; });
}

type P = { participant_id: string; name?: string; email?: string; participant_type?: string; family_member_id?: string };
/** A booking as Playtomic's Third Party API documents it (third-party.playtomic.io/endpoints/bookings/). */
function booking(id: string, h: number, o: { court?: string; type?: string; minutes?: number; cancelled?: boolean; price?: string; paid?: string; owner?: string; players?: P[] } = {}) {
  const court = o.court ?? "pt-1", start = at(h), end = new Date(start.getTime() + (o.minutes ?? 90) * 60_000);
  return { booking_id: id, object_id: `obj-${id}`, tenant_id: "tenant-1", resource_id: court, resource_name: `Padel ${court.slice(-1)}`, sport_id: "PADEL",
    booking_start_date: start.toISOString().slice(0, 19), booking_end_date: end.toISOString().slice(0, 19), duration: (o.minutes ?? 90) * 60_000 * 1000,
    origin: "APP_IOS", price: o.price ?? "40 USD", booking_type: o.type ?? "REGULAR_BOOKING", payment_status: o.paid ?? "PAID", is_canceled: o.cancelled ?? false,
    participant_info: { owner_id: o.owner ?? "u-ann", participants: o.players ?? [
      { participant_id: "u-ann", name: "Ann Lee", email: "ANN@example.test", accepts_commercial_communications: true, participant_type: "CUSTOMER" },
      { participant_id: "u-bo", name: "Bo Diaz", email: "bo@example.test", accepts_commercial_communications: false, participant_type: "CUSTOMER" },
      { participant_id: "u-guest", name: "Gus Guest", accepts_commercial_communications: false, participant_type: "GUEST" }] },
    coach_ids: null, is_canceled_by: undefined };
}

class FakePlaytomic {
  bookings: ReturnType<typeof booking>[] = [];
  fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url);
    if (u.pathname === "/api/v1/oauth/token") return Response.json({ token: "tok", expires_in: 3600 });
    if (u.pathname === "/api/v1/bookings") {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer tok");
      const from = Date.parse(`${u.searchParams.get("start_booking_date")}Z`), to = Date.parse(`${u.searchParams.get("end_booking_date")}Z`);
      const size = Number(u.searchParams.get("size")), page = Number(u.searchParams.get("page"));
      return Response.json(this.bookings.filter((b) => { const t = Date.parse(`${b.booking_start_date}Z`); return t >= from && t < to; }).slice(page * size, (page + 1) * size));
    }
    return new Response("not found", { status: 404 });
  };
}
const pt = new FakePlaytomic();
const client = () => new PlaytomicClient({ clientId: "kumi", secret: "s", tenantId: "tenant-1", fetch: pt.fetch, pageDelayMs: 0 });
const sync = (now = new Date(base)) => syncMirror(db, client(), { now });
const mb = (ref: string) => db.selectFrom("mirror_booking").selectAll().where("ref", "=", ref).executeTakeFirst();
const players = (id: string) => db.selectFrom("playtomic_booking_player").selectAll().where("booking_id", "=", id).orderBy("participant_id").execute();

before(async () => {
  ({ db, drop } = await freshDb());
  const s = await runAsSystem(db, "club.setup", { name: "Kestrel Padel", time_zone: "America/Los_Angeles", owner_email: "robin@example.test", owner_name: "Robin Hale" }, "setup");
  owner = as((s.result as { owner_person_id: string }).owner_person_id);
  locationId = ((await run(db, "location.create", { name: "Eastside", time_zone: "America/Los_Angeles" }, owner)).result as { location_id: string }).location_id;
  court1 = ((await run(db, "court.create", { location_id: locationId, name: "Court 1" }, owner)).result as { court_id: string }).court_id;
  court2 = ((await run(db, "court.create", { location_id: locationId, name: "Court 2" }, owner)).result as { court_id: string }).court_id;
  for (const [name, email] of [["Ann", "ann@example.test"], ["Bo", "bo@example.test"], ["Cy", "cy@example.test"], ["Di", "di@example.test"]] as const) {
    people[name] = ((await run(db, "person.create", { display_name: `${name} Member`, email }, owner)).result as { person_id: string }).person_id;
  }
  // Di came in through an import that kept her Playtomic id, under another email.
  await db.insertInto("external_ref").values({ entity: "person", entity_id: people.Di!, system: "playtomic", external_id: "u-di" }).execute();
  await run(db, "connector.map_court", { resource_id: "pt-1", resource_name: "Padel 1", court_id: court1 }, owner);
  await run(db, "connector.map_court", { resource_id: "pt-2", resource_name: "Padel 2", court_id: court2 }, owner);
});
after(async () => drop());

test("each read is kept as Playtomic gave it, players by name and email, matched to members; an unchanged one isn't written again", async () => {
  pt.bookings = [booking("b1", 2), booking("b2", 5, { court: "pt-2", owner: "u-di", players: [{ participant_id: "u-di", name: "Di P", email: "di.other@example.test" }] })];
  const r = await sync();
  assert.ok(r.ok, JSON.stringify(r));
  const b1 = await db.selectFrom("playtomic_booking").selectAll().where("booking_id", "=", "b1").executeTakeFirstOrThrow();
  assert.equal(b1.court_id, court1);
  assert.equal(b1.price, "40 USD");
  assert.equal(b1.price_cents, 4000);
  assert.equal(b1.payment_status, "PAID");
  assert.equal(b1.origin, "APP_IOS");
  assert.equal(new Date(b1.ends_at).getTime() - new Date(b1.starts_at).getTime(), 90 * 60_000);
  assert.equal((b1.raw as any).participant_info, undefined, "players are kept in their own rows");
  const p1 = await players("b1");
  assert.deepEqual(p1.map((p) => [p.participant_id, p.name, p.email, p.is_owner, p.person_id]), [
    ["u-ann", "Ann Lee", "ann@example.test", true, people.Ann], ["u-bo", "Bo Diaz", "bo@example.test", false, people.Bo], ["u-guest", "Gus Guest", null, false, null]]);
  assert.equal((await players("b2"))[0]!.person_id, people.Di, "matched by the Playtomic id an import kept");
  const v = b1.version;
  await sync();
  assert.equal((await db.selectFrom("playtomic_booking").select("version").where("booking_id", "=", "b1").executeTakeFirstOrThrow()).version, v, "unchanged: not written again");
  pt.bookings[0] = booking("b1", 2, { paid: "PENDING" });
  await sync();
  assert.equal((await db.selectFrom("playtomic_booking").select("payment_status").where("booking_id", "=", "b1").executeTakeFirstOrThrow()).payment_status, "PENDING");
  pt.bookings[0] = booking("b1", 2);
  await sync();
});

test("the past three months are read into the archive only: a past booking holds nothing and clashes with nothing", async () => {
  pt.bookings.push(booking("old1", -24 * 40), booking("old2", -24 * 75));
  const lastRead = new Map<number, number>();
  // Ahead first (nothing further ahead to read here), then the past, a slice a sync.
  for (let n = 0; n < 6; n++) await syncMirrorFar(db, client(), { now: new Date(base), everyMs: 6 * H, lastRead });
  assert.ok([-1, -2, -3].every((k) => lastRead.has(k)), JSON.stringify([...lastRead.keys()]));
  for (const id of ["old1", "old2"]) {
    assert.ok(await db.selectFrom("playtomic_booking").select("booking_id").where("booking_id", "=", id).executeTakeFirst(), `${id} archived`);
    assert.equal(await mb(`${id}:pt-1`), undefined, `${id} holds nothing`);
  }
});

test("staff see a person's Playtomic history, and it comes with their data download", async () => {
  const ann = await archiveOf(db, people.Ann!);
  assert.ok(ann.some((b) => b.booking_id === "b1" && b.owner && b.others.includes("Bo Diaz") && b.others.includes("Gus Guest")));
  const data: any = await exportData(db, people.Bo!, new Date(base), "en");
  const mine = data.person?.playtomic_bookings ?? data.playtomic_bookings;
  assert.ok(Array.isArray(mine) && mine.some((b: any) => b.court === "Padel 1" && b.other_players.includes("Ann Lee") && b.booked_by_you === false), JSON.stringify(mine));
});

test("a deleted account's name and email go from the archive, and a later read doesn't bring them back", async () => {
  pt.bookings.push(booking("c1", 30, { owner: "u-cy", players: [{ participant_id: "u-cy", name: "Cy Hart", email: "cy@example.test" }, { participant_id: "u-ann", name: "Ann Lee", email: "ann@example.test" }] }));
  await sync();
  assert.equal((await players("c1")).find((p) => p.participant_id === "u-cy")!.person_id, people.Cy);
  await run(db, "privacy.erase", { person_id: people.Cy }, as(people.Cy!), { now: new Date(base) });
  const gone = (await players("c1")).find((p) => p.participant_id === "u-cy")!;
  assert.equal(gone.name, null);
  assert.equal(gone.email, null);
  assert.ok(gone.erased_at);
  // Read again, and a new booking of theirs: still without a name.
  pt.bookings.push(booking("c2", 54, { owner: "u-cy", players: [{ participant_id: "u-cy", name: "Cy Hart", email: "cy@example.test" }] }));
  pt.bookings = pt.bookings.map((b) => b.booking_id === "c1" ? { ...b, payment_status: "PENDING" } : b);
  await sync();
  for (const id of ["c1", "c2"]) {
    const p = (await players(id)).find((x) => x.participant_id === "u-cy")!;
    assert.equal(p.name, null, id);
    assert.equal(p.email, null, id);
  }
  assert.equal((await players("c1")).find((p) => p.participant_id === "u-ann")!.name, "Ann Lee", "the others stay");
  assert.deepEqual(await archiveOf(db, people.Cy!), []);
});

test("taking over: a paid booking becomes a booking here with its players, paid in Playtomic, and the mirror doesn't hold it twice", async () => {
  pt.bookings.push(booking("t1", 8, { court: "pt-2" }), booking("t2", 10, { court: "pt-2", paid: "UNPAID" }));
  await sync();
  const held = await mb("t1:pt-2");
  assert.equal(held?.status, "held");
  const p = await plan(db, "mirror.take_over", { booking_ids: ["t1", "t2"] }, owner, { now: new Date(base) });
  assert.match(p.plan.summary.en, /Take over 2 Playtomic bookings/);
  assert.match(p.plan.summary.en, /\$40\.00 was paid in Playtomic/);
  assert.match(p.plan.summary.en, /\$40\.00 wasn't paid in Playtomic: it's owed at the desk/);
  assert.match(p.plan.summary.en, /refund of what was paid in Playtomic is made in Playtomic/);
  await run(db, "mirror.take_over", { booking_ids: ["t1", "t2"] }, owner, { now: new Date(base) });
  const taken = await db.selectFrom("playtomic_booking").select(["taken_over_booking_id"]).where("booking_id", "=", "t1").executeTakeFirstOrThrow();
  const b = await db.selectFrom("booking").selectAll().where("id", "=", taken.taken_over_booking_id!).executeTakeFirstOrThrow();
  assert.equal(b.organiser_id, people.Ann);
  assert.equal(b.source, "import");
  assert.equal(b.price_cents, 4000);
  const bps = await db.selectFrom("booking_player").select(["person_id", "guest_name", "share_cents"]).where("booking_id", "=", b.id).orderBy("share_cents", "desc").execute();
  assert.deepEqual(bps.map((x) => [x.person_id ?? x.guest_name, x.share_cents]).sort(), [[people.Ann, 4000], [people.Bo, 0], ["Gus Guest", 0]].sort());
  const pays = await db.selectFrom("payment").innerJoin("booking_player", "booking_player.id", "payment.booking_player_id").select(["payment.method", "payment.amount_cents", "payment.status"])
    .where("booking_player.booking_id", "=", b.id).execute();
  assert.deepEqual(pays, [{ method: "playtomic", amount_cents: 4000, status: "succeeded" }]);
  // No money moved through Kumi: nothing in the books.
  const ledger = await db.selectFrom("ledger_txn").select("id").where("action_run_id", "in", db.selectFrom("action_run").select("id").where("action", "=", "mirror.take_over")).execute();
  assert.equal(ledger.length, 0);
  const unpaid = await db.selectFrom("playtomic_booking").select("taken_over_booking_id").where("booking_id", "=", "t2").executeTakeFirstOrThrow();
  assert.equal((await db.selectFrom("payment").innerJoin("booking_player", "booking_player.id", "payment.booking_player_id").select("payment.id").where("booking_player.booking_id", "=", unpaid.taken_over_booking_id!).execute()).length, 0, "owed at the desk");
  // The mirror's hold gave way to the booking's own court time, and the next read leaves it alone.
  const m = await mb("t1:pt-2");
  assert.equal(m?.status, "taken");
  assert.equal(m?.court_time_id, null);
  assert.equal((await db.selectFrom("court_time").select("active").where("id", "=", held!.court_time_id!).executeTakeFirstOrThrow()).active, false);
  await sync();
  assert.equal((await mb("t1:pt-2"))?.status, "taken");
  const times = await db.selectFrom("court_time").select(["kind", "booking_id"]).where("court_id", "=", court2).where("active", "=", true)
    .where((w) => w.or([w("booking_id", "=", b.id), w("kind", "=", "mirror")])).execute();
  assert.equal(times.filter((t) => t.booking_id === b.id).length, 1);
  assert.equal((await db.selectFrom("mirror_booking").select("ref").where("status", "=", "conflict").execute()).length, 0, "not a clash with itself");
  // Taken over already: refused the second time.
  await rejects(plan(db, "mirror.take_over", { booking_ids: ["t1"] }, owner, { now: new Date(base) }), "error.take_over_none");
  // No receipt: Playtomic gave one.
  await db.updateTable("club").set({ receipts_from: new Date(base - 1000 * H) }).execute();
  await issueReceipts(db, { now: new Date(base) });
  assert.equal((await db.selectFrom("receipt_payment").innerJoin("payment", "payment.id", "receipt_payment.payment_id").select("payment.id").where("payment.method", "=", "playtomic").execute()).length, 0);
});

test("a taken-over booking cancelled here: what was paid in Playtomic goes back there, staff are told, and the mirror holds the court again", async () => {
  const id = (await db.selectFrom("playtomic_booking").select("taken_over_booking_id").where("booking_id", "=", "t1").executeTakeFirstOrThrow()).taken_over_booking_id!;
  const pay = await db.selectFrom("payment").innerJoin("booking_player", "booking_player.id", "payment.booking_player_id").select("payment.id").where("booking_player.booking_id", "=", id).executeTakeFirstOrThrow();
  await rejects(plan(db, "booking.refund", { booking_id: id, payment_id: pay.id, cents: 1000 }, owner, { now: new Date(base) }), "error.refund_in_playtomic");
  const p = await plan(db, "booking.cancel", { booking_id: id, refund: "full" }, owner, { now: new Date(base) });
  assert.match(p.plan.summary.en, /\$40\.00 paid in Playtomic goes back, as chosen: refund it in Playtomic/);
  assert.match(p.plan.summary.en, /still booked in Playtomic: cancel it there too/);
  await run(db, "booking.cancel", { booking_id: id, refund: "full" }, owner, { now: new Date(base) });
  // No money back through Kumi: only a note that it's given back in Playtomic, sent nowhere.
  assert.deepEqual((await db.selectFrom("refund").select(["destination", "status", "amount_cents"]).where("payment_id", "=", pay.id).execute()), [{ destination: "playtomic", status: "sent", amount_cents: 4000 }]);
  const ev = await db.selectFrom("event_outbox").select("payload").where("topic", "=", "booking.refund_in_playtomic").execute();
  assert.equal(ev.length, 1);
  assert.equal((ev[0]!.payload as any).cents, 4000);
  await processOutbox(db, messageHandlers);
  const told = await db.selectFrom("outbound_message").select(["kind", "body"]).where("kind", "=", "playtomic_refund_staff").where("channel", "=", "inbox").execute();
  assert.ok(told.length >= 1 && /refund it in Playtomic/.test(told[0]!.body), JSON.stringify(told));
  await sync();
  const m = await mb("t1:pt-2");
  assert.equal(m?.status, "held", "still booked in Playtomic: held again");
  assert.ok(m?.court_time_id);
});

test("recurring bookings every week become a weekly court; with a gap, each week stays a booking of its own", async () => {
  const rec = (id: string, h: number) => booking(id, h, { type: "RECURRING_BOOKING", owner: "u-bo", players: [{ participant_id: "u-bo", name: "Bo Diaz", email: "bo@example.test" }] });
  pt.bookings.push(rec("r1", 24 * 2 + 4), rec("r2", 24 * 9 + 4), rec("r3", 24 * 16 + 4));
  const gap = (id: string, h: number) => booking(id, h, { type: "RECURRING_BOOKING", court: "pt-2", owner: "u-bo", players: [{ participant_id: "u-bo", name: "Bo Diaz", email: "bo@example.test" }] });
  pt.bookings.push(gap("g1", 24 * 3 + 6), gap("g2", 24 * 17 + 6));
  await sync();
  const p = await plan(db, "mirror.take_over", { booking_ids: ["r1", "r2", "r3", "g1", "g2"] }, owner, { now: new Date(base) });
  assert.match(p.plan.summary.en, /weekly court on Court 1, every week from .* to .*: 3 weeks/);
  assert.match(p.plan.summary.en, /2 recurring bookings aren't every week without a gap/);
  await run(db, "mirror.take_over", { booking_ids: ["r1", "r2", "r3", "g1", "g2"] }, owner, { now: new Date(base) });
  const series = await db.selectFrom("booking_series").selectAll().where("organiser_id", "=", people.Bo!).execute();
  assert.equal(series.length, 1);
  assert.equal(series[0]!.court_id, court1);
  assert.equal(series[0]!.pay, "desk");
  const weeks = await db.selectFrom("booking_series_week").select(["on_date", "booking_id"]).where("series_id", "=", series[0]!.id).orderBy("on_date").execute();
  assert.equal(weeks.length, 3);
  assert.ok(weeks.every((w) => w.booking_id));
  const g = await db.selectFrom("playtomic_booking").innerJoin("booking", "booking.id", "playtomic_booking.taken_over_booking_id").select("booking.series_id")
    .where("playtomic_booking.booking_id", "in", ["g1", "g2"]).execute();
  assert.deepEqual(g.map((x) => x.series_id), [null, null]);
});

test("what can't be taken over stays in Playtomic, held here, with the reason by name", async () => {
  const social = ((await run(db, "program.create", { location_id: locationId, kind: "social", format: "americano", name: "Late Social", capacity: 8, price_cents: 2500 }, owner)).result as { program_id: string }).program_id;
  await run(db, "session.add", { program_id: social, starts_at: at(22).toISOString(), ends_at: at(24).toISOString(), court_ids: [court1] }, owner);
  pt.bookings.push(
    booking("x-clash", 22),
    booking("x-unknown", 12, { owner: "u-zed", players: [{ participant_id: "u-zed", name: "Zed Stranger", email: "zed@example.test" }] }),
    booking("x-class", 14, { type: "PUBLIC_CLASS" }),
    booking("x-partial", 16, { paid: "PARTIAL_PAID" }),
    booking("x-euro", 18, { price: "40 EUR" }),
    booking("x-gone", 20, { cancelled: true }));
  await sync();
  const p = await plan(db, "mirror.take_over", { booking_ids: ["x-unknown", "x-class", "x-partial", "x-euro", "x-gone", "x-clash", "b1"] }, owner, { now: new Date(base) });
  assert.match(p.plan.summary.en, /Take over 1 Playtomic booking/);
  assert.match(p.plan.summary.en, /its player \(Zed Stranger\) isn't a member here yet/);
  assert.match(p.plan.summary.en, /Group class, not one player's court/);
  assert.match(p.plan.summary.en, /partly paid in Playtomic/);
  assert.match(p.plan.summary.en, /its price isn't in the club's currency/);
  assert.match(p.plan.summary.en, /cancelled in Playtomic/);
  assert.match(p.plan.summary.en, /it clashes with Late Social here/);
  await rejects(plan(db, "mirror.take_over", { booking_ids: ["x-unknown"] }, owner, { now: new Date(base) }), "error.take_over_none");
  // Front desk doesn't take bookings over: a manager's decision.
  const desk = ((await run(db, "person.create", { display_name: "Dana Desk", email: "dana@example.test" }, owner)).result as { person_id: string }).person_id;
  await run(db, "role.assign", { person_id: desk, role: "front_desk" }, owner);
  await assert.rejects(plan(db, "mirror.take_over", { booking_ids: ["b1"] }, as(desk), { now: new Date(base) }));
});

test("the owner's daily comparison: run once a club day, each difference told once", async () => {
  // A Playtomic booking over a Kumi event: a clash.
  const prog = ((await run(db, "program.create", { location_id: locationId, kind: "social", format: "americano", name: "Friday Americano", capacity: 8, price_cents: 2500 }, owner)).result as { program_id: string }).program_id;
  await run(db, "session.add", { program_id: prog, starts_at: at(40).toISOString(), ends_at: at(42).toISOString(), court_ids: [court2] }, owner);
  pt.bookings.push(booking("k-clash", 40, { court: "pt-2", type: "LEAGUE_MATCH" }));
  await sync();
  const first = await comparePlaytomic(db, { now: new Date(base) });
  assert.ok(first.ran);
  assert.ok(first.told >= 1, JSON.stringify(first));
  const again = await comparePlaytomic(db, { now: new Date(base + 2 * H) });   // later the same club day
  assert.equal(again.ran, false, "once a club day");
  await processOutbox(db, messageHandlers);
  const msgs = await db.selectFrom("outbound_message").select(["person_id", "body"]).where("kind", "=", "playtomic_compare").where("channel", "=", "inbox").execute();
  assert.ok(msgs.length >= 1 && msgs.every((m) => m.person_id === owner.personId), "the owners");
  assert.match(msgs[0]!.body, /League match in Playtomic clashes with something here/);
  // The next day, the same clash isn't said again.
  await db.updateTable("connector_status").set({ last_ok_at: new Date(base + 26 * H) }).execute();
  const next = await comparePlaytomic(db, { now: new Date(base + 26 * H) });
  assert.ok(next.ran);
  assert.equal(next.told, 0);
});

test("archiveBookings reads a row with no players, an unreadable row, and the same player twice", async () => {
  const r = await archiveBookings(db, [
    { ...booking("z1", 60), participant_info: { participants: [] } },
    { booking_id: "z-bad" },
    { ...booking("z2", 62), participant_info: { owner_id: "u-bo", participants: [{ participant_id: "u-bo", name: "Bo Diaz" }, { participant_id: "u-bo", name: "Bo Diaz" }] } },
  ], new Date(base));
  assert.equal(r.unreadable, 1);
  assert.equal((await players("z1")).length, 0);
  assert.equal((await players("z2")).length, 1);
});

test("an account deleted before any of its Playtomic bookings were read: they come in later without a name or email", async () => {
  // Eve deletes her account before the archive's slices of the past three months have been read. She came in from an
  // import that kept her Playtomic id; her address is known too, so a booking under another Playtomic id but her
  // address is kept out as well.
  const eve = ((await run(db, "person.create", { display_name: "Eve Member", email: "eve@example.test" }, owner)).result as { person_id: string }).person_id;
  await db.insertInto("external_ref").values({ entity: "person", entity_id: eve, system: "playtomic", external_id: "u-eve" }).execute();
  await run(db, "privacy.erase", { person_id: eve }, as(eve), { now: new Date(base) });
  const marks = await db.selectFrom("playtomic_erased").select(["playtomic_id", "email_hash"]).execute();
  assert.ok(marks.some((m) => m.playtomic_id === "u-eve"));
  assert.ok(marks.every((m) => !m.email_hash || !m.email_hash.includes("@")), "no address kept");
  await archiveBookings(db, [
    booking("old-eve", -24 * 50, { owner: "u-eve", players: [{ participant_id: "u-eve", name: "Eve Hart", email: "eve@example.test" }, { participant_id: "u-ann", name: "Ann Lee", email: "ann@example.test" }] }),
    booking("old-eve2", -24 * 52, { owner: "u-eve2", players: [{ participant_id: "u-eve2", name: "Eve H.", email: "EVE@example.test" }] }),
  ], new Date(base));
  for (const [id, pid] of [["old-eve", "u-eve"], ["old-eve2", "u-eve2"]] as const) {
    const p = (await players(id)).find((x) => x.participant_id === pid)!;
    assert.deepEqual([p.name, p.email, p.person_id], [null, null, null], `${id}: ${JSON.stringify(p)}`);
    assert.ok(p.erased_at);
  }
  assert.equal((await players("old-eve")).find((x) => x.participant_id === "u-ann")!.name, "Ann Lee", "the others stay");
});

// ---- Found by the review of f4ce124 and phone run 10 ----
const kumiOf = async (ptId: string) => (await db.selectFrom("playtomic_booking").select("taken_over_booking_id").where("booking_id", "=", ptId).executeTakeFirstOrThrow()).taken_over_booking_id!;
const alerts = async (bookingId: string) => (await db.selectFrom("event_outbox").select("payload").where("topic", "=", "booking.refund_in_playtomic").execute())
  .filter((e) => (e.payload as any).booking_id === bookingId).map((e) => (e.payload as any).cents as number);
/** What the owner was told to refund in Playtomic for a booking, each alert in turn. */
const staffTold = async (bookingId: string) => { await processOutbox(db, messageHandlers); return (await db.selectFrom("outbound_message").innerJoin("event_outbox", "event_outbox.id", "outbound_message.event_id")
  .select(["outbound_message.body", "event_outbox.id as ev"]).where("outbound_message.kind", "=", "playtomic_refund_staff").where("outbound_message.channel", "=", "inbox")
  .where("outbound_message.person_id", "=", owner.personId!).where(sql<string>`event_outbox.payload->>'booking_id'`, "=", bookingId).orderBy("event_outbox.id").execute()).map((m) => m.body); };
const ptRefunds = async (bookingId: string) => (await db.selectFrom("refund").innerJoin("payment", "payment.id", "refund.payment_id").innerJoin("booking_player", "booking_player.id", "payment.booking_player_id")
  .select(["refund.amount_cents", "refund.destination", "refund.status"]).where("booking_player.booking_id", "=", bookingId).execute());

test("a member ending a taken-over weekly court: what was paid in Playtomic is said, kept as given back there, and each week told to the managers", async () => {
  const rec = (id: string, h: number) => booking(id, h, { type: "RECURRING_BOOKING", court: "pt-2", owner: "u-ann", players: [{ participant_id: "u-ann", name: "Ann Lee", email: "ann@example.test" }] });
  pt.bookings.push(rec("w1", 24 * 4 + 7), rec("w2", 24 * 11 + 7), rec("w3", 24 * 18 + 7));
  await sync();
  await run(db, "mirror.take_over", { booking_ids: ["w1", "w2", "w3"] }, owner, { now: new Date(base) });
  const series = await db.selectFrom("booking_series").innerJoin("booking", "booking.series_id", "booking_series.id").select("booking_series.id")
    .where("booking.id", "=", await kumiOf("w1")).executeTakeFirstOrThrow();
  const p = await plan(db, "booking.repeat_end", { series_id: series.id }, as(people.Ann!), { now: new Date(base) });
  assert.match(p.plan.summary.en, /\$120\.00 paid in Playtomic goes back by the club's rule: refund it in Playtomic/);
  assert.doesNotMatch(p.plan.summary.en, /Nothing comes back/i);
  await run(db, "booking.repeat_end", { series_id: series.id }, as(people.Ann!), { now: new Date(base) });
  for (const id of ["w1", "w2", "w3"]) {
    const k = await kumiOf(id);
    assert.deepEqual(await alerts(k), [4000], id);
    assert.deepEqual((await ptRefunds(k)).map((r) => [r.amount_cents, r.destination, r.status]), [[4000, "playtomic", "sent"]], id);
  }
});

test("a taken-over booking made shorter: the part paid in Playtomic goes back there, and a later cancel counts only what's left", async () => {
  pt.bookings.push(booking("sh1", 24 * 5 + 9, { court: "pt-2" }));
  await sync();
  await run(db, "mirror.take_over", { booking_ids: ["sh1"] }, owner, { now: new Date(base) });
  const k = await kumiOf("sh1");
  const p = await plan(db, "booking.extend", { booking_id: k, minutes: 60 }, owner, { now: new Date(base) });
  assert.match(p.plan.summary.en, /paid in Playtomic goes back there .*refund it in Playtomic/);
  await run(db, "booking.extend", { booking_id: k, minutes: 60 }, owner, { now: new Date(base) });
  const first = await alerts(k);
  assert.equal(first.length, 1);
  assert.ok(first[0]! > 0 && first[0]! < 4000, String(first));
  const c = await plan(db, "booking.cancel", { booking_id: k, refund: "full" }, owner, { now: new Date(base) });
  assert.match(c.plan.summary.en, /goes back, as chosen: refund it in Playtomic/, "the staff's own choice, not the rule");
  await run(db, "booking.cancel", { booking_id: k, refund: "full" }, owner, { now: new Date(base) });
  const all = await alerts(k);
  assert.equal(all.length, 2);
  assert.equal(all[0]! + all[1]!, 4000, "never more than was paid there");
  // The managers hear why each goes back, and by what: shorter by the rule, then cancelled with all of it, as chosen.
  const [shorter, cancelled] = await staffTold(k);
  assert.match(shorter!, /^Booking KP-\w{4} for Ann .*was changed here and costs less now\. \$\d+\.\d\d of what was paid in Playtomic goes back by the club's rule: refund it in Playtomic\.$/);
  assert.match(cancelled!, /was cancelled here\. \$\d+\.\d\d of what was paid in Playtomic goes back, as chosen: refund it in Playtomic\.$/);
});

test("Playtomic moving a taken-over booking to another court: one court time, the move is a difference, and nothing goes 'gone'", async () => {
  pt.bookings.push(booking("mv1", 24 * 6 + 3, { court: "pt-1" }));
  await sync();
  await run(db, "mirror.take_over", { booking_ids: ["mv1"] }, owner, { now: new Date(base) });
  const k = await kumiOf("mv1");
  pt.bookings = pt.bookings.map((b) => b.booking_id === "mv1" ? booking("mv1", 24 * 6 + 3, { court: "pt-2" }) : b);
  await sync();
  // One court time for it: the taken-over booking's own, and no mirror hold on either court.
  const times = await db.selectFrom("court_time").select(["kind", "booking_id"]).where("active", "=", true)
    .where(sql<boolean>`during && tstzrange(${at(24 * 6 + 3)}, ${at(24 * 6 + 4.5)})`).execute();
  assert.deepEqual(times.map((t) => [t.kind, t.booking_id === k]), [["booking", true]], JSON.stringify(times));
  assert.equal((await db.selectFrom("mirror_booking").select("ref").where("ref", "=", "mv1:pt-2").executeTakeFirst()), undefined, "no fresh hold for it");
  assert.equal((await mb("mv1:pt-1"))?.status, "taken", "not gone");
  const c = await comparison(db, new Date(base), 14);
  assert.ok(c.diffs.some((d) => d.kind === "moved" && d.key.startsWith("moved:mv1")), JSON.stringify(c.diffs.filter((d) => d.key.includes("mv1"))));
});

test("a mirror change worked out before a take-over and applied after it leaves the take-over alone", async () => {
  pt.bookings.push(booking("race1", 24 * 7 + 5, { court: "pt-2" }));
  await sync();
  pt.bookings = pt.bookings.map((b) => b.booking_id === "race1" ? booking("race1", 24 * 7 + 5.5, { court: "pt-2" }) : b);
  const fetched = pt.bookings.map(normalize).filter((b): b is NonNullable<ReturnType<typeof normalize>> => b !== null);
  const diff = await diffMirror(db, fetched, new Date(base - 864e5), new Date(base + 30 * 864e5));
  assert.ok(diff.changes.some((c) => c.ref === "race1:pt-2"));
  await run(db, "mirror.take_over", { booking_ids: ["race1"] }, owner, { now: new Date(base) });
  await runAsSystem(db, "mirror.apply", { changes: diff.changes }, "mirror:playtomic", { now: new Date(base) });
  const m = await mb("race1:pt-2");
  assert.equal(m?.status, "taken");
  assert.equal(m?.court_time_id, null);
});

test("cancelled and refunded in Playtomic, then cancelled here: the preview says Playtomic refunded it, and nobody is told to refund it", async () => {
  pt.bookings.push(booking("rf1", 24 * 8 + 5, { court: "pt-1" }));
  await sync();
  await run(db, "mirror.take_over", { booking_ids: ["rf1"] }, owner, { now: new Date(base) });
  const k = await kumiOf("rf1");
  pt.bookings = pt.bookings.map((b) => b.booking_id === "rf1" ? booking("rf1", 24 * 8 + 5, { court: "pt-1", cancelled: true, paid: "REFUNDED" }) : b);
  await sync();
  const p = await plan(db, "booking.cancel", { booking_id: k }, owner, { now: new Date(base) });
  assert.match(p.plan.summary.en, /already refunded there/);
  await run(db, "booking.cancel", { booking_id: k }, owner, { now: new Date(base) });
  assert.deepEqual(await alerts(k), []);
  // The history says it was cancelled here, not "now booking".
  const h = (await archiveOf(db, people.Ann!)).find((x) => x.booking_id === "rf1")!;
  assert.equal(h.taken_over_as, null);
  assert.ok(h.cancelled_here_as);
});

test("taken over unpaid, then paid in Playtomic: the comparison says so, and the desk marks it paid there", async () => {
  pt.bookings.push(booking("up1", 24 * 9 + 13, { court: "pt-1", paid: "PENDING" }));
  await sync();
  await run(db, "mirror.take_over", { booking_ids: ["up1"] }, owner, { now: new Date(base) });
  const k = await kumiOf("up1");
  await rejects(plan(db, "booking.paid_in_playtomic", { booking_id: k }, owner, { now: new Date(base) }), "error.not_paid_in_playtomic");
  pt.bookings = pt.bookings.map((b) => b.booking_id === "up1" ? booking("up1", 24 * 9 + 13, { court: "pt-1", paid: "PAID" }) : b);
  await sync();
  const c = await comparison(db, new Date(base), 14);
  const d = c.diffs.find((x) => x.key === "paid:up1");
  assert.ok(d && d.booking_id === k, JSON.stringify(c.diffs.filter((x) => x.key.includes("up1"))));
  const desk = ((await run(db, "person.create", { display_name: "Dee Desk", email: "dee@example.test" }, owner)).result as { person_id: string }).person_id;
  await run(db, "role.assign", { person_id: desk, role: "front_desk" }, owner);
  const p = await plan(db, "booking.paid_in_playtomic", { booking_id: k }, as(desk), { now: new Date(base) });
  assert.match(p.plan.summary.en, /Mark booking .* paid in Playtomic: \$40\.00/);
  await run(db, "booking.paid_in_playtomic", { booking_id: k }, as(desk), { now: new Date(base) });
  const pays = await db.selectFrom("payment").innerJoin("booking_player", "booking_player.id", "payment.booking_player_id").select(["payment.method", "payment.amount_cents"])
    .where("booking_player.booking_id", "=", k).execute();
  assert.deepEqual(pays, [{ method: "playtomic", amount_cents: 4000 }]);
  assert.equal((await comparison(db, new Date(base), 14)).diffs.some((x) => x.key === "paid:up1"), false);
  await rejects(plan(db, "booking.paid_in_playtomic", { booking_id: k }, as(desk), { now: new Date(base) }), "error.booking_paid_in_full");
});

test("bookings further ahead than members can book are archived too, up to a year: for the archive only", async () => {
  // The club's book-ahead is a couple of weeks; Playtomic has a weekly series out to four months.
  pt.bookings.push(booking("far1", 24 * 120 + 5, { court: "pt-1", type: "RECURRING_BOOKING" }));
  const lastRead = new Map<number, number>();
  for (let n = 0; n < 20; n++) await syncMirrorFar(db, client(), { now: new Date(base), everyMs: 6 * H, lastRead });
  assert.ok(await db.selectFrom("playtomic_booking").select("booking_id").where("booking_id", "=", "far1").executeTakeFirst(), "archived");
  assert.equal(await mb("far1:pt-1"), undefined, "held by nothing: past what Kumi sells");
});

// ---- The second review: the marker learns ids, and a rejoin starts fresh ----
test("an id matched by address only is learned: a later booking listing it without the address keeps them out", async () => {
  const gil = ((await run(db, "person.create", { display_name: "Gil Member", email: "gil@example.test" }, owner)).result as { person_id: string }).person_id;
  await run(db, "privacy.erase", { person_id: gil }, as(gil), { now: new Date(base) });
  await archiveBookings(db, [booking("gil-1", 24 * 30 + 4, { owner: "u-gil", players: [{ participant_id: "u-gil", name: "Gil Hart", email: "gil@example.test" }] })], new Date(base));
  assert.equal((await players("gil-1"))[0]!.name, null);
  assert.ok(await db.selectFrom("playtomic_erased").select("id").where("playtomic_id", "=", "u-gil").executeTakeFirst(), "learned");
  await archiveBookings(db, [booking("gil-2", 24 * 31 + 4, { owner: "u-gil", players: [{ participant_id: "u-gil", name: "Gil Hart" }] })], new Date(base));
  assert.equal((await players("gil-2"))[0]!.name, null, "no address on this row, still out");
});

test("someone who deleted their account and joined again starts fresh from that day: earlier bookings stay out, later ones come in", async () => {
  const hal = ((await run(db, "person.create", { display_name: "Hal Member", email: "hal@example.test" }, owner)).result as { person_id: string }).person_id;
  await db.insertInto("external_ref").values({ entity: "person", entity_id: hal, system: "playtomic", external_id: "u-hal" }).execute();
  await run(db, "privacy.erase", { person_id: hal }, as(hal), { now: new Date(base) });
  // Hal signs up again himself with the same address: a new person here, by his own act.
  const again = ((await runAsSystem(db, "person.sign_up", { email: "HAL@example.test", display_name: "Hal Again", locale: "en", club_news: false }, "web", { now: new Date(base) })).result as { person_id: string }).person_id;
  const marks = await db.selectFrom("playtomic_erased").select(["playtomic_id", "rejoined_at", "erased_person_id"]).where("erased_person_id", "=", hal).execute();
  assert.ok(marks.length >= 2 && marks.every((m) => m.rejoined_at), JSON.stringify(marks));
  const rejoined = new Date(marks[0]!.rejoined_at!);
  await archiveBookings(db, [
    booking("hal-before", -24 * 40, { owner: "u-hal", players: [{ participant_id: "u-hal", name: "Hal Hart", email: "hal@example.test" }] }),
    booking("hal-after", (rejoined.getTime() - base) / H + 24 * 3, { owner: "u-hal", players: [{ participant_id: "u-hal", name: "Hal Hart", email: "hal@example.test" }] }),
  ], new Date(base));
  assert.equal((await players("hal-before"))[0]!.name, null, "from before the rejoin: out");
  const after = (await players("hal-after"))[0]!;
  assert.deepEqual([after.name, after.person_id], ["Hal Hart", again], "after it: theirs");
  // Deleted again: marked afresh, the rejoin no longer counts.
  await run(db, "privacy.erase", { person_id: again }, as(again), { now: new Date(base) });
  const fresh = await db.selectFrom("playtomic_erased").select(["rejoined_at", "erased_person_id"]).where("playtomic_id", "=", "u-hal").executeTakeFirstOrThrow();
  assert.deepEqual([fresh.rejoined_at, fresh.erased_person_id], [null, again]);
});

test("time added here is owed here: marking paid in Playtomic counts only what Playtomic took, and a cancel sends no more than that back there", async () => {
  await run(db, "price.rule_set", { location_id: locationId, name: "Standard", cents_per_hour: 4000 }, owner).catch(() => null);
  await run(db, "hours.set", { location_id: locationId, days: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "00:00", closes: "23:59" })) }, owner).catch(() => null);
  // Taken over unpaid ($40, 90 minutes); the desk adds 30 minutes here; then Playtomic says it's paid there.
  pt.bookings.push(booking("ext1", 24 * 12 + 9, { court: "pt-2", paid: "PENDING" }));
  await sync();
  await run(db, "mirror.take_over", { booking_ids: ["ext1"] }, owner, { now: new Date(base) });
  const k = await kumiOf("ext1");
  await run(db, "booking.extend", { booking_id: k, minutes: 120 }, owner, { now: new Date(base) });
  const priceHere = (await db.selectFrom("booking").select("price_cents").where("id", "=", k).executeTakeFirstOrThrow()).price_cents;
  assert.ok(priceHere > 4000, String(priceHere));
  pt.bookings = pt.bookings.map((b) => b.booking_id === "ext1" ? booking("ext1", 24 * 12 + 9, { court: "pt-2", paid: "PAID" }) : b);
  await sync();
  const p = await plan(db, "booking.paid_in_playtomic", { booking_id: k }, owner, { now: new Date(base) });
  assert.match(p.plan.summary.en, /paid in Playtomic: \$40\.00\. It isn't counted in the books here\. \$20\.00 is still owed here, at the desk, for what changed here\.$/);
  assert.doesNotMatch(p.plan.summary.en, /Nothing is owed/);
  assert.match(p.plan.summary.es, /Aún se deben 20,00\s?US\$ aquí|Aún se deben \S*20[.,]00\S* aquí/);
  await run(db, "booking.paid_in_playtomic", { booking_id: k }, owner, { now: new Date(base) });
  const pays = await db.selectFrom("payment").innerJoin("booking_player", "booking_player.id", "payment.booking_player_id").select(["payment.method", "payment.amount_cents"])
    .where("booking_player.booking_id", "=", k).execute();
  assert.deepEqual(pays, [{ method: "playtomic", amount_cents: 4000 }], "the added time stays owed here");
  assert.equal((await comparison(db, new Date(base), 30)).diffs.some((d) => d.key === "paid:ext1"), false);
  await rejects(plan(db, "booking.paid_in_playtomic", { booking_id: k }, owner, { now: new Date(base) }), "error.booking_paid_in_full");
  await run(db, "booking.cancel", { booking_id: k, refund: "full" }, owner, { now: new Date(base) });
  assert.deepEqual(await alerts(k), [4000], "never more back there than Playtomic took");
  assert.match((await staffTold(k)).at(-1)!, /cancelled here\. \$40\.00 of what was paid in Playtomic goes back, as chosen: refund it in Playtomic\.$/);
});

test("taken over, then moved later: what goes back in Playtomic is by the new time (a week ahead: all of it), not the old", async () => {
  // Opening hours are 00:00 to 23:59 (set above): 10:00 the club's time, 20 days on, then moved a week later.
  const h = 24 * 20 - 2;   // 10 am there
  pt.bookings.push(booking("mvl1", h, { court: "pt-2" }));
  await sync();
  await run(db, "mirror.take_over", { booking_ids: ["mvl1"] }, owner, { now: new Date(base) });
  const k = await kumiOf("mvl1");
  await run(db, "booking.move", { booking_id: k, court_id: court2, starts_at: at(h + 7 * 24).toISOString() }, owner, { now: new Date(base) });
  // Cancelled 20 hours before the time it left: late by that, but a week and more early by the time it has.
  const when = { now: at(h - 20) };
  const c = await plan(db, "booking.cancel", { booking_id: k }, owner, when);
  assert.match(c.plan.summary.en, /\$40\.00 paid in Playtomic goes back by the club's rule/);
  await run(db, "booking.cancel", { booking_id: k }, owner, when);
  assert.deepEqual(await alerts(k), [4000]);
});

test("marked paid in Playtomic between a cancel's preview and its apply: the apply sees it, and the managers are told", async () => {
  pt.bookings.push(booking("late1", 24 * 13 + 9, { court: "pt-2", paid: "PENDING" }));
  await sync();
  await run(db, "mirror.take_over", { booking_ids: ["late1"] }, owner, { now: new Date(base) });
  const k = await kumiOf("late1");
  pt.bookings = pt.bookings.map((b) => b.booking_id === "late1" ? booking("late1", 24 * 13 + 9, { court: "pt-2", paid: "PAID" }) : b);
  await sync();
  // The preview first, while nothing is paid; the desk marks it paid in Playtomic; then the cancel is confirmed.
  const p = await plan(db, "booking.cancel", { booking_id: k }, owner, { now: new Date(base) });
  await run(db, "booking.paid_in_playtomic", { booking_id: k }, owner, { now: new Date(base) });
  const { apply } = await import("../src/index.ts");
  await apply(db, p.runId, owner, { now: new Date(base) });
  assert.deepEqual(await alerts(k), [4000]);
});

test("a weekly court ended for an account deleted again after a restore moves no money (released since 0.3.0)", async () => {
  const { eraseAfterRestore } = await import("../src/index.ts");
  const ivy = ((await run(db, "person.create", { display_name: "Ivy Member", email: "ivy@example.test" }, owner)).result as { person_id: string }).person_id;
  await run(db, "hours.set", { location_id: locationId, days: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "06:00", closes: "23:00" })) }, owner).catch(() => null);
  const start = new Date(base + 24 * 40 * H); start.setUTCHours(18, 0, 0, 0);
  const r = await run(db, "booking.repeat", { court_id: court1, starts_at: start.toISOString(), minutes: 90, person_id: ivy, weeks: 3, price_cents: 4000 }, owner, { now: new Date(base) });
  const series = (r.result as { series_id: string }).series_id;
  // A member's own weekly court, still running, each week paid by card.
  await db.updateTable("booking_series").set({ source: "app", pay: "card", ended_at: null }).where("id", "=", series).execute();
  for (const w of await db.selectFrom("booking").select("id").where("series_id", "=", series).execute()) {
    const bp = await db.selectFrom("booking_player").select("id").where("booking_id", "=", w.id).executeTakeFirstOrThrow();
    await db.insertInto("payment").values({ id: uuidv7(), person_id: ivy, amount_cents: 4000, method: "card", provider: "stripe", provider_ref: `pi_${w.id.slice(-10)}`, status: "succeeded", booking_player_id: bp.id }).execute();
  }
  // The copy a restore brought back: Ivy had ended it (refunded then) and deleted her account since.
  await db.insertInto("erase_after_restore").values({ person_id: ivy, redacted_at: new Date(base) }).execute();
  const out = await eraseAfterRestore(db, new Date(base));
  assert.equal(out.toCheck.filter((x: any) => x.what === "weekly").length, 3, "listed for the staff to check, as before");
  assert.deepEqual((await db.selectFrom("booking").select("status").where("series_id", "=", series).execute()).map((b) => b.status), ["cancelled", "cancelled", "cancelled"]);
  const refunds = await db.selectFrom("refund").innerJoin("payment", "payment.id", "refund.payment_id").select("refund.id").where("payment.person_id", "=", ivy).execute();
  assert.equal(refunds.length, 0, "no money moves: no second refund");
});

test("Today's alerts read in the reader's language now, not the one they had when the alert was made", async () => {
  const { staffAlerts } = await import("../src/index.ts");
  await processOutbox(db, messageHandlers);
  const before = await staffAlerts(db, owner.personId!, new Date(base));
  const one = before.open.find((a: any) => a.kind === "playtomic_refund_staff");
  assert.ok(one && /refund it in Playtomic/.test(one.body), JSON.stringify(before.open.map((a: any) => a.kind)));
  await db.updateTable("person").set({ locale: "es" }).where("id", "=", owner.personId!).execute();
  const after = await staffAlerts(db, owner.personId!, new Date(base));
  const same = after.open.find((a: any) => a.event_id === one.event_id && a.kind === one.kind)!;
  assert.match(same.subject, /Un reembolso que hacer en Playtomic/);
  assert.match(same.body, /reembólsalos en Playtomic/);
  await db.updateTable("person").set({ locale: "en" }).where("id", "=", owner.personId!).execute();
});

// ---- The third review: only the person's own act brings someone back ----
const marker = (id: string) => db.selectFrom("playtomic_erased").select(["rejoined_at"]).where("erased_person_id", "=", id).execute();

test("a member import leaves out a deleted member, counted not named, and lifts nothing", async () => {
  const jo = ((await run(db, "person.create", { display_name: "Jo Member", email: "jo@example.test" }, owner)).result as { person_id: string }).person_id;
  await db.insertInto("external_ref").values({ entity: "person", entity_id: jo, system: "playtomic", external_id: "u-jo" }).execute();
  await run(db, "privacy.erase", { person_id: jo }, as(jo), { now: new Date(base) });
  const rows = [{ display_name: "Jo Hart", email: "jo@example.test", playtomic_id: "u-jo", club_news: true, phone: "4155550188" },
    { display_name: "Jo H.", email: "jo.other@example.test", playtomic_id: "u-jo" }, { display_name: "Kit New", email: "kit@example.test" }];
  const p = await plan(db, "person.import", { rows }, owner, { now: new Date(base) });
  assert.match(p.plan.summary.en, /2 lines belong to accounts deleted here and are left out/);
  assert.doesNotMatch(p.plan.summary.en, /Jo/);
  await run(db, "person.import", { rows }, owner, { now: new Date(base) });
  assert.equal(await db.selectFrom("person").select("id").where("email", "in", ["jo@example.test", "jo.other@example.test"]).executeTakeFirst(), undefined, "nobody made at the address");
  assert.ok(await db.selectFrom("person").select("id").where("email", "=", "kit@example.test").executeTakeFirst(), "the others come in");
  assert.ok((await marker(jo)).every((m) => !m.rejoined_at), "still marked");
});

test("support access and the desk at a deleted member's address lift nothing; the desk is told without a name", async () => {
  const lu = ((await run(db, "person.create", { display_name: "Lu Member", email: "lu@example.test" }, owner)).result as { person_id: string }).person_id;
  await run(db, "privacy.erase", { person_id: lu }, as(lu), { now: new Date(base) });
  await run(db, "support.grant", { email: "lu@example.test", name: "Lu Support", reason: "setup help" }, { ...owner, auth: "passkey" } as Actor, { now: new Date(base) });
  assert.ok(await db.selectFrom("person").select("id").where("email", "=", "lu@example.test").where("created_via", "=", "support").executeTakeFirst(), "support login made");
  assert.ok((await marker(lu)).every((m) => !m.rejoined_at), "support access lifted nothing");
  // The desk adds someone at another deleted member's address: allowed, said without a name, lifting nothing.
  const nia = ((await run(db, "person.create", { display_name: "Nia Member", email: "nia@example.test" }, owner)).result as { person_id: string }).person_id;
  await run(db, "privacy.erase", { person_id: nia }, as(nia), { now: new Date(base) });
  const p = await plan(db, "person.create", { display_name: "Nia Again", email: "nia@example.test" }, owner, { now: new Date(base) });
  assert.match(p.plan.summary.en, /belonged to an account deleted here: its Playtomic history stays out unless they sign in themselves/);
  assert.doesNotMatch(p.plan.summary.en, /Nia Member/);
  const desk = ((await run(db, "person.create", { display_name: "Nia Again", email: "nia@example.test" }, owner, { now: new Date(base) })).result as { person_id: string }).person_id;
  assert.ok((await marker(nia)).every((m) => !m.rejoined_at), "the desk lifted nothing");
  // A staff email change lifts nothing either; their own does.
  await runAsSystem(db, "email.change", { person_id: desk, email: "lu@example.test", by: owner.personId! }, "staff", { now: new Date(base) }).catch(() => null);
  assert.ok((await marker(lu)).every((m) => !m.rejoined_at), "a staff email change lifted nothing");
});

test("coming back by their own act re-reads their upcoming bookings, which were archived nameless, so they come in by name", async () => {
  const mo = ((await run(db, "person.create", { display_name: "Mo Member", email: "mo@example.test" }, owner)).result as { person_id: string }).person_id;
  await db.insertInto("external_ref").values({ entity: "person", entity_id: mo, system: "playtomic", external_id: "u-mo" }).execute();
  await run(db, "privacy.erase", { person_id: mo }, as(mo), { now: new Date(base) });
  const raw = booking("mo-up", 24 * 50 + 5, { owner: "u-mo", players: [{ participant_id: "u-mo", name: "Mo Hart", email: "mo@example.test" }] });
  await archiveBookings(db, [raw], new Date(base));
  assert.equal((await players("mo-up"))[0]!.name, null, "nameless while deleted");
  const back = ((await runAsSystem(db, "person.sign_up", { email: "mo@example.test", display_name: "Mo Again", locale: "en", club_news: false }, "web", { now: new Date(base) })).result as { person_id: string }).person_id;
  assert.equal((await db.selectFrom("playtomic_booking").select("row_hash").where("booking_id", "=", "mo-up").executeTakeFirstOrThrow()).row_hash, "rejoined", "read afresh");
  await archiveBookings(db, [raw], new Date(base));
  const p = (await players("mo-up"))[0]!;
  assert.deepEqual([p.name, p.person_id], ["Mo Hart", back], "same row from Playtomic, now theirs by name");
});

test("moved or made shorter, paid in Playtomic: the player's message says what the club refunds them there", async () => {
  pt.bookings.push(booking("msg1", 24 * 14 + 9, { court: "pt-2" }));
  await sync();
  await run(db, "mirror.take_over", { booking_ids: ["msg1"] }, owner, { now: new Date(base) });
  const k = await kumiOf("msg1");
  await run(db, "booking.extend", { booking_id: k, minutes: 60 }, owner, { now: new Date(base) });
  await processOutbox(db, messageHandlers);
  const m = await db.selectFrom("outbound_message").select("body").where("person_id", "=", people.Ann!).where("kind", "=", "booking_resized").where("channel", "=", "inbox")
    .orderBy("created_at", "desc").executeTakeFirst();
  assert.ok(m && /you paid in Playtomic is refunded to you there by the club/.test(m.body), m?.body);
});

test("a support login never counts as coming back, even signing in itself", async () => {
  const { markRejoined } = await import("../src/index.ts");
  const ola = ((await run(db, "person.create", { display_name: "Ola Member", email: "ola@example.test" }, owner)).result as { person_id: string }).person_id;
  await run(db, "privacy.erase", { person_id: ola }, as(ola), { now: new Date(base) });
  await run(db, "support.grant", { email: "ola@example.test", name: "Ola Support", reason: "setup help" }, { ...owner, auth: "passkey" } as Actor, { now: new Date(base) });
  const sup = (await db.selectFrom("person").select("id").where("email", "=", "ola@example.test").where("created_via", "=", "support").executeTakeFirstOrThrow()).id;
  assert.equal(await db.transaction().execute((trx) => markRejoined(trx, sup, new Date(base))), 0);
  assert.ok((await marker(ola)).every((m) => !m.rejoined_at));
});

test("re-issued in Playtomic under new booking ids: the old ones aren't reported missing", async () => {
  // A tournament's court, then Playtomic cancels and recreates it with a new id at the same time. The old one stops
  // coming back in the feed (never cancelled in the archive), and the mirror holds the new one.
  pt.bookings.push(booking("ri-old", 24 * 10 + 15, { type: "TOURNAMENT" }));
  await sync();
  pt.bookings = pt.bookings.filter((b) => b.booking_id !== "ri-old");
  pt.bookings.push(booking("ri-new", 24 * 10 + 15, { type: "TOURNAMENT" }));
  await sync();
  assert.equal((await mb("ri-old:pt-1"))?.status, "gone");
  const c = await comparison(db, new Date(base), 14);
  assert.equal(c.diffs.some((d) => d.key === "missing:ri-old"), false, JSON.stringify(c.diffs));
  assert.equal(c.diffs.some((d) => d.key === "missing:ri-new"), false);
});
