// The coach's day ("My day", the CoachToday board) and covering a date whose coach is off (Today's cover need, the
// ManagerToday and WebToday boards), and the club's no-show rule.
//
// - My day: the signed-in coach's sessions and lessons today in the club's time zone, the one on now (or next) with its
//   players and what the coach needs to know of each (checked in at the desk, first time here, a level to check, and
//   how they paid only for someone who reads that money), the rest of the day, and dates they're the best one to cover.
// - Cover: a program date whose coach is off (time off), or that has none when its other dates do, wants someone else.
//   coverSuggestions names the coaches free then (no session, lesson or time off of their own) who fit it, best first,
//   with why. session.cover puts one on it and tells the players (each the way they chose) and the coach.
// - The no-show rule (club.no_show_after_minutes, off unless the club turns it on): N minutes after a session or lesson
//   starts, whoever nobody marked is marked as not having come, by the club (attendance.no_show_rule, run by a job),
//   undoable like any mark. It never moves money: a no-show fee or lost credit stays a separate decision for staff.
// - Time off from My day is a request (coach.time_off_request): it waits for a yes from the desk or a manager.
import { sql } from "kysely";
import * as z from "zod/mini";
import { both, dateTime, type Key, type Text } from "@kumi/i18n";
import { defineAction, readRow, type Read } from "./actions.ts";
import type { Db, Trx } from "./db.ts";
import { KumiError } from "./errors.ts";
import { uuidv7 } from "./ids.ts";
import { localDate, onDate, weekdayOf } from "./clock.ts";
import { coachBusy, coachSchedule, coachTimeOffAdd, checkSessionCoach } from "./lessons.ts";
import { coachItem, coachOwners, rosterOf, type CoachItemKind } from "./coach_tools.ts";
import { coveredFor } from "./programs.ts";

