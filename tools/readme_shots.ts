// Makes the README's pictures (docs/images/): the screens of the demo club, Kestrel Padel, the hero (the staff app on
// a laptop with the members' app on a phone in front), the social preview, and the command line. Run after a release
// whose screens changed:
//
//   docker run -d --rm --name readme-pg -p 127.0.0.1:55503:5432 -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17.9-alpine
//   docker exec readme-pg createdb -U postgres readme
//   DATABASE_URL=postgres://postgres@127.0.0.1:55503/readme node tools/readme_shots.ts
//
// It seeds the demo club into that empty database (`openpadel demo seed`), builds both apps, runs the server with the
// demo on (so the role pickers sign in without codes; nothing is sent or charged) and takes each screen in a headless
// Chromium (playwright-core: `npx playwright-core install chromium` once). The demo's bar is hidden in the pictures
// only, by the capture's own style: the apps are unchanged. `--reuse` keeps a database it seeded before, `--no-build`
// keeps the apps' last build, `--only=name,...` takes just those pictures, and `--site=<folder>` also writes the
// kumi.club page's WebP copies into <folder>/assets/img. Every picture is English, light, at twice
// the pixels, and made smaller after (pngquant when it's installed).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import http from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { extname, join } from "node:path";
import pg from "pg";
import { sql } from "kysely";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

const ROOT = new URL("..", import.meta.url).pathname;
const OUT = join(ROOT, "docs/images");
const DB = process.env.DATABASE_URL;
const args = process.argv.slice(2);
const only = (args.find((a) => a.startsWith("--only="))?.slice(7).split(",") ?? []).filter(Boolean);
const want = (name: string) => only.length === 0 || only.includes(name);
if (!DB) { console.error("DATABASE_URL: an empty database for the demo club (see the top of this file)"); process.exit(2); }
mkdirSync(OUT, { recursive: true });

const children: ChildProcess[] = [];
const stop = () => { for (const c of children) c.kill("SIGTERM"); };
process.on("exit", stop);

function sh(cmd: string, argv: string[], env: Record<string, string> = {}): string {
  const r = spawnSync(cmd, argv, { cwd: ROOT, env: { ...process.env, ...env }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout;
}
async function freePort(): Promise<number> {
  return await new Promise((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => ok(p)); }); });
}

// ---- 1. The demo club, in its own database ----
async function clubThere(): Promise<boolean> {
  const c = new pg.Client({ connectionString: DB }); await c.connect();
  try { return ((await c.query("select to_regclass('public.club') is not null as t")).rows[0].t) && (await c.query("select 1 from club")).rowCount! > 0; }
  finally { await c.end(); }
}
if (await clubThere()) {
  if (!args.includes("--reuse")) { console.error("that database already has a club: give an empty one, or --reuse to keep the demo club seeded before"); process.exit(2); }
  console.log("seed: reusing the demo club already there");
} else {
  console.log("seed: the demo club (about 20 seconds)");
  sh("node", ["apps/server/src/cli.ts", "demo", "seed"], { DATABASE_URL: DB });
}

// ---- 2. The apps, built as a club's server serves them ----
if (!args.includes("--no-build")) {
  for (const w of ["@kumi/manager", "@kumi/member"]) { console.log(`build: ${w}`); sh("npm", ["run", "build", "-w", w]); }
}

