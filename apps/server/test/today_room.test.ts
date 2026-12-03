// Today as the control room and the coach's My day through the API (0.11), on a fixed clock: each court right now, a
// cover need with the suggested coach and its action, approving it through the same preview and confirm as anywhere,
// what happened since the last look with why and Undo, an ask (a coach's time off) answered from Today, and My day.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb } from "../../../packages/core/test/helpers.ts";
import { run, runAsSystem, type Actor, type Db } from "@kumi/core";
import { makeApp } from "../src/app.ts";
import { MemoryMailer } from "../src/mailer.ts";

let db: Db, drop: () => Promise<void>, app: ReturnType<typeof makeApp>, owner: Actor, drills: string, morning: string;
const mailer = new MemoryMailer(), TZ = "America/Los_Angeles", cookies: Record<string, string> = {}, people: Record<string, string> = {}, courts: Record<string, string> = {};
const at = (local: string) => new Date(`${local}-08:00`);
const SETUP = at("2026-11-25T08:00:00");
let clock = at("2026-12-07T09:58:00");   // Mon 7 Dec, 9:58 am
const get = async (who: string, path: string) => { const r = await app.request(path, { headers: { cookie: cookies[who]! } }); return { status: r.status, json: await r.json() as any }; };
const post = async (who: string, path: string, body: unknown = {}, headers: Record<string, string> = {}) => {
  const r = await app.request(path, { method: "POST", headers: { cookie: cookies[who]!, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json() as any };
};
/** Preview, then confirm: what every button on Today does. */
const change = async (who: string, action: string, input: unknown) => {
  const p = await post(who, `/actions/${action}/plan`, input);
  assert.equal(p.status, 200, JSON.stringify(p.json));
  return { plan: p.json, applied: await post(who, `/runs/${p.json.run_id}/apply`, {}, { "idempotency-key": p.json.run_id }) };
};
async function signIn(who: string, email: string) {
  await app.request("/auth/email/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  const code = mailer.last(email)!.text.match(/\b(\d{6})\b/)![1]!;
  cookies[who] = (await app.request("/auth/email/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, code }) })).headers.get("set-cookie")!.split(";")[0]!;
}

before(async () => {
  ({ db, drop } = await freshDb());
  const o = { now: SETUP };
  const s = await runAsSystem(db, "club.setup", { name: "Kestrel Padel", time_zone: TZ, owner_email: "robin@example.test", owner_name: "Robin Hale" }, "setup");
  owner = { personId: (s.result as any).owner_person_id, via: "test", lang: "en" };
  app = makeApp({ db, mailer, secureCookies: false, now: () => clock });
  const loc = ((await run(db, "location.create", { name: "Eastside", time_zone: TZ }, owner, o)).result as any).location_id;
  for (const n of [1, 2, 3]) courts[n] = ((await run(db, "court.create", { location_id: loc, name: `Court ${n}` }, owner, o)).result as any).court_id;
  await run(db, "hours.set", { location_id: loc, days: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "07:00", closes: "23:00" })) }, owner, o);
  for (const name of ["Mo", "Dani", "Fay", "Jordan", "Rita", "Chen"]) people[name] = ((await run(db, "person.create", { display_name: name, email: `${name.toLowerCase()}@example.test` }, owner, o)).result as any).person_id;
  for (const [who, role] of [["Mo", "coach"], ["Dani", "coach"], ["Fay", "front_desk"], ["Jordan", "manager"]] as const) await run(db, "role.assign", { person_id: people[who], role }, owner, o);
  for (const who of ["Mo", "Dani"]) await run(db, "coach.set_profile", { person_id: people[who], bio: null, level_min: 2.5, level_max: 4.5, languages: ["en"], rates: [], lessons: false, max_players: 4 }, { personId: people[who]!, via: "test", lang: "en" }, o);
  const p = ((await run(db, "program.create", { location_id: loc, kind: "clinic", name: "Volley drills", capacity: 8, price_cents: 0, level_min: 3, level_max: 3.5, sign_up: "per_session" }, owner, o)).result as any).program_id;
  const add = async (start: string, end: string, court: string, coach: string) =>
    ((await run(db, "session.add", { program_id: p, starts_at: at(start).toISOString(), ends_at: at(end).toISOString(), court_ids: [courts[court]], coach_id: people[coach] }, owner, o)).result as any).session_id as string;
  morning = await add("2026-12-07T10:00:00", "2026-12-07T11:00:00", "2", "Mo");
  drills = await add("2026-12-07T18:00:00", "2026-12-07T19:00:00", "3", "Dani");
  await run(db, "program.publish", { program_id: p }, owner, o);
  for (const [who, date] of [["Rita", morning], ["Chen", morning], ["Rita", drills]] as const)
    await run(db, "enrolment.join", { program_id: p, person_id: people[who], session_id: date }, { personId: people[who]!, via: "test", lang: "en" }, o);
  await run(db, "coach.time_off_add", { person_id: people.Dani, from: "2026-12-07", to: "2026-12-07" }, owner, o);
  await signIn("Fay", "fay@example.test");
  await signIn("Mo", "mo@example.test");
  await signIn("Jordan", "jordan@example.test");
});
after(async () => drop());

test("Today: each court right now, and the cover need with the coach to approve, through the usual preview and confirm", async () => {
  const v = (await get("Fay", "/staff/today")).json;
  assert.deepEqual(v.courts.locations[0].courts.map((c: any) => [c.name, c.now?.state ?? null, c.next?.state ?? null]),
    [["Court 1", null, null], ["Court 2", null, "program"], ["Court 3", null, "program"]]);
  const cover = v.needs.find((n: any) => n.kind === "cover");
  assert.equal(cover.count, 1);
  const [x] = cover.items;
  assert.equal(x.text, "Dani is off. Mo can cover the 6:00 PM clinic.");
  assert.equal(x.sub, "Mo is free and has run it before. The 1 player gets one message.");   // the morning date
  assert.deepEqual([x.act.action, x.act.input, x.act.label], ["session.cover", { session_id: drills, coach_id: people.Mo }, "Approve Mo"]);
  const { plan, applied } = await change("Fay", x.act.action, x.act.input);
  assert.match(plan.summary, /^Mo runs Volley drills, Mon, Dec 7, 6:00 PM, in place of Dani\. The 1 player is told/);
  assert.deepEqual(plan.rows.map((r: any) => r.label), ["Coach", "Messages", "Money"]);
  assert.equal(applied.status, 200);
  assert.equal((await get("Fay", "/staff/today")).json.needs.find((n: any) => n.kind === "cover"), undefined);
});

test("since you last looked (for those who read Changes): each change with Undo where it can be; undone, it says so", async () => {
  assert.equal((await get("Fay", "/staff/today")).json.since.changes, null);   // the desk doesn't read Changes
  const since = (await get("Jordan", `/staff/today?since=${encodeURIComponent(at("2026-12-07T09:00:00").toISOString())}`)).json.since;
  const row = since.changes.find((c: any) => c.summary.startsWith("Mo runs Volley drills"));
  assert.deepEqual([row.by, row.can_undo, row.undone], ["Fay", true, false]);
  const undo = await change("Jordan", "action.undo", { run_id: row.id });
  assert.equal(undo.applied.status, 200);
  const again = (await get("Jordan", `/staff/today?since=${encodeURIComponent(at("2026-12-07T09:00:00").toISOString())}`)).json.since.changes;
  assert.deepEqual([again.find((c: any) => c.id === row.id).undone, again.find((c: any) => c.id === row.id).can_undo], [true, false]);
  // Dani's date needs cover again.
  assert.equal((await get("Fay", "/staff/today")).json.needs.find((n: any) => n.kind === "cover").count, 1);
});

test("a coach asks for time off from My day; the desk answers it from Today, and the change carries the coach's words", async () => {
  const ask = await post("Mo", "/actions/coach.time_off_request/plan", { person_id: people.Mo, from: "2026-12-14", to: "2026-12-14", note: "Family visit" });
  assert.equal(ask.json.status, "awaiting_approval");
  const need = (await get("Fay", "/staff/today")).json.needs.find((n: any) => n.kind === "approvals");
  assert.deepEqual([need.count, need.items[0].ask.id, need.items[0].ask.needed, need.items[0].sub], [1, ask.json.run_id, 1, "Mo"]);
  assert.equal((await post("Fay", `/runs/${ask.json.run_id}/approve`)).status, 200);
  assert.equal((await db.selectFrom("coach_time_off").select("id").where("coach_id", "=", people.Mo!).where("active", "=", true).execute()).length, 1);
  const rows = (await get("Jordan", `/staff/today?since=${encodeURIComponent(at("2026-12-07T09:00:00").toISOString())}`)).json.since.changes;
  assert.equal(rows.find((c: any) => c.id === ask.json.run_id).why, "Family visit");
});

test("My day: the coach's date on now, one tap to say who's here, previewed and undoable like the desk's check-in", async () => {
  clock = at("2026-12-07T10:05:00");
  const d = (await get("Mo", "/staff/my-day")).json;
  assert.deepEqual([d.current.title, d.current.marking.open, d.current.players.map((p: any) => p.name), "pay" in d.current.players[0]], ["Volley drills", true, ["Chen", "Rita"], false]);
  const tap = await change("Mo", "attendance.mark", { session_id: morning, marks: [{ person_id: people.Chen, came: true }] });
  assert.equal(tap.applied.json.undoable, true);
  assert.deepEqual((await get("Mo", "/staff/my-day")).json.current.players.map((p: any) => p.came), [true, null]);
});
