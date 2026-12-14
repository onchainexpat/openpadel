// Reports (the staff app's Reports page, /staff/reports, its CSV and the `reports` tool): for one location or all of
// them, over club days (at most REPORT_MAX_DAYS):
//
// - each day's occupancy and revenue, as before: court hours open, what used them (bookings, program dates,
//   Playtomic's copies) and what was blocked, and the money the books recorded that day by type, before tax;
// - court use by weekday and hour: the share of each hour's open court time that was used, in the club's opening
//   hours on its clock (each court's own hours that day, less what was blocked), with the overall share and the
//   fullest and emptiest three-hour stretches of weekdays and of weekends;
// - revenue by type against the period of the same length just before: courts, lessons, memberships, clinics and
//   courses (clinic and course programs), events and socials (leagues, tournaments, socials), and other income
//   (card payments recorded after a restore). The same books as the days: what was taken less refunds, before tax.
//   The books don't keep a location, so money is the club's, whichever location is picked;
// - paying members, week by week (weeks ending on the last day asked for): people holding a paid membership (a
//   price of its own above 0: sold, joined or brought in, not given) that's on at the end of the week, replayed from each membership's recorded changes: active or
//   a renewal being retried counts; paused, ended, not started yet (a founding member before the plan starts)
//   or free (a comp) doesn't. A family membership counts its holder, once;
// - showing up and fair games: no-shows, late cancels and how many of those courts someone else booked, suggested
//   teams kept and close games.
import { sql } from "kysely";
import type { Db, Trx } from "./db.ts";
import { atLocal, localDate, onDate, weekdayOf } from "./clock.ts";
import { courtOpeningsOn, occupied, spanOf } from "./bookings.ts";
import { KumiError } from "./errors.ts";
import { matchTeams } from "./results.ts";

export const REPORT_MAX_DAYS = 92;
/** Kinds of program whose money is "events and socials"; every other kind's is "clinics and courses". */
export const EVENT_KINDS = ["league", "tournament", "social"];
/** A close game: every set within this many games. */
export const CLOSE_GAMES = 2;
export type RevenueType = "courts" | "lessons" | "memberships" | "clinics" | "events" | "other";
export const REVENUE_TYPES: RevenueType[] = ["courts", "lessons", "memberships", "clinics", "events", "other"];

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const pct = (n: number, of: number) => of > 0 ? Math.round(n / of * 1000) / 10 : null;
const hours = (min: number) => Math.round(min / 60 * 100) / 100;

type Loc = { id: string; name: string; time_zone: string };

