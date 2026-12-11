// Coach pay (the bottom of the WebCoaches board): a report and an export for payroll. Nothing here pays anyone or moves
// any money: it works out, from what happened, what each coach is owed so far this month, for the club to pay however
// it pays them.
//
// - Group sessions pay by the hour, at the coach's own rate (coach.group_rate_cents): the dates they ran (a date someone
//   covered counts for whoever covered it, since covering makes it theirs, session.cover).
// - Private lessons pay a share of what the player paid, less what went back (coach.lesson_share_pct, or the club's
//   coach_lesson_share_pct).
// - Check: a date nobody was checked in to is held ("no check-ins, held until the coach or a manager confirms"), and its
//   hours count once someone confirms it ran (session.confirm_pay). A date of theirs still to come this month whose
//   coach is off, waiting for a cover, shows as pending: its pay moves if someone says yes to the cover.
// Owners and managers set the rates and the pay run day (coach.set_pay, coach.set_pay_rules); a coach reads their own.
import { sql } from "kysely";
import * as z from "zod/mini";
import { both, dateTime, money, type Text } from "@kumi/i18n";
import { defineAction, readRow } from "./actions.ts";
import type { Db, Trx } from "./db.ts";
import { KumiError } from "./errors.ts";
import { atLocal, localParts, onDate } from "./clock.ts";
import { coachEarnings } from "./lessons.ts";
import { datesNeedingCover } from "./coach_day.ts";

const NONE = "00000000-0000-0000-0000-000000000000";
const usd = (cents: number): Text => ({ en: money(cents, "en"), es: money(cents, "es") });
const when = (d: Date, tz: string): Text => ({ en: dateTime(d, "en", tz), es: dateTime(d, "es", tz) });
const pct = (n: number): Text => ({ en: `${n}%`, es: `${n} %` });
const clubTz = async (db: Db | Trx) => (await db.selectFrom("club").select("time_zone").executeTakeFirstOrThrow()).time_zone;
const nameOf = async (db: Db | Trx, id: string) => (await readRow(db, "person", id, "thing.person")).row.display_name as string;
const nothingPaid = both("plan.coach.pay_report_only");

export const coachSetPay = defineAction({
  name: "coach.set_pay", version: 1,
  input: z.object({ person_id: z.uuid(),
    group_rate_cents: z.nullable(z.number().check(z.int(), z.minimum(0), z.maximum(100_000), z.describe("What the coach is paid an hour for group sessions they run. Null: not set."))),
    lesson_share_pct: z.nullable(z.number().check(z.int(), z.minimum(0), z.maximum(100), z.describe("The coach's share of what players pay for a private lesson, in percent. Null: the club's share."))) }),
  async plan(ctx, i) {
    const { row, read } = await readRow(ctx.db, "coach", i.person_id, "thing.coach");
    if (row.group_rate_cents === i.group_rate_cents && row.lesson_share_pct === i.lesson_share_pct) throw new KumiError("error.nothing_changed");
    const club = await ctx.db.selectFrom("club").select("coach_lesson_share_pct").executeTakeFirstOrThrow();
    const group = i.group_rate_cents === null ? both("plan.coach.pay_group_none") : both("plan.coach.pay_group", { rate: usd(i.group_rate_cents) });
    const share = i.lesson_share_pct !== null ? both("plan.coach.pay_share", { pct: pct(i.lesson_share_pct) })
      : club.coach_lesson_share_pct !== null ? both("plan.coach.pay_share_club", { pct: pct(club.coach_lesson_share_pct) }) : both("plan.coach.pay_share_none");
    return { title: both("action.coach.set_pay"), summary: both("plan.coach.pay", { name: await nameOf(ctx.db, i.person_id), group, share, note: nothingPaid }), reads: [read], ownerIds: [i.person_id], undo: { kind: "reversible" } };
  },
  async apply(ctx, i) { await ctx.update("coach", i.person_id, { group_rate_cents: i.group_rate_cents, lesson_share_pct: i.lesson_share_pct }); return null; },
});

