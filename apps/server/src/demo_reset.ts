// `openpadel demo reset` (root, on the demo server; docs/setup/demo.md): the demo club rebuilt from nothing, every
// night at DEMO_RESET_AT on the club's clock (deploy/kumi-demo-reset.timer runs it hourly with --scheduled), and after
// each update on a demo server (deploy/ship.sh). No snapshot: the club's data is dropped the way a restore drops it
// (backups.ts, restoreInto), the migrations make the database again, and the demo seed builds today's club through the
// actions. Everyone is signed out with it. It refuses unless the settings file turns the demo on, with all its
// conditions (practice mode, no live Stripe key), and the database already carries the demo seed's mark.
//
// While it runs it holds the reset lock (core's demo.ts): the server's jobs sit the round out, and /health answers as
// ever (it doesn't read the database). A failed rebuild is tried once more; failed twice, the database keeps the mark (so
// the next night, or the maintainer, can reset again) and the failure is told once, as the backups' are (ops job demo_reset).
import { sql } from "kysely";
import { connect, DEMO_RESET_AT, DEMO_RESET_LOCK, demoAsked, demoMark, demoStartProblems, heartbeat, jobFailed, jobWorked, migrate, serviceEnv, writeDemoMark, type Db } from "@kumi/core";
import { seedDemo } from "./demo_seed.ts";
import { lastSlot, clubTimeZone } from "./backups.ts";
import { putSettingsBack, settingsNow } from "./shape.ts";

type Env = Record<string, string | undefined>;

export class DemoResetRefused extends Error {}

/** Whether tonight's reset is due: the club's DEMO_RESET_AT has come since the last one ran. */
export async function demoResetDue(db: Db, now = new Date()): Promise<{ due: boolean; tz: string; slot: Date }> {
  const tz = await clubTimeZone(db);
  const slot = lastSlot(now, tz, { hour: Number(DEMO_RESET_AT.slice(0, 2)) });
  const last = (await heartbeat(db, "demo_reset"))?.last_run_at ?? (await demoMark(db))?.seeded_at ?? null;
  return { due: !last || last < slot, tz, slot };
}

/** Why this database can't be reset, or null: the demo on in the settings file with all its conditions, and the mark. */
export async function demoResetProblem(db: Db, env: Env = process.env): Promise<string | null> {
  if (!demoAsked(env)) return "the demo isn't on: OPENPADEL_DEMO=1 isn't in the settings file, so this database is never reset";
  const marked = Boolean(await demoMark(db));
  return demoStartProblems({ env, vault: await serviceEnv(db, env).catch(() => env), marked });
}

/** Drop the club's data as a restore does, make the database again, and build today's demo club. */
async function rebuild(db: Db, now: Date): Promise<Awaited<ReturnType<typeof seedDemo>>> {
  await sql`DROP SCHEMA IF EXISTS public CASCADE`.execute(db);
  await sql`CREATE SCHEMA public`.execute(db);
  await migrate(db);
  return seedDemo(db, { now });
}

export interface DemoResetResult { ran: boolean; due?: boolean; ms?: number; seedMs?: number; tries?: number; counts?: Record<string, number>; error?: string }

/** The reset. `scheduled`: only when it's due (the hourly timer). Throws DemoResetRefused when it may not run at all. */
export async function demoReset(url: string, o: { now?: Date; scheduled?: boolean; env?: Env; log?: (line: string) => void } = {}): Promise<DemoResetResult> {
  const env = o.env ?? process.env, log = o.log ?? ((l: string) => console.log(l));
  const db = connect(url);
  try {
    const problem = await demoResetProblem(db, env);
    if (problem) throw new DemoResetRefused(problem);
    if (o.scheduled && !(await demoResetDue(db, o.now ?? new Date())).due) return { ran: false, due: false };
    // One reset at a time, and the server's jobs wait: the lock is held on a connection of its own until it's done.
    return await db.connection().execute(async (conn) => {
      const got = await sql<{ ok: boolean }>`SELECT pg_try_advisory_lock(${DEMO_RESET_LOCK}::bigint) AS ok`.execute(conn);
      if (!got.rows[0]?.ok) throw new DemoResetRefused("another demo reset is running");
      const started = Date.now(), now = o.now ?? new Date();
      try {
        // What survives the rebuild: the mark (put back if both tries fail), the last reset's record (so a failure
        // is told once, not every night), and the database's own settings, as a restore keeps them.
        const mark = (await demoMark(db))!, before = await heartbeat(db, "demo_reset"), settings = await settingsNow(db);
        let lastError = "";
        for (let tries = 1; tries <= 2; tries++) {
          try {
            const r = await rebuild(db, now);
            await putSettingsBack(db, settings);
            if (before) await db.insertInto("ops_heartbeat").values({ name: "demo_reset", last_run_at: before.last_run_at, last_ok_at: before.last_ok_at, last_error: before.last_error, details: JSON.stringify(before.details) }).execute();
            const ms = Date.now() - started;
            await jobWorked(db, "demo_reset", { ms, seed_ms: r.ms, tries, counts: r.counts }, new Date());
            log(`demo reset: the club rebuilt in ${(ms / 1000).toFixed(1)} s (the seed ${(r.ms / 1000).toFixed(1)} s${tries > 1 ? ", on the second try" : ""}); everyone signed out`);
            return { ran: true, ms, seedMs: r.ms, tries, counts: r.counts };
          } catch (e) {
            lastError = (e as Error).message.split("\n")[0]!;
            log(`demo reset: try ${tries} failed: ${lastError}`);
          }
        }
        // Both failed: an empty database again, the mark back so it can be reset again, and the failure said once.
        await sql`DROP SCHEMA IF EXISTS public CASCADE`.execute(db);
        await sql`CREATE SCHEMA public`.execute(db);
        await migrate(db);
        await putSettingsBack(db, settings);
        await writeDemoMark(db, mark.people, mark.seed, mark.seeded_at);
        if (before) await db.insertInto("ops_heartbeat").values({ name: "demo_reset", last_run_at: before.last_run_at, last_ok_at: before.last_ok_at, last_error: before.last_error, details: JSON.stringify(before.details) }).execute();
        await jobFailed(db, "demo_reset", lastError, new Date());
        return { ran: true, ms: Date.now() - started, tries: 2, error: lastError };
      } finally {
        await sql`SELECT pg_advisory_unlock(${DEMO_RESET_LOCK}::bigint)`.execute(conn);
      }
    });
  } finally { await db.destroy(); }
}