/** One location's (or every location's, with "" or "all") report for the club days from `from` to `to`. */
export async function clubReport(db: Db | Trx, q: { locationId: string; from: string; to: string; now: Date }) {
  const all = !q.locationId || q.locationId === "all";
  if ((!all && !/^[0-9a-f-]{36}$/i.test(q.locationId)) || !YMD.test(q.from) || !YMD.test(q.to) || q.to < q.from)
    throw new KumiError("error.invalid_input", { details: "location_id (or all), from and to (YYYY-MM-DD)" }, 400);
  const club = await db.selectFrom("club").select("time_zone").executeTakeFirstOrThrow();
  const locs: Loc[] = await db.selectFrom("location").select(["id", "name", "time_zone"]).where("archived_at", "is", null)
    .$if(!all, (x) => x.where("id", "=", q.locationId)).orderBy("name").execute();
  if (!all && !locs.length) throw new KumiError("error.invalid_input", { details: "location_id (or all), from and to (YYYY-MM-DD)" }, 400);
  // A report shows at most REPORT_MAX_DAYS days: the books and courts past the last of them aren't read.
  const days: string[] = [];
  for (let d = q.from; d <= q.to && days.length < REPORT_MAX_DAYS; d = addDays(d, 1)) days.push(d);
  const from = q.from, last = days.at(-1)!;
  // Money and members are on the club's clock (one location's own, when one is picked, as the days always were).
  const tz = all ? club.time_zone : locs[0]!.time_zone;

  const use = await courtUse(db, locs, days);
  const money = await revenue(db, { from, to: last, tz, locationIds: all ? null : locs.map((l) => l.id) });
  const rows = days.map((date) => {
    const u = use.days.get(date)!, m = money.days.get(date);
    const c = (k: string) => m?.get(k) ?? 0;
    return { date, open_hours: hours(u.open), courts: u.courts, court_hours: hours(u.capacity), booked_hours: hours(u.all.booking ?? 0), program_hours: hours(u.all.session ?? 0),
      playtomic_hours: hours(u.all.mirror ?? 0), blocked_hours: hours(u.blocked), occupancy_percent: u.capacity - u.blocked > 0 ? Math.round(u.used / (u.capacity - u.blocked) * 1000) / 10 : 0,
      court_revenue_cents: c("courts"), lesson_revenue_cents: c("lessons"), program_revenue_cents: c("clinics") + c("events"), membership_revenue_cents: c("memberships"),
      tax_cents: c("tax"), found_revenue_cents: c("after_restore") };
  });
  return {
    location: all ? null : locs[0]!.name, location_id: all ? null : locs[0]!.id, from, to: last, time_zone: tz, rows,
    court_use: use.heat, revenue: money.byType,
    members: await payingMembers(db, { from, to: last, tz, now: q.now }),
    play: await showingUp(db, { locationIds: locs.map((l) => l.id), from, to: last, tz, now: q.now }),
  };
}

// ---- Court use ----
/** Each day's hours and use (as the day rows count them), and the weekday-by-hour grid: for each local hour, the
 *  minutes courts were open (less blocked) and used. Monday is row 0. */
