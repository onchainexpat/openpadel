// Who can see a member's level (level_privacy.ts), where the members' app and the club's door (/mcp) carry one
// member's level to another: the open matches list and a match's page (players, the teams card with its chances, a
// level's stakes, the host's requests), and the score screen, for each choice; staff and coaches still see it. The
// app runs on a fixed clock.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { freshDb } from "../../../packages/core/test/helpers.ts";
import { run, runAsSystem, uuidv7, type Actor, type Db } from "@kumi/core";
import { makeApp } from "../src/app.ts";
import { MemoryMailer } from "../src/mailer.ts";

const BASE = "https://club.example.test", MCP = `${BASE}/mcp`, CLIENT = "test-client", TZ = "America/Los_Angeles";
const NOW = new Date("2026-10-27T16:00:00Z");
let db: Db, drop: () => Promise<void>, app: ReturnType<typeof makeApp>, owner: Actor, court: string, match: string;
const mailer = new MemoryMailer(), cookies: Record<string, string> = {}, people: Record<string, string> = {};
const as = (name: string): Actor => ({ personId: people[name]!, via: "test", lang: "en" });
const opts = { now: NOW };
const get = async (path: string, who: string) => { const r = await app.request(`${BASE}${path}`, { headers: { cookie: cookies[who]! } }); return { status: r.status, json: await r.json() as any }; };
async function signIn(email: string) {
  await app.request(`${BASE}/auth/email/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  const code = mailer.last(email)!.text.match(/\b(\d{6})\b/)![1]!;
  cookies[email.split("@")[0]!] = (await app.request(`${BASE}/auth/email/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, code }) })).headers.get("set-cookie")!.split(";")[0]!;
}
const sha = (v: string) => createHash("sha256").update(v).digest("hex");
/** A bearer token for this person's own assistant connection. */
async function tokenFor(personId: string) {
  const grant = uuidv7(), access = randomBytes(24).toString("hex");
  await db.insertInto("oauth_grant").values({ id: grant, person_id: personId, client_id: CLIENT, scopes: ["kumi"], revoked_at: null, weekly_cap_cents: 0 }).execute();
  await db.insertInto("oauth_token").values({ token_hash: sha(access), kind: "access", grant_id: grant, family: grant, resource: MCP, expires_at: new Date(NOW.getTime() + 3600_000), used_at: null, revoked_at: null }).execute();
  return access;
}
async function call(token: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const r = await app.request(MCP, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  const b = await r.json() as any;
  if (b.error || b.result.isError) return { error: b.error?.message ?? b.result.content[0].text };
  return JSON.parse(b.result.content[0].text);
}
const join = async (who: string, booking: string) => {
  const r = (await run(db, "booking.join", { booking_id: booking, person_id: people[who] }, as(who), opts)).result as { payment_id: string };
  await runAsSystem(db, "payment.settle", { payment_id: r.payment_id, outcome: "succeeded" }, "test", opts);
};
const shownTo = (who: string, to: string) => run(db, "level.shown_to", { person_id: people[who], shown_to: to }, as(who), opts);
const hal = (m: any) => m.players.find((p: any) => p.name === "Hal");

before(async () => {
  ({ db, drop } = await freshDb());
  const s = await runAsSystem(db, "club.setup", { name: "Kestrel Padel", time_zone: TZ, owner_email: "robin@example.test", owner_name: "Robin Hale" }, "setup");
  owner = { personId: (s.result as any).owner_person_id, via: "test", lang: "en" };
  app = makeApp({ db, mailer, publicUrl: BASE, secureCookies: false, now: () => NOW });
  await db.insertInto("oauth_client").values({ client_id: CLIENT, kind: "registered", name: "An assistant", redirect_uris: ["https://a.example.test/cb"], auth_method: "none", secret_hash: null, metadata: null }).execute();
  const loc = ((await run(db, "location.create", { name: "Eastside", time_zone: TZ }, owner, opts)).result as any).location_id;
  court = ((await run(db, "court.create", { location_id: loc, name: "Court 2" }, owner, opts)).result as any).court_id;
  await run(db, "hours.set", { location_id: loc, days: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "07:00", closes: "23:00" })) }, owner, opts);
  await run(db, "price.rule_set", { location_id: loc, name: "Standard", cents_per_hour: 4000 }, owner, opts);
  await run(db, "club.update", { court_bookings: true }, owner, opts);
  for (const [name, level] of [["Hal", 3.5], ["Ann", 3.4], ["Ben", 3.6], ["Cy", 3.3], ["Dee", 3.5], ["Kim", 4.4]] as const) {
    people[name] = ((await run(db, "person.create", { display_name: name, email: `${name.toLowerCase()}@example.test` }, owner, opts)).result as any).person_id;
    await run(db, "level.set", { person_id: people[name], level, reason: "Starting level" }, owner, opts);
    await signIn(`${name.toLowerCase()}@example.test`);
  }
  await run(db, "role.assign", { person_id: people.Kim, role: "coach" }, owner, opts);
  // Hal opens a match on Friday 30 October; Ann joins.
  const r = (await run(db, "booking.request", { court_id: court, starts_at: new Date("2026-10-30T18:00:00-07:00").toISOString(), minutes: 90, pay: "split", person_id: people.Hal,
    open: { level_min: 3, level_max: 4, rated: true } }, as("Hal"), opts)).result as { booking_id: string; payment_id: string };
  await runAsSystem(db, "payment.settle", { payment_id: r.payment_id, outcome: "succeeded" }, "test", opts);
  match = r.booking_id;
  await join("Ann", match);
});
after(async () => drop());

