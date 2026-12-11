// The series editor (the WebSeries board): a clinic or course's own page, in sections. What it changes beyond the
// actions it already had (programs.ts, programming.ts): the level band, a backup coach (the first one suggested to cover
// a date its coach is off, coach_day.ts), the booking rules (series_rules.ts enforces them), and Duplicate: a draft copy
// with the same settings and the next run of dates, nobody signed up.
import { sql } from "kysely";
import * as z from "zod/mini";
import { both, dateTime, type Key, type Text } from "@kumi/i18n";
import { defineAction, readRow } from "./actions.ts";
import type { Db, Trx } from "./db.ts";
import { KumiError } from "./errors.ts";
import { uuidv7 } from "./ids.ts";
import { atLocal, localParts } from "./clock.ts";
import { textOf } from "./club_text.ts";
import { isCoach } from "./lessons.ts";
import { clashList, dateClashes, type Clash } from "./program_clashes.ts";
import { clubTz, join2 } from "./programs.ts";
import { bandText } from "./series_rules.ts";

const when = (d: Date, tz: string): Text => ({ en: dateTime(d, "en", tz), es: dateTime(d, "es", tz) });
const nameOf = (p: Record<string, any>) => textOf(p.name, p.translations, "name");
const notCancelled = (p: Record<string, any>) => { if (p.status === "cancelled") throw new KumiError("error.program_cancelled", { name: nameOf(p) }); };
const level = z.nullable(z.number().check(z.minimum(0.5), z.maximum(7)));

/** Who a series is for: a level band, or every level. Players already in keep their places either way. */
export const programSetLevel = defineAction({
  name: "program.set_level", version: 1,
  input: z.object({ program_id: z.uuid(), level_min: level, level_max: level }),
  async plan(ctx, i) {
    const { row: p, read } = await readRow(ctx.db, "program", i.program_id, "thing.program");
    notCancelled(p);
    if ((i.level_min === null) !== (i.level_max === null)) throw new KumiError("error.band_both");
    if (i.level_min !== null && i.level_max !== null && i.level_max < i.level_min) throw new KumiError("error.bad_band");
    const same = (a: string | null, b: number | null) => (a === null ? b === null : b !== null && Number(a) === b);
    if (same(p.level_min, i.level_min) && same(p.level_max, i.level_max)) throw new KumiError("error.nothing_changed");
    let summary = i.level_min === null ? both("plan.program.level_open", { name: nameOf(p) }) : both("plan.program.set_level", { name: nameOf(p), band: bandText(i.level_min, i.level_max!) });
    // Who's in already and outside the new band keeps their place: said, so nobody is surprised.
    if (i.level_min !== null) {
      const outside = await ctx.db.selectFrom("enrolment").leftJoin("rating", (j) => j.onRef("rating.person_id", "=", "enrolment.person_id").on("rating.sport", "=", "padel"))
        .select("enrolment.person_id").distinct().where("enrolment.program_id", "=", p.id).where("enrolment.status", "=", "booked")
        .where((eb) => eb.or([eb("rating.level", "is", null), eb("rating.level", "<", String(i.level_min)), eb("rating.level", ">", String(i.level_max))])).execute();
      if (outside.length) summary = join2(summary, both("count.level_outside_kept", { count: outside.length }));
    }
    return { title: both("action.program.set_level"), summary, reads: [read], locationId: p.location_id, undo: { kind: "reversible" } };
  },
  async apply(ctx, i) {
    await ctx.update("program", i.program_id, { level_min: i.level_min === null ? null : i.level_min.toFixed(2), level_max: i.level_max === null ? null : i.level_max.toFixed(2) });
    return null;
  },
});

/** The coach a series runs with most often (the one shown as its coach): null when its dates name nobody. */
export async function mainCoach(db: Db | Trx, programId: string): Promise<string | null> {
  const r = await db.selectFrom("session").select(["coach_id", sql<string>`count(*)`.as("n")]).where("program_id", "=", programId).where("status", "!=", "cancelled")
    .where("coach_id", "is not", null).groupBy("coach_id").orderBy(sql`count(*)`, "desc").orderBy("coach_id").executeTakeFirst();
  return r?.coach_id ?? null;
}