// ---- 3. The command line: the real `openpadel` commands, signed in as the desk by a device code, against the club
// served in this process (the demo is off here: the demo closes device sign-in to visitors). The desk, not the owner:
// an owner's connection needs a second step first. Its words go into the terminal picture below.
type Said = { cmd: string; out: string };
async function commandLine(): Promise<Said[]> {
  const { connect } = await import("@kumi/core");
  const { makeApp } = await import("../apps/server/src/app.ts");
  const { MemoryMailer } = await import("../apps/server/src/mailer.ts");
  const { remoteMain } = await import("../apps/server/src/cli_remote.ts");
  const { Store } = await import("../apps/server/src/cli_store.ts");
  const BASE = "https://staff.kestrelpadel.example";
  const db = connect(DB);
  const mailer = new MemoryMailer();
  const app = makeApp({ db, mailer, publicUrl: BASE, secureCookies: false });
  const dir = mkdtempSync(join(tmpdir(), "readme-cli-"));
  try {
    const desk = (await db.selectFrom("demo_club").innerJoin("person", (j) => j.on(sql<boolean>`person.id = (demo_club.people->>'desk')::uuid`)).select("person.email").executeTakeFirstOrThrow()).email!;
    const req = (path: string, init: RequestInit = {}) => app.request(path.startsWith("http") ? path : `${BASE}${path}`, init);
    const form = (o: Record<string, string>, cookie?: string) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(o).toString() });
    const store = new Store(dir, false);
    const kumi = async (...argv: string[]) => {
      const out: string[] = [];
      await remoteMain(argv, { fetch: async (u, init) => req(String(u), init as RequestInit), store, out: (s) => out.push(s), err: (s) => out.push(s),
        sleep: async () => {}, now: () => Date.now(), hostname: "desk-laptop", env: { LANG: "en_US.UTF-8", COLUMNS: "96" }, openBrowser: null });
      return out.join("\n");
    };
    // Signing in: the link and code, the desk allowing it on the club's page (an emailed code, then the consent).
    const start = JSON.parse((await kumi("login", BASE, "--device", "--no-wait", "--json")).split("\n").filter((l) => l.startsWith("{")).at(-1)!);
    const link = new URL(start.link);
    await req(`${link.pathname}${link.search}`);
    await req("/oauth/sign-in", form({ back: start.link, email: desk }));
    const code = mailer.last(desk)!.text.match(/\b(\d{6})\b/)![1]!;
    const cookie = (await req("/oauth/sign-in", form({ back: start.link, email: desk, code }))).headers.get("set-cookie")!.split(";")[0]!;
    const page = await (await req("/oauth/device", form({ code: start.code }, cookie))).text();
    const id = page.match(/name="req" value="([^"]+)"/)?.[1], dcode = page.match(/name="code" value="([^"]+)"/)?.[1];
    if (!id || !dcode) throw new Error(`the device page didn't offer a consent: ${page.slice(0, 400)}`);
    await req("/oauth/device/decide", form({ code: dcode, req: id, decision: "allow", cap: "0" }, cookie));
    await kumi("login", BASE, "--device");
    const said: Said[] = [];
    const show = async (argv: string[], o: { lines?: number; shown?: string } = {}) => {
      const out = await kumi(...argv);
      const quoted = argv.map((a) => (/[\s"]/.test(a) ? `"${a}"` : a)).join(" ");
      said.push({ cmd: `openpadel ${o.shown ?? quoted}${o.lines ? ` | head -${o.lines}` : ""}`, out: o.lines ? out.split("\n").slice(0, o.lines).join("\n") : out });
      return out;
    };
    // The desk's agent: who it is, then a change: a paid court tomorrow cancelled, previewed, then confirmed.
    await show(["whoami"]);
    const b = await sql<{ id: string }>`select b.id from booking b join court_time ct on ct.booking_id = b.id join booking_player bp on bp.booking_id = b.id
      join payment p on p.booking_player_id = bp.id and p.status = 'succeeded'
      where b.status = 'confirmed' and b.kind = 'court' and lower(ct.during) > now() + interval '1 day' order by lower(ct.during), b.code limit 1`.execute(db);
    const preview = await show(["booking", "cancel", "--booking-id", b.rows[0]!.id, "--reason", "Asked at the desk"]);
    const runId = preview.match(/openpadel confirm ([0-9a-f-]{36})/)?.[1];
    if (!runId) throw new Error(`no preview to confirm: ${preview}`);
    await show(["confirm", runId]);
    return said;
  } finally { rmSync(dir, { recursive: true, force: true }); await db.destroy(); }
}

const said = want("terminal") ? await commandLine() : [];

// The coach's My day shows only what's left of today, so what it shows depends on the hour the script runs. To show
// the same thing at any hour, the demo coach gets a lesson starting soon (the first player pays the whole), with three players and one checked in at the
// desk: through the actions, as the owner (the coach's hours, the whole day) and the desk (the lesson, the check-in).
async function coachSoon(): Promise<void> {
  const { connect, run } = await import("@kumi/core");
  const db = connect(DB);
  try {
    const mark = await db.selectFrom("demo_club").select("people").executeTakeFirstOrThrow();
    const people = mark.people as { owner: string; desk: string; coach: string; members: string[] };
    const loc = (await db.selectFrom("location").select("id").orderBy("name").executeTakeFirstOrThrow()).id;
    const as = (personId: string) => ({ personId, via: "readme_shots", lang: "en" as const, auth: "system" as const });
    const ok = async (name: string, input: unknown, personId: string) => {
      const r = await run(db, name, input, as(personId));
      if (r.status !== "planned") throw new Error(`${name} waits for approval (${r.status})`);
      return r.result as any;
    };
    await ok("coach.set_hours", { person_id: people.coach, location_id: loc, stretches: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, starts: "00:00", ends: "24:00" })) }, people.owner);
    const players = people.members.slice(0, 3);
    const soon = Math.ceil(Date.now() / 300_000) * 300_000;
    for (const minutes of [10, 15, 20, 25, 30, 40, 50, 60]) {
      try {
        const r = await ok("booking.create_lesson", { coach_id: people.coach, starts_at: new Date(soon + minutes * 60_000).toISOString(), minutes: 60, location_id: loc, pay: "whole",
          places: players.map((person_id, n) => (n === 0 ? { person_id, paid: true } : { person_id })), paid_method: "terminal" }, people.desk);
        const seat = await db.selectFrom("booking_player").select("id").where("booking_id", "=", r.booking_id).where("person_id", "=", players[1]!).executeTakeFirst();
        if (seat) await ok("booking.check_in", { booking_id: r.booking_id, booking_player_ids: [seat.id] }, people.desk);
        console.log(`coach: a lesson for the demo coach in ${minutes} minutes`);
        return;
      } catch (e) { if (minutes === 60) console.warn(`coach: no lesson soon (${(e as Error).message}); My day shows what's left of today`); }
    }
  } finally { await db.destroy(); }
}
if (want("coach-day") && !args.includes("--reuse")) await coachSoon();
if (args.includes("--print-cli")) { for (const x of said) console.log(`$ ${x.cmd}\n${x.out}\n`); process.exit(0); }