test("club members (as it always was): everyone signed in sees each player's level", async () => {
  const [m] = (await get("/open-matches", "ben")).json;
  assert.equal(m.id, match);
  assert.deepEqual([hal(m).level, hal(m).level_hidden], [3.5, undefined]);
  assert.equal((await get("/my/level", "hal")).json.shown_to, "club");
});

test("players in my games: those in a game with them see it, anyone else reads it hidden, staff and coaches always", async () => {
  await shownTo("Hal", "players");
  assert.equal((await get("/my/level", "hal")).json.shown_to, "players");
  const ben = hal((await get("/open-matches", "ben")).json[0]);
  assert.deepEqual([ben.level, ben.level_hidden], [null, true]);
  assert.equal(hal((await get(`/matches/${match}`, "ann")).json).level, 3.5);   // in the match with him
  assert.equal(hal((await get(`/matches/${match}`, "kim")).json).level, 3.5);   // a coach
  assert.equal(hal((await get(`/matches/${match}`, "hal")).json).level, 3.5);   // his own
  // The door, for Ben's own assistant: the same.
  const viaDoor = (await call(await tokenFor(people.Ben!), "open_matches"))[0];
  assert.deepEqual([hal(viaDoor).level, hal(viaDoor).level_hidden], [null, true]);
  const kimDoor = (await call(await tokenFor(people.Kim!), "open_matches"))[0];
  assert.equal(hal(kimDoor).level, 3.5);
});

test("the teams card with one level hidden: names and the other levels, no chances and no stakes", async () => {
  // Ben makes the third; with a place left, the card shows the teams if Dee joins, and Dee would be in it with Hal.
  await join("Ben", match);
  const dee = (await get(`/matches/${match}`, "dee")).json;
  assert.ok(dee.match_teams, "three in and a place: the teams if I join");
  const sides = [...dee.match_teams.fair.a, ...dee.match_teams.fair.b];
  assert.deepEqual(sides.find((p: any) => p.name === "Hal").level, null);
  assert.equal(sides.find((p: any) => p.name === "Hal").level_hidden, true);
  assert.equal(sides.find((p: any) => p.name === "Ann").level, 3.4);
  assert.deepEqual([dee.match_teams.fair.a_chance, dee.match_teams.joined.b_chance, dee.stakes], [null, null, null]);
  // Dee joins, making four; Ben is in it with Hal: he sees all of it.
  await join("Dee", match);
  const ben = (await get(`/matches/${match}`, "ben")).json;
  assert.equal([...ben.match_teams.fair.a, ...ben.match_teams.fair.b].find((p: any) => p.name === "Hal").level, 3.5);
  assert.ok(Number.isInteger(ben.match_teams.fair.a_chance));
  assert.ok(ben.stakes);
});