async function courtUse(db: Db | Trx, locs: Loc[], days: string[]) {
  const perDay = new Map(days.map((d) => [d, { open: 0, courts: 0, capacity: 0, blocked: 0, used: 0, all: {} as Record<string, number> }]));
  const cap = Array.from({ length: 7 }, () => new Array<number>(24).fill(0)), used = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  for (const loc of locs) {
    const courts = (await db.selectFrom("court").select("id").where("location_id", "=", loc.id).where("archived_at", "is", null).where("bookable", "=", true).execute()).map((x) => x.id);
    if (!courts.length) continue;
    const openings = await courtOpeningsOn(db, loc.id, courts, days);
    const bounds = (day: string) => { const [y, m, d] = day.split("-").map(Number) as [number, number, number]; return Array.from({ length: 25 }, (_, h) => atLocal(y, m, d, h, loc.time_zone).getTime()); };
    const first = bounds(days[0]!)[0]!, end = bounds(days.at(-1)!)[24]!;
    const held = await occupied(db, courts, new Date(first), new Date(end), new Date(0));
    const byCourt = new Map<string, typeof held>();
    for (const it of held) byCourt.set(it.court_id, [...(byCourt.get(it.court_id) ?? []), it]);
    for (const day of days) {
      const b = bounds(day), dayStart = b[0]!, dayEnd = b[24]!, row = perDay.get(day)!, wd = (weekdayOf(day) + 6) % 7;
      const hrs = openings.get(day)!, span = spanOf([...hrs.values()]);
      row.open = Math.max(row.open, span ? (span.closes.getTime() - span.opens.getTime()) / 60_000 : 0);
      row.courts += courts.length;
      for (const court of courts) {
        const h = hrs.get(court) ?? null;
        const o = h ? h.opens.getTime() : 0, c = h ? h.closes.getTime() : 0;
        if (h) row.capacity += (c - o) / 60_000;
        // Each local hour's open minutes (a 25-hour day's repeated hour counts in the hour it is on the clock).
        const blockedIn = new Array<number>(24).fill(0), usedIn = new Array<number>(24).fill(0);
        for (const it of byCourt.get(court) ?? []) {
          const s = Math.max(new Date(it.start).getTime(), dayStart), e = Math.min(new Date(it.end).getTime(), dayEnd);
          if (e <= s) continue;
          // What was booked counts whatever the hours say; occupancy counts the time inside them.
          row.all[it.kind] = (row.all[it.kind] ?? 0) + (e - s) / 60_000;
          if (!h) continue;
          const is = Math.max(s, o), ie = Math.min(e, c);
          if (ie <= is) continue;
          const isUse = it.kind === "booking" || it.kind === "session" || it.kind === "mirror";
          if (isUse) row.used += (ie - is) / 60_000; else if (it.kind === "block") row.blocked += (ie - is) / 60_000;
          for (let H = 0; H < 24; H++) {
            const m = Math.min(ie, b[H + 1]!) - Math.max(is, b[H]!);
            if (m > 0) { if (isUse) usedIn[H]! += m / 60_000; else if (it.kind === "block") blockedIn[H]! += m / 60_000; }
          }
        }
        if (!h) continue;
        for (let H = 0; H < 24; H++) {
          const m = (Math.min(c, b[H + 1]!) - Math.max(o, b[H]!)) / 60_000;
          if (m > 0) { cap[wd]![H]! += Math.max(0, m - blockedIn[H]!); used[wd]![H]! += usedIn[H]!; }
        }
      }
    }
  }
  const open = (H: number) => cap.some((r) => r[H]! > 0);
  const firstHour = [...Array(24).keys()].find(open) ?? 8, lastHour = [...Array(24).keys()].reverse().find(open) ?? 21;
  const cells = [];
  for (let wd = 0; wd < 7; wd++) for (let H = firstHour; H <= lastHour; H++)
    cells.push({ weekday: wd, hour: H, open_hours: hours(cap[wd]![H]!), used_hours: hours(used[wd]![H]!), percent: cap[wd]![H]! > 0 ? Math.round(Math.min(1, used[wd]![H]! / cap[wd]![H]!) * 100) : null });
  const sumOf = (g: number[][]) => g.flat().reduce((a, b) => a + b, 0);
  // The fullest and emptiest stretch of three hours (fewer when the club opens fewer) across weekdays, and across
  // weekends, each counted together: every hour in it open on those days.
  const groups: ["weekdays" | "weekends", number[]][] = [["weekdays", [0, 1, 2, 3, 4]], ["weekends", [5, 6]]];
  const width = Math.min(3, lastHour - firstHour + 1);
  const stretches: { days: "weekdays" | "weekends"; from_hour: number; to_hour: number; percent: number }[] = [];
  for (const [name, wds] of groups) for (let H = firstHour; H + width - 1 <= lastHour; H++) {
    const hs = [...Array(width).keys()].map((i) => H + i);
    if (!hs.every((h) => wds.some((wd) => cap[wd]![h]! > 0))) continue;
    const c = hs.reduce((n, h) => n + wds.reduce((m, wd) => m + cap[wd]![h]!, 0), 0), u = hs.reduce((n, h) => n + wds.reduce((m, wd) => m + used[wd]![h]!, 0), 0);
    stretches.push({ days: name, from_hour: H, to_hour: H + width, percent: Math.round(Math.min(1, u / c) * 100) });
  }
  const fullest = stretches.length ? stretches.reduce((a, b) => (b.percent > a.percent ? b : a)) : null;
  const emptiest = stretches.length ? stretches.reduce((a, b) => (b.percent < a.percent ? b : a)) : null;
  const total = sumOf(cap);
  return { days: perDay, heat: { first_hour: firstHour, last_hour: lastHour, open_hours: hours(total), used_hours: hours(sumOf(used)),
    percent: total > 0 ? Math.round(Math.min(1, sumOf(used) / total) * 100) : null, fullest, emptiest: emptiest && fullest && emptiest !== fullest ? emptiest : null, cells } };
}