/** A series' backup coach: the first one suggested when a date's coach is off (coach_day.ts coverSuggestions), if
 *  they're free then. Nothing changes on any date until someone says yes to a cover. */
export const programSetBackup = defineAction({
  name: "program.set_backup", version: 1,
  input: z.object({ program_id: z.uuid(), backup_coach_id: z.nullable(z.uuid()) }),
  async plan(ctx, i) {
    const { row: p, read } = await readRow(ctx.db, "program", i.program_id, "thing.program");
    notCancelled(p);
    if (p.backup_coach_id === i.backup_coach_id) throw new KumiError("error.nothing_changed");
    if (i.backup_coach_id === null) return { title: both("action.program.set_backup"), summary: both("plan.program.no_backup", { name: nameOf(p) }), reads: [read], locationId: p.location_id, undo: { kind: "reversible" } };
    const coach = (await readRow(ctx.db, "person", i.backup_coach_id, "thing.person")).row.display_name as string;
    if (!(await isCoach(ctx.db, i.backup_coach_id))) throw new KumiError("error.not_a_coach", { name: coach });
    if (await mainCoach(ctx.db, p.id) === i.backup_coach_id) throw new KumiError("error.backup_is_coach", { coach });
    return { title: both("action.program.set_backup"), summary: both("plan.program.backup", { name: nameOf(p), coach }), reads: [read], locationId: p.location_id, undo: { kind: "reversible" } };
  },
  async apply(ctx, i) { await ctx.update("program", i.program_id, { backup_coach_id: i.backup_coach_id }); return null; },
});

/** The booking rules: when sign-up opens before each date, leaving for credit (or money back) until a set time before,
 *  and who can sign up. Places taken keep them; whoever leaves from now on goes by the new refund rule, which the leave
 *  preview shows (programs.ts ruleRefund) and staff can still change, with a reason. */
