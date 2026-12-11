// Who can see a member's level: their own choice. Every member of the club (as it always was), only the people they
// play with, or nobody but them. Staff and the club's coaches always see it (they set teams and run levels), and so
// does a parent for a junior they manage. It changes what one member is shown of another, never what's worked out:
// fit tags, open matches' bands, fair teams and odds all use the real level, and a response that would let someone
// work a hidden level out (odds over four where one is hidden, a level's stakes) leaves that part out instead.
import { sql } from "kysely";
import * as z from "zod/mini";
import { both, type Key, type Text } from "@kumi/i18n";
import { defineAction, readRow } from "./actions.ts";
import type { Db, Trx } from "./db.ts";
import { KumiError } from "./errors.ts";
import { managersOf } from "./households.ts";
import { grantsFor, specificity, type Asker, type GrantRow } from "./permissions.ts";

export const LEVEL_SHOWN_TO = ["club", "players", "me"] as const;
export type LevelShownTo = typeof LEVEL_SHOWN_TO[number];

/** Whether someone reads every level as the club does: a role that may set anyone's level (owners, managers, the
 *  desk, coaches), never through a connection held to a member's reach (Asker.memberOnly). */
export async function readsEveryLevel(db: Db | Trx, asker: Asker): Promise<boolean> {
  if (!asker.personId) return true;   // the club itself (jobs, setup)
  const byRole = new Map<string, GrantRow[]>();
  for (const g of await grantsFor(db, asker.personId, Boolean(asker.memberOnly))) byRole.set(g.role_id, [...(byRole.get(g.role_id) ?? []), g]);
  // As permissions.ts reads a role: its most specific grant for the action decides.
  return [...byRole.values()].some((gs) => {
    const g = gs.filter((x) => specificity(x.pattern, "level.set") >= 0).sort((a, b) => specificity(b.pattern, "level.set") - specificity(a.pattern, "level.set"))[0];
    return Boolean(g) && g!.mode !== "no" && g!.rows_scope === "any";
  });
}

/** Of `ids`, the people whose level `viewer` may not see. Empty for staff and the club itself (viewer null). */
export async function hiddenLevels(db: Db | Trx, viewer: Asker | string | null, ids: (string | null | undefined)[]): Promise<Set<string>> {
  const asker: Asker = typeof viewer === "string" || viewer === null ? { personId: viewer } : viewer;
  const others = [...new Set(ids.filter((x): x is string => Boolean(x) && x !== asker.personId))];
  if (!others.length || !asker.personId) return new Set();
  const kept = await db.selectFrom("person").select(["id", "level_shown_to"]).where("id", "in", others).where("level_shown_to", "!=", "club").execute();
  if (!kept.length || await readsEveryLevel(db, asker)) return new Set();
  const me = asker.personId, hidden = new Set<string>();
  // Played with, or in a game with: a booking both are on (a court's players, an open match), a scored game both
  // are in (a night's rounds too), or a league or tournament match between their pairs (or the same pair).
  const playersOnly = kept.filter((k) => k.level_shown_to === "players").map((k) => k.id);
  const together = new Set<string>();
  if (playersOnly.length) {
    const rows = await sql<{ id: string }>`
      SELECT DISTINCT other.person_id AS id FROM booking_player mine JOIN booking_player other ON other.booking_id = mine.booking_id
        WHERE mine.person_id = ${me} AND other.person_id = ANY(${playersOnly}::uuid[]) AND mine.removed_at IS NULL AND other.removed_at IS NULL
      UNION
      SELECT DISTINCT other.person_id FROM game_side mine JOIN game_side other ON other.game_id = mine.game_id
        WHERE mine.person_id = ${me} AND other.person_id = ANY(${playersOnly}::uuid[])
      UNION
      SELECT DISTINCT x.p FROM fixture f
        JOIN pair_entry ea ON ea.id = f.entry_a JOIN pair_entry eb ON eb.id = f.entry_b
        CROSS JOIN LATERAL (VALUES (ea.person_a), (ea.person_b), (eb.person_a), (eb.person_b)) AS x(p)
        WHERE ${me} IN (ea.person_a, ea.person_b, eb.person_a, eb.person_b) AND x.p = ANY(${playersOnly}::uuid[])
      UNION
      SELECT CASE WHEN person_a = ${me} THEN person_b ELSE person_a END FROM pair_entry
        WHERE ${me} IN (person_a, person_b) AND status = 'entered' AND (person_a = ANY(${playersOnly}::uuid[]) OR person_b = ANY(${playersOnly}::uuid[]))`.execute(db);
    for (const r of rows.rows) together.add(r.id);
  }
  for (const k of kept) {
    if (k.level_shown_to === "players" && together.has(k.id)) continue;
    if ((await managersOf(db, k.id)).includes(me)) continue;   // a parent, for a junior they manage
    hidden.add(k.id);
  }
  return hidden;
}

/** "Level hidden", in both languages, where a hidden level would have gone in words. */
export const LEVEL_HIDDEN: () => Text = () => both("level.hidden");

/** A member's own choice of who sees their level. Theirs alone: staff can't make it for them. */
export const levelShownTo = defineAction({
  name: "level.shown_to", version: 1, clubWide: true,
  input: z.object({ person_id: z.uuid(), shown_to: z.enum(LEVEL_SHOWN_TO) }),
  owners: async (_db, i) => [i.person_id],
  async plan(ctx, i) {
    if (ctx.actor.personId !== i.person_id) throw new KumiError("error.level_shown_to_own", {}, 403);
    const { row, read } = await readRow(ctx.db, "person", i.person_id, "thing.person");
    if (row.level_shown_to === i.shown_to) throw new KumiError("error.nothing_changed");
    return { title: both("action.level.shown_to"), summary: both("plan.level.shown_to", { who: both(`level.shown_to.${i.shown_to}` as Key), was: both(`level.shown_to.${row.level_shown_to as LevelShownTo}` as Key) }),
      reads: [read], ownerIds: [i.person_id], undo: { kind: "reversible" } };
  },
  async apply(ctx, i) {
    await ctx.update("person", i.person_id, { level_shown_to: i.shown_to });
    return null;
  },
});