// ---- Revenue ----
/** The books' revenue each club day, by type (programs split by kind), before tax, for the days asked for and the
 *  same number of days just before; and the totals by type for both. */
async function revenue(db: Db | Trx, q: { from: string; to: string; tz: string; locationIds: string[] | null }) {
  const n = daysBetween(q.from, q.to) + 1, before = addDays(q.from, -n);
  const readFrom = onDate(addDays(before, -1), "00:00", q.tz), readTo = onDate(addDays(q.to, 2), "00:00", q.tz);
  const day = sql<string>`to_char(ledger_txn.at AT TIME ZONE ${q.tz}, 'YYYY-MM-DD')`;
  // A program's money is told by the run that posted it: the enrolments (or their payments, or refunds) it wrote. All
  // of them events (league, tournament, social): events and socials; otherwise clinics and courses.
  const eventish = sql<boolean | null>`(SELECT bool_and(p.kind IN (${sql.join(EVENT_KINDS)})) FROM program p WHERE p.id IN (
      SELECT e.program_id FROM entity_change ec JOIN enrolment e ON ec.entity = 'enrolment' AND e.id::text = ec.entity_id WHERE ec.action_run_id = ledger_txn.action_run_id
      UNION SELECT e.program_id FROM entity_change ec JOIN payment pay ON ec.entity = 'payment' AND pay.id::text = ec.entity_id JOIN enrolment e ON e.id = pay.enrolment_id WHERE ec.action_run_id = ledger_txn.action_run_id
      UNION SELECT e.program_id FROM entity_change ec JOIN refund r ON ec.entity = 'refund' AND r.id::text = ec.entity_id JOIN payment pay ON pay.id = r.payment_id JOIN enrolment e ON e.id = pay.enrolment_id WHERE ec.action_run_id = ledger_txn.action_run_id))`;
  const rows = await db.selectFrom("ledger_entry").innerJoin("ledger_txn", "ledger_txn.id", "ledger_entry.txn_id").innerJoin("ledger_account", "ledger_account.id", "ledger_entry.account_id")
    .select([day.as("day"), "ledger_account.revenue_type", sql<boolean | null>`CASE WHEN ledger_account.revenue_type = 'programs' THEN ${eventish} END`.as("events"), sql<string>`sum(-ledger_entry.amount_cents)`.as("cents")])
    .where("ledger_account.kind", "=", "revenue").where("ledger_txn.at", ">=", readFrom).where("ledger_txn.at", "<", readTo)
    .where(sql<boolean>`(ledger_txn.at AT TIME ZONE ${q.tz})::date BETWEEN ${before}::date AND ${q.to}::date`)
    .groupBy([sql`1`, "ledger_account.revenue_type", sql`3`]).execute();
  // The tax on each day's receipts for courts and lessons (the only taxed things) comes off, refunds giving theirs back:
  // the receipt's day is when it was issued. One location's report takes off its own courts' tax, as it always has.
  const taxRows = await db.selectFrom("receipt").innerJoin("payment", "payment.id", "receipt.payment_id").innerJoin("booking_player", "booking_player.id", "payment.booking_player_id")
    .innerJoin("booking", "booking.id", "booking_player.booking_id")
    .select([sql<string>`to_char(receipt.paid_at AT TIME ZONE ${q.tz}, 'YYYY-MM-DD')`.as("day"), sql<string>`CASE WHEN booking.kind = 'lesson' THEN 'lessons' ELSE 'courts' END`.as("type"),
      sql<string>`sum(CASE WHEN receipt.kind = 'refund' THEN -receipt.tax_cents ELSE receipt.tax_cents END)`.as("cents")])
    .$if(Boolean(q.locationIds), (x) => x.where("booking.location_id", "in", q.locationIds!)).where("receipt.tax_cents", ">", 0)
    .where("receipt.paid_at", ">=", readFrom).where("receipt.paid_at", "<", readTo)
    .where(sql<boolean>`(receipt.paid_at AT TIME ZONE ${q.tz})::date BETWEEN ${before}::date AND ${q.to}::date`).groupBy([sql`1`, sql`2`]).execute();
  const days = new Map<string, Map<string, number>>();
  const add = (d: string, k: string, c: number) => { const m = days.get(d) ?? new Map<string, number>(); m.set(k, (m.get(k) ?? 0) + c); days.set(d, m); };
  for (const r of rows) {
    const t = r.revenue_type, c = Number(r.cents);
    const key = t === "programs" ? (r.events ? "events" : "clinics") : t === "courts" || t === "lessons" || t === "memberships" || t === "after_restore" ? t : "other_type";
    add(r.day, key, c);
  }
  for (const r of taxRows) { const c = Number(r.cents); add(r.day, r.type, -c); add(r.day, "tax", c); }
  const typeOf = (k: string): RevenueType | null => k === "after_restore" || k === "other_type" ? "other" : (REVENUE_TYPES as string[]).includes(k) ? k as RevenueType : null;
  const now = new Map<RevenueType, number>(), prev = new Map<RevenueType, number>();
  for (const [d, m] of days) for (const [k, c] of m) {
    const t = typeOf(k);
    if (!t) continue;
    const into = d >= q.from ? now : prev;
    into.set(t, (into.get(t) ?? 0) + c);
  }
  const total = REVENUE_TYPES.reduce((s, t) => s + (now.get(t) ?? 0), 0), prevTotal = REVENUE_TYPES.reduce((s, t) => s + (prev.get(t) ?? 0), 0);
  const change = (a: number, b: number) => b > 0 ? Math.round((a - b) / b * 1000) / 10 : null;
  const types = REVENUE_TYPES.filter((t) => t !== "other" || now.get("other") || prev.get("other")).map((t) => {
    const cents = now.get(t) ?? 0, before_ = prev.get(t) ?? 0;
    return { type: t, cents, share_percent: total > 0 ? Math.round(cents / total * 1000) / 10 : null, previous_cents: before_, change_percent: change(cents, before_) };
  });
  // The days' own rows keep their split: only the asked-for days.
  const shown = new Map([...days].filter(([d]) => d >= q.from));
  return { days: shown, byType: { types, total_cents: total, previous_total_cents: prevTotal, change_percent: change(total, prevTotal),
    previous: { from: before, to: addDays(q.from, -1) }, club_wide: true } };
}