const clubTz = async (db: Db | Trx) => (await db.selectFrom("club").select("time_zone").executeTakeFirstOrThrow()).time_zone;
const whenText = (d: Date, tz: string): Text => ({ en: dateTime(d, "en", tz), es: dateTime(d, "es", tz) });
const clockText = (d: Date, tz: string): Text => {
  const f = (l: "en" | "es") => new Intl.DateTimeFormat(l === "es" ? "es-US" : "en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
  return { en: f("en"), es: f("es") };
};
const NONE = "00000000-0000-0000-0000-000000000000";
/** The no-show rule looks back this far past its N minutes, so a job run missed for a while still catches up, and
 *  turning the rule on never reaches back over a whole day's sessions. */
export const NO_SHOW_GRACE_MINUTES = 30;
/** How far back a coach counts as having coached a kind of session (for cover suggestions). */
const KIND_DAYS = 180;

// ---- How a place stands ----
/** How a place in a program date stands for the money: paid (by card or at the desk), a pass (a pack) with its uses
 *  left, club credit, a membership that includes it, a free place, or not paid yet. The Schedule's side panel and My
 *  day both read it, only for someone who reads that program's money. */
export type PlacePay = { how: "paid" | "pass" | "credit" | "membership" | "free" | "unpaid"; pass?: { name: string; left: number } | null };
export async function placePay(db: Db | Trx, e: { id: string; paid_by: string; price_basis: string; price_cents: number }): Promise<PlacePay> {
  if (e.paid_by === "comp") return { how: "free" };
  if (e.price_basis === "included") return { how: "membership" };
  const pays = await db.selectFrom("payment").select(["id", "method"]).where("enrolment_id", "=", e.id).where("status", "=", "succeeded").execute();
  const pass = pays.find((p) => p.method === "pass");
  if (pass) {
    const p = await db.selectFrom("pass_use").innerJoin("pass", "pass.id", "pass_use.pass_id").select(["pass.name", "pass.uses_left"]).where("pass_use.payment_id", "=", pass.id).executeTakeFirst();
    return { how: "pass", pass: p ? { name: p.name, left: p.uses_left } : null };
  }
  if (e.price_cents <= 0) return { how: "free" };
  if (await coveredFor(db, e.id) >= e.price_cents) return { how: pays.length && pays.every((m) => m.method === "credit") ? "credit" : "paid" };
  return { how: "unpaid" };
}
/** A lesson player's part: paid (by card, at the desk, a pack, credit) or not yet; null for a place with nothing to pay
 *  (the organiser pays the whole). */
async function lessonPay(db: Db | Trx, bookingId: string, personId: string): Promise<PlacePay | null> {
  const bp = await db.selectFrom("booking_player").select(["id", "share_cents"]).where("booking_id", "=", bookingId).where("person_id", "=", personId)
    .where("removed_at", "is", null).where("replaces", "is", null).executeTakeFirst();
  if (!bp || bp.share_cents <= 0) return null;
  const pays = await db.selectFrom("payment").select(["id", "method", "amount_cents"]).where("booking_player_id", "=", bp.id).where("status", "=", "succeeded").execute();
  const back = Number((await db.selectFrom("refund").innerJoin("payment", "payment.id", "refund.payment_id").select(sql<string>`coalesce(sum(refund.amount_cents), 0)`.as("c"))
    .where("payment.booking_player_id", "=", bp.id).where("refund.status", "!=", "failed").executeTakeFirstOrThrow()).c);
  const paid = pays.reduce((n, p) => n + p.amount_cents, 0) - back;
  if (paid < bp.share_cents) return { how: "unpaid" };
  const pass = pays.find((p) => p.method === "pass");
  if (pass) {
    const p = await db.selectFrom("pass_use").innerJoin("pass", "pass.id", "pass_use.pass_id").select(["pass.name", "pass.uses_left"]).where("pass_use.payment_id", "=", pass.id).executeTakeFirst();
    return { how: "pass", pass: p ? { name: p.name, left: p.uses_left } : null };
  }
  return { how: pays.length && pays.every((p) => p.method === "credit") ? "credit" : "paid" };
}

/** Whether this is someone's first time with a coach here: no place on an earlier program date, and no earlier lesson. */
async function firstTimers(db: Db | Trx, personIds: string[], before: Date): Promise<Set<string>> {
  if (!personIds.length) return new Set();
  const dates = await db.selectFrom("enrolment").innerJoin("session", (j) => j.on((eb) => eb.or([eb("session.id", "=", eb.ref("enrolment.session_id")),
    eb.and([eb("enrolment.session_id", "is", null), eb("session.program_id", "=", eb.ref("enrolment.program_id"))])])))
    .select("enrolment.person_id").distinct().where("enrolment.person_id", "in", personIds).where("enrolment.status", "in", ["booked", "attended"])
    .where("session.status", "!=", "cancelled").where("session.starts_at", "<", before).execute();
  const lessons = await db.selectFrom("booking_player").innerJoin("booking", "booking.id", "booking_player.booking_id").innerJoin("court_time", "court_time.booking_id", "booking.id")
    .select("booking_player.person_id").distinct().where("booking_player.person_id", "in", personIds).where("booking.kind", "=", "lesson").where("booking.status", "in", ["confirmed", "completed"])
    .where("booking_player.removed_at", "is", null).where(sql<boolean>`lower(court_time.during) < ${before}`).execute();
  const been = new Set([...dates, ...lessons].map((x) => x.person_id!));
  return new Set(personIds.filter((p) => !been.has(p)));
}

/** A session's or a lesson's players with what whoever runs it needs to know: here or not (the attendance mark), checked
 *  in at the desk (a lesson's booking check-in; a date's "came" marked by someone other than its coach), first time here,
 *  a level to check (none yet, or still provisional on someone new), and how they paid where `money` says the reader sees it. */
export async function rosterNotes(db: Db | Trx, kind: CoachItemKind, id: string, now: Date, money: boolean) {
  const r = await rosterOf(db, kind, id, now), ids = r.players.map((p) => p.person_id);
  const first = await firstTimers(db, ids, r.item.start);
  const marks = await db.selectFrom("attendance").select(["person_id", "came", "marked_by"]).where(kind === "lesson" ? "booking_id" : "session_id", "=", id).execute();
  const desk = kind === "lesson"
    ? new Set((await db.selectFrom("booking_player").select("person_id").where("booking_id", "=", id).where("checked_in_at", "is not", null).where("removed_at", "is", null).execute()).map((x) => x.person_id!))
    : new Set(marks.filter((m) => m.came === true && m.marked_by && m.marked_by !== r.item.coach_id).map((m) => m.person_id));
  const places = kind === "session" && money ? await db.selectFrom("enrolment").select(["id", "person_id", "paid_by", "price_basis", "price_cents"])
    .where("program_id", "=", r.item.program_id!).where("status", "in", ["booked", "attended"])
    .where((w) => w.or([w("session_id", "=", id), w("session_id", "is", null)])).execute() : [];
  const players = [];
  for (const p of r.players) {
    let pay: PlacePay | null = null;
    if (money) {
      const e = places.find((x) => x.person_id === p.person_id);
      pay = kind === "lesson" ? await lessonPay(db, id, p.person_id) : e ? await placePay(db, e) : null;
    }
    players.push({ person_id: p.person_id, name: p.name, came: p.came, junior: p.junior, level: p.level, provisional: p.provisional,
      desk_in: desk.has(p.person_id), first: first.has(p.person_id),
      // A level to check: none yet, or a provisional one on someone new here (a level still settling for a regular isn't news).
      level_check: p.level === null || (p.provisional === true && first.has(p.person_id)), ...(money ? { pay } : {}) });
  }
  return { item: r.item, marking: r.marking, players };
}

// ---- Cover ----
/** Program dates between `from` and `to` that want someone to cover them: their coach is off then (time off), or they
 *  have no coach while the program's other dates have one. Only dates still on, of programs not cancelled. */
export async function datesNeedingCover(db: Db | Trx, from: Date, to: Date) {
  const rows = await db.selectFrom("session").innerJoin("program", "program.id", "session.program_id").leftJoin("person", "person.id", "session.coach_id")
    .select(["session.id", "session.program_id", "session.starts_at", "session.ends_at", "session.coach_id", "program.name", "program.kind", "program.location_id", "person.display_name as coach"])
    .select(sql<boolean>`session.coach_id IS NOT NULL AND EXISTS (SELECT 1 FROM coach_time_off o WHERE o.active AND o.coach_id = session.coach_id AND o.during && tstzrange(session.starts_at, session.ends_at))`.as("off"))
    .where("session.status", "!=", "cancelled").where("program.status", "!=", "cancelled").where("session.ends_at", ">", from).where("session.starts_at", "<", to)
    .where((eb) => eb.or([
      sql<boolean>`EXISTS (SELECT 1 FROM coach_time_off o WHERE o.active AND o.coach_id = session.coach_id AND o.during && tstzrange(session.starts_at, session.ends_at))`,
      eb.and([eb("session.coach_id", "is", null), sql<boolean>`EXISTS (SELECT 1 FROM session o WHERE o.program_id = session.program_id AND o.id <> session.id AND o.coach_id IS NOT NULL AND o.status <> 'cancelled')`]),
    ])).orderBy("session.starts_at").execute();
  const out = [];
  for (const s of rows) {
    const players = Number((await db.selectFrom("enrolment").select((eb) => eb.fn.countAll<string>().as("n")).where("program_id", "=", s.program_id).where("status", "in", ["booked", "attended"])
      .where((w) => w.or([w("session_id", "=", s.id), w("session_id", "is", null)])).executeTakeFirstOrThrow()).n);
    out.push({ session_id: s.id, program_id: s.program_id, program: s.name, kind: s.kind, location_id: s.location_id, start: new Date(s.starts_at), end: new Date(s.ends_at),
      coach_id: s.coach_id, coach: s.coach, why: (s.off ? "off" : "none") as "off" | "none", players });
  }
  return out;
}

export type CoverReason = "backup" | "same" | "level" | "kind" | "hours";
/** Why a coach fits, in one line, from the best reason ("Mo is free and coaches this level."). */
export const coverWhy = (name: string, reasons: CoverReason[]): Text => both(`ui.cover_why_${reasons[0] ?? "free"}` as Key, { name });

/** The coaches who could take a program date: they hold the coach role and their profile is on, they aren't its coach,
 *  they're not off then, and nothing of theirs clashes (a session, a lesson). Of those, the ones who fit: the series'
 *  backup coach, or they coach its level (their band covers the program's), have run this program, or have coached its
 *  kind lately. Best first: the backup, this program before, then the level, the kind, and hours at that place then;
 *  then by name. Empty when nobody fits. */
export async function coverSuggestions(db: Db | Trx, sessionId: string, now: Date) {
  const s = await db.selectFrom("session").innerJoin("program", "program.id", "session.program_id")
    .select(["session.id", "session.program_id", "session.starts_at", "session.ends_at", "session.coach_id", "program.kind", "program.level_min", "program.level_max", "program.location_id", "program.backup_coach_id"])
    .where("session.id", "=", sessionId).executeTakeFirst();
  if (!s) return [];
  const start = new Date(s.starts_at), end = new Date(s.ends_at), tz = await clubTz(db), day = localDate(start, tz);
  const coaches = await db.selectFrom("person_role").innerJoin("role", "role.id", "person_role.role_id").innerJoin("person", "person.id", "person_role.person_id")
    .leftJoin("coach", "coach.person_id", "person.id")
    .select(["person.id", "person.display_name as name", "coach.level_min", "coach.level_max", "coach.active"]).distinct()
    .where("role.key", "=", "coach").where("person_role.active", "=", true).where("person.status", "!=", "archived").execute();
  const out: { coach_id: string; name: string; reasons: CoverReason[]; score: number }[] = [];
  for (const c of coaches) {
    if (c.id === s.coach_id || c.active === false) continue;
    const off = await db.selectFrom("coach_time_off").select("id").where("coach_id", "=", c.id).where("active", "=", true)
      .where(sql<boolean>`during && tstzrange(${start}, ${end})`).executeTakeFirst();
    if (off) continue;
    if ((await coachBusy(db, c.id, start, end, now, { sessionId })).length) continue;
    // The series' backup coach (series_editor.ts) comes first whenever they're free.
    const reasons: CoverReason[] = c.id === s.backup_coach_id ? ["backup"] : [];
    const ran = await db.selectFrom("session").select("id").where("program_id", "=", s.program_id).where("coach_id", "=", c.id).where("status", "!=", "cancelled").executeTakeFirst();
    if (ran) reasons.push("same");
    if (s.level_min !== null && s.level_max !== null && c.level_min !== null && c.level_max !== null
      && Number(c.level_min) <= Number(s.level_min) && Number(c.level_max) >= Number(s.level_max)) reasons.push("level");
    const kind = await db.selectFrom("session").innerJoin("program", "program.id", "session.program_id").select("session.id").where("session.coach_id", "=", c.id)
      .where("program.kind", "=", s.kind).where("session.status", "!=", "cancelled").where("session.starts_at", ">=", new Date(now.getTime() - KIND_DAYS * 86400_000))
      .where("session.starts_at", "<", now).executeTakeFirst();
    if (kind && !ran) reasons.push("kind");
    if (!reasons.length) continue;
    const hours = await db.selectFrom("coach_hours").select(["starts", "ends"]).where("coach_id", "=", c.id).where("location_id", "=", s.location_id).where("weekday", "=", weekdayOf(day)).where("active", "=", true).execute();
    if (hours.some((h) => onDate(day, h.starts.slice(0, 5), tz) <= start && end <= onDate(day, h.ends.slice(0, 5), tz))) reasons.push("hours");
    const score = (reasons.includes("backup") ? 16 : 0) + (reasons.includes("same") ? 8 : 0) + (reasons.includes("level") ? 4 : 0) + (reasons.includes("kind") ? 2 : 0) + (reasons.includes("hours") ? 1 : 0);
    out.push({ coach_id: c.id, name: c.name, reasons, score });
  }
  return out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).map(({ score: _, ...x }) => ({ ...x, why: coverWhy(x.name, x.reasons) }));
}