// ---- 4. The server, with the demo on, and each app's files in front of it as Caddy does ----
const apiPort = await freePort(), staffPort = await freePort(), memberPort = await freePort();
const STAFF = `http://127.0.0.1:${staffPort}`, MEMBER = `http://127.0.0.1:${memberPort}`;
const server = spawn("node", ["apps/server/src/main.ts"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, DATABASE_URL: DB, PORT: String(apiPort), OPENPADEL_PUBLIC_URL: STAFF, OPENPADEL_MEMBER_URL: MEMBER, OPENPADEL_DEMO: "1", OPENPADEL_PRACTICE: "1" } });
children.push(server);
let serverLog = "";
server.stdout!.on("data", (d) => { serverLog += d; }); server.stderr!.on("data", (d) => { serverLog += d; });
server.on("exit", (code) => { if (code) { console.error(serverLog); process.exit(1); } });

const API = /^\/(auth|me|my|club|actions|runs|staff|oauth|\.well-known|mcp|health|open-programs|payments|webhooks|manifest|availability|booking-options|quote|bookings|membership-plans|open-matches|matches|public|calendar|unsubscribe|assistant|plugins|dev|robots\.txt)(\/|\?|$)/;
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2" };
function front(dist: string, port: number, staff: boolean) {
  http.createServer((req, res) => {
    const path = req.url!.split("?")[0]!;
    // The staff app's own pages share a name with the API's (/payments, /plugins): the API is what's under them (Caddyfile).
    const page = staff && (path === "/payments" || path === "/plugins");
    if (API.test(path) && !page) {
      const p = http.request({ host: "127.0.0.1", port: apiPort, path: req.url, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode!, r.headers); r.pipe(res); });
      p.on("error", () => { res.writeHead(502); res.end(); }); req.pipe(p); return;
    }
    let f = join(dist, path);
    try { if (!statSync(f).isFile()) throw 0; } catch { f = join(dist, "index.html"); }
    res.writeHead(200, { "content-type": TYPES[extname(f)] ?? "application/octet-stream" }); res.end(readFileSync(f));
  }).listen(port, "127.0.0.1");
}
front(join(ROOT, "apps/manager/dist"), staffPort, true);
front(join(ROOT, "apps/member/dist"), memberPort, false);
for (let i = 0; ; i++) {
  try { if ((await fetch(`http://127.0.0.1:${apiPort}/health`)).ok) break; } catch { /* not yet */ }
  if (i > 120) { console.error(serverLog); throw new Error("the server didn't start"); }
  await new Promise((r) => setTimeout(r, 250));
}
console.log(`server: ${STAFF} (staff), ${MEMBER} (members)`);

