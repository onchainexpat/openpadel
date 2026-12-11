// A series' booking rules (the series editor sets them, series_editor.ts), as enrolment.join and enrolment.join_dates
// enforce them on the server: sign-up opens a set time before each date (none set: as soon as it's published), and who
// can sign up: anyone (as before); only players whose level is in its band; or those, and anyone else someone signs up
// for them (the coach saying yes, through the desk). Leaving for credit is the refund rule's (programs.ts ruleRefund).
import { both, dateTime, type Text } from "@kumi/i18n";
import type { PlanCtx } from "./actions.ts";
import type { Db, Trx } from "./db.ts";
import { KumiError } from "./errors.ts";
import { withManagers } from "./households.ts";
import { levelOf } from "./match_rules.ts";

export type WhoCanJoin = "anyone" | "in_level" | "in_level_or_coach";
const tzOf = async (db: Db | Trx) => (await db.selectFrom("club").select("time_zone").executeTakeFirstOrThrow()).time_zone;
const when = (d: Date, tz: string): Text => ({ en: dateTime(d, "en", tz), es: dateTime(d, "es", tz) });
/** "3.0 to 3.5". */
export const bandText = (min: string | number, max: string | number): Text => both("plan.level_band", { min: Number(min).toFixed(1), max: Number(max).toFixed(1) });

/** When sign-up opens for a date, or null when it's open as soon as the series is. */
export const opensAt = (hours: number | null | undefined, start: Date): Date | null => (hours ? new Date(start.getTime() - hours * 3600_000) : null);

/** Refuses a sign-up the series' rules don't allow, for each date chosen (`starts`: each date's start, or the first
 *  date's for a place in the whole series); otherwise what the plan should say about them (a yes outside the band). */
export async function joinRules(ctx: PlanCtx, p: Record<string, any>, personId: string, starts: (Date | null)[]): Promise<Text> {
  if (p.sign_up_opens_hours) for (const s of starts) {
    const opens = s ? opensAt(p.sign_up_opens_hours, s) : null;
    if (opens && ctx.now < opens) throw new KumiError("error.sign_up_not_open", { when: when(opens, await tzOf(ctx.db)) });
  }
  if ((p.who_can_join ?? "anyone") === "anyone" || p.level_min === null || p.level_max === null) return { en: "", es: "" };
  const level = await levelOf(ctx.db, personId);
  if (level !== null && level >= Number(p.level_min) && level <= Number(p.level_max)) return { en: "", es: "" };
  const person = (await ctx.db.selectFrom("person").select("display_name").where("id", "=", personId).executeTakeFirstOrThrow()).display_name;
  const band = bandText(p.level_min, p.level_max), theirs = level === null ? both("plan.level_none") : { en: level.toFixed(2), es: level.toFixed(2) };
  // Someone signing themselves (or their junior) up asks the club; the coach's yes comes through whoever signs them up.
  const self = Boolean(ctx.actor.personId) && (await withManagers(ctx.db, [personId])).includes(ctx.actor.personId!);
  if (p.who_can_join === "in_level") throw new KumiError("error.outside_level", { person, band, level: theirs });
  if (self) throw new KumiError("error.outside_level_ask", { person, band, level: theirs });
  return both("plan.enrolment.outside_level_yes", { person, band, level: theirs });
}