// ---- Paying members ----
type Snap = { at: number; status: string; price: number | null; plan: string; paused_from: string | null; paused_until: string | null; period_end: string | null };
/** People holding a paid membership that's on, at the end of each week ending on `to` and every 7 days before it
 *  (weeks that end inside the range). Replayed from each membership's recorded rows: exact from its first record;
 *  memberships brought in from another system count from their start, so weeks before the latest of those imports
 *  can miss memberships that had ended before it (`exact_from`). */
async function payingMembers(db: Db | Trx, q: { from: string; to: string; tz: string; now: Date }) {
  const ends: string[] = [];
  for (let d = q.to; d >= addDays(q.from, 6); d = addDays(d, -7)) ends.unshift(d);
  if (!ends.length) ends.push(q.to);
  const lastAt = Math.min(onDate(q.to, "24:00", q.tz).getTime(), q.now.getTime());
  const ms = await db.selectFrom("membership").select(["id", "person_id", "plan_id", "status", "price_cents", "started_at", "ended_at", "paused_from", "paused_until", "current_period_end", "brought_from", "source", "created_at"])
    .where("started_at", "<=", new Date(lastAt)).execute();
  // Each recorded row of a membership, on its change's own clock (when it was applied).
  const changes = ms.length ? await db.selectFrom("entity_change").innerJoin("action_run", "action_run.id", "entity_change.action_run_id")
    .select(["entity_change.entity_id", sql<Date>`coalesce(action_run.applied_at, entity_change.at)`.as("at"), sql<string>`after->>'status'`.as("status"), sql<string | null>`after->>'price_cents'`.as("price"),
    sql<string>`after->>'plan_id'`.as("plan"), sql<string | null>`after->>'paused_from'`.as("paused_from"), sql<string | null>`after->>'paused_until'`.as("paused_until"),
    sql<string | null>`after->>'current_period_end'`.as("period_end")])
    .where("entity_change.entity", "=", "membership").where(sql<Date>`coalesce(action_run.applied_at, entity_change.at)`, "<=", new Date(lastAt)).orderBy(sql`2`).orderBy("entity_change.id").execute() : [];
  const hist = new Map<string, Snap[]>();
  for (const c of changes) hist.set(c.entity_id, [...(hist.get(c.entity_id) ?? []), { at: c.at.getTime(), status: c.status, price: c.price === null ? null : Number(c.price), plan: c.plan,
    paused_from: c.paused_from, paused_until: c.paused_until, period_end: c.period_end }]);
  const iso = (d: Date | null) => d ? d.toISOString() : null;
  const onAt = (s: Snap, t: number) => {
    // A price of its own: sold, joined or brought in. One given at the desk (a comp) has none.
    const paid = (s.price ?? 0) > 0;
    const paused = s.paused_from !== null && s.paused_until !== null && Date.parse(s.paused_from) <= t && t < Date.parse(s.paused_until);
    const live = s.status === "past_due" || (s.status === "active" && (s.period_end === null || Date.parse(s.period_end) > t));
    return paid && live && !paused;
  };
  const count = (t: number) => {
    const people = new Set<string>();
    for (const m of ms) {
      if (m.started_at.getTime() > t) continue;
      const h = hist.get(m.id);
      // No record of it (put in before the record began): as it is now, from its start.
      const now: Snap = { at: m.started_at.getTime(), status: m.status, price: m.price_cents, plan: m.plan_id, paused_from: iso(m.paused_from), paused_until: iso(m.paused_until), period_end: iso(m.current_period_end) };
      let s: Snap | undefined;
      if (!h?.length) s = now;
      else { s = [...h].reverse().find((x) => x.at <= t); if (!s && h[0]!.status !== "upcoming") s = h[0]; }   // its first record stands for the time since its start
      if (s && onAt(s, t) && !(m.ended_at && m.ended_at.getTime() <= t)) people.add(m.person_id);
    }
    return people.size;
  };
  const weeks = ends.map((d) => { const at = Math.min(onDate(d, "24:00", q.tz).getTime(), q.now.getTime()); return { week_ending: d, count: count(at) }; });
  const brought = ms.filter((m) => m.brought_from || m.source === "import").map((m) => m.created_at.getTime());
  const exactFrom = brought.length ? localDate(new Date(Math.max(...brought)), q.tz) : null;
  const accounts = await db.selectFrom("person_role").innerJoin("role", "role.id", "person_role.role_id").select(sql<string>`count(DISTINCT person_role.person_id)`.as("n"))
    .where("role.key", "=", "member").where("person_role.active", "=", true).executeTakeFirstOrThrow();
  return { weeks: weeks.map((w, i) => ({ ...w, change: i ? w.count - weeks[i - 1]!.count : null, exact: !exactFrom || w.week_ending >= exactFrom })),
    exact_from: exactFrom, accounts: Number(accounts.n) };
}

