// The demo club's doors on the server (OPENPADEL_DEMO=1; core's demo.ts has the mark, the start-up conditions and the
// actions it closes). Here: the role pickers' sign-in (one click, no code, no second step, for the demo's own people
// only), its limits (sign-ins per address, live sessions at most DEMO_SESSIONS_MAX, each two hours), and the routes
// around what's closed, refused with the same "Not in the demo" as the actions: the vault and the services' keys,
// export, the assistant's connections (/mcp and its sign-in, device login), sign-up and adding someone's own address
// or number, a person's download, a real device's notifications, and Ask (it costs money per visitor).
import { createHash, randomBytes } from "node:crypto";
import { Hono, type Context } from "hono";
import * as z from "zod/mini";
import { DEMO_SESSION_MINUTES, DEMO_SESSIONS_MAX, demoMark, demoMode, KumiError, notInDemo, type Db } from "@kumi/core";
import { networkOf, RateLimiter } from "./limits.ts";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");

/** Closed while the demo is on, by method and path: refused before any route runs (app.ts). */
const CLOSED: Array<[method: string | null, path: RegExp]> = [
  // The vault, and each service's keys from its Connectors card or the owner's command line (`openpadel connect`).
  [null, /^\/staff\/vault(\/|$)/], ["POST", /^\/staff\/connectors\//], [null, /^\/staff\/connectors\/link\//], [null, /^\/mcp\/connect(\/|$)/],
  // Export: the club's download of everything, and a person's own.
  [null, /^\/staff\/export(\/|$)/], [null, /^\/my\/privacy\/export(\/|$)/],
  // Assistants and agents connecting: the MCP door, its sign-in and consent, device login, new clients.
  [null, /^\/mcp$/], [null, /^\/oauth\//],
  // Ask (the hosted assistant): it costs money per visitor, so it's off in the demo.
  ["POST", /^\/assistant\//],
  // Joining, and adding a real address or number to a demo person (theirs, or a member's at the desk).
  ["POST", /^\/auth\/sign-up$/], ["POST", /^\/my\/(email|phone)\/start$/], ["POST", /^\/staff\/people\/[^/]+\/email\/start$/],
  // A real device's notifications.
  ["POST", /^\/my\/push$/],
];
export function demoClosedPath(method: string, path: string): boolean {
  return CLOSED.some(([m, p]) => (m === null || m === method) && p.test(path));
}

export type DemoRole = "owner" | "desk" | "coach" | "member";
const Pick = z.object({ role: z.enum(["owner", "desk", "coach", "member"]), member_id: z.optional(z.string().check(z.maxLength(64))) });

/** Whom a pick signs in as: one of the seed's own people, never anyone else. Null when it isn't one of theirs. */
export async function demoPerson(db: Db, role: DemoRole, memberId?: string): Promise<string | null> {
  const m = await demoMark(db);
  if (!m) return null;
  if (role === "member") return memberId && m.people.members.includes(memberId) ? memberId : (memberId ? null : m.people.members[0] ?? null);
  return m.people[role] ?? null;
}

/** A demo session: two hours, and at most DEMO_SESSIONS_MAX live at once (the oldest end first). Only for the demo's own
 *  people, only while the demo is on; its method says demo, so it counts for nothing once the demo is off (app.ts). */
export async function startDemoSession(db: Db, personId: string, userAgent: string | null, now = new Date(), max = DEMO_SESSIONS_MAX): Promise<string> {
  if (!demoMode()) throw new KumiError("error.not_found", { thing: { en: "page", es: "la página" } }, 404);
  const token = randomBytes(32).toString("base64url");
  await db.transaction().execute(async (trx) => {
    await trx.insertInto("web_session").values({ token_hash: sha(token), person_id: personId, expires_at: new Date(now.getTime() + DEMO_SESSION_MINUTES * 60_000),
      last_seen_at: now, user_agent: userAgent?.slice(0, 300) ?? null, revoked_at: null, method: "demo", second_step_owed: false }).execute();
    // Over the cap: the oldest live demo sessions end, so the newest visitors always get in.
    const live = await trx.selectFrom("web_session").select(["token_hash"]).where("method", "=", "demo").where("revoked_at", "is", null).where("expires_at", ">", now)
      .orderBy("created_at", "desc").orderBy("token_hash").offset(max).limit(10_000).execute();
    if (live.length) await trx.updateTable("web_session").set({ revoked_at: now }).where("token_hash", "in", live.map((s) => s.token_hash)).execute();
  });
  return token;
}

export interface DemoDeps { db: Db; now: () => Date; ip: (c: Context<any>) => string | null; signIn: (c: Context<any>, token: string) => void;
  /** Sign-ins per address (an IPv6 /64 counts as one): 20 in 15 minutes unless a test says otherwise. */ limiter?: RateLimiter }

export function demoRoutes(deps: DemoDeps) {
  const app = new Hono();
  const { db } = deps;
  const limiter = deps.limiter ?? new RateLimiter(20, 15 * 60_000);
  const off = () => new KumiError("error.not_found", { thing: { en: "page", es: "la página" } }, 404);
  // Who the pickers offer: the owner, the desk and a coach, and a few made-up members, by name.
  app.get("/auth/demo", async (c) => {
    if (!demoMode()) throw off();
    const m = await demoMark(db);
    if (!m) throw off();
    const ids = [m.people.owner, m.people.desk, m.people.coach, ...m.people.members];
    const names = new Map((await db.selectFrom("person").select(["id", "display_name"]).where("id", "in", ids).execute()).map((p) => [p.id, p.display_name]));
    return c.json({
      staff: (["owner", "desk", "coach"] as const).map((role) => ({ role, name: names.get(m.people[role]) ?? "" })),
      members: m.people.members.filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id)! })),
    });
  });
  app.post("/auth/demo", async (c) => {
    if (!demoMode()) throw off();
    const ip = deps.ip(c);
    if (ip && !limiter.take(networkOf(ip), deps.now().getTime())) throw new KumiError("error.too_many_requests", {}, 429);
    const parsed = z.safeParse(Pick, await c.req.json().catch(() => ({})));
    if (!parsed.success) throw new KumiError("error.invalid_input", { details: "role" }, 400);
    const id = await demoPerson(db, parsed.data.role, parsed.data.member_id);
    if (!id) throw notInDemo();
    deps.signIn(c, await startDemoSession(db, id, c.req.header("user-agent") ?? null, deps.now()));
    return c.json({ signed_in: true });
  });
  return app;
}