/** How many players a date has (booked for it, or for the whole program). */
async function datePlayers(db: Db | Trx, programId: string, sessionId: string) {
  return Number((await db.selectFrom("enrolment").select((eb) => eb.fn.countAll<string>().as("n")).where("program_id", "=", programId).where("status", "in", ["booked", "attended"])
    .where((w) => w.or([w("session_id", "=", sessionId), w("session_id", "is", null)])).executeTakeFirstOrThrow()).n);
}

export const sessionCover = defineAction({
  name: "session.cover", version: 1,
  input: z.object({ session_id: z.uuid(), coach_id: z.uuid().check(z.describe("The coach who runs the date instead (coverSuggestions names who's free and fits).")) }),
  async plan(ctx, i) {
    const { row: s, read } = await readRow(ctx.db, "session", i.session_id, "thing.session");
    const p = (await readRow(ctx.db, "program", s.program_id, "thing.program")).row, tz = await clubTz(ctx.db), start = new Date(s.starts_at), end = new Date(s.ends_at);
    if (s.status === "cancelled") throw new KumiError("error.session_cancelled");
    if (end <= ctx.now) throw new KumiError("error.session_over");
    if (s.coach_id === i.coach_id) throw new KumiError("error.coach_already", { coach: (await readRow(ctx.db, "person", i.coach_id, "thing.person")).row.display_name });
    const coach = await checkSessionCoach(ctx, i.coach_id, start, end, s.id);
    const off = await ctx.db.selectFrom("coach_time_off").select("id").where("coach_id", "=", i.coach_id).where("active", "=", true).where(sql<boolean>`during && tstzrange(${start}, ${end})`).executeTakeFirst();
    if (off) throw new KumiError("error.coach_off_then", { coach, when: whenText(start, tz) });
    const was = s.coach_id ? (await readRow(ctx.db, "person", s.coach_id, "thing.person")).row.display_name as string : null;
    const players = await datePlayers(ctx.db, p.id, s.id), at = whenText(start, tz);
    const told = players ? both("count.cover_told", { count: players, coach }) : both("plan.session.cover_told_none", { coach });
    const what = { coach, program: p.name, when: at, ...(was ? { was } : {}) };
    const summary = both(was ? "plan.session.cover" : "plan.session.cover_new", { ...what, told });
    return { title: both("action.session.cover"), summary, reads: [read], locationId: p.location_id, ownerIds: [], undo: { kind: "reversible" },
      details: { players, was: s.coach_id },
      rows: [{ label: both("plan.row.coach"), text: both(was ? "plan.session.cover_row" : "plan.session.cover_row_new", what) },
        { label: both("plan.row.messages"), text: told },
        { label: both("plan.row.money"), text: both("plan.session.cover_money") }] };
  },
  async apply(ctx, i, plan) {
    // One booking of a coach at a time (a lesson asked for this very moment waits for this).
    await ctx.trx.selectFrom("person").select("id").where("id", "=", i.coach_id).forUpdate().execute();
    const s = await ctx.trx.selectFrom("session").select(["starts_at", "ends_at"]).where("id", "=", i.session_id).executeTakeFirstOrThrow();
    if ((await coachBusy(ctx.trx, i.coach_id, new Date(s.starts_at), new Date(s.ends_at), ctx.now, { sessionId: i.session_id })).length) throw new KumiError("error.changed");
    await ctx.update("session", i.session_id, { coach_id: i.coach_id });
    await ctx.emit("session.covered", { session_id: i.session_id, coach_id: i.coach_id, was: (plan.details as { was: string | null }).was });
    return { session_id: i.session_id, coach_id: i.coach_id };
  },
});

