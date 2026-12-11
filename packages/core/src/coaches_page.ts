// The Coaches page (the WebCoaches board): every coach with today's state and their week, from what's actually on.
//
// - Today: off (time off), covering a date (a cover someone said yes to, session.cover), time off asked (a
//   coach.time_off_request waiting for a yes), how many sessions and lessons, or free. Each in the club's time zone.
// - The week: seven club days from today, each with what they run (sessions, lessons), a day off, a date they're the
//   first suggestion to cover while nobody has said yes ("Dani's class, if someone says yes"), a date of theirs that
//   needs cover, and open lesson slots: their lesson hours that day less what they're doing.
// - A time-off ask waiting: its dates, the dates it affects and the cover suggested for each (coverSuggestions); the
//   page says yes or no through /runs/:id/approve and /decline, as Today does. And what was decided lately, with Undo.
// - What a coach can change: the coach role's grants as the permission catalogue has them (roles.ts), never written out
//   by hand, and the sensitive actions it doesn't hold.
import { sql } from "kysely";
import type { Db, Trx } from "./db.ts";
import { localDate, onDate, weekdayOf } from "./clock.ts";
import { coachSchedule } from "./lessons.ts";
import { coverSuggestions, datesNeedingCover } from "./coach_day.ts";
import { roleGrantsView } from "./roles.ts";

const NONE = "00000000-0000-0000-0000-000000000000";
const DAY = 86400_000;
/** What people ask whether a coach may do: shown as "can't" when the coach role doesn't hold them. */
export const COACH_ASKED = ["coach.set_rates", "coach.set_pay", "program.set_prices", "series.edit", "session.cover", "enrolment.remove", "booking.refund"];

export type TodayState = { state: "off"; note: string | null } | { state: "covering"; title: string; start: Date } | { state: "asked" } | { state: "busy"; count: number } | { state: "free" };
export type WeekItem = { kind: "session" | "lesson" | "open" | "cover_offer" | "needs_cover"; start: Date; end: Date; title: string; courts: string[]; players: number | null; places: number | null;
  /** For a date to cover: whose it is; for a date of theirs that needs cover: who's suggested (null: nobody fits). */
  other: string | null; session_id: string | null; program_id: string | null };

/** The days of the week strip: today and the six after, in the club's time. */
function weekDays(now: Date, tz: string) {
  const today = localDate(now, tz);
  return Array.from({ length: 7 }, (_, k) => { const d = localDate(new Date(onDate(today, "12:00", tz).getTime() + k * DAY), tz); return { date: d, from: onDate(d, "00:00", tz), to: onDate(d, "24:00", tz) }; });
}

