// The Coaches page and coach pay through the API (0.13), on a fixed clock: each coach's today (off, covering, time off
// asked, sessions, free), the week strip with open lesson slots and a cover waiting for a yes, a time-off ask approved
// and declined from Coaches through the same /runs/:id/approve and /decline as Today (and Undo), what a coach can change
// from the permission catalogue, lesson member prices quoted and charged the same, and coach pay: hours (a cover counts
// for whoever covered), the lesson share net of refunds, a date with no check-ins held until it's confirmed, a pending
// cover, a coach seeing only their own, and no money moving.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb } from "../../../packages/core/test/helpers.ts";
import { roleGrantsView, run, runAsSystem, type Actor, type Db } from "@kumi/core";
import { makeApp } from "../src/app.ts";
import { MemoryMailer } from "../src/mailer.ts";

let db: Db, drop: () => Promise<void>, app: ReturnType<typeof makeApp>, owner: Actor;
const mailer = new MemoryMailer(), TZ = "America/Los_Angeles", cookies: Record<string, string> = {}, people: Record<string, string> = {}, courts: Record<string, string> = {}, s: Record<string, string> = {};
const at = (local: string) => new Date(`${local}-08:00`);
const SETUP = at("2026-11-25T08:00:00");
const clock = at("2026-12-07T09:00:00");   // Mon 7 Dec, 9 am
const as = (name: string): Actor => ({ personId: people[name]!, via: "test", lang: "en" });
const get = async (who: string, path: string) => { const r = await app.request(path, { headers: { cookie: cookies[who]! } }); return { status: r.status, json: await r.json().catch(() => null) as any, text: "" }; };
const getText = async (who: string, path: string) => { const r = await app.request(path, { headers: { cookie: cookies[who]! } }); return { status: r.status, text: await r.text() }; };
const post = async (who: string, path: string, body: unknown = {}, headers: Record<string, string> = {}) => {
  const r = await app.request(path, { method: "POST", headers: { cookie: cookies[who]!, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json() as any };
};
async function signIn(who: string) {
  const email = `${who.toLowerCase()}@example.test`;
  await app.request("/auth/email/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  const code = mailer.last(email)!.text.match(/\b(\d{6})\b/)![1]!;
  cookies[who] = (await app.request("/auth/email/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, code }) })).headers.get("set-cookie")!.split(";")[0]!;
}
const settle = (paymentId: string, now: Date) => runAsSystem(db, "payment.settle", { payment_id: paymentId, outcome: "succeeded" }, "test", { now });
const money = async () => ({
  payments: Number((await db.selectFrom("payment").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n),
  refunds: Number((await db.selectFrom("refund").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n),
  ledger: Number((await db.selectFrom("ledger_entry").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n),
});

before(async () => {
  ({ db, drop } = await freshDb());
  const o = { now: SETUP };
  const r0 = await runAsSystem(db, "club.setup", { name: "Kestrel Padel", time_zone: TZ, owner_email: "robin@example.test", owner_name: "Robin Hale" }, "setup");
  owner = { personId: (r0.result as any).owner_person_id, via: "test", lang: "en" };
  app = makeApp({ db, mailer, secureCookies: false, now: () => clock });
  const loc = ((await run(db, "location.create", { name: "Eastside", time_zone: TZ }, owner, o)).result as any).location_id;
  for (const n of [1, 2, 3]) courts[n] = ((await run(db, "court.create", { location_id: loc, name: `Court ${n}` }, owner, o)).result as any).court_id;
  await run(db, "hours.set", { location_id: loc, days: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "07:00", closes: "23:00" })) }, owner, o);
  await run(db, "price.rule_set", { location_id: loc, name: "Standard", cents_per_hour: 4000 }, owner, o);
  await run(db, "club.update", { court_bookings: true }, owner, o);
  for (const name of ["Dani", "Mo", "Jack", "Ines", "Fay", "Jordan", "Ana", "Ben", "Sam", "Chen"])
    people[name] = ((await run(db, "person.create", { display_name: name, email: `${name.toLowerCase()}@example.test` }, owner, o)).result as any).person_id;
  for (const [who, role] of [["Dani", "coach"], ["Mo", "coach"], ["Jack", "coach"], ["Ines", "coach"], ["Fay", "front_desk"], ["Jordan", "manager"]] as const) await run(db, "role.assign", { person_id: people[who], role }, owner, o);
  for (const [who, min, max, lessons] of [["Dani", 3, 5, true], ["Mo", 2.5, 4, true], ["Jack", 3, 3.5, false], ["Ines", 1, 2, false]] as const)
    await run(db, "coach.set_profile", { person_id: people[who], bio: null, level_min: min, level_max: max, languages: ["en"], lessons, max_players: 4 }, as(who), o);
  await run(db, "coach.set_rates", { person_id: people.Dani, rates: [{ minutes: 60, cents: 8000 }], member_rates: [{ minutes: 60, cents: 7000 }] }, owner, o);
  await run(db, "coach.set_rates", { person_id: people.Mo, rates: [{ minutes: 60, cents: 7000 }], member_rates: [] }, owner, o);
  await run(db, "coach.set_hours", { person_id: people.Dani, location_id: loc, stretches: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, starts: "08:00", ends: "21:00" })) }, owner, o);
  await run(db, "coach.set_hours", { person_id: people.Mo, location_id: loc, stretches: [{ weekday: 1, starts: "09:00", ends: "13:00" }, { weekday: 2, starts: "10:00", ends: "14:00" }] }, owner, o);
  const g = (await run(db, "membership.plan_set", { name: "Eastside Plus", price_cents: 9000, period: "month" }, owner, o)).result as any;
  await run(db, "membership.grant", { person_id: people.Ana, plan_id: g.plan_id }, owner, o);
  const program = async (name: string, kind: string, level?: [number, number]) =>
    ((await run(db, "program.create", { location_id: loc, kind, name, capacity: 8, price_cents: 0, ...(level ? { level_min: level[0], level_max: level[1] } : {}) }, owner, o)).result as any).program_id as string;
  const add = async (p: string, start: string, end: string, court: number, coach: string) =>
    ((await run(db, "session.add", { program_id: p, starts_at: at(start).toISOString(), ends_at: at(end).toISOString(), court_ids: [courts[court]], coach_id: people[coach] }, owner, o)).result as any).session_id as string;
  // Volley drills, Dani's, tonight at 6 (Dani is off today: it needs someone to cover it).
  const drills = await program("Volley drills", "clinic", [3, 3.5]);
  s.drills = await add(drills, "2026-12-07T18:00:00", "2026-12-07T19:00:00", 3, "Dani");
  // Jack's Wednesday clinic on 2 Dec, covered by Mo; Mo's Thursday clinic on 3 Dec; Jack's Friday Americano on 4 Dec, which nobody checked in to;
  // Jack's lunch clinic today, covered by Mo; Jack's evening league on 14 Dec.
  const wed = await program("Wednesday clinic", "clinic", [3, 3.5]);
  s.wed = await add(wed, "2026-12-02T18:00:00", "2026-12-02T19:00:00", 1, "Jack");
  const thu = await program("Morning clinic", "clinic", [3, 3.5]);
  s.thu = await add(thu, "2026-12-03T10:00:00", "2026-12-03T11:30:00", 1, "Mo");
  const fri = await program("Friday Americano", "social");
  s.fri = await add(fri, "2026-12-04T19:00:00", "2026-12-04T21:00:00", 2, "Jack");
  const lunch = await program("Lunch clinic", "clinic", [3, 3.5]);
  s.lunch = await add(lunch, "2026-12-07T12:00:00", "2026-12-07T13:00:00", 2, "Jack");
  const league = await program("Evening league", "clinic", [3, 3.5]);
  s.league = await add(league, "2026-12-14T19:00:00", "2026-12-14T20:00:00", 1, "Jack");
  for (const p of [drills, wed, thu, fri, lunch, league]) await run(db, "program.publish", { program_id: p }, owner, o);
  for (const [p, who] of [[wed, "Chen"], [thu, "Sam"], [fri, "Sam"], [drills, "Sam"]] as const) await run(db, "enrolment.join", { program_id: p, person_id: people[who] }, as(who), o);
  await run(db, "session.cover", { session_id: s.wed, coach_id: people.Mo }, owner, { now: at("2026-12-01T09:00:00") });
  await run(db, "session.cover", { session_id: s.lunch, coach_id: people.Mo }, owner, { now: at("2026-12-06T09:00:00") });
  await run(db, "attendance.mark", { session_id: s.wed, marks: [{ person_id: people.Chen, came: true }] }, owner, { now: at("2026-12-02T19:00:00") });
  await run(db, "attendance.mark", { session_id: s.thu, marks: [{ person_id: people.Sam, came: true }] }, owner, { now: at("2026-12-03T11:00:00") });
  // Dani's lessons: Ana (a member) on 1 Dec at the member price; Ben on 3 Dec, cancelled and paid back.
  const ana = (await run(db, "lesson.request", { coach_id: people.Dani, starts_at: at("2026-12-01T10:00:00").toISOString(), minutes: 60, court_id: courts[1], pay: "whole", person_id: people.Ana }, as("Ana"), o)).result as any;
  await settle(ana.payment_id, SETUP);
  const ben = (await run(db, "lesson.request", { coach_id: people.Dani, starts_at: at("2026-12-03T15:00:00").toISOString(), minutes: 60, court_id: courts[2], pay: "whole", person_id: people.Ben }, as("Ben"), o)).result as any;
  await settle(ben.payment_id, SETUP);
  await run(db, "booking.cancel", { booking_id: ben.booking_id, reason: "Coach unwell", refund: "full" }, owner, { now: at("2026-12-02T09:00:00") });
  await run(db, "coach.time_off_add", { person_id: people.Dani, from: "2026-12-07", to: "2026-12-07", note: "Off sick" }, owner, { now: at("2026-12-06T20:00:00") });
  for (const who of ["Fay", "Jordan", "Jack", "Mo", "Ana", "Ben"]) await signIn(who);
});
after(async () => drop());

test("Coaches: each coach's today, the week strip with open lesson slots and a cover waiting for a yes, and the counts", async () => {
  // Jack asks for the 14th off (it waits for a yes); Ines asks for the 10th.
  const ask = await post("Jack", "/actions/coach.time_off_request/plan", { person_id: people.Jack, from: "2026-12-14", to: "2026-12-14", note: "Family" });
  assert.equal(ask.json.status, "awaiting_approval");
  s.jackAsk = ask.json.run_id;
  s.inesAsk = (await run(db, "coach.time_off_request", { person_id: people.Ines, from: "2026-12-10", to: "2026-12-10" }, as("Ines"), { now: clock })).runId;
  const r = await get("Fay", "/staff/coaches");
  assert.equal(r.status, 200);
  const by = (name: string) => r.json.coaches.find((c: any) => c.name === name);
  assert.deepEqual(r.json.coaches.map((c: any) => [c.name, c.today.state]), [["Dani", "off"], ["Ines", "asked"], ["Jack", "asked"], ["Mo", "covering"]]);
  assert.equal(by("Dani").today.note, "Off sick");
  assert.equal(by("Mo").today.title, "Lunch clinic");
  assert.deepEqual(r.json.counts, { coaches: 4, off_today: 1, waiting: 3 });   // two asks, and tonight's drills to cover
  assert.deepEqual(r.json.days, ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
  // Dani's today: off, and tonight's drills need cover, Mo suggested.
  const dani = by("Dani").week[0];
  assert.deepEqual(dani.off, { note: "Off sick" });
  assert.deepEqual(dani.items.map((x: any) => [x.kind, x.title, x.other]), [["needs_cover", "Volley drills", "Mo"]]);
  // Mo's today: an open slot from 9 to 12 (the lunch clinic after), the lunch clinic, and Dani's drills if someone says yes.
  const mo = by("Mo").week[0];
  assert.deepEqual(mo.items.map((x: any) => [x.kind, x.title, new Date(x.start).toISOString(), x.other]), [
    ["open", "Eastside", at("2026-12-07T09:00:00").toISOString(), null],
    ["session", "Lunch clinic", at("2026-12-07T12:00:00").toISOString(), null],
    ["cover_offer", "Volley drills", at("2026-12-07T18:00:00").toISOString(), "Dani"]]);
  assert.equal(new Date(mo.items[0].end).toISOString(), at("2026-12-07T12:00:00").toISOString());
  // Tuesday's hours, 10 to 2, all open.
  assert.deepEqual(by("Mo").week[1].items.map((x: any) => [x.kind, new Date(x.start).toISOString(), new Date(x.end).toISOString()]), [["open", at("2026-12-08T10:00:00").toISOString(), at("2026-12-08T14:00:00").toISOString()]]);
  // Jack's ask: the date it affects and who's suggested to cover it.
  const req = by("Jack").requests[0];
  assert.deepEqual([req.run_id, req.from, req.to, req.note], [s.jackAsk, "2026-12-14", "2026-12-14", "Family"]);
  assert.deepEqual(req.dates.map((d: any) => [d.title, d.cover?.name, d.cover?.why]), [["Evening league", "Mo", "Mo is free and coaches this level."]]);
  // What a coach can change: the coach role's grants as the catalogue has them, and what it can't.
  const view = await roleGrantsView(db, "coach");
  assert.deepEqual(r.json.coach_can.can.map((x: any) => x.action), view.map((v) => v.action));
  assert.ok(r.json.coach_can.can.some((x: any) => x.action === "coach.time_off_request" && x.approval));
  assert.deepEqual(r.json.coach_can.cannot.map((x: any) => x.action), ["coach.set_rates", "coach.set_pay", "program.set_prices", "series.edit", "session.cover", "enrolment.remove", "booking.refund"]);
  assert.equal(r.json.coach_can.cannot[0].title, "Set a coach's lesson prices");
  // A coach sees only their own.
  const mine = await get("Jack", "/staff/coaches");
  assert.deepEqual(mine.json.coaches.map((c: any) => c.name), ["Jack"]);
  assert.equal(mine.json.coaches[0].email, null);
});

test("a time-off ask approved from Coaches through /runs/:id/approve, as on Today, with Undo; another declined", async () => {
  const yes = await post("Jordan", `/runs/${s.jackAsk}/approve`);
  assert.equal(yes.status, 200, JSON.stringify(yes.json));
  let r = await get("Fay", "/staff/coaches");
  let jack = r.json.coaches.find((c: any) => c.name === "Jack");
  assert.deepEqual(jack.requests, []);
  assert.deepEqual(jack.decided.map((d: any) => [d.outcome, d.from, d.undoable]), [["approved", "2026-12-14", true]]);
  assert.equal((await db.selectFrom("coach_time_off").select("id").where("coach_id", "=", people.Jack!).where("active", "=", true).execute()).length, 1);
  const no = await post("Fay", `/runs/${s.inesAsk}/decline`, { reason: "We're short that day" });
  assert.equal(no.status, 200);
  r = await get("Fay", "/staff/coaches");
  assert.deepEqual(r.json.coaches.find((c: any) => c.name === "Ines").decided.map((d: any) => [d.outcome, d.undoable]), [["declined", false]]);
  // Undo previews and confirms like any change; then it's no longer undoable.
  const p = await post("Jordan", "/actions/action.undo/plan", { run_id: s.jackAsk });
  assert.equal((await post("Jordan", `/runs/${p.json.run_id}/apply`, {}, { "idempotency-key": p.json.run_id })).status, 200);
  r = await get("Fay", "/staff/coaches");
  jack = r.json.coaches.find((c: any) => c.name === "Jack");
  assert.deepEqual(jack.decided.map((d: any) => [d.outcome, d.undoable, d.undone]), [["approved", false, true]]);
  assert.equal((await db.selectFrom("coach_time_off").select("id").where("coach_id", "=", people.Jack!).where("active", "=", true).execute()).length, 0);
});

test("lesson prices: a member sees and pays the member price, anyone else the price everyone pays; only owners and managers set them", async () => {
  const ana = await get("Ana", "/my/lessons/coaches"), ben = await get("Ben", "/my/lessons/coaches");
  assert.deepEqual(ana.json.coaches.find((c: any) => c.name === "Dani").rates, { "60": 7000 });
  assert.deepEqual(ben.json.coaches.find((c: any) => c.name === "Dani").rates, { "60": 8000 });
  const input = (who: string) => ({ coach_id: people.Dani, starts_at: at("2026-12-09T10:00:00").toISOString(), minutes: 60, court_id: courts[1], pay: "whole", person_id: people[who] });
  const a = await post("Ana", "/actions/lesson.request/plan", input("Ana"));
  assert.deepEqual(a.json.charge.lines.map((l: any) => [l.kind, l.label, l.cents]), [["item", "Lesson with Dani, 60 minutes, court included", 8000], ["member", "Member price (Eastside Plus)", -1000], ["total", "Total", 7000]]);
  assert.equal(a.json.charge.due_cents, 7000);
  const done = await post("Ana", `/runs/${a.json.run_id}/apply`, {}, { "idempotency-key": a.json.run_id });
  assert.equal((await db.selectFrom("payment").select("amount_cents").where("id", "=", done.json.result.payment_id).executeTakeFirstOrThrow()).amount_cents, 7000);
  const b = await post("Ben", "/actions/lesson.request/plan", { ...input("Ben"), starts_at: at("2026-12-09T12:00:00").toISOString() });
  assert.deepEqual(b.json.charge.lines.map((l: any) => [l.kind, l.cents]), [["item", 8000], ["total", 8000]]);
  // A coach keeps their own profile but not its prices; the desk neither.
  assert.equal((await post("Mo", "/actions/coach.set_rates/plan", { person_id: people.Mo, rates: [{ minutes: 60, cents: 9000 }], member_rates: [] })).status, 403);
  assert.equal((await post("Fay", "/actions/coach.set_rates/plan", { person_id: people.Mo, rates: [{ minutes: 60, cents: 9000 }], member_rates: [] })).status, 403);
  const j = await post("Jordan", "/actions/coach.set_rates/plan", { person_id: people.Mo, rates: [{ minutes: 60, cents: 7500 }, { minutes: 90, cents: 10500 }], member_rates: [{ minutes: 60, cents: 6500 }] });
  assert.equal(j.json.summary, "Mo's lesson prices, court included: 60 minutes: $75.00, 90 minutes: $105.00. Members pay 60 minutes: $65.00. Lessons already booked keep their price.");
  assert.match((await post("Jordan", "/actions/coach.set_rates/plan", { person_id: people.Mo, rates: [{ minutes: 60, cents: 7500 }], member_rates: [{ minutes: 90, cents: 6500 }] })).json.message ?? "", /price for 90 minutes first/);
});

test("coach pay: hours from what ran (a cover counts for whoever covered), the lesson share net of refunds, a held date and a pending cover; nothing moves", async () => {
  // Without rates set, the report says so.
  let r = await get("Jordan", "/staff/coach-pay?month=2026-12");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.coaches.map((c: any) => [c.coach, c.missing]), [["Dani", ["share"]], ["Jack", ["group_rate"]], ["Mo", ["group_rate"]]]);
  // Owners and managers set them; the desk and coaches don't.
  assert.equal((await post("Fay", "/actions/coach.set_pay_rules/plan", { lesson_share_pct: 70, pay_day: 1 })).status, 403);
  assert.equal((await post("Mo", "/actions/coach.set_pay/plan", { person_id: people.Mo, group_rate_cents: 9000, lesson_share_pct: 90 })).status, 403);
  const rules = await run(db, "coach.set_pay_rules", { lesson_share_pct: 70, pay_day: 1 }, owner, { now: clock });
  assert.equal(rules.plan.summary.en, "Coach pay: coaches get 70% of what players pay for a lesson, unless a coach has their own share; pay runs on day 1 of each month, for the month before. This is for the pay report only: nothing is paid from here.");
  for (const [who, rate] of [["Dani", 5500], ["Mo", 4500], ["Jack", 4500]] as const) await run(db, "coach.set_pay", { person_id: people[who], group_rate_cents: rate, lesson_share_pct: null }, owner, { now: clock });
  const before = await money();
  r = await get("Jordan", "/staff/coach-pay?month=2026-12");
  const row = (name: string) => r.json.coaches.find((c: any) => c.coach === name);
  // Mo: the Wednesday clinic Mo covered (1 h) and the Thursday clinic (1.5 h), both with check-ins: 2.5 h at $45.
  assert.deepEqual([row("Mo").group_hours, row("Mo").group_pay_cents, row("Mo").held], [2.5, 11250, []]);
  // Jack: the Friday Americano had no check-ins: held, 2 h.
  assert.deepEqual([row("Jack").group_hours, row("Jack").group_pay_cents, row("Jack").held.map((h: any) => [h.name, h.hours])], [0, 0, [["Friday Americano", 2]]]);
  // Dani: Ana's lesson ($70.00 paid), Ben's paid back in full: 70% of $70.00; and tonight's drills waiting for a cover.
  assert.deepEqual([row("Dani").lessons, row("Dani").lessons_net_cents, row("Dani").lesson_share_cents, row("Dani").total_cents], [1, 7000, 4900, 4900]);
  assert.deepEqual(row("Dani").pending.map((p: any) => p.name), ["Volley drills"]);
  assert.equal(r.json.total_cents, 11250 + 4900);
  assert.equal(new Date(r.json.pay_run).toISOString(), at("2027-01-01T12:00:00").toISOString());
  // A coach sees their own row only.
  const own = await get("Jack", "/staff/coach-pay?month=2026-12");
  assert.deepEqual(own.json.coaches.map((c: any) => c.coach), ["Jack"]);
  assert.equal((await get("Fay", "/staff/coach-pay?month=2026-12")).status, 403);
  // Jack confirms the Americano ran: its 2 hours count now.
  const c = await post("Jack", "/actions/session.confirm_pay/plan", { session_id: s.fri });
  assert.match(c.json.summary, /^Friday Americano on Fri, Dec 4, 7:00 PM ran with Jack: nobody was checked in, and its 2 hours count toward Jack's pay from now on\./);
  await post("Jack", `/runs/${c.json.run_id}/apply`, {}, { "idempotency-key": c.json.run_id });
  assert.equal((await post("Mo", "/actions/session.confirm_pay/plan", { session_id: s.fri })).status, 403);   // not Mo's
  r = await get("Jordan", "/staff/coach-pay?month=2026-12");
  assert.deepEqual([row("Jack").group_hours, row("Jack").group_pay_cents, row("Jack").held], [2, 9000, []]);
  // The file for payroll: one row a coach, plain numbers.
  const csv = await getText("Jordan", "/staff/coach-pay.csv?month=2026-12");
  assert.equal(csv.status, 200);
  assert.deepEqual(csv.text.trim().split("\r\n"), [
    "coach,group_hours,group_rate,group_pay,held_hours,lessons,lessons_paid_net,lesson_share_percent,lesson_share,total,check",
    "Dani,0,55.00,0.00,0,1,70.00,70,49.00,49.00,cover pending",
    "Jack,2,45.00,90.00,0,0,0.00,70,0.00,90.00,ok",
    "Mo,2.5,45.00,112.50,0,0,0.00,70,0.00,112.50,ok"]);
  // Nothing was paid or moved by any of it.
  assert.deepEqual(await money(), before);
});