// ---- Time off, asked for ----
export const coachTimeOffRequest = defineAction({
  name: "coach.time_off_request", version: 1,
  input: coachTimeOffAdd.input,
  async plan(ctx, i) {
    const p = await coachTimeOffAdd.plan(ctx, i);
    // The dates they run in that time, which someone will have to cover (Today says so once it's theirs).
    const tz = await clubTz(ctx.db), from = onDate(i.from, "00:00", tz), to = onDate(i.to, "24:00", tz);
    const dates = Number((await ctx.db.selectFrom("session").select((eb) => eb.fn.countAll<string>().as("n")).where("coach_id", "=", i.person_id).where("status", "!=", "cancelled")
      .where("starts_at", "<", to).where("ends_at", ">", from).executeTakeFirstOrThrow()).n);
    const cover = dates ? both("count.time_off_cover", { count: dates }) : null;
    return { ...p, title: both("action.coach.time_off_request"), summary: cover ? { en: `${p.summary.en} ${cover.en}`, es: `${p.summary.es} ${cover.es}` } : p.summary };
  },
  apply: (ctx, i, plan) => coachTimeOffAdd.apply(ctx, i, plan),
});

// ---- The no-show rule ----
/** The club's rule: minutes after the start, or null when it's off. */
export async function noShowMinutes(db: Db | Trx): Promise<number | null> {
  return (await db.selectFrom("club").select("no_show_after_minutes").executeTakeFirstOrThrow()).no_show_after_minutes ?? null;
}

