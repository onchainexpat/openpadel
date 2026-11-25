// The demo club (OPENPADEL_DEMO=1): a public look at a busy made-up club, Kestrel Padel, that anyone can open, pick a
// role in and change, with everything back as it was by morning (docs/setup/demo.md). Two things make a server a demo,
// and both must hold: the settings file says so, and the database is one the demo seed built (its mark, demo_club, is
// written by the seed alone: no action, import or app writes it). The server also refuses to start a demo outside
// practice mode or with a live Stripe key anywhere (demoStartProblems), so a real club can't turn it on by mistake and
// a demo database pointed at a real club's settings doesn't start either.
//
// While it's on, what could reach someone real, cost money or lock the next visitor out is closed to everyone, the
// demo owner too (DEMO_CLOSED): the action contract refuses it (actions.ts), and the server's own routes refuse the
// pages around it (apps/server/src/demo.ts). Kumi's own system runs (the seed, the jobs) aren't visitors and aren't refused.
import { sql } from "kysely";
import type { Db, Trx } from "./db.ts";
import { KumiError } from "./errors.ts";
import { setting } from "./settings.ts";

type Env = Record<string, string | undefined>;

/** Who the role pickers sign in as: the seed's own people. */
export interface DemoPeople { owner: string; desk: string; coach: string; members: string[] }
export interface DemoMark { seeded_at: Date; seed: string; people: DemoPeople }

let on = false;
/** Set once at the server's start, after demoStartProblems found nothing (main.ts); tests set it too. */
export function setDemoMode(v: boolean): void { on = v; }
/** Whether this server is the demo club now. */
export const demoMode = (): boolean => on;
/** Whether the settings file asks for the demo (OPENPADEL_DEMO=1). Only the settings file: never the vault or the app. */
export const demoAsked = (env: Env = process.env): boolean => setting("DEMO", env)?.trim() === "1";

/** What's closed in the demo, whoever asks (the demo owner too). Each is refused with "Not in the demo". */
export const DEMO_CLOSED = new Set([
  // The vault and every service's keys (Connectors' Set up, Change, Remove; `openpadel connect --set`).
  "vault.add", "vault.remove", "vault.replace", "vault.service_set", "vault.service_remove",
  // Export and restore: the club's download of everything, and a person's own download.
  "club.export", "privacy.export",
  // Club agents and their keys; plugins installed or given keys; webhooks out.
  "agent.create", "agent.new_token", "agent.update", "agent.revoke",
  "plugin.install", "plugin.configure", "plugin.secret_keep", "plugin.update", "plugin.remove", "plugin.resume", "plugin.pause",
  "webhook.subscribe", "webhook.update", "webhook.test", "webhook.remove", "webhook.pause",
  // Role changes: who is staff, and what a role may do.
  "role.assign", "role.create", "role.remove", "role.retire", "role.update", "role.second_yes", "role.owner_add_by_server",
  // The people import and moving in (no one's real data goes in), and Playtomic's own players and keys.
  "person.import", "move.upload", "move.members", "move.memberships", "move.credit", "move.bookings", "move.programs", "move.source", "move.step",
  "move.switch_at", "move.finish", "move.check", "playtomic.upload", "playtomic.read_players", "playtomic.players_store", "level.import", "credit.bring_in", "membership.bring_in",
  // Signing up, and adding a real address or number to a demo person: nobody's own details go in.
  "person.sign_up", "email.add", "email.change", "phone.confirm",
  // Second steps and sign-in resets: added to a shared demo person, they'd lock the next visitor out.
  "person.passkey_add", "person.passkey_remove", "person.factor_add", "person.factor_codes", "person.factor_remove", "person.reset_sign_in",
  // Going live, and what only a live club does: card payments' account, texting's registration, sending to everyone.
  "club.payment_account_set", "texting.registration_record", "broadcast.send",
  // What would end or hand over the shared club: deleting an account, read-only, moved, leaving, support access.
  "privacy.erase", "club.read_only", "club.moved", "club.moved_host", "club.leaving", "support.grant",
  // Connecting an assistant, and its spending cap (the assistant is off in the demo).
  "assistant.set_cap",
]);