// ---- Showing up, and fair games ----
/** Bookings (courts and lessons) for the days at the locations: no-shows among those played, late cancels (inside the
 *  free-cancel window their booking rules had) and how many of those courts someone else booked after; open matches
 *  with a confirmed result: whether the teams played were the suggested (fair) ones, worked out from each player's
 *  level just before, and close games (every set within CLOSE_GAMES games). */
async function showingUp(db: Db | Trx, q: { locationIds: string[]; from: string; to: string; tz: string; now: Date }) {
  const start = onDate(q.from, "00:00", q.tz), end = new Date(Math.min(onDate(q.to, "24:00", q.tz).getTime(), q.now.getTime()));
  const empty = { no_shows: { count: 0, of: 0, percent: null }, late_cancels: { count: 0, of: 0, percent: null, rebooked: 0, rebooked_percent: null },
    teams_kept: { count: 0, of: 0, percent: null }, close_games: { count: 0, of: 0, percent: null, suggested: { count: 0, of: 0, percent: null }, own: { count: 0, of: 0, percent: null } } };
  if (!q.locationIds.length || end <= start) return empty;
  const bookings = await db.selectFrom("booking").innerJoin("court_time", "court_time.booking_id", "booking.id").leftJoin("booking_policy", "booking_policy.id", "booking.policy_id")
    .select(["booking.id", "booking.status", "booking.cancelled_at", "booking.created_at", sql<number | null>`booking_policy.free_cancel_hours`.as("free_hours"),
      // When it starts: where it is now, or (cancelled) where it was last.
      sql<Date>`coalesce(min(lower(court_time.during)) FILTER (WHERE court_time.active), (array_agg(lower(court_time.during) ORDER BY court_time.id DESC))[1])`.as("starts"),
      sql<boolean>`bool_or(EXISTS (SELECT 1 FROM booking_player bp WHERE bp.booking_id = booking.id AND bp.no_show))`.as("no_show"),
      sql<boolean>`bool_or(EXISTS (SELECT 1 FROM court_time o JOIN booking ob ON ob.id = o.booking_id WHERE o.court_id = court_time.court_id AND o.active AND o.during && court_time.during
        AND ob.id <> booking.id AND ob.status IN ('confirmed', 'completed') AND ob.created_at >= booking.cancelled_at))`.as("rebooked")])
    .where("booking.location_id", "in", q.locationIds).where("booking.status", "in", ["confirmed", "completed", "cancelled"])
    .groupBy(["booking.id", "booking_policy.free_cancel_hours"])
    .having(sql<Date>`coalesce(min(lower(court_time.during)) FILTER (WHERE court_time.active), (array_agg(lower(court_time.during) ORDER BY court_time.id DESC))[1])`, ">=", start).having(sql<Date>`coalesce(min(lower(court_time.during)) FILTER (WHERE court_time.active), (array_agg(lower(court_time.during) ORDER BY court_time.id DESC))[1])`, "<", end).execute();
  const policy = await db.selectFrom("booking_policy").select("free_cancel_hours").where("active", "=", true).orderBy("version_no", "desc").executeTakeFirst();
  const played = bookings.filter((b) => b.status !== "cancelled");
  const noShows = played.filter((b) => b.no_show).length;
  const late = bookings.filter((b) => b.status === "cancelled" && b.cancelled_at
    && b.cancelled_at.getTime() > new Date(b.starts).getTime() - (b.free_hours ?? policy?.free_cancel_hours ?? 24) * 3_600_000);
  // Out of the bookings that were on the courts' sheet for these days, played or cancelled late (one cancelled in good
  // time gave the court back with time to spare).
  const lateOf = played.length + late.length, rebooked = late.filter((b) => b.rebooked).length;

  const games = await db.selectFrom("game").innerJoin("booking", "booking.id", "game.booking_id").innerJoin("open_match", "open_match.booking_id", "booking.id")
    .innerJoin("court_time", "court_time.booking_id", "booking.id")
    .select(["game.id", "game.booking_id", sql<Date>`min(lower(court_time.during))`.as("starts")])
    .where("game.status", "=", "confirmed").where("booking.location_id", "in", q.locationIds).where("court_time.active", "=", true)
    .groupBy(["game.id", "game.booking_id"]).having(sql`min(lower(court_time.during))`, ">=", start).having(sql`min(lower(court_time.during))`, "<", end).execute();
  let kept = 0, keptOf = 0;
  const close = { all: [0, 0], suggested: [0, 0], own: [0, 0] };
  if (games.length) {
    const ids = games.map((g) => g.id);
    const sides = await db.selectFrom("game_side").innerJoin("person", "person.id", "game_side.person_id").select(["game_side.game_id", "game_side.side", "game_side.person_id", "person.display_name"])
      .where("game_side.game_id", "in", ids).execute();
    const sets = await db.selectFrom("game_set").select(["game_id", "a", "b"]).where("game_id", "in", ids).execute();
    const players = await db.selectFrom("booking_player").select(["booking_id", "person_id", "id", sql<string | null>`coalesce(saved_by, added_by)`.as("brought_by")])
      .where("booking_id", "in", games.map((g) => g.booking_id!)).where("person_id", "is not", null).orderBy("id").execute();
    const people = [...new Set(sides.map((s) => s.person_id))];
    const events = await db.selectFrom("rating_event").select(["person_id", "at", "mu_after", "sigma_after", "level_after"]).where("person_id", "in", people).where("sport", "=", "padel").orderBy("at").execute();
    const now = await db.selectFrom("rating").select(["person_id", "mu", "sigma", "level"]).where("person_id", "in", people).where("sport", "=", "padel").execute();
    // Each player's level just before: their last rating change before the match, or (none before) where they stand now
    // if nothing has changed it since either, else the start everyone gets.
    const before = (pid: string, t: number) => {
      const e = events.filter((x) => x.person_id === pid);
      const last = [...e].reverse().find((x) => x.at.getTime() < t);
      if (last) return { mu: last.mu_after, sigma: last.sigma_after, level: last.level_after };
      const r = now.find((x) => x.person_id === pid);
      return e.length || !r ? { mu: null, sigma: null, level: null } : { mu: r.mu, sigma: r.sigma, level: r.level };
    };
    for (const g of games) {
      const side = sides.filter((s) => s.game_id === g.id), t = new Date(g.starts).getTime();
      const gs = sets.filter((s) => s.game_id === g.id);
      const isClose = gs.length > 0 && gs.every((s) => Math.abs(s.a - s.b) <= CLOSE_GAMES);
      let suggested: boolean | null = null;
      if (side.length === 4) {
        // In the order they joined, as the booking's teams are worked out.
        const order = players.filter((p) => p.booking_id === g.booking_id).map((p) => p.person_id!), ix = (id: string) => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
        const four = [...side].sort((x, y) => ix(x.person_id) - ix(y.person_id))
          .map((s) => ({ person_id: s.person_id, display_name: s.display_name, ...before(s.person_id, t), brought_by: players.find((p) => p.booking_id === g.booking_id && p.person_id === s.person_id)?.brought_by ?? null }));
        const fair = matchTeams(four).fair, a = new Set(side.filter((s) => s.side === "a").map((s) => s.person_id));
        suggested = fair.a.every((p) => a.has(p.person_id)) || fair.b.every((p) => a.has(p.person_id));
        keptOf++; if (suggested) kept++;
      }
      if (gs.length) {
        close.all[1]!++; if (isClose) close.all[0]!++;
        if (suggested !== null) { const k = suggested ? close.suggested : close.own; k[1]!++; if (isClose) k[0]!++; }
      }
    }
  }
  const part = ([n, of]: number[]) => ({ count: n!, of: of!, percent: pct(n!, of!) });
  return {
    no_shows: { count: noShows, of: played.length, percent: pct(noShows, played.length) },
    late_cancels: { count: late.length, of: lateOf, percent: pct(late.length, lateOf), rebooked, rebooked_percent: pct(rebooked, late.length) },
    teams_kept: { count: kept, of: keptOf, percent: pct(kept, keptOf) },
    close_games: { ...part(close.all), suggested: part(close.suggested), own: part(close.own) },
  };
}