export const attendanceNoShowRule = defineAction({
  name: "attendance.no_show_rule", version: 1, system: true, internal: true,
  input: z.object({ session_id: z.optional(z.uuid()), booking_id: z.optional(z.uuid()) }),
  owners: (db, i) => coachOwners(db, i.session_id ? "session" : "lesson", i.session_id ?? i.booking_id),
  async plan(ctx, i) {
    if (Boolean(i.session_id) === Boolean(i.booking_id)) throw new KumiError("error.invalid_input", { details: "session_id or booking_id" }, 400);
    const kind: CoachItemKind = i.session_id ? "session" : "lesson", id = (i.session_id ?? i.booking_id)!;
    const minutes = await noShowMinutes(ctx.db);
    if (minutes === null) throw new KumiError("error.no_show_rule_off");
    const r = await rosterOf(ctx.db, kind, id, ctx.now);
    if (r.item.cancelled) throw new KumiError(kind === "session" ? "error.session_cancelled" : "error.already_cancelled");
    if (ctx.now.getTime() < r.item.start.getTime() + minutes * 60_000) throw new KumiError("error.no_show_rule_early", { minutes });
    if (!r.marking.open) throw new KumiError("error.attendance_window", { hours: 48 });
    // Only those nobody marked: a mark the coach or the desk made (here, not here, or taken back) stands.
    const marked = new Set((await ctx.db.selectFrom("attendance").select("person_id").where(kind === "lesson" ? "booking_id" : "session_id", "=", id).execute()).map((x) => x.person_id));
    const missing = r.players.filter((p) => !marked.has(p.person_id));
    if (!missing.length) throw new KumiError("error.attendance_unchanged");
    const tz = await clubTz(ctx.db);
    const what: Text = kind === "lesson" ? both("plan.attendance.lesson", { court: r.item.courts.join(", ") }) : { en: r.item.name!, es: r.item.name! };
    const reads: Read[] = [];
    return { title: both("action.attendance.no_show_rule"), reads, locationId: r.item.location_id, ownerIds: r.item.coach_id ? [r.item.coach_id] : [], undo: { kind: "compensating" },
      details: { kind, id, people: missing.map((p) => p.person_id) },
      summary: both("plan.attendance.no_show_rule", { names: missing.map((p) => p.name).join(", "), count: missing.length, minutes, what, when: whenText(r.item.start, tz) }) };
  },
  async apply(ctx, _i, plan) {
    const { kind, id, people } = plan.details as { kind: CoachItemKind; id: string; people: string[] };
    const item = await coachItem(ctx.trx, kind, id), told: string[] = [];
    for (const person of people) {
      // Marked in the meantime (the coach tapped Here a moment ago): theirs stands.
      const was = await ctx.trx.selectFrom("attendance").select("id").where(kind === "lesson" ? "booking_id" : "session_id", "=", id).where("person_id", "=", person).forUpdate().executeTakeFirst();
      if (was) continue;
      try { await ctx.insert("attendance", { id: uuidv7(), session_id: kind === "session" ? id : null, booking_id: kind === "lesson" ? id : null, person_id: person, came: false, marked_by: null, marked_at: ctx.now }); }
      catch (e: any) { if (e?.code === "23505") continue; throw e; }
      told.push(person);
    }
    if (told.length) {
      const tz = await clubTz(ctx.trx), club = (await ctx.trx.selectFrom("club").select("name").executeTakeFirstOrThrow()).name;
      const what: Text = kind === "lesson" ? both("msg.attendance_lesson", { coach: item.coach ?? club }) : { en: item.name!, es: item.name! };
      await ctx.emit("attendance.no_show", { people: told, what, when: whenText(item.start, tz), by: club });
    }
    return { marked: told.length };
  },
});