// ---- 5. The pictures ----
const HIDE_DEMO = ".demo-bar { display: none !important; }";
const browser: Browser = await chromium.launch();
async function signedIn(app: "staff" | "member", role: "owner" | "desk" | "coach" | "member", size: { width: number; height: number }): Promise<{ ctx: BrowserContext; page: Page; base: string }> {
  const phone = size.width < 600;
  const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 2, colorScheme: "light", locale: "en-US", isMobile: phone, hasTouch: phone, reducedMotion: "reduce" });
  await ctx.addInitScript(`addEventListener("DOMContentLoaded", () => { const s = document.createElement("style"); s.textContent = ${JSON.stringify(HIDE_DEMO)}; document.head.append(s); });`);
  const base = app === "staff" ? STAFF : MEMBER;
  const r = await ctx.request.post(`${base}/auth/demo`, { data: { role } });   // the demo's role picker: no code, no second step
  if (!r.ok()) throw new Error(await r.text());
  return { ctx, page: await ctx.newPage(), base };
}
async function settle(page: Page, ms = 2500) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(ms);
}
// The pictures as taken, before they're made smaller: a folder outside the repo (.raw here only when exploring).
const raw = args.some((a) => a.startsWith("--explore=")) ? join(OUT, ".raw") : mkdtempSync(join(tmpdir(), "readme-shots-"));
mkdirSync(raw, { recursive: true });
async function snap(page: Page, name: string, o: { full?: boolean; clip?: { x: number; y: number; width: number; height: number } } = {}) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (over) console.warn(`${name}: the page scrolls sideways`);
  await page.screenshot({ path: join(raw, `${name}.png`), fullPage: o.full ?? false, ...(o.clip ? { clip: o.clip } : {}) });
  console.log(`shot: ${name}`);
}

// Exploring: `--explore=/path,/path` takes each staff path as the owner (m:/path the members' app, c:/path the coach on a
// phone) into .raw/explore-*.
const explore = args.find((a) => a.startsWith("--explore="))?.slice(10).split(",");
if (explore) {
  const s = await signedIn("staff", "owner", { width: 1280, height: 800 });
  const m = await signedIn("member", "member", { width: 390, height: 844 });
  const c = await signedIn("staff", "coach", { width: 390, height: 844 });
  for (const p of explore) {
    const [x, path] = p.startsWith("m:") ? [m, p.slice(2)] : p.startsWith("c:") ? [c, p.slice(2)] : [s, p];
    await x.page.goto(x.base + path); await settle(x.page);
    await snap(x.page, `explore${path.replace(/[^a-z0-9]+/gi, "-")}${x === m ? "-m" : x === c ? "-c" : ""}`, { full: true });
  }
  await browser.close(); stop(); process.exit(0);
}

const WEB = { width: 1280, height: 800 }, PHONE = { width: 390, height: 844 };
/** Each screen: which app, as whom, how wide, where, and anything to do before the picture. */
const SCREENS: { name: string; app: "staff" | "member"; role: "owner" | "desk" | "coach" | "member"; size: { width: number; height: number }; path: string; then?: (p: Page) => Promise<void> }[] = [
  { name: "staff-today", app: "staff", role: "owner", size: WEB, path: "/today" },
  { name: "staff-schedule", app: "staff", role: "owner", size: WEB, path: "/" },
  // A payment taken at the desk: the preview sheet, before anything changes.
  { name: "staff-preview", app: "staff", role: "owner", size: WEB, path: "/payments", then: async (p) => {
    await p.getByRole("button", { name: "Record payment" }).first().click(); await settle(p, 800);
    await p.getByRole("button", { name: "Record payment" }).first().click(); await settle(p, 1500);   // the row's own form: now the preview
  } },
  { name: "staff-phone", app: "staff", role: "owner", size: PHONE, path: "/today" },
  { name: "member-home", app: "member", role: "member", size: PHONE, path: "/" },
  { name: "member-book", app: "member", role: "member", size: PHONE, path: "/book" },
  { name: "member-play", app: "member", role: "member", size: PHONE, path: "/play" },
  // The coach's own day on a phone (0.11.0), with the lesson coachSoon made. Today above is 0.11.0's Today too: the
  // courts right now and the needs acted on in place are its first screen.
  { name: "coach-day", app: "staff", role: "coach", size: PHONE, path: "/my-day" },
];
for (const x of SCREENS) {
  // The hero and the social preview are made from Today and the members' home, so those are taken for them too.
  if (!want(x.name) && !((want("hero") || want("social")) && (x.name === "staff-today" || x.name === "member-home"))) continue;
  const s = await signedIn(x.app, x.role, x.size);
  await s.page.goto(s.base + x.path); await settle(s.page);
  if (x.then) await x.then(s.page);
  await snap(s.page, x.name);
  await s.ctx.close();
}