export const coachSetPayRules = defineAction({
  name: "coach.set_pay_rules", version: 1,
  input: z.object({ lesson_share_pct: z.nullable(z.number().check(z.int(), z.minimum(0), z.maximum(100), z.describe("Coaches' share of what players pay for a lesson, for a coach with no share of their own."))),
    pay_day: z.nullable(z.number().check(z.int(), z.minimum(1), z.maximum(28), z.describe("The day of the month the club runs coach pay, for the month before."))) }),
  async plan(ctx, i) {
    const { row, read } = await readRow(ctx.db, "club", "singleton");
    if (row.coach_lesson_share_pct === i.lesson_share_pct && row.coach_pay_day === i.pay_day) throw new KumiError("error.nothing_changed");
    const share = i.lesson_share_pct === null ? both("plan.coach.pay_share_none") : both("plan.coach.pay_share_all", { pct: pct(i.lesson_share_pct) });
    const day = i.pay_day === null ? both("plan.coach.pay_day_none") : both("plan.coach.pay_day", { day: i.pay_day });
    return { title: both("action.coach.set_pay_rules"), summary: both("plan.coach.pay_rules", { share, day, note: nothingPaid }), reads: [read], undo: { kind: "reversible" } };
  },
  async apply(ctx, i) { await ctx.update("club", "singleton", { coach_lesson_share_pct: i.lesson_share_pct, coach_pay_day: i.pay_day }); return null; },
});

/** Whether anyone was checked in to a date (an attendance mark saying they came). */
const checkedIn = async (db: Db | Trx, sessionId: string) => Boolean(await db.selectFrom("attendance").select("id").where("session_id", "=", sessionId).where("came", "=", true).executeTakeFirst());

/** A date nobody was checked in to ran after all: its hours count toward its coach's pay. The coach whose date it is,
 *  or a manager. It changes the report only; nobody is paid from here. */
export const sessionConfirmPay = defineAction({
  name: "session.confirm_pay", version: 1,
  input: z.object({ session_id: z.uuid() }),
  owners: async (db, i) => {
    const s = await db.selectFrom("session").innerJoin("program", "program.id", "session.program_id").select(["session.coach_id", "program.location_id"]).where("session.id", "=", i.session_id).executeTakeFirst();
    return { ownerIds: s?.coach_id ? [s.coach_id] : [], locationId: s?.location_id };
  },
  async plan(ctx, i) {
    const { row: s, read } = await readRow(ctx.db, "session", i.session_id, "thing.session");
    const p = (await readRow(ctx.db, "program", s.program_id, "thing.program")).row;
    if (s.status === "cancelled") throw new KumiError("error.session_cancelled");
    if (new Date(s.ends_at) > ctx.now) throw new KumiError("error.pay_not_over");
    if (!s.coach_id) throw new KumiError("error.pay_no_coach");
    if (s.pay_confirmed_at || await checkedIn(ctx.db, s.id)) throw new KumiError("error.pay_not_held");
    const hours = Math.round((new Date(s.ends_at).getTime() - new Date(s.starts_at).getTime()) / 360_000) / 10;
    return { title: both("action.session.confirm_pay"), reads: [read], locationId: p.location_id, ownerIds: [s.coach_id], undo: { kind: "reversible" },
      summary: both("plan.session.confirm_pay", { program: p.name, when: when(new Date(s.starts_at), await clubTz(ctx.db)), coach: await nameOf(ctx.db, s.coach_id), hours: both("count.hours_decimal", { count: hours, hours: String(hours) }), note: nothingPaid }) };
  },
  async apply(ctx, i) { await ctx.update("session", i.session_id, { pay_confirmed_at: ctx.now, pay_confirmed_by: ctx.actor.personId }); return null; },
});

/** The first and last club days of a month ("2026-12"), and the pay run for it: the club's pay day of the month after. */
export function payMonth(month: string, tz: string, payDay: number | null) {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const from = atLocal(y, m, 1, 0, tz), to = atLocal(y, m + 1, 1, 0, tz);
  const run = payDay ? atLocal(y, m + 1, payDay, 12, tz) : null;
  const last = localParts(new Date(to.getTime() - 1), tz);
  return { from, to, run, first: `${month}-01`, last: `${last.y}-${String(last.m).padStart(2, "0")}-${String(last.d).padStart(2, "0")}` };
}

/** Coach pay for a month so far (to `now`, or the whole month once it's over): each coach's group hours (held dates
 *  apart), group pay, lessons and their share, the total, and what to check. Only `coachIds`, when given (a coach's own). */