/** The job: each session and lesson that started the club's N minutes ago (up to NO_SHOW_GRACE_MINUTES more, so a
 *  missed run catches up) with someone nobody marked gets the rule, as the club, once. Nothing when the rule is off. */
export async function applyNoShowRule(db: Db, now = new Date(), run: (name: string, input: unknown) => Promise<unknown>) {
  const minutes = await noShowMinutes(db);
  if (minutes === null) return { marked: 0, items: 0 };
  const hi = new Date(now.getTime() - minutes * 60_000), lo = new Date(hi.getTime() - NO_SHOW_GRACE_MINUTES * 60_000);
  const sessions = await db.selectFrom("session").innerJoin("program", "program.id", "session.program_id").select("session.id").where("session.status", "!=", "cancelled")
    .where("program.status", "=", "published").where("session.starts_at", ">", lo).where("session.starts_at", "<=", hi).execute();
  const lessons = await db.selectFrom("booking").innerJoin("court_time", "court_time.booking_id", "booking.id").select("booking.id").distinct().where("booking.kind", "=", "lesson")
    .where("booking.status", "in", ["confirmed", "completed"]).where("court_time.active", "=", true).where(sql<boolean>`lower(court_time.during) > ${lo} AND lower(court_time.during) <= ${hi}`).execute();
  let marked = 0, items = 0;
  for (const [key, id] of [...sessions.map((s) => ["session_id", s.id] as const), ...lessons.map((b) => ["booking_id", b.id] as const)]) {
    try {
      const r = await run("attendance.no_show_rule", { [key]: id }) as { result?: { marked?: number } } | undefined;
      if (r?.result?.marked) { marked += r.result.marked; items++; }
    } catch (e) {
      // Everyone marked already, or nobody on it: nothing to do.
      if (e instanceof KumiError && (e.code === "error.attendance_unchanged" || e.code === "error.no_show_rule_early")) continue;
      throw e;
    }
  }
  return { marked, items };
}