// ---- 6. Made from the shots: the terminal, the hero and the social preview, each a small page drawn in the browser ----
const dataUrl = (name: string) => `data:image/png;base64,${readFileSync(join(raw, `${name}.png`)).toString("base64")}`;
const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
async function draw(name: string, html: string, size: { width: number; height: number }, scale = 2) {
  const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: scale, colorScheme: "light" });
  const page = await ctx.newPage();
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box;margin:0}body{width:${size.width}px;height:${size.height}px;overflow:hidden;font-family:"Noto Sans","DejaVu Sans",system-ui,sans-serif}</style>${html}`);
  await page.waitForTimeout(300);
  await page.locator("#shot").screenshot({ path: join(raw, `${name}.png`), omitBackground: true });
  await ctx.close();
  console.log(`drawn: ${name}`);
}

/** The terminal: each command and what it said, in a plain window. Ids are shortened to fit; the words are as said. */
if (want("terminal")) {
  const short = (x: string) => x.replace(/\b([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "$1...");
  const body = said.map((x) => `<div class="cmd"><span class="ps">$</span> ${esc(short(x.cmd))}</div><div class="out">${esc(short(x.out))}</div>`).join("");
  await draw("terminal", `<style>
    body{background:#fff}
    #shot{width:880px;background:#14201d;border-radius:12px;overflow:hidden}
    .bar{height:34px;background:#1f2d29;display:flex;align-items:center;gap:8px;padding:0 14px;position:relative}
    .bar i{width:12px;height:12px;border-radius:50%;background:#3d504a;display:block}
    .bar span{position:absolute;left:0;right:0;text-align:center;color:#8fa59f;font:13px "DejaVu Sans Mono",monospace}
    pre{padding:18px 22px 22px;font:14px/22px "DejaVu Sans Mono",monospace;white-space:pre-wrap;word-break:break-word}
    .cmd{color:#fff;margin-top:14px}.cmd:first-child{margin-top:0}.ps{color:#6fd3b0}
    .out{color:#b5c7c1}
  </style><div id="shot"><div class="bar"><i></i><i></i><i></i><span>openpadel, as the desk</span></div><pre>${body}</pre></div>`, { width: 880, height: 900 });
}

/** A laptop around the staff app, the members' app on a phone in front of it. `w` is the laptop screen's width. */
const devices = (w: number) => {
  const lh = Math.round(w * 800 / 1280), pw = Math.round(w * 0.25), ph = Math.round(pw * 844 / 390);
  return `<style>
    .stage{position:relative;width:${w + 28 + pw * 0.6}px;height:${lh + 32 + 22 + ph * 0.18}px}
    .laptop{position:absolute;left:${w * 0.045}px;top:0;width:${w + 28}px}
    .screen{background:#1b1f1e;border-radius:${w * 0.02}px ${w * 0.02}px 0 0;padding:14px 14px 18px}
    .screen img{display:block;width:${w}px;height:${lh}px;border-radius:3px}
    .base{height:22px;background:linear-gradient(#dfe4e2,#b4bcb9);border-radius:0 0 ${w * 0.03}px ${w * 0.03}px;margin:0 -${w * 0.045}px;box-shadow:0 18px 30px -16px rgba(20,40,34,.4)}
    .phone{position:absolute;right:0;bottom:0;width:${pw + 18}px;background:#1b1f1e;border-radius:${pw * 0.15}px;padding:9px;box-shadow:0 26px 50px -16px rgba(20,40,34,.5)}
    .phone img{display:block;width:${pw}px;height:${ph}px;border-radius:${pw * 0.11}px}
  </style><div class="stage"><div class="laptop"><div class="screen"><img src="${dataUrl("staff-today")}"></div><div class="base"></div></div>
    <div class="phone"><img src="${dataUrl("member-home")}"></div></div>`;
};
if (want("hero")) {
  await draw("hero", `<style>body{background:#fff}#shot{display:inline-block;padding:40px 56px 44px;background:#e9f0ed;border-radius:18px}</style><div id="shot">${devices(960)}</div>`, { width: 1400, height: 1000 }, 1.5);
}
if (want("social")) {
  // GitHub's social preview: 1280 by 640, the name and one line on the left, the hero on the right.
  await draw("social", `<style>
    #shot{position:relative;width:1280px;height:640px;background:#0f5a4f;color:#fff;overflow:hidden}
    .txt{position:absolute;left:64px;top:0;bottom:0;width:440px;display:flex;flex-direction:column;justify-content:center}
    h1{font-size:72px;letter-spacing:-1px;font-weight:700}
    p{font-size:28px;line-height:1.3;margin-top:18px;color:#d5ebe5}
    .art{position:absolute;left:520px;top:118px;transform:scale(.62);transform-origin:0 0}
  </style><div id="shot"><div class="txt"><h1>openPadel</h1><p>Free and open source software that runs a padel club.</p></div><div class="art">${devices(1000)}</div></div>`, { width: 1280, height: 640 }, 1);
}

// ---- The kumi.club page's pictures (`--site=<the site's folder>`): WebP at the sizes its index.html asks for, encoded
// by the browser itself (no image library), and the hero with a clear background for the page's green ----
const site = args.find((a) => a.startsWith("--site="))?.slice(7);
if (site) {
  // The hero as the page lays it out: 1808 by 1170, the devices at the bottom, nothing behind them.
  await draw("hero-clear", `<style>body{background:transparent}#shot{width:1205px;height:780px;display:flex;align-items:flex-end;justify-content:center;padding-bottom:12px}</style><div id="shot">${devices(950)}</div>`, { width: 1205, height: 780 }, 1.5);
  const SITE_IMAGES: [string, number[]][] = [["hero-clear", [900, 1400, 1808]], ["staff-schedule", [800, 1280, 1920]],
    ["member-book", [390, 780]], ["member-play", [390, 780]], ["staff-phone", [390, 780]], ["coach-day", [390, 780]]];
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  for (const [name, widths] of SITE_IMAGES) {
    try { statSync(join(raw, `${name}.png`)); } catch { console.warn(`site: no ${name} taken this run, left as it was`); continue; }
    for (const w of widths) {
      // Quality 0.8: what the page's first pictures were made with.
      const b64 = await page.evaluate(async ([src, w]) => {
        const img = new Image(); img.src = src as string; await img.decode();
        const h = Math.round(img.naturalHeight * (w as number) / img.naturalWidth), c = document.createElement("canvas"); c.width = w as number; c.height = h;
        const g = c.getContext("2d")!; g.imageSmoothingQuality = "high"; g.drawImage(img, 0, 0, w as number, h);
        return c.toDataURL("image/webp", 0.8).split(",")[1]!;
      }, [dataUrl(name), w] as const);
      const file = join(site, "assets/img", `${name === "hero-clear" ? "hero" : name}-${w}.webp`);
      writeFileSync(file, Buffer.from(b64, "base64"));
      console.log(`site: ${file} ${(statSync(file).size / 1024).toFixed(0)} kB`);
    }
  }
  await ctx.close();
}
await browser.close();

// ---- 7. Smaller files: pngquant when it's on the PATH (high quality: text must stay sharp), else as taken ----
const quant = spawnSync("pngquant", ["--version"]).status === 0;
if (!quant) console.warn("pngquant isn't installed: the pictures are kept as taken (bigger files)");
for (const name of [...SCREENS.map((x) => x.name), "terminal", "hero", "social"]) {
  const from = join(raw, `${name}.png`), to = join(OUT, `${name}.png`);
  if (!want(name)) continue;
  try { statSync(from); } catch { continue; }
  if (!quant || spawnSync("pngquant", ["--quality=70-95", "--speed=1", "--strip", "--force", "--output", to, from]).status !== 0) copyFileSync(from, to);
  console.log(`docs/images/${name}.png ${(statSync(to).size / 1024).toFixed(0)} kB`);
}
if (site && want("social")) { copyFileSync(join(OUT, "social.png"), join(site, "assets/img/social.png")); console.log("site: social.png"); }
if (!explore) rmSync(raw, { recursive: true, force: true });
stop(); process.exit(0);
