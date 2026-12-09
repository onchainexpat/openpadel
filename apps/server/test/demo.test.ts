// The demo club (OPENPADEL_DEMO=1; core's demo.ts and the server's demo.ts, demo_reset.ts): it starts only in practice
// mode, with no live Stripe key, on a database the demo seed marked, and says which condition failed; what's closed is
// refused to everyone, the demo owner too; the pickers sign in with one click only with the demo on and only as the
// demo's own people, with the second step waived for them alone; sessions are capped and last two hours; the reset
// refuses a database without the mark; /club, /health and doctor say demo; and with it on nothing leaves the server.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { sql } from "kysely";
import { freshDb } from "../../../packages/core/test/helpers.ts";
import { actions, DEMO_CLOSED, demoMark, demoStartProblems, plan, run, runAsSystem, setDemoMode, type Db } from "@kumi/core";
import { en, es } from "@kumi/i18n";
import { makeApp } from "../src/app.ts";
import { MemoryMailer } from "../src/mailer.ts";
import { demoClosedPath, startDemoSession } from "../src/demo.ts";
import { demoReset, DemoResetRefused, demoResetDue } from "../src/demo_reset.ts";
import { seedDemo } from "../src/demo_seed.ts";
import { doctor } from "../src/doctor.ts";
import { RateLimiter } from "../src/limits.ts";

const ADMIN = process.env.KUMI_TEST_ADMIN_URL ?? "postgres://postgres@127.0.0.1:55432/postgres";
const urlOf = async (db: Db) => ADMIN.replace(/\/[^/]*$/, `/${(await sql<{ d: string }>`SELECT current_database() AS d`.execute(db)).rows[0]!.d}`);
const DEMO_ENV = { OPENPADEL_DEMO: "1", OPENPADEL_PRACTICE: "1" };
const json = { "content-type": "application/json" };

let demo: { db: Db; drop: () => Promise<void> }, plain: { db: Db; drop: () => Promise<void> };
let people: Awaited<ReturnType<typeof seedDemo>>["people"];
const mailer = new MemoryMailer();
const appOf = (db: Db, o: { now?: () => Date } = {}) => makeApp({ db, mailer, mailReach: "log", secureCookies: false, publicUrl: "https://staff.kestrel.test", memberUrl: "https://kestrel.test",
  demoSignupUrl: "https://kumi.example.com/start", ...(o.now ? { now: o.now } : {}) });
const pick = async (app: ReturnType<typeof makeApp>, body: unknown) => app.request("/auth/demo", { method: "POST", headers: json, body: JSON.stringify(body) });
const cookieOf = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]!;

before(async () => {
  // Two steps as a club has them by default, and asked at every sign-in: the demo's waiver is what lets a pick in.
  [demo, plain] = await Promise.all([freshDb({ twoFactor: true }), freshDb({ twoFactor: true })]);
  ({ people } = await seedDemo(demo.db));
  await runAsSystem(plain.db, "club.setup", { name: "Kestrel Padel", time_zone: "America/Los_Angeles", owner_email: "robin@kestrel.test", owner_name: "Robin Hale" }, "setup");
});
after(async () => { setDemoMode(false); await Promise.all([demo?.drop(), plain?.drop()]); });