// ---- My day ----
export type DayItem = { kind: CoachItemKind; id: string; start: Date; end: Date; title: string; program_kind: string | null; courts: string[]; players: number; level: string | null;
  location_id: string; program_id: string | null; pay_mode?: string | null };

/** The coach's sessions and lessons on the club day `now` falls in, earliest first, one row each. */
async function coachToday(db: Db | Trx, coachId: string, now: Date) {
  const tz = await clubTz(db), today = localDate(now, tz), from = onDate(today, "00:00", tz), to = onDate(today, "24:00", tz);
  const rows = await coachSchedule(db, coachId, from, to);
  const items: DayItem[] = [];
  for (const r of rows) {
    const same = items.find((x) => x.id === r.id);
    if (same) { if (r.kind === "lesson" && !same.courts.includes(r.court)) same.courts.push(r.court); continue; }
    if (r.kind === "lesson") {
      const b = await db.selectFrom("booking").select(["location_id"]).where("id", "=", r.id).executeTakeFirstOrThrow();
      items.push({ kind: "lesson", id: r.id, start: new Date(r.start), end: new Date(r.end), title: r.players_names ?? "", program_kind: null, courts: [r.court], players: r.players, level: null,
        location_id: b.location_id, program_id: null, pay_mode: r.pay_mode });
    } else {
      const p = await db.selectFrom("program").select(["level_min", "level_max", "location_id"]).where("id", "=", r.program_id).executeTakeFirstOrThrow();
      const courts = (await db.selectFrom("court_time").innerJoin("court", "court.id", "court_time.court_id").select("court.name").where("court_time.session_id", "=", r.id)
        .where("court_time.active", "=", true).orderBy("court.sort").orderBy("court.name").execute()).map((c) => c.name);
      items.push({ kind: "session", id: r.id, start: new Date(r.start), end: new Date(r.end), title: r.name, program_kind: r.program_kind, courts, players: r.booked,
        level: p.level_min !== null && p.level_max !== null ? `${Number(p.level_min).toFixed(1)}-${Number(p.level_max).toFixed(1)}` : null, location_id: p.location_id, program_id: r.program_id });
    }
  }
  return { tz, today, from, to, items };
}

/** A coach's day (the CoachToday board): what's on now or next with its players, the rest of the day, the dates today
 *  they're the best one to cover (if a manager says yes), the latest date today that's started (for its level check),
 *  and the club's no-show rule. `money(locationId)`: whether the reader sees how places there were paid. */
export async function myDay(db: Db | Trx, coachId: string, now: Date, money: (locationId: string) => Promise<boolean>) {
  const { tz, items, from, to } = await coachToday(db, coachId, now);
  const current = items.find((x) => x.end > now) ?? null;
  const card = current ? { ...current, ...await rosterNotes(db, current.kind, current.id, now, await money(current.location_id)) } : null;
  const later = current ? items.filter((x) => x !== current && x.start >= current.start) : [];
  // Dates today whose coach is off (or missing) where this coach is the first suggestion.
  const asks = [];
  for (const d of await datesNeedingCover(db, now > from ? now : from, to)) {
    const best = (await coverSuggestions(db, d.session_id, now))[0];
    if (best?.coach_id !== coachId) continue;
    const courts = (await db.selectFrom("court_time").innerJoin("court", "court.id", "court_time.court_id").select("court.name").where("court_time.session_id", "=", d.session_id)
      .where("court_time.active", "=", true).orderBy("court.sort").execute()).map((c) => c.name);
    asks.push({ session_id: d.session_id, program_id: d.program_id, title: d.program, start: d.start, end: d.end, courts, players: d.players, coach: d.coach, why: d.why, reasons: best.reasons });
  }
  const started = items.filter((x) => x.kind === "session" && x.start <= now).at(-1) ?? null;
  return { time_zone: tz, now, current: card, later, cover: asks, level_check: started ? { session_id: started.id, title: started.title } : null,
    no_show_minutes: await noShowMinutes(db) };
}