/** The action contract's check (actions.ts): a closed action is refused to every person and agent while the demo is on.
 *  Kumi's own runs (`system`: the seed, the jobs) aren't visitors. */
export function demoGate(name: string, o: { system?: boolean } = {}): void {
  if (on && !o.system && DEMO_CLOSED.has(name)) throw notInDemo();
}
/** The one refusal for everything closed in the demo. */
export const notInDemo = () => new KumiError("error.demo_closed", {}, 403);

/** The demo seed's mark, or null when this database isn't a demo club (or isn't migrated yet). */
export async function demoMark(db: Db | Trx): Promise<DemoMark | null> {
  const r = await db.selectFrom("demo_club").select(["seeded_at", "seed", "people"]).executeTakeFirst()
    .catch((e: { code?: string }) => { if (e?.code === "42P01") return undefined; throw e; });
  return r ? { seeded_at: r.seeded_at, seed: r.seed, people: r.people as unknown as DemoPeople } : null;
}
/** Written by the demo seed only, once it has built the club: what makes this database a demo. */
export async function writeDemoMark(db: Db | Trx, people: DemoPeople, seed: string, now = new Date()): Promise<void> {
  await db.insertInto("demo_club").values({ singleton: true, seeded_at: now, seed, people: JSON.stringify(people) })
    .onConflict((oc) => oc.column("singleton").doUpdateSet({ seeded_at: now, seed, people: JSON.stringify(people) })).execute();
}
/** Whether this person is one of the demo's own (the pickers' people, and the made-up members). */
export async function isDemoPerson(db: Db | Trx, personId: string): Promise<boolean> {
  const m = await demoMark(db);
  if (!m) return false;
  const p = m.people;
  return p.owner === personId || p.desk === personId || p.coach === personId || p.members.includes(personId);
}

const LIVE_STRIPE = /^(sk|rk|pk)_live_/;
/** Why this server can't start as the demo, or null when it can: practice mode on, no live Stripe key in the settings
 *  file or the vault, and the database carries the demo seed's mark. `vault` is the services' settings as the app has
 *  them (serviceEnv); `mark` whether the database is a demo club. Each reason names the condition. */
export function demoStartProblems(o: { env: Env; vault: Env; marked: boolean }): string | null {
  if (setting("PRACTICE", o.env)?.trim() !== "1") return "OPENPADEL_DEMO=1 needs practice mode on (OPENPADEL_PRACTICE=1), so nothing reaches anyone real";
  for (const [where, e] of [["the settings file", o.env], ["the app's settings (the vault)", o.vault]] as const)
    for (const name of ["STRIPE_SECRET_KEY", "STRIPE_PUBLISHABLE_KEY"]) if (LIVE_STRIPE.test(setting(name, e)?.trim() ?? "")) return `OPENPADEL_DEMO=1 refuses a live Stripe key (OPENPADEL_${name} in ${where}): use a test key or none`;
  if (!o.marked) return "OPENPADEL_DEMO=1 needs a demo club's database, and this one isn't (run `openpadel demo seed` on an empty database first)";
  return null;
}

/** The nightly reset, on the club's clock (deploy/kumi-demo-reset.timer runs `openpadel demo reset --scheduled` hourly,
 *  which resets in this hour only). */
export const DEMO_RESET_AT = "04:00";

// ---- Demo sign-in: sessions ----
/** Demo sessions last two hours, at most this many at once (the oldest then signs out). */
export const DEMO_SESSION_MINUTES = 120, DEMO_SESSIONS_MAX = 300;

/** The demo's reset holds this lock (pg advisory lock) while it rebuilds the club: the server's jobs wait it out. */
export const DEMO_RESET_LOCK = 7_011_964_101;
/** Whether a reset is rebuilding the club right now (the jobs skip a round). */
export async function demoResetting(db: Db): Promise<boolean> {
  // One statement, so the lock taken to look is let go on the same connection.
  const r = await sql<{ busy: boolean }>`SELECT CASE WHEN pg_try_advisory_lock_shared(${DEMO_RESET_LOCK}::bigint) THEN NOT pg_advisory_unlock_shared(${DEMO_RESET_LOCK}::bigint) ELSE true END AS busy`.execute(db);
  return Boolean(r.rows[0]?.busy);
}