export const programSetRules = defineAction({
  name: "program.set_rules", version: 1,
  input: z.object({ program_id: z.uuid(),
    sign_up_opens_hours: z.optional(z.nullable(z.number().check(z.int(), z.minimum(1), z.maximum(2160), z.describe("How many hours before each date sign-up opens (168: a week). Null: as soon as it's published.")))),
    refund_window_hours: z.optional(z.number().check(z.int(), z.minimum(0), z.maximum(720), z.describe("Up to how many hours before the start leaving gives something back."))),
    refund_before_window: z.optional(z.enum(["full", "credit"]).check(z.describe("Leaving before that: the money back (full) or club credit (credit, never a card refund)."))),
    refund_inside_window: z.optional(z.enum(["none", "credit", "full"]).check(z.describe("Leaving after that: nothing back, club credit, or the money back."))),
    who_can_join: z.optional(z.enum(["anyone", "in_level", "in_level_or_coach"]).check(z.describe("anyone; in_level: only players whose level is in its band; in_level_or_coach: those, and anyone the coach or the desk signs up."))) }),
  async plan(ctx, i) {
    const { row: p, read } = await readRow(ctx.db, "program", i.program_id, "thing.program");
    notCancelled(p);
    const parts: Text[] = [];
    if (i.sign_up_opens_hours !== undefined && i.sign_up_opens_hours !== p.sign_up_opens_hours)
      parts.push(i.sign_up_opens_hours === null ? both("plan.rules.opens_now") : both("plan.rules.opens", { hours: both("count.hours", { count: i.sign_up_opens_hours }) }));
    const refund = { window: i.refund_window_hours ?? p.refund_window_hours, before: i.refund_before_window ?? p.refund_before_window, inside: i.refund_inside_window ?? p.refund_inside_window };
    const refundChanged = refund.window !== p.refund_window_hours || refund.before !== p.refund_before_window || refund.inside !== p.refund_inside_window;
    if (refundChanged) parts.push(both("plan.rules.refund", { rule: refundRuleText(refund) }));
    if (i.who_can_join !== undefined && i.who_can_join !== p.who_can_join) {
      if (i.who_can_join !== "anyone" && (p.level_min === null || p.level_max === null)) throw new KumiError("error.rules_need_band");
      parts.push(both(`plan.rules.who_${i.who_can_join}` as Key, p.level_min !== null ? { band: bandText(p.level_min, p.level_max) } : {}));
    }
    if (!parts.length) throw new KumiError("error.nothing_changed");
    const summary = parts.reduce((a, b) => join2(a, b), both("plan.rules.head", { name: nameOf(p) }));
    return { title: both("action.program.set_rules"), summary, reads: [read], locationId: p.location_id, undo: { kind: "reversible" }, details: { refund_changed: refundChanged } };
  },
  async apply(ctx, i, plan) {
    const p = await ctx.trx.selectFrom("program").select(["refund_rule_version"]).where("id", "=", i.program_id).executeTakeFirstOrThrow();
    await ctx.update("program", i.program_id, {
      ...(i.sign_up_opens_hours !== undefined ? { sign_up_opens_hours: i.sign_up_opens_hours } : {}),
      ...(i.refund_window_hours !== undefined ? { refund_window_hours: i.refund_window_hours } : {}),
      ...(i.refund_before_window !== undefined ? { refund_before_window: i.refund_before_window } : {}),
      ...(i.refund_inside_window !== undefined ? { refund_inside_window: i.refund_inside_window } : {}),
      ...(i.who_can_join !== undefined ? { who_can_join: i.who_can_join } : {}),
      // Who leaves later is told which rule they left under (enrolment.refund_rule_version).
      ...((plan.details as { refund_changed: boolean }).refund_changed ? { refund_rule_version: p.refund_rule_version + 1 } : {}) });
    return null;
  },
});

/** The refund rule in words: "club credit until 24 hours before, then nothing". */
export function refundRuleText(r: { window: number; before: string; inside: string }): Text {
  return both(`plan.rules.refund_${r.before}_${r.inside}` as Key, { hours: r.window });
}

/** The next run of a series' dates: each date moved on by as many whole weeks as the series spans (one week past its
 *  last date for the first), at the same club time on the same courts with the same coach. */
type RunDate = { start: Date; end: Date; court_ids: string[]; coach_id: string | null };
export async function nextRun(db: Db | Trx, programId: string): Promise<{ tz: string; weeks: number; dates: RunDate[] }> {
  const tz = await clubTz(db);
  const rows = await db.selectFrom("session").select(["id", "starts_at", "ends_at", "coach_id"]).where("program_id", "=", programId).where("status", "!=", "cancelled").orderBy("starts_at").execute();
  if (!rows.length) return { tz, weeks: 0, dates: [] };
  const courts = await db.selectFrom("court_time").select(["session_id", "court_id"]).where("session_id", "in", rows.map((r) => r.id)).where("active", "=", true).orderBy("court_id").execute();
  const first = new Date(rows[0]!.starts_at), last = new Date(rows.at(-1)!.starts_at);
  const weeks = Math.floor((last.getTime() - first.getTime()) / (7 * 86400_000)) + 1;
  return { tz, weeks, dates: rows.map((r) => {
    const p = localParts(new Date(r.starts_at), tz), start = atLocal(p.y, p.m, p.d + 7 * weeks, p.h, tz, p.min);
    return { start, end: new Date(start.getTime() + (new Date(r.ends_at).getTime() - new Date(r.starts_at).getTime())), court_ids: courts.filter((c) => c.session_id === r.id).map((c) => c.court_id), coach_id: r.coach_id };
  }) };
}

/** Duplicate: a draft copy of the series, its settings as they are (prices, places, level, minimum, booking rules,
 *  backup coach) and the next run of its dates, nobody signed up. A date something else holds its court or coach then
 *  is left out, and the preview says which; the draft is published (or changed) like any other. */