// ---- Courts right now ----
export type CourtState = "free" | "in_use" | "walk_in" | "lesson" | "program" | "blocked";
/** A walk-in: a court booked at the desk for right away (made this close to its start, or after it). */
const WALK_IN_MINUTES = 15;

/** Each court now (WebToday's and ManagerToday's "Courts right now"), by location: what's on it and until when (a booking,
 *  a walk-in, a lesson, a program date with its kind, a block with its reason), or free and what comes next today. Who
 *  booked only for those who read people. */
export async function courtsNow(db: Db | Trx, now: Date, o: { people: boolean }) {
  const tz = await clubTz(db), today = localDate(now, tz), end = onDate(today, "24:00", tz);
  const locs = await db.selectFrom("location").select(["id", "name"]).where("archived_at", "is", null).orderBy("name").execute();
  const courts = await db.selectFrom("court").select(["id", "name", "location_id"]).where("archived_at", "is", null).where("location_id", "in", locs.length ? locs.map((l) => l.id) : [NONE])
    .orderBy("sort").orderBy("name").execute();
  const rows = courts.length ? await db.selectFrom("court_time").leftJoin("booking", "booking.id", "court_time.booking_id").leftJoin("person as org", "org.id", "booking.organiser_id")
    .leftJoin("session", "session.id", "court_time.session_id").leftJoin("program", "program.id", "session.program_id").leftJoin("court_block", "court_block.id", "court_time.block_id")
    .select(["court_time.court_id", "court_time.kind", "booking.kind as booking_kind", "booking.source", "booking.created_at", "booking.status", "org.display_name as who",
      "program.name as program", "program.kind as program_kind", "court_block.reason", sql<Date>`lower(court_time.during)`.as("start"), sql<Date>`upper(court_time.during)`.as("end")])
    .select((eb) => eb.selectFrom("open_match").select("open_match.booking_id").whereRef("open_match.booking_id", "=", "booking.id").as("open_match"))
    .where("court_time.active", "=", true).where("court_time.kind", "in", ["booking", "session", "block"]).where("court_time.court_id", "in", courts.map((c) => c.id))
    .where(sql<boolean>`upper(court_time.during) > ${now} AND lower(court_time.during) < ${end}`)
    .where((eb) => eb.or([eb("court_time.kind", "!=", "booking"), eb("booking.status", "in", ["confirmed", "completed"])]))
    .orderBy(sql`lower(court_time.during)`).execute() : [];
  type Row = (typeof rows)[number];
  const stateOf = (r: Row): CourtState => r.kind === "block" ? "blocked" : r.kind === "session" ? "program"
    : r.booking_kind === "lesson" ? "lesson" : r.source === "desk" && r.created_at && new Date(r.created_at).getTime() >= new Date(r.start).getTime() - WALK_IN_MINUTES * 60_000 ? "walk_in" : "in_use";
  const what = (r: Row) => ({ state: stateOf(r), start: new Date(r.start), end: new Date(r.end), program: r.program, program_kind: r.program_kind, reason: r.reason,
    who: o.people && r.kind === "booking" ? r.who : null, open_match: Boolean(r.open_match) });
  return { time_zone: tz, date: today, locations: locs.map((l) => ({ id: l.id, name: l.name, courts: courts.filter((c) => c.location_id === l.id).map((c) => {
    const mine = rows.filter((r) => r.court_id === c.id);
    const cur = mine.find((r) => new Date(r.start) <= now), next = mine.find((r) => new Date(r.start) > now);
    return { id: c.id, name: c.name, now: cur ? what(cur) : null, next: next ? what(next) : null };
  }) })).filter((l) => l.courts.length) };
}