test("the demo starts only in practice mode, with no live Stripe key anywhere, on a database the seed marked: each says which", () => {
  assert.equal(demoStartProblems({ env: DEMO_ENV, vault: {}, marked: true }), null);
  assert.match(demoStartProblems({ env: { OPENPADEL_DEMO: "1" }, vault: {}, marked: true })!, /practice mode on \(OPENPADEL_PRACTICE=1\)/);
  assert.match(demoStartProblems({ env: { ...DEMO_ENV, OPENPADEL_STRIPE_SECRET_KEY: "sk_live_abc" }, vault: {}, marked: true })!, /live Stripe key \(OPENPADEL_STRIPE_SECRET_KEY in the settings file\)/);
  assert.match(demoStartProblems({ env: DEMO_ENV, vault: { OPENPADEL_STRIPE_SECRET_KEY: "rk_live_abc" }, marked: true })!, /in the app's settings \(the vault\)/);
  assert.match(demoStartProblems({ env: DEMO_ENV, vault: { OPENPADEL_STRIPE_PUBLISHABLE_KEY: "pk_live_abc" }, marked: true })!, /OPENPADEL_STRIPE_PUBLISHABLE_KEY/);
  assert.equal(demoStartProblems({ env: { ...DEMO_ENV, OPENPADEL_STRIPE_SECRET_KEY: "sk_test_abc" }, vault: {}, marked: true }), null, "a test key is fine");
  assert.match(demoStartProblems({ env: DEMO_ENV, vault: {}, marked: false })!, /needs a demo club's database/);
});

test("the server refuses to start as the demo when a condition fails, and names it", async () => {
  const main = new URL("../src/main.ts", import.meta.url).pathname, url = await urlOf(plain.db), demoUrl = await urlOf(demo.db);
  const start = (env: Record<string, string>, dbUrl = url) => spawnSync(process.execPath, [main], { env: { PATH: process.env.PATH!, DATABASE_URL: dbUrl, OPENPADEL_PORT: "0", ...env }, encoding: "utf8", timeout: 60_000 });
  const noPractice = start({ OPENPADEL_DEMO: "1" }, demoUrl);
  assert.equal(noPractice.status, 1); assert.match(noPractice.stderr, /needs practice mode on/);
  const live = start({ ...DEMO_ENV, OPENPADEL_STRIPE_SECRET_KEY: "sk_live_xyz" }, demoUrl);
  assert.equal(live.status, 1); assert.match(live.stderr, /refuses a live Stripe key/);
  const unmarked = start(DEMO_ENV);
  assert.equal(unmarked.status, 1); assert.match(unmarked.stderr, /needs a demo club's database, and this one isn't/);
});

test("on a demo server, the command line closes what the apps close: keys, export, restore, imports", async () => {
  const cli = new URL("../src/cli.ts", import.meta.url).pathname, url = await urlOf(demo.db);
  for (const argv of [["export"], ["restore", "x.dump", "--yes"], ["connect", "stripe", "--set", "secret_key", "--from-stdin"], ["import", "members", "x.csv"], ["owner", "add", "a@kestrel.test", "--yes"], ["setup", "apply"]]) {
    const r = spawnSync(process.execPath, [cli, ...argv], { env: { PATH: process.env.PATH!, DATABASE_URL: url, ...DEMO_ENV }, encoding: "utf8", input: "", timeout: 60_000 });
    assert.equal(r.status, 2, argv.join(" ")); assert.match(r.stderr, /^Not in the demo\./, argv.join(" "));
  }
});

test("everything on the closed list is refused with \"Not in the demo\", to the demo owner too; with the demo off it's the usual rules", async () => {
  setDemoMode(true);
  const owner = { personId: people.owner, via: "web", lang: "en" as const, auth: "demo" as const };
  const known = new Map(actions().map((a) => [a.name, a]));
  for (const name of DEMO_CLOSED) {
    assert.ok(known.has(name), `${name} is an action`);
    // Kumi's own (internal) ones aren't offered to anyone in the first place; the demo closes them for its own code too.
    if (known.get(name)!.internal) { await assert.rejects(plan(demo.db, name, {}, owner)); await assert.rejects(plan(demo.db, name, {}, owner, { internal: true }), (e: { code?: string }) => e.code === "error.demo_closed", name); continue; }
    await assert.rejects(plan(demo.db, name, {}, owner), (e: { code?: string; status?: number }) => e.code === "error.demo_closed" && e.status === 403, name);
  }
  // Through the apps the same: an action's preview, and the routes around what's closed.
  const app = appOf(demo.db), cookie = cookieOf(await pick(app, { role: "owner" }));
  const r = await app.request("/actions/vault.service_set/plan", { method: "POST", headers: { cookie, ...json }, body: JSON.stringify({ service: "stripe", values: {} }) });
  assert.equal(r.status, 403);
  const b = await r.json() as { error: string; message: string };
  assert.equal(b.error, "error.demo_closed"); assert.match(b.message, /^Not in the demo\./);
  const es403 = await app.request("/staff/vault", { headers: { cookie, "accept-language": "es" } });
  assert.equal(es403.status, 403);
  for (const [method, path] of [["GET", "/staff/vault"], ["POST", "/staff/connectors/stripe/stage"], ["POST", "/staff/export/x"], ["POST", "/mcp"], ["POST", "/oauth/device_authorization"],
    ["GET", "/oauth/authorize"], ["POST", "/auth/sign-up"], ["POST", "/my/email/start"], ["POST", "/my/phone/start"], ["POST", "/my/push"], ["POST", "/assistant/turn"], ["GET", "/my/privacy/export/x"]] as const) {
    assert.ok(demoClosedPath(method, path), path);
    const res = await app.request(path, { method, headers: { cookie, ...json }, ...(method === "POST" ? { body: "{}" } : {}) });
    assert.equal(res.status, 403, path);
    // The assistant's sign-in pages are a browser's, so they say it as a page; the rest answer the apps in JSON.
    if ((res.headers.get("content-type") ?? "").startsWith("text/html")) assert.match(await res.text(), /Not in the demo\./, path);
    else assert.equal((await res.json() as { error: string }).error, "error.demo_closed", path);
  }
  // A change that isn't closed still works for the demo owner, a strong one too, with no second step.
  const changed = await run(demo.db, "club.update", { brand_colour: "#1f6f5c" }, owner);
  assert.equal(changed.status, "planned");
  setDemoMode(false);
  await assert.rejects(plan(demo.db, "vault.service_set", {}, owner), (e: { code?: string }) => e.code !== "error.demo_closed");
  assert.notEqual((await (await appOf(demo.db).request("/auth/sign-up", { method: "POST", headers: json, body: "{}" })).json() as { error: string }).error, "error.demo_closed");
});

test("a pick signs in with one click, only with the demo on and only as the demo's own people; the second step isn't waived for anyone else", async () => {
  setDemoMode(true);
  const app = appOf(demo.db);
  const offered = await (await app.request("/auth/demo")).json() as { staff: { role: string; name: string }[]; members: { id: string; name: string }[] };
  assert.deepEqual(offered.staff.map((s) => s.role), ["owner", "desk", "coach"]);
  assert.ok(offered.staff.every((s) => s.name));
  assert.deepEqual(offered.members.map((m) => m.id), people.members);
  for (const [role, id] of [["owner", people.owner], ["desk", people.desk], ["coach", people.coach]] as const) {
    const r = await pick(app, { role });
    assert.equal(r.status, 200, role);
    const me = await (await app.request("/me", { headers: { cookie: cookieOf(r) } })).json() as { person: { id: string }; gate: string | null; signed_in_with: string };
    assert.equal(me.person.id, id); assert.equal(me.gate, null, `${role}: no second step`); assert.equal(me.signed_in_with, "demo");
  }
  const member = await pick(app, { role: "member", member_id: people.members[1] });
  assert.equal((await (await app.request("/me", { headers: { cookie: cookieOf(member) } })).json() as { person: { id: string } }).person.id, people.members[1]);
  // Nobody else: a member who isn't a pick, or anyone at all by id.
  const other = (await demo.db.selectFrom("person").select("id").where("id", "not in", [people.owner, people.desk, people.coach, ...people.members]).executeTakeFirstOrThrow()).id;
  assert.equal((await pick(app, { role: "member", member_id: other })).status, 403);
  assert.equal((await pick(app, { role: "manager" })).status, 400);
  // The demo owner signing in by email code isn't waived: the club's rule still asks them a second step.
  const t = "plain-code-session-token";
  await demo.db.insertInto("web_session").values({ token_hash: createHash("sha256").update(t).digest("hex"), person_id: people.owner, expires_at: new Date(Date.now() + 864e5), last_seen_at: null, user_agent: null, revoked_at: null, method: "email_code" }).execute();
  const viaCode = await (await app.request("/me", { headers: { cookie: `kumi_session=${t}` } })).json() as { gate: string | null };
  assert.equal(viaCode.gate, "setup", "an emailed code still owes the second step, demo or not");
  // A demo session of someone who isn't the demo's own counts for nothing.
  const forged = await startDemoSession(demo.db, other, null);
  assert.equal((await app.request("/me", { headers: { cookie: `kumi_session=${forged}` } })).status, 401);
  // With the demo off: no pickers, and the demo sessions already made count for nothing.
  const kept = cookieOf(await pick(app, { role: "owner" }));
  setDemoMode(false);
  assert.equal((await app.request("/auth/demo")).status, 404);
  assert.equal((await pick(app, { role: "owner" })).status, 404);
  assert.equal((await app.request("/me", { headers: { cookie: kept } })).status, 401);
  await assert.rejects(startDemoSession(demo.db, people.owner, null));
  // And on a club that isn't the demo, with the demo on (a test can't start one, but the routes must hold): no one to pick.
  setDemoMode(true);
  assert.equal((await appOf(plain.db).request("/auth/demo")).status, 404);
  assert.equal((await pick(appOf(plain.db), { role: "owner" })).status, 403);
  setDemoMode(false);
});

test("demo sessions are capped (the oldest end first), last two hours, and sign-ins are limited per address", async () => {
  setDemoMode(true);
  const t0 = new Date();
  const a = await startDemoSession(demo.db, people.owner, null, t0, 2);
  const b = await startDemoSession(demo.db, people.owner, null, new Date(t0.getTime() + 1000), 2);
  const c = await startDemoSession(demo.db, people.owner, null, new Date(t0.getTime() + 2000), 2);
  const at = (ms: number) => appOf(demo.db, { now: () => new Date(t0.getTime() + ms) });
  assert.equal((await at(3000).request("/me", { headers: { cookie: `kumi_session=${a}` } })).status, 401, "the oldest ended");
  for (const tok of [b, c]) assert.equal((await at(3000).request("/me", { headers: { cookie: `kumi_session=${tok}` } })).status, 200);
  assert.equal((await at(121 * 60_000).request("/me", { headers: { cookie: `kumi_session=${c}` } })).status, 401, "two hours on, it's over");
  const limiter = new RateLimiter(2, 60_000);
  const { demoRoutes } = await import("../src/demo.ts");
  const routes = demoRoutes({ db: demo.db, now: () => new Date(), ip: () => "203.0.113.9", signIn: () => {}, limiter });
  routes.onError((e, c) => c.json({ error: (e as { code?: string }).code }, ((e as { status?: number }).status ?? 500) as 400));
  for (let i = 0; i < 2; i++) assert.equal((await routes.request("/auth/demo", { method: "POST", headers: json, body: JSON.stringify({ role: "desk" }) })).status, 200);
  const third = await routes.request("/auth/demo", { method: "POST", headers: json, body: JSON.stringify({ role: "desk" }) });
  assert.equal(third.status, 429);
  setDemoMode(false);
});

test("/club and /health say demo, with the bar's link and the reset's time; nothing when it's off; no demo page is indexed", async () => {
  setDemoMode(true);
  const app = appOf(demo.db);
  const club = await (await app.request("/club")).json() as Record<string, unknown>;
  assert.equal(club.demo, true); assert.equal(club.demo_signup_url, "https://kumi.example.com/start"); assert.equal(club.demo_resets_at, "04:00");
  const health = await app.request("/health");
  assert.equal((await health.json() as { demo?: boolean }).demo, true);
  assert.equal(health.headers.get("x-robots-tag"), "noindex");
  assert.equal(await (await app.request("/robots.txt")).text(), "User-agent: *\nDisallow: /\n");
  // Getting started isn't on the demo owner's Today: the demo is set up, and visitors couldn't finish what's left.
  const owner = cookieOf(await pick(app, { role: "owner" }));
  const today = await (await app.request("/staff/today", { headers: { cookie: owner } })).json() as { getting_started: unknown };
  assert.equal(today.getting_started, null);
  setDemoMode(false);
  // A club's own server: its members' app can be listed, its staff app can't.
  const robots = async (host: string) => (await appOf(demo.db).request("/robots.txt", { headers: { host } })).text();
  assert.equal(await robots("kestrel.test"), "User-agent: *\nDisallow:\n");
  assert.equal(await robots("staff.kestrel.test"), "User-agent: *\nDisallow: /\n");
  const off = await (await app.request("/club")).json() as Record<string, unknown>;
  assert.equal(off.demo, undefined); assert.equal((await (await app.request("/health")).json() as { demo?: boolean }).demo, undefined);
});

test("doctor's demo line: ok when on with its conditions, a failure naming the one missing, off on a demo database without the setting", async () => {
  const line = async (db: Db, env: Record<string, string>) => (await doctor(db, env)).find((c) => c.id === "demo");
  const on = (await line(demo.db, DEMO_ENV))!;
  assert.equal(on.state, "ok"); assert.match(on.text.en, /^Demo: on\. This is the demo club/); assert.match(on.text.es, /^Demo: encendida\./);
  const noPractice = (await line(demo.db, { OPENPADEL_DEMO: "1" }))!;
  assert.equal(noPractice.state, "fail"); assert.match(noPractice.text.en, /practice mode on/);
  assert.equal((await line(demo.db, {}))!.state, "off");
  assert.equal((await line(plain.db, DEMO_ENV))!.state, "fail");
  assert.equal(await line(plain.db, {}), undefined, "a club that isn't the demo has no demo line");
  for (const text of [on, noPractice].flatMap((c) => [c.text.en, c.text.es])) assert.ok(!text.includes("—"));
});

test("the reset refuses without the demo on or without the mark; on the demo it rebuilds today's club and signs everyone out", async () => {
  const plainUrl = await urlOf(plain.db), demoUrl = await urlOf(demo.db);
  await assert.rejects(demoReset(plainUrl, { env: DEMO_ENV, log: () => {} }), (e) => e instanceof DemoResetRefused && /needs a demo club's database/.test(e.message));
  await assert.rejects(demoReset(demoUrl, { env: { OPENPADEL_PRACTICE: "1" }, log: () => {} }), (e) => e instanceof DemoResetRefused && /the demo isn't on/.test(e.message));
  await assert.rejects(demoReset(demoUrl, { env: { ...DEMO_ENV, OPENPADEL_STRIPE_SECRET_KEY: "sk_live_q" }, log: () => {} }), DemoResetRefused);
  assert.ok(await plain.db.selectFrom("club").select("name").executeTakeFirst(), "the club that isn't the demo is untouched");
  setDemoMode(true);
  await startDemoSession(demo.db, people.owner, null);
  setDemoMode(false);
  const lines: string[] = [];
  const r = await demoReset(demoUrl, { env: DEMO_ENV, log: (l) => lines.push(l) });
  assert.equal(r.ran, true); assert.equal(r.error, undefined, lines.join("\n"));
  assert.ok(r.ms! < 120_000, `the reset took ${r.ms} ms`);
  assert.match(lines.join("\n"), /demo reset: the club rebuilt in [\d.]+ s/);
  const mark = (await demoMark(demo.db))!;
  assert.ok(mark.people.owner); assert.notEqual(mark.people.owner, people.owner, "a new club, with new people");
  assert.equal(Number((await demo.db.selectFrom("web_session").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n), 0, "everyone is signed out");
  const hb = await demo.db.selectFrom("ops_heartbeat").selectAll().where("name", "=", "demo_reset").executeTakeFirstOrThrow();
  assert.ok(hb.last_ok_at); assert.equal(hb.last_error, null);
  assert.equal((await demoResetDue(demo.db)).due, false, "just reset: not due again until 4:00 comes round");
  people = mark.people;
});

test("with the demo on, nothing leaves the server: email only to the log, no texts, no assistant, no payments' service", async () => {
  const main = new URL("../src/main.ts", import.meta.url).pathname, url = await urlOf(demo.db);
  const child = spawn(process.execPath, [main], { env: { PATH: process.env.PATH!, DATABASE_URL: url, OPENPADEL_PORT: "0", ...DEMO_ENV,
    // Every service set up, as a club in practice would have it: the demo must still send nothing.
    OPENPADEL_RESEND_API_KEY: "re_test_demo", OPENPADEL_MAIL_FROM: "Kestrel Padel <hello@kestrel.test>", OPENPADEL_MAIL_TEST_TO: "owner@kestrel.test",
    OPENPADEL_TWILIO_ACCOUNT_SID: "AC00000000000000000000000000000000", OPENPADEL_TWILIO_AUTH_TOKEN: "0123456789abcdef0123456789abcdef", OPENPADEL_TWILIO_FROM: "+15005550006", OPENPADEL_SMS_TEST_TO: "+15005550006",
    OPENPADEL_ANTHROPIC_API_KEY: "sk-ant-demo", OPENPADEL_STRIPE_SECRET_KEY: "sk_test_demo" } });
  let log = "";
  child.stdout.on("data", (d) => { log += d; }); child.stderr.on("data", (d) => { log += d; });
  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => { clearInterval(tick); reject(new Error(`no start:\n${log}`)); }, 45_000);
      const tick = setInterval(() => { if (/kumi server on/.test(log)) { clearTimeout(t); clearInterval(tick); resolve(); } }, 100);
      child.once("exit", () => { clearTimeout(t); clearInterval(tick); reject(new Error(`it stopped:\n${log}`)); });
    });
    // One round of the jobs: the seed's messages are due.
    await new Promise((r) => setTimeout(r, 4000));
    assert.match(log, /demo: on/);
    assert.match(log, /texts: off in the demo/);
    assert.doesNotMatch(log, /email: resend from/, "no email service");
    assert.match(log, /email: only to the server's log in the demo/);
    assert.doesNotMatch(log, /payments: stripe/, "no card payments' service, not even in test mode");
    assert.doesNotMatch(log, /ask openpadel: on|ask the club: answered by/, "no AI model");
    assert.doesNotMatch(log, /texts: twilio/);
  } finally { child.kill("SIGTERM"); }
});

test("the demo's words are in both languages, with no em dash", () => {
  const keys = Object.keys(en).filter((k) => k.startsWith("doctor.demo.") || k.startsWith("cli.demo_") || k === "error.demo_closed" || k === "ops.job_demo_reset");
  assert.ok(keys.length >= 9);
  for (const k of keys) {
    const e = (en as Record<string, unknown>)[k] as string, s = (es as Record<string, unknown>)[k] as string;
    assert.ok(e && s, k); assert.ok(!e.includes("—") && !s.includes("—"), k);
    for (const word of ["pista", "apuntarse", "plaza", "añadir", "caducar", "importe", "Hecho"]) assert.ok(!s.includes(word), `${k}: ${word}`);
  }
});