export const programDuplicate = defineAction({
  name: "program.duplicate", version: 1,
  input: z.object({ program_id: z.uuid() }),
  async plan(ctx, i) {
    const { row: p, read } = await readRow(ctx.db, "program", i.program_id, "thing.program");
    const run = await nextRun(ctx.db, p.id), tz = run.tz;
    if (!run.dates.length) throw new KumiError("error.no_dates_to_copy", { name: nameOf(p) });
    const keep: typeof run.dates = [], out: Clash[] = [];
    for (const d of run.dates) {
      const c = await dateClashes(ctx.db, { programId: p.id, locationId: p.location_id, levelMin: p.level_min, levelMax: p.level_max, now: ctx.now, tz, skipSessions: [],
        slots: [{ start: d.start, end: d.end, courtIds: d.court_ids, coachId: d.coach_id }] });
      const blocks = c.filter((x) => x.blocks);
      if (d.start <= ctx.now) continue;
      if (blocks.length) out.push(...blocks); else keep.push(d);
    }
    if (!keep.length) throw new KumiError("error.dates_clash", { list: clashList(out) });
    let summary = both("count.program_duplicate", { name: nameOf(p), kind: both(`kind.${p.kind}` as Key), count: keep.length, first: when(keep[0]!.start, tz), last: when(keep.at(-1)!.start, tz) });
    const left = new Set(out.map((c) => c.at?.getTime())).size;
    if (out.length) summary = join2(summary, both("count.duplicate_left_out", { count: left, list: clashList(out) }));
    return { title: both("action.program.duplicate"), summary, reads: [read], locationId: p.location_id, undo: { kind: "reversible" },
      details: { dates: keep.map((d) => ({ start: d.start.toISOString(), end: d.end.toISOString(), court_ids: d.court_ids, coach_id: d.coach_id })) } };
  },
  async apply(ctx, i, plan) {
    const dates = (plan.details as { dates: { start: string; end: string; court_ids: string[]; coach_id: string | null }[] }).dates;
    const p = await ctx.trx.selectFrom("program").selectAll().where("id", "=", i.program_id).executeTakeFirstOrThrow();
    // The courts in court-id order, as every write that takes court time (the database refuses a clash anyway).
    for (const id of [...new Set(dates.flatMap((d) => d.court_ids))].sort()) await ctx.trx.selectFrom("court").select("id").where("id", "=", id).forUpdate().execute();
    const id = uuidv7();
    await ctx.insert("program", { id, location_id: p.location_id, kind: p.kind, format: p.format, name: p.name, translations: JSON.stringify(p.translations ?? {}), level_min: p.level_min, level_max: p.level_max,
      capacity: p.capacity, price_cents: p.price_cents, member_price_cents: p.member_price_cents, sign_up: p.sign_up, refund_window_hours: p.refund_window_hours, refund_inside_window: p.refund_inside_window,
      refund_before_window: p.refund_before_window, visibility: p.visibility, rated: p.rated, min_players: p.min_players, decide_hours: p.decide_hours, gender: p.gender, public_names: p.public_names,
      backup_coach_id: p.backup_coach_id, sign_up_opens_hours: p.sign_up_opens_hours, who_can_join: p.who_can_join, status: "draft" });
    for (const d of dates) {
      const sid = uuidv7();
      await ctx.insert("session", { id: sid, program_id: id, starts_at: new Date(d.start), ends_at: new Date(d.end), coach_id: d.coach_id });
      try {
        for (const court of d.court_ids) await ctx.insert("court_time", { id: uuidv7(), court_id: court, during: sql`tstzrange(${new Date(d.start)}, ${new Date(d.end)})`, kind: "session", session_id: sid });
      } catch (e: any) { if (e?.code === "23P01") throw new KumiError("error.court_taken"); throw e; }
    }
    return { program_id: id };
  },
});