test("only me: nobody else but staff and coaches, through the app and the door", async () => {
  await shownTo("Hal", "me");
  for (const who of ["ann", "ben", "dee"]) assert.equal(hal((await get(`/matches/${match}`, who)).json).level_hidden, true, who);
  assert.equal(hal((await get(`/matches/${match}`, "kim")).json).level, 3.5);
  assert.equal(hal((await call(await tokenFor(people.Ann!), "open_matches"))[0]).level, null);
  // The host's requests: Cy, outside a narrower match's band, hides hers; the host reads it hidden.
  await shownTo("Cy", "me");
  const r = (await run(db, "booking.request", { court_id: court, starts_at: new Date("2026-10-31T18:00:00-07:00").toISOString(), minutes: 90, pay: "split", person_id: people.Ann,
    open: { level_min: 3.4, level_max: 4, rated: true } }, as("Ann"), opts)).result as { booking_id: string; payment_id: string };
  await runAsSystem(db, "payment.settle", { payment_id: r.payment_id, outcome: "succeeded" }, "test", opts);
  await run(db, "booking.ask", { booking_id: r.booking_id, person_id: people.Cy, note: "Free that night" }, as("Cy"), opts);
  const [req] = (await get(`/matches/${r.booking_id}`, "ann")).json.requests;
  assert.deepEqual([req.display_name, req.level, req.level_hidden], ["Cy", null, true]);
  await shownTo("Hal", "club"); await shownTo("Cy", "club");
});

test("the score screen: the four and the organiser only; levels after it counts, hidden as chosen", async () => {
  const after = new Date("2026-10-30T21:00:00-07:00");
  const at = makeApp({ db, mailer, publicUrl: BASE, secureCookies: false, now: () => after });
  const score = async (who: string) => { const r = await at.request(`${BASE}/matches/${match}/score`, { headers: { cookie: cookies[who]! } }); return { status: r.status, json: await r.json() as any }; };
  assert.equal((await score("kim")).status, 404);   // not in it: as if there were nothing
  const s = (await score("ann")).json;
  assert.deepEqual([s.court, s.rated, s.can_enter, s.result], ["Court 2", true, true, null]);
  const partner = s.teams.a.find((p: string) => p !== people.Ann);
  await run(db, "result.enter", { booking_id: match, person_id: people.Ann, partner_id: partner, sets: [{ us: 6, them: 1 }, { us: 6, them: 2 }] }, as("Ann"), { now: after });
  const g = await db.selectFrom("game").select("id").where("booking_id", "=", match).executeTakeFirstOrThrow();
  const other = (await db.selectFrom("game_side").select("person_id").where("game_id", "=", g.id).where("side", "=", "b").executeTakeFirstOrThrow()).person_id;
  const otherName = Object.entries(people).find(([, id]) => id === other)![0];
  await run(db, "result.confirm", { game_id: g.id, person_id: other }, as(otherName), { now: new Date(after.getTime() + 3600_000) });
  await shownTo("Hal", "me");
  const done = (await score("ann")).json.result;
  assert.equal(done.status, "confirmed");
  const halMove = done.levels.find((l: any) => l.person_id === people.Hal);
  assert.deepEqual([halMove.hidden, halMove.before, halMove.after], [true, null, null]);
  assert.ok(done.levels.filter((l: any) => l.person_id !== people.Hal).every((l: any) => !l.hidden && l.after !== null));
  // The match page's score card points here.
  assert.equal((await get(`/matches/${match}`, "ann")).json.result.status, "confirmed");
  await shownTo("Hal", "club");
});