export async function coachPay(db: Db | Trx, month: string, now: Date, coachIds?: string[]) {
  const tz = await clubTz(db), club = await db.selectFrom("club").select(["coach_lesson_share_pct", "coach_pay_day"]).executeTakeFirstOrThrow();
  const m = payMonth(month, tz, club.coach_pay_day), until = now < m.to ? now : m.to;
  const ids = coachIds ? (coachIds.length ? coachIds : [NONE]) : null;
  // The dates that ran: over by now, not cancelled, with a coach.
  const ran = await db.selectFrom("session").innerJoin("program", "program.id", "session.program_id").innerJoin("person", "person.id", "session.coach_id")
    .select(["session.id", "session.coach_id", "person.display_name as coach", "program.name", "session.starts_at", "session.ends_at", "session.pay_confirmed_at"])
    .select(sql<boolean>`EXISTS (SELECT 1 FROM attendance a WHERE a.session_id = session.id AND a.came)`.as("checked_in"))
    .where("session.status", "!=", "cancelled").where("program.status", "!=", "cancelled").where("session.starts_at", ">=", m.from).where("session.ends_at", "<=", until)
    .$if(ids !== null, (q) => q.where("session.coach_id", "in", ids!)).orderBy("session.starts_at").execute();
  // Lessons, paid less refunded (coachEarnings), up to now.
  const lessons = (await coachEarnings(db, m.first, m.last, coachIds)).lessons.filter((l) => new Date(l.start) < until);
  // Dates of theirs still to come this month whose coach is off: their pay moves if a cover is said yes to.
  const pending = now < m.to ? (await datesNeedingCover(db, now, m.to)).filter((d) => d.why === "off" && d.coach_id && (ids === null || ids.includes(d.coach_id))) : [];
  const profiles = await db.selectFrom("coach").select(["person_id", "group_rate_cents", "lesson_share_pct"]).$if(ids !== null, (q) => q.where("person_id", "in", ids!)).execute();
  const names = new Map<string, string>([...ran.map((r) => [r.coach_id!, r.coach] as const), ...lessons.map((l) => [l.coach_id!, l.coach] as const), ...pending.map((d) => [d.coach_id!, d.coach ?? ""] as const)]);
  const hoursOf = (x: { starts_at: Date; ends_at: Date }) => (new Date(x.ends_at).getTime() - new Date(x.starts_at).getTime()) / 3600_000;
  const rows = [...names.keys()].map((id) => {
    const pr = profiles.find((x) => x.person_id === id), mine = ran.filter((r) => r.coach_id === id);
    const held = mine.filter((r) => !r.checked_in && !r.pay_confirmed_at), counted = mine.filter((r) => !held.includes(r));
    const hours = counted.reduce((n, r) => n + hoursOf(r), 0), rate = pr?.group_rate_cents ?? null;
    const ls = lessons.filter((l) => l.coach_id === id), net = ls.reduce((n, l) => n + l.net_cents, 0);
    const share = pr?.lesson_share_pct ?? club.coach_lesson_share_pct ?? null;
    const groupPay = rate === null ? null : Math.round(hours * rate), lessonShare = share === null ? null : Math.round(net * share / 100);
    return { coach_id: id, coach: names.get(id)!, group_hours: Math.round(hours * 100) / 100, group_rate_cents: rate, group_pay_cents: groupPay,
      lessons: ls.filter((l) => l.status !== "cancelled").length, lessons_net_cents: net, share_pct: share, lesson_share_cents: lessonShare,
      total_cents: (groupPay ?? 0) + (lessonShare ?? 0),
      held: held.map((r) => ({ session_id: r.id, name: r.name, start: new Date(r.starts_at), hours: Math.round(hoursOf(r) * 100) / 100 })),
      pending: pending.filter((d) => d.coach_id === id).map((d) => ({ session_id: d.session_id, name: d.program, start: d.start })),
      missing: [...(rate === null && mine.length ? ["group_rate" as const] : []), ...(share === null && ls.length ? ["share" as const] : [])] };
  }).sort((a, b) => a.coach.localeCompare(b.coach));
  return { month, time_zone: tz, from: m.from, until, pay_run: m.run, pay_day: club.coach_pay_day, club_share_pct: club.coach_lesson_share_pct, coaches: rows, total_cents: rows.reduce((n, r) => n + r.total_cents, 0) };
}