/** Every coach (or only `only`) with today, their week, time-off asks waiting and decided lately, and their profile. */
export async function coachesPage(db: Db | Trx, o: { now: Date; only?: string | null }) {
  const now = o.now, tz = (await db.selectFrom("club").select("time_zone").executeTakeFirstOrThrow()).time_zone, days = weekDays(now, tz);
  const weekFrom = days[0]!.from, weekTo = days[6]!.to, todayTo = days[0]!.to;
  const people = await db.selectFrom("person_role").innerJoin("role", "role.id", "person_role.role_id").innerJoin("person", "person.id", "person_role.person_id")
    .select(["person.id", "person.display_name as name"]).distinct().where("role.key", "=", "coach").where("person_role.active", "=", true).where("role.active", "=", true)
    .where("person.status", "!=", "archived").$if(Boolean(o.only), (q) => q.where("person.id", "=", o.only!)).orderBy("person.display_name").execute();
  const ids = people.length ? people.map((p) => p.id) : [NONE];
  const roles = await db.selectFrom("person_role").innerJoin("role", "role.id", "person_role.role_id").select(["person_role.person_id", "role.key", "role.system", "role.name"])
    .where("person_role.person_id", "in", ids).where("person_role.active", "=", true).where("role.active", "=", true).where("role.key", "!=", "member").execute();
  const profiles = await db.selectFrom("coach").selectAll().where("person_id", "in", ids).execute();
  const hours = await db.selectFrom("coach_hours").innerJoin("location", "location.id", "coach_hours.location_id").select(["coach_hours.coach_id", "coach_hours.location_id", "location.name as location", "coach_hours.weekday", "coach_hours.starts", "coach_hours.ends"])
    .where("coach_hours.coach_id", "in", ids).where("coach_hours.active", "=", true).orderBy("coach_hours.weekday").orderBy("coach_hours.starts").execute();
  const off = await db.selectFrom("coach_time_off").select(["id", "coach_id", "note", sql<Date>`lower(during)`.as("start"), sql<Date>`upper(during)`.as("end")])
    .where("coach_id", "in", ids).where("active", "=", true).where(sql<boolean>`upper(during) > ${weekFrom}`).orderBy(sql`lower(during)`).execute();
  // Time off asked and not answered yet, and asks decided in the last day (for "Approved" with Undo).
  const asks = await db.selectFrom("action_run").select(["id", "input", "plan", "status", "created_at", "plan_expires_at", "approved_by", "applied_at", "ended_at", "error", "undo_kind"])
    .where("action", "=", "coach.time_off_request").where(sql<string>`input->>'person_id'`, "in", ids)
    .where((eb) => eb.or([eb.and([eb("status", "=", "awaiting_approval"), eb("plan_expires_at", ">", now)]),
      eb.and([eb("status", "in", ["applied", "undone", "failed"]), eb(sql<Date>`coalesce(applied_at, ended_at)`, ">", new Date(now.getTime() - DAY))])])).orderBy("created_at").execute();
  const undone = new Set(asks.filter((a) => a.status === "undone").map((a) => a.id));
  // Dates in the week whose coach is off (or that have none): who's suggested to cover each, worked out once.
  const needing = await datesNeedingCover(db, now > weekFrom ? now : weekFrom, weekTo);
  const best = new Map<string, { coach_id: string; name: string } | null>();
  for (const d of needing) best.set(d.session_id, (await coverSuggestions(db, d.session_id, now))[0] ?? null);
  // Today's dates someone covers: a cover said yes to and still standing.
  const covers = await db.selectFrom("action_run").select([sql<string>`input->>'session_id'`.as("session_id"), sql<string>`input->>'coach_id'`.as("coach_id")])
    .where("action", "=", "session.cover").where("status", "=", "applied").where("applied_at", ">", new Date(now.getTime() - 30 * DAY)).execute();
  const placesOf = async (sessionId: string, programId: string) => {
    const r = await db.selectFrom("session").innerJoin("program", "program.id", "session.program_id").select(["session.capacity_override", "program.capacity"]).where("session.id", "=", sessionId).executeTakeFirst();
    return r ? r.capacity_override ?? r.capacity : null;
  };
  const courtNames = async (sessionId: string) => (await db.selectFrom("court_time").innerJoin("court", "court.id", "court_time.court_id").select("court.name")
    .where("court_time.session_id", "=", sessionId).where("court_time.active", "=", true).orderBy("court.sort").orderBy("court.name").execute()).map((c) => c.name);

  const out = [];
  for (const p of people) {
    const pr = profiles.find((x) => x.person_id === p.id) ?? null, mine = off.filter((x) => x.coach_id === p.id);
    const items = await coachSchedule(db, p.id, weekFrom, weekTo);
    const week = [];
    for (const d of days) {
      const dayOff = mine.find((x) => new Date(x.start) < d.to && new Date(x.end) > d.from) ?? null;
      const list: WeekItem[] = [];
      for (const r of items.filter((x) => new Date(x.start) >= d.from && new Date(x.start) < d.to)) {
        if (list.some((x) => x.session_id === r.id || (r.kind === "lesson" && x.kind === "lesson" && x.start.getTime() === new Date(r.start).getTime()))) {
          const same = list.find((x) => x.kind === "lesson" && x.start.getTime() === new Date(r.start).getTime());
          if (r.kind === "lesson" && same && !same.courts.includes(r.court)) same.courts.push(r.court);
          continue;
        }
        if (r.kind === "lesson") list.push({ kind: "lesson", start: new Date(r.start), end: new Date(r.end), title: r.players_names ?? "", courts: [r.court], players: r.players, places: null, other: null, session_id: null, program_id: null });
        else {
          const need = needing.find((x) => x.session_id === r.id), cover = need ? best.get(r.id) ?? null : null;
          list.push({ kind: need ? "needs_cover" : "session", start: new Date(r.start), end: new Date(r.end), title: r.name, courts: await courtNames(r.id), players: r.booked, places: await placesOf(r.id, r.program_id),
            other: cover?.name ?? null, session_id: r.id, program_id: r.program_id });
        }
      }
      // A date this coach is the first one suggested to cover, while nobody has said yes.
      for (const n of needing.filter((x) => x.start >= d.from && x.start < d.to && best.get(x.session_id)?.coach_id === p.id))
        list.push({ kind: "cover_offer", start: n.start, end: n.end, title: n.program, courts: await courtNames(n.session_id), players: n.players, places: await placesOf(n.session_id, n.program_id), other: n.coach, session_id: n.session_id, program_id: n.program_id });
      // Open lesson slots: their lesson hours that day less what they're doing (nothing on a day off, nothing past).
      if (!dayOff && pr?.lessons && Object.keys((pr.rates ?? {}) as object).length) {
        for (const h of hours.filter((x) => x.coach_id === p.id && x.weekday === weekdayOf(d.date))) {
          let a = Math.max(onDate(d.date, h.starts.slice(0, 5), tz).getTime(), now.getTime());
          const end = onDate(d.date, h.ends.slice(0, 5), tz).getTime();
          const busy = list.filter((x) => x.kind !== "open").map((x) => [x.start.getTime(), x.end.getTime()] as const).sort((x, y) => x[0] - y[0]);
          for (const [s, e] of [...busy, [end, end] as const]) {
            const b = Math.min(s, end);
            if (b - a >= 60 * 60_000) list.push({ kind: "open", start: new Date(a), end: new Date(b), title: h.location, courts: [], players: null, places: null, other: null, session_id: null, program_id: null });
            a = Math.max(a, e);
            if (a >= end) break;
          }
        }
      }
      list.sort((x, y) => x.start.getTime() - y.start.getTime());
      week.push({ date: d.date, off: dayOff ? { note: dayOff.note } : null, items: list });
    }
    const today = week[0]!, offNow = mine.find((x) => new Date(x.start) <= now && new Date(x.end) > now) ?? (today.off ? mine.find((x) => new Date(x.start) < todayTo && new Date(x.end) > now) : null);
    const asked = asks.filter((a) => (a.input as { person_id: string }).person_id === p.id);
    const waiting = asked.filter((a) => a.status === "awaiting_approval");
    const coveringToday = today.items.find((x) => x.kind === "session" && covers.some((c) => c.session_id === x.session_id && c.coach_id === p.id) && x.end > now);
    const running = today.items.filter((x) => (x.kind === "session" || x.kind === "lesson" || x.kind === "needs_cover") && x.end > now).length;
    const state: TodayState = offNow ? { state: "off", note: offNow.note } : coveringToday ? { state: "covering", title: coveringToday.title, start: coveringToday.start }
      : waiting.length ? { state: "asked" } : running ? { state: "busy", count: running } : { state: "free" };
    const requests = [];
    for (const a of waiting) {
      const i = a.input as { from: string; to: string; note?: string };
      const from = onDate(i.from, "00:00", tz), to = onDate(i.to, "24:00", tz);
      const dates = await db.selectFrom("session").innerJoin("program", "program.id", "session.program_id").select(["session.id", "session.program_id", "session.starts_at", "program.name"])
        .where("session.coach_id", "=", p.id).where("session.status", "!=", "cancelled").where("program.status", "!=", "cancelled").where("session.starts_at", "<", to).where("session.ends_at", ">", from)
        .where("session.starts_at", ">", now).orderBy("session.starts_at").execute();
      const affected = [];
      for (const s of dates) {
        const c = (await coverSuggestions(db, s.id, now))[0] ?? null;
        affected.push({ session_id: s.id, program_id: s.program_id, title: s.name, start: new Date(s.starts_at), cover: c ? { coach_id: c.coach_id, name: c.name, why: c.why } : null });
      }
      const lessons = await db.selectFrom("booking").innerJoin("court_time", "court_time.booking_id", "booking.id").select("booking.id").distinct().where("booking.coach_id", "=", p.id)
        .where("booking.status", "=", "confirmed").where("court_time.active", "=", true).where(sql<boolean>`court_time.during && tstzrange(${from}, ${to})`).execute();
      requests.push({ run_id: a.id, from: i.from, to: i.to, note: i.note ?? null, asked_at: a.created_at, undo: a.undo_kind, dates: affected, lessons: lessons.length });
    }
    const decided = asked.filter((a) => a.status !== "awaiting_approval").map((a) => {
      const i = a.input as { from: string; to: string }, e = a.error as { code?: string } | null;
      const outcome = a.status === "applied" || a.status === "undone" ? "approved" as const : e?.code === "error.declined" ? "declined" as const : null;
      return outcome ? { run_id: a.id, outcome, from: i.from, to: i.to, at: a.applied_at ?? a.ended_at, undoable: outcome === "approved" && a.undo_kind !== "none" && !undone.has(a.id), undone: undone.has(a.id) } : null;
    }).filter(Boolean);
    const theirHours = hours.filter((h) => h.coach_id === p.id);
    out.push({ id: p.id, name: p.name, roles: roles.filter((r) => r.person_id === p.id).map((r) => ({ key: r.key, name: r.system ? null : r.name })),
      levels: pr && pr.level_min !== null && pr.level_max !== null ? { min: Number(pr.level_min), max: Number(pr.level_max) } : null,
      locations: [...new Set(theirHours.map((h) => h.location))], today: state, week, requests, decided,
      profile: pr ? { ...pr, rates: pr.rates as Record<string, number>, member_rates: (pr.member_rates ?? {}) as Record<string, number>, photo: pr.photo_id ? `/public/photos/${pr.photo_id}` : null } : null,
      hours: theirHours.map((h) => ({ location_id: h.location_id, weekday: h.weekday, starts: h.starts.slice(0, 5), ends: h.ends.slice(0, 5) })),
      time_off: mine.filter((x) => new Date(x.end) > now).map((x) => ({ id: x.id, note: x.note, from: localDate(new Date(x.start), tz), to: localDate(new Date(new Date(x.end).getTime() - 1), tz) })) });
  }
  return { time_zone: tz, now, days: days.map((d) => d.date), coaches: out,
    counts: { coaches: out.length, off_today: out.filter((c) => c.today.state === "off").length,
      waiting: out.reduce((n, c) => n + c.requests.length, 0) + needing.filter((d) => d.start < weekTo).length } };
}

/** What the coach role lets a coach do, from the permission catalogue (roles.ts roleGrantsView): each action with whose
 *  (their own, or anyone's) and whether it waits for a yes; and the actions people ask about (COACH_ASKED) it doesn't hold. */
export async function coachCan(db: Db | Trx) {
  const held = await roleGrantsView(db, "coach");
  return { can: held.map((h) => ({ action: h.action, scope: h.scope, approval: h.approval })), cannot: COACH_ASKED.filter((a) => !held.some((h) => h.action === a)) };
}
