// The Usage page beyond the month's meter (usage.ts usageView): each day of the club's month from usage_day (migration
// 146; days before it weren't recorded), the pace and the rest of the month at it, AI by what used it, the share of
// members' questions answered from the club's facts, at most two notes worth a look, and who set the cap last.
//
// The pace is the average of the last 7 whole days recorded before today; with fewer than 7, the month so far
// (everything counted this month over the days gone, today's part included). The rest of the month at that pace is
// what's spent plus the pace for the time left. Nothing here changes what the month counts or what the cap does.
import { sql } from "kysely";
import type { Db, Trx } from "./db.ts";
import { localDate, onDate } from "./clock.ts";
import { nextMonthStart, usageView, type UsageKind } from "./usage.ts";

const DAY_MS = 86_400_000;
/** How many whole recorded days make "recent" for the pace. */
export const PACE_DAYS = 7;
/** A question asked by at least this many different members, that no fact answered, is worth a fact. */
export const ASKED_BY_AT_LEAST = 3;

/** What used the club's AI: answers to members from the facts, drafts of the club's words in its other language,
 *  Ask openPadel for staff and for members (and its part counted before the days were, when there is one). */
export type AiAgent = "decisions" | "drafts" | "assistant_staff" | "assistant_member" | "assistant_earlier";

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const daysIn = (month: string) => { const [y, m] = month.split("-").map(Number) as [number, number]; return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const prevMonth = (month: string) => { const [y, m] = month.split("-").map(Number) as [number, number]; return m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, "0")}-01`; };
const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

type DayLine = { kind: UsageKind; agent: "" | "staff" | "member"; count: number; segments: number; cents: number };
async function dayLines(db: Db | Trx, from: string, until: string): Promise<Map<string, DayLine[]>> {
  const rows = await db.selectFrom("usage_day").select([sql<string>`day::text`.as("day"), "kind", "agent", "count", "segments", sql<string>`cents::text`.as("cents")])
    .where("day", ">=", from).where("day", "<", until).orderBy("day").orderBy("kind").orderBy("agent").execute();
  const by = new Map<string, DayLine[]>();
  for (const r of rows) {
    const list = by.get(r.day) ?? [];
    list.push({ kind: r.kind, agent: r.agent, count: r.count, segments: r.segments, cents: Number(r.cents) });
    by.set(r.day, list);
  }
  return by;
}

/** When something at `pace` cents a day, from `spent` at `now`, reaches `amount`: the club date, or null if not this month. */
function reachesOn(amount: number, spent: number, pace: number, now: Date, ends: Date, tz: string): string | null {
  if (spent >= amount || pace <= 0) return null;
  const at = now.getTime() + (amount - spent) / pace * DAY_MS;
  return at < ends.getTime() ? localDate(new Date(at), tz) : null;
}

export async function usagePage(db: Db, now: Date, opts: { turnsPerHour?: number } = {}) {
  const v = await usageView(db, now);
  if (!v) return null;
  const club = await db.selectFrom("club").select(["time_zone", "usage_days_from"]).executeTakeFirstOrThrow();
  const tz = club.time_zone, month = v.month, today = localDate(now, tz), ends = nextMonthStart(month, tz);
  const monthStart = onDate(month, "00:00", tz), next = localDate(ends, tz), last = prevMonth(month);
  const from = localDate(club.usage_days_from, tz);
  // The day the records began is only partly counted, unless they began at its midnight.
  const fromPartial = club.usage_days_from.getTime() > onDate(from, "00:00", tz).getTime();

  // ---- Each day ----
  const lines = await dayLines(db, last, next);
  const sum = (l: DayLine[] | undefined) => (l ?? []).reduce((n, x) => n + x.cents, 0);
  const dayOfMonth = Number(today.slice(8, 10)), days = [];
  for (let d = month; d <= today && d < next; d = addDays(d, 1)) {
    const recorded = d >= from, partial = d === from && fromPartial;
    days.push({ day: d, recorded, partial, today: d === today, cents: recorded ? Math.round(sum(lines.get(d)) * 100) / 100 : null,
      lines: recorded ? (lines.get(d) ?? []).map((x) => ({ ...x, cents: Math.round(x.cents * 100) / 100 })) : [] });
  }
  // The whole days recorded before today, newest last: the last PACE_DAYS of them are the pace (they may reach into last month).
  const whole: number[] = [];
  for (let d = addDays(today, -1); whole.length < PACE_DAYS && d >= from && !(d === from && fromPartial); d = addDays(d, -1)) whole.unshift(sum(lines.get(d)));
  const gone = Math.max((now.getTime() - monthStart.getTime()) / DAY_MS, 1 / 24);
  const pace = whole.length >= PACE_DAYS ? { basis: "recent" as const, days: PACE_DAYS, cents_per_day: whole.reduce((a, b) => a + b, 0) / PACE_DAYS }
    : { basis: "month" as const, days: Math.round(gone * 10) / 10, cents_per_day: v.spent_cents / gone };
  const left = Math.max(0, (ends.getTime() - now.getTime()) / DAY_MS), projection = v.spent_cents + pace.cents_per_day * left;
  const alertCents = v.cap_cents * v.alert_percent / 100;
  // Passed already this month: the day it did, from the days (when the whole month is recorded).
  let passedAlertOn: string | null = null;
  if (v.spent_cents >= alertCents && month >= from && !(month === from && fromPartial)) {
    let run = 0;
    for (const d of days) { run += d.cents ?? 0; if (run >= alertCents) { passedAlertOn = d.day; break; } }
  }

  // ---- AI by what used it ----
  const linesIn = (m: string) => [...lines.entries()].filter(([d]) => d.startsWith(m.slice(0, 7))).flatMap(([, l]) => l);
  const split = (l: DayLine[], agent: "staff" | "member") => l.filter((x) => x.kind === "ai_assistant" && x.agent === agent).reduce((n, x) => ({ count: n.count + x.count, cents: n.cents + x.cents }), { count: 0, cents: 0 });
  const lastMonth = await db.selectFrom("usage_month").select(["kind", "count", sql<string>`cents::text`.as("cents")]).where("month", "=", last).execute();
  const lastOf = (k: UsageKind) => { const r = lastMonth.find((x) => x.kind === k); return { count: r?.count ?? 0, cents: Number(r?.cents ?? 0) }; };
  const thisLines = linesIn(month), lastLines = linesIn(last);
  const staff = split(thisLines, "staff"), member = split(thisLines, "member");
  const asst = v.kinds.ai_assistant, earlier = { count: Math.max(0, asst.count - staff.count - member.count), cents: Math.max(0, asst.cents - staff.cents - member.cents) };
  // Last month's split, only when its days hold all of it.
  const lastAsst = lastOf("ai_assistant"), lStaff = split(lastLines, "staff"), lMember = split(lastLines, "member");
  const lastSplit = near(lStaff.cents + lMember.cents, lastAsst.cents) && lStaff.count + lMember.count === lastAsst.count;
  // The month's own cents are rounded to whole cents by usageView; these keep the fraction, for "each".
  const exact = await db.selectFrom("usage_month").select(["kind", sql<string>`cents::text`.as("cents")]).where("month", "=", month).execute();
  const exactOf = (k: UsageKind) => Number(exact.find((x) => x.kind === k)?.cents ?? 0);
  const row = (agent: AiAgent, now_: { count: number; cents: number }, before: { count: number; cents: number } | null) =>
    ({ agent, count: now_.count, cents: Math.round(now_.cents * 100) / 100, each_cents: now_.count ? Math.round(now_.cents / now_.count * 10_000) / 10_000 : null,
      last_cents: before ? Math.round(before.cents * 100) / 100 : null, last_count: before ? before.count : null });
  const ai = [
    row("decisions", { count: v.kinds.ai_decisions.count, cents: exactOf("ai_decisions") }, lastOf("ai_decisions")),
    row("drafts", { count: v.kinds.ai_drafts.count, cents: exactOf("ai_drafts") }, lastOf("ai_drafts")),
    row("assistant_staff", staff, lastSplit ? lStaff : null),
    row("assistant_member", member, lastSplit ? lMember : null),
    // The month's own cents (not usageView's, rounded to whole cents) less the days', so rounding never makes a row.
    ...(earlier.count > 0 || exactOf("ai_assistant") - staff.cents - member.cents >= 0.5 ? [row("assistant_earlier", { count: earlier.count, cents: Math.max(0, exactOf("ai_assistant") - staff.cents - member.cents) }, null)] : []),
  ];

  // ---- Members' questions answered from the facts ----
  const asked = await db.selectFrom("answer_decision").select((eb) => [eb.fn.countAll<string>().as("all"), eb.fn.count<string>("id").filterWhere("outcome", "=", "fact").as("facts")])
    .where("created_at", ">=", monthStart).where("created_at", "<", ends).executeTakeFirstOrThrow();
  const facts = { asked: Number(asked.all), answered: Number(asked.facts) };

  // ---- Worth a look ----
  const notes: Array<{ kind: "fact_wanted"; question_id: string; text: string; askers: number } | { kind: "turn_limit"; person_id: string; name: string; days: number; limit: number }> = [];
  // A question many members asked this month that no fact answered: the same words, near enough (case, spaces and
  // punctuation aside), from at least ASKED_BY_AT_LEAST different members, and no active fact asks it.
  const norm = (col: string) => sql<string>`btrim(regexp_replace(regexp_replace(lower(${sql.ref(col)}), '[^[:alnum:][:space:]]+', '', 'g'), '[[:space:]]+', ' ', 'g'))`;
  const wanted = await db.selectFrom("answer_decision").innerJoin("question_message", "question_message.id", "answer_decision.message_id").innerJoin("question", "question.id", "answer_decision.question_id")
    .select([norm("question_message.body").as("words"), sql<string>`count(DISTINCT question.asked_by)`.as("askers"), sql<string>`(array_agg(question.id ORDER BY answer_decision.created_at DESC))[1]`.as("question_id"),
      sql<string>`(array_agg(question_message.body ORDER BY answer_decision.created_at DESC))[1]`.as("text")])
    .where("answer_decision.outcome", "=", "staff").where("answer_decision.created_at", ">=", monthStart).where("answer_decision.created_at", "<", ends)
    .groupBy(sql`1`).having(sql`count(DISTINCT question.asked_by)`, ">=", ASKED_BY_AT_LEAST).orderBy(sql`2`, "desc").limit(5).execute();
  const known = new Set((await db.selectFrom("club_fact").select([norm("question_en").as("en"), norm("question_es").as("es")]).where("active", "=", true).execute()).flatMap((f) => [f.en, f.es]).filter(Boolean));
  const w = wanted.find((x) => x.words && !known.has(x.words));
  if (w) notes.push({ kind: "fact_wanted", question_id: w.question_id, text: w.text.slice(0, 200), askers: Number(w.askers) });
  // A member who reached Ask openPadel's limit of turns an hour this month: the turn that made the hour's last, on
  // how many club days. Their conversations are their own: nobody at the club reads them.
  if (opts.turnsPerHour) {
    const hit = await sql<{ person_id: string; name: string; days: string }>`SELECT t.person_id, p.display_name AS name, count(DISTINCT (t.created_at AT TIME ZONE ${tz})::date) AS days
      FROM (SELECT c.person_id, m.created_at, count(*) OVER (PARTITION BY c.person_id ORDER BY m.created_at RANGE BETWEEN interval '1 hour' PRECEDING AND CURRENT ROW) AS n
        FROM assistant_message m JOIN assistant_chat c ON c.id = m.chat_id
        WHERE c.surface = 'member' AND m.role = 'user' AND jsonb_typeof(m.content->'content') = 'string'
          AND m.created_at >= ${new Date(monthStart.getTime() - 3_600_000)} AND m.created_at < ${ends}) t
      JOIN person p ON p.id = t.person_id
      WHERE t.n >= ${opts.turnsPerHour} AND t.created_at >= ${monthStart}
      GROUP BY t.person_id, p.display_name ORDER BY days DESC, p.display_name LIMIT 1`.execute(db);
    const h = hit.rows[0];
    if (h) notes.push({ kind: "turn_limit", person_id: h.person_id, name: h.name, days: Number(h.days), limit: opts.turnsPerHour });
  }

  // ---- Who set the cap last ----
  const set = await db.selectFrom("action_run").leftJoin("person", "person.id", "action_run.actor_person_id").select(["person.display_name", "action_run.applied_at"])
    .where("action_run.action", "=", "club.usage_cap_set").where("action_run.status", "=", "applied").orderBy("action_run.applied_at", "desc").limit(1).executeTakeFirst();

  return { ...v, time_zone: tz, today, days_in_month: daysIn(month), day_of_month: dayOfMonth, days_from: from, days_from_partial: fromPartial, days,
    pace: { ...pace, cents_per_day: Math.round(pace.cents_per_day * 100) / 100 }, projection_cents: Math.round(projection), alert_cents: Math.round(alertCents), passed_alert_on: passedAlertOn,
    alert_on: reachesOn(alertCents, v.spent_cents, pace.cents_per_day, now, ends, tz), cap_on: reachesOn(v.cap_cents, v.spent_cents, pace.cents_per_day, now, ends, tz),
    limit_on: v.over_cents > 0 ? reachesOn(v.limit_cents, v.spent_cents, pace.cents_per_day, now, ends, tz) : null,
    last_month: last, ai, facts, notes: notes.slice(0, 2),
    last_set: set?.applied_at ? { by: set.display_name ?? null, at: set.applied_at.toISOString() } : null };
}
