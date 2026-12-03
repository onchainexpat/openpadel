// The staff app's Today page, its Approvals page, its Money page and the counts on its menu: what needs a person now,
// today's takings so far and what happened since the reader last looked; every ask waiting for a yes; and the club's
// money at a glance (takings, what's owed, refunds, credit held, the provider's payouts to the club's bank). Views only: answering an ask is
// /runs/:id/approve and /decline as before (actions.ts), and each row links to the page where it's handled.
//
// Each part only for those whose roles read it, judged as the page it links to judges it (reads.ts): money for the
// club's money people, levels and scores for those reading levels, members' questions for the front desk and up, and so
// on. Names (who asked, who owes, whose card failed) only for those who read people: a role the club made covering
// bookings but not members sees counts and times, never a name (12 Nov 2026), and an ask's own title in place of its
// summary, which names people.
import { Hono, type Context } from "hono";
import { sql } from "kysely";
import { productName, t, type Key, type Lang } from "@kumi/i18n";
import { ASK_ENDED, courtsNow, coverSuggestions, datesNeedingCover, demoMode, checkInOpen, decide, paymentProvider, PLUGIN_OWN, yesesReachable, type Payout, type Yes, KumiError, levelQueue, localDate, mayAnswer, onDate, outstandingCredit, promoOff, staffAlerts, type Db, type Owners } from "@kumi/core";
import { seesChats } from "./chats.ts";
import { seesMoney } from "./receipts.ts";
import { planLines, saidIn, shortSummary, undoWhy } from "./changes.ts";
import { gettingStartedView } from "./getting_started.ts";
import { setting } from "@kumi/core";

type Me = { id: string; locale: string } | null;
/** What reads.ts knows of a reader, handed over so both judge them the same way. */
export interface Reader {
  reach(id: string): Promise<{ all: boolean; coach: boolean; custom: string[]; areas: string[] }>;
  roles(id: string): Promise<string[]>;
  mayAnyOf(id: string, actions: string[], o: Owners): Promise<boolean>;
}
const DESK_UP = ["owner", "manager", "front_desk"];
/** Who may take a booking's payment or give it back (reads.ts GRID_MONEY): they read what's owed on the Schedule. */
const GRID_MONEY = ["booking.record_payment", "booking.refund"];
/** Alerts another row of Today already counts (a question waiting, money owed on a booking): not twice. */
const ALERTS_COUNTED = new Set(["question_unanswered_staff", "booking_balance_due_staff", "booking_parts_owed_staff"]);
/** The kinds of money the ledger keeps apart (money.ts), each worded on Today; anything else is "other". */
const REVENUE = ["courts", "lessons", "programs", "memberships", "passes", "gift_cards", "after_restore"];
/** How far back "since you last looked" reaches, how far ahead a coach's time off is checked against their work, how
 *  far back a failed card charge is shown, and how many rows each part lists. */
const SINCE_MAX_HOURS = 72, COVER_DAYS = 7, FAILED_DAYS = 7, LIST = 3, SINCE_LIST = 8;
/** Now and next: how far ahead it looks, and how many it lists. */
const NEXT_HOURS = 4, NEXT_LIST = 8;
/** The Money page: how far back what's owed and the refunds reach, the refunds tile's days, and how many rows each lists. */
const OWED_DAYS = 30, REFUND_DAYS = 30, REFUND_TILE_DAYS = 7, OWED_LIST = 50, REFUND_LIST = 20, CREDIT_LIST = 10, PAYOUT_LIST = 10;

export type NeedKind = "approvals" | "owed" | "disputes" | "levels" | "questions" | "cover" | "failed" | "alerts";
/** A row of a need, and what can be done about it on Today itself: answering an ask (`ask`, with who said yes so far
 *  under the club's second-yes rule), taking a payment at the desk (`pay`), or a change to preview (`act`, a cover with
 *  the coach the server suggests first, and the others in `others`). Each goes through the same preview and confirm as
 *  on its own page. */
export type NeedItem = { text: string | null; sub?: string | null; at?: string | null; cents?: number | null; href?: string | null;
  ask?: { id: string; needed: number; yeses: { name: string | null; me: boolean }[]; undo: string | null };
  pay?: { kind: "booking" | "place"; id: string; location_id: string };
  act?: { action: string; input: Record<string, unknown>; label: string };
  others?: { label: string; why: string; input: Record<string, unknown> }[] };
export interface Need { kind: NeedKind; count: number; href: string; items: NeedItem[] }

export function todayRoutes(db: Db, me: (c: Context<any>) => Me, lang: (c: Context<any>) => Lang, r: Reader, clock: () => Date = () => new Date()) {
  const app = new Hono();
  const clubTz = async () => (await db.selectFrom("club").select("time_zone").executeTakeFirstOrThrow()).time_zone;

  /** The words a change carried (a note, a reason someone typed), not a code picked from a list ("fault"). */
  const ownWords = (input: unknown) => { const w = saidIn(input); return w && !/^[a-z_]+$/.test(w) ? w : null; };
  /** What one reader reads, worked out once per request. */
  async function lens(id: string) {
    const reach = await r.reach(id), roles = await r.roles(id), reads = (area: string) => reach.all || reach.areas.includes(area);
    const wide = (area: string) => reach.all || reach.custom.includes(area);
    const money = await seesMoney(db, id);
    return { reach, reads, money, people: wide("members"), desk: roles.some((k) => DESK_UP.includes(k)), boss: roles.some((k) => k === "owner" || k === "manager"),
      owedSeen: money || (wide("bookings") && await r.mayAnyOf(id, GRID_MONEY, { ownerIds: [] })),
      // A coach with no other staff role has their own schedule, not Today (the staff app gives them no link to it).
      coachOnly: !reach.all && !reach.custom.length };
  }
  type Lens = Awaited<ReturnType<typeof lens>>;

  /** The asks waiting that this person may say yes or no to, oldest first. */
  async function waitingFor(id: string, now: Date) {
    const rows = await db.selectFrom("action_run").leftJoin("person", "person.id", "action_run.actor_person_id").leftJoin("support_grant", "support_grant.id", "action_run.support_grant_id")
      .select(["action_run.id", "action_run.action", "action_run.input", "action_run.plan", "action_run.location_id", "action_run.actor_person_id", "action_run.via", "action_run.created_at",
        "action_run.plan_expires_at", "action_run.money_cents", "action_run.yeses", "action_run.yeses_needed", "person.display_name", "support_grant.name as support_name"])
      .where("action_run.status", "=", "awaiting_approval").where("action_run.plan_expires_at", ">", now).orderBy("action_run.created_at").limit(200).execute();
    const out: typeof rows = [];
    for (const x of rows) if (await mayAnswer(db, x, id, now)) out.push(x);
    return out;
  }
  type Ask = Awaited<ReturnType<typeof waitingFor>>[number];
  /** Each person's name, once per request (only for those who read people). */
  const namer = (o: Lens) => {
    const names = new Map<string, string>();
    return async (pid: string | null | undefined) => {
      if (!pid || !o.people) return null;
      if (!names.has(pid)) names.set(pid, (await db.selectFrom("person").select("display_name").where("id", "=", pid).executeTakeFirst())?.display_name ?? "");
      return names.get(pid)!;
    };
  };
  /** Who said yes so far to an ask, in order, and how many yeses it needs (two under the club's second-yes rule):
   *  names for those who read people, and whether the reader is one of them. */
  const yesView = async (x: { yeses: unknown; yeses_needed: number }, me: string, nameOf: ReturnType<typeof namer>) => {
    const yeses = (x.yeses as Yes[] | null) ?? [];
    return { needed: x.yeses_needed, yeses: await Promise.all(yeses.map(async (y) => ({ name: await nameOf(y.by), at: y.at, me: y.by === me }))) };
  };
  /** An ask as the screens show it: who asked and its summary only for those who read people (its title otherwise). */
  const askView = (x: Pick<Ask, "id" | "action" | "plan" | "input" | "via" | "created_at" | "plan_expires_at" | "money_cents" | "display_name" | "support_name">, l: Lang, o: Lens) => {
    const p = x.plan as { title?: Record<Lang, string>; summary?: Record<Lang, string>; undo?: { kind?: string }; secondPerson?: boolean };
    const by = x.support_name ? t(l, "ui.support_by", { name: x.support_name }) : x.display_name ?? productName();
    return { id: x.id, action: x.action, title: p.title?.[l] ?? x.action, summary: o.people ? p.summary?.[l] ?? null : null, by: o.people ? by : null, via: x.via,
      asked_at: x.created_at, expires_at: x.plan_expires_at, undo: p.undo?.kind ?? null, ...(o.money ? { money_cents: Number(x.money_cents) || 0 } : {}),
      // What it does, one consequence a line (changes.ts), and the asker's own words where the change has a field for
      // them: both name people, so only for those who read people.
      lines: o.people ? planLines(x.plan, l) : [], said: o.people ? saidIn(x.input) : null };
  };

  /** What's owed at the desk on courts and program dates that start between two times, earliest first: a booking whose
   *  price is more than what was paid for it (less refunds and promo codes), and a place with a price and nothing paid of
   *  any kind (a place for a whole program once, at its first date in the window). The Schedule and Bookings mark these
   *  unpaid; Today lists today's, the Money page the last weeks'. */
  async function owedBetween(from: Date, to: Date) {
    const owed = await db.selectFrom("booking").innerJoin("court_time", "court_time.booking_id", "booking.id").innerJoin("court", "court.id", "court_time.court_id").leftJoin("person", "person.id", "booking.organiser_id")
      .select(["booking.id", "booking.code", "booking.price_cents", "booking.location_id", "booking.organiser_id", "court.name as court", "person.display_name", sql<Date>`lower(court_time.during)`.as("s")])
      .select((eb) => eb.selectFrom("payment").innerJoin("booking_player", "booking_player.id", "payment.booking_player_id").select(sql<string>`coalesce(sum(payment.amount_cents), 0)`.as("c"))
        .whereRef("booking_player.booking_id", "=", "booking.id").where("payment.status", "=", "succeeded").as("paid"))
      .select((eb) => eb.selectFrom("refund").innerJoin("payment", "payment.id", "refund.payment_id").innerJoin("booking_player", "booking_player.id", "payment.booking_player_id")
        .select(sql<string>`coalesce(sum(refund.amount_cents), 0)`.as("c")).whereRef("booking_player.booking_id", "=", "booking.id").where("refund.status", "!=", "failed").as("back"))
      .select((eb) => eb.selectFrom("payment").innerJoin("booking_player", "booking_player.id", "payment.booking_player_id").select(sql<string>`coalesce(sum(${promoOff()}), 0)`.as("c"))
        .whereRef("booking_player.booking_id", "=", "booking.id").where("payment.status", "=", "succeeded").as("off"))
      .where("booking.status", "in", ["confirmed", "completed"]).where("court_time.active", "=", true)
      .where(sql<boolean>`lower(court_time.during) >= ${from} AND lower(court_time.during) < ${to}`).orderBy(sql`lower(court_time.during)`).execute();
    type Owed = { kind: "booking" | "place"; id: string; at: Date; who: string | null; person_id: string | null; location_id: string; cents: number;
      code?: string; court?: string; program?: string; session_id?: string; program_id?: string };
    const seen = new Set<string>(), rows: Owed[] = [];
    for (const b of owed) {
      if (seen.has(b.id)) continue;
      seen.add(b.id);
      const due = b.price_cents - (Number(b.paid ?? 0) - Number(b.back ?? 0)) - Number(b.off ?? 0);
      if (due > 0) rows.push({ kind: "booking", id: b.id, at: new Date(b.s), who: b.display_name, person_id: b.organiser_id, location_id: b.location_id, cents: due, code: b.code, court: b.court });
    }
    const places = await db.selectFrom("enrolment").innerJoin("session", (j) => j.on((eb) => eb.or([eb("session.id", "=", eb.ref("enrolment.session_id")),
      eb.and([eb("enrolment.session_id", "is", null), eb("session.program_id", "=", eb.ref("enrolment.program_id"))])])))
      .innerJoin("program", "program.id", "session.program_id").innerJoin("person", "person.id", "enrolment.person_id")
      .select(["enrolment.id", "enrolment.price_cents", "enrolment.person_id", "program.id as program_id", "program.name", "program.location_id", "person.display_name", "session.id as session_id", "session.starts_at"])
      .where("enrolment.status", "=", "booked").where("enrolment.paid_by", "=", "none").where("enrolment.price_cents", ">", 0).where("session.status", "!=", "cancelled")
      .where("session.starts_at", ">=", from).where("session.starts_at", "<", to).orderBy("session.starts_at").execute();
    for (const p of places) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      rows.push({ kind: "place", id: p.id, at: new Date(p.starts_at), who: p.display_name, person_id: p.person_id, location_id: p.location_id, cents: p.price_cents,
        program: p.name, session_id: p.session_id, program_id: p.program_id });
    }
    return rows.sort((a, b) => a.at.getTime() - b.at.getTime());
  }

  /** Everything on Today that needs a person, each part only where the reader's roles read it. `full`: the page itself,
   *  with a few of each to show; the menu's count needs only how many. */
  async function needs(id: string, o: Lens, l: Lang, now: Date, full: boolean): Promise<Need[]> {
    const tz = await clubTz(), today = localDate(now, tz), from = onDate(today, "00:00", tz), to = onDate(today, "24:00", tz);
    const out: Need[] = [];
    const hm = (d: Date) => new Intl.DateTimeFormat(l === "es" ? "es-US" : "en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
    const day = (d: Date) => new Intl.DateTimeFormat(l === "es" ? "es-US" : "en-US", { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(d);

    // Asks waiting for this person's yes.
    const asks = await waitingFor(id, now);
    const nameOf = namer(o);
    if (asks.length) out.push({ kind: "approvals", count: asks.length, href: "/approvals",
      items: full ? await Promise.all(asks.slice(0, LIST).map(async (x) => { const v = askView(x, l, o), y = await yesView(x, id, nameOf);
        return { text: v.summary ?? v.title, sub: v.by, at: v.asked_at.toISOString(), ask: { id: x.id, needed: y.needed, yeses: y.yeses.map((z) => ({ name: z.name, me: z.me })), undo: v.undo } }; })) : [] });

    // Money owed at the desk on today's courts and today's program dates (what the Schedule and Bookings mark unpaid).
    if (o.owedSeen) {
      const rows = await owedBetween(from, to);
      if (rows.length) out.push({ kind: "owed", count: rows.length, href: "/bookings?status=unpaid",
        items: full ? rows.slice(0, LIST).map((x) => ({ text: o.people ? x.who : null, sub: x.kind === "booking" ? `${hm(x.at)} · ${x.court} · ${x.code}` : `${hm(x.at)} · ${x.program}`,
          cents: x.cents, at: x.at.toISOString(), href: x.kind === "place" && o.reads("programs") ? `/sessions/${x.session_id}` : null,
          pay: { kind: x.kind, id: x.id, location_id: x.location_id } })) : [] });
    }

    // Scores the players disagree on, and level reviews (asked for, or a level that moved a lot).
    if (o.reads("levels")) {
      const d = await db.selectFrom("game").select((eb) => eb.fn.countAll<string>().as("n")).where("status", "=", "disputed").where("booking_id", "is not", null).executeTakeFirstOrThrow();
      if (Number(d.n)) out.push({ kind: "disputes", count: Number(d.n), href: "/scores", items: [] });
      const q = await levelQueue(db, now), n = q.requests.length + q.moves.length;
      if (n) out.push({ kind: "levels", count: n, href: "/levels",
        items: full && o.people ? [...q.requests.map((x) => ({ text: x.name, sub: null })), ...q.moves.map((x) => ({ text: x.name, sub: `${x.from.toFixed(2)} → ${x.level.toFixed(2)}` }))].slice(0, LIST) : [] });
    }

    // Members' questions the club's answers handed over to a person (front desk and up, as the Questions page).
    if (o.desk) {
      const q = await db.selectFrom("question").select((eb) => eb.fn.countAll<string>().as("n")).where("status", "=", "open").executeTakeFirstOrThrow();
      if (Number(q.n)) out.push({ kind: "questions", count: Number(q.n), href: "/questions", items: [] });
    }

    // A program date in the next week whose coach is off (or that has none while its other dates do), with the coach the
    // server suggests to cover it (core coach_day.ts: free then, fits its level or kind), and a lesson whose coach is off
    // (a lesson keeps its coach's price, so it's handled on Bookings).
    if (o.reach.all || o.reach.custom.includes("coaches") || o.reach.custom.includes("programs")) {
      const until = new Date(now.getTime() + COVER_DAYS * 86400_000);
      const dates = await datesNeedingCover(db, now, until);
      const lessons = await db.selectFrom("booking").innerJoin("court_time", "court_time.booking_id", "booking.id").leftJoin("person", "person.id", "booking.coach_id")
        .select(["booking.id", "booking.code", "person.display_name", sql<Date>`lower(court_time.during)`.as("s")])
        .where("booking.kind", "=", "lesson").where("booking.status", "=", "confirmed").where("court_time.active", "=", true)
        .where(sql<boolean>`lower(court_time.during) >= ${now} AND lower(court_time.during) < ${until}`)
        .where(sql<boolean>`EXISTS (SELECT 1 FROM coach_time_off o WHERE o.active AND o.coach_id = booking.coach_id AND o.during && court_time.during)`).execute();
      const today = localDate(now, tz), at = (d: Date) => localDate(d, tz) === today ? hm(d) : `${day(d)} ${hm(d)}`;
      const count = dates.length + lessons.length;
      if (count) {
        const items: NeedItem[] = [];
        if (full) {
          for (const d of dates.slice(0, LIST)) {
            const kind = t(l, `kind.${d.kind}` as Key), when = at(d.start), off = o.people ? d.coach : null;
            const [best, ...rest] = await coverSuggestions(db, d.session_id, now);
            const head = d.why === "off" && off ? t(l, "ui.cover_off", { coach: off }) : t(l, d.why === "off" ? "ui.cover_off_someone" : "ui.cover_none", { program: d.program, when });
            const players = d.players ? t(l, "count.cover_players_told", { count: d.players }) : "";
            items.push(best ? {
              text: `${head} ${o.people ? t(l, "ui.cover_can", { coach: best.name, when, kind, program: d.program }) : t(l, "ui.cover_can_someone")}`,
              sub: [o.people ? best.why[l] : null, players].filter(Boolean).join(" "), at: d.start.toISOString(), href: o.reads("programs") ? `/sessions/${d.session_id}` : null,
              act: { action: "session.cover", input: { session_id: d.session_id, coach_id: best.coach_id }, label: o.people ? t(l, "ui.cover_approve", { coach: best.name }) : t(l, "ui.cover_approve_suggested") },
              others: o.people ? rest.slice(0, LIST).map((x) => ({ label: t(l, "ui.cover_approve", { coach: x.name }), why: x.why[l], input: { session_id: d.session_id, coach_id: x.coach_id } })) : [],
            } : { text: `${head} ${t(l, "ui.cover_nobody", { when, program: d.program })}`, sub: null, at: d.start.toISOString(), href: o.reads("programs") ? `/programs/${d.program_id}` : null });
          }
          for (const x of lessons.slice(0, Math.max(0, LIST - items.length)))
            items.push({ text: t(l, "ui.today_lesson", { code: x.code }), sub: [`${day(new Date(x.s))} ${hm(new Date(x.s))}`, o.people ? x.display_name : null].filter(Boolean).join(" · "),
              href: o.reads("bookings") ? "/bookings" : null, at: new Date(x.s).toISOString() });
        }
        out.push({ kind: "cover", count, href: "/coaches", items });
      }
    }

    // Card charges that failed in the last week and haven't been paid since, for the club's money people.
    if (o.money) {
      const since = new Date(now.getTime() - FAILED_DAYS * 86400_000);
      const failed = await db.selectFrom("payment as f").innerJoin("person", "person.id", "f.person_id")
        .select(["f.id", "f.person_id", "f.amount_cents", "f.created_at", "person.display_name"])
        .where("f.status", "=", "failed").where("f.created_at", ">=", since)
        .where(({ not, exists, selectFrom }) => not(exists(selectFrom("payment as p").select("p.id").where("p.status", "=", "succeeded").whereRef("p.created_at", ">", "f.created_at")
          .where((eb) => eb.or([
            eb.and([eb("f.booking_player_id", "is not", null), eb("p.booking_player_id", "=", eb.ref("f.booking_player_id"))]),
            eb.and([eb("f.enrolment_id", "is not", null), eb("p.enrolment_id", "=", eb.ref("f.enrolment_id"))]),
            eb.and([eb("f.membership_id", "is not", null), eb("p.membership_id", "=", eb.ref("f.membership_id"))]),
            eb.and([eb("f.booking_player_id", "is", null), eb("f.enrolment_id", "is", null), eb("f.membership_id", "is", null), eb("p.person_id", "=", eb.ref("f.person_id"))]),
          ])))))
        .orderBy("f.created_at", "desc").execute();
      if (failed.length) out.push({ kind: "failed", count: failed.length, href: "/payments",
        items: full ? failed.slice(0, LIST).map((x) => ({ text: o.people ? x.display_name : null, sub: `${day(new Date(x.created_at))} ${hm(new Date(x.created_at))}`, cents: x.amount_cents,
          href: o.people ? `/people/${x.person_id}` : null, at: new Date(x.created_at).toISOString() })) : [] });
    }

    // The staff alerts this person was sent that nobody has handled (they're handled on the Schedule), less the ones
    // counted above. They were sent to the desk and up, whose messages name people already.
    if (o.reads("bookings")) {
      const a = (await staffAlerts(db, id, now)).open.filter((x) => !ALERTS_COUNTED.has(x.kind));
      if (a.length) out.push({ kind: "alerts", count: a.length, href: "/courts", items: full && o.people ? a.slice(0, LIST).map((x) => ({ text: x.subject, at: new Date(x.at).toISOString() })) : [] });
    }
    return out;
  }

  /** Paid today so far, by kind, refunds taken off (tax included: money taken, not the Reports' revenue before tax), and
   *  the same weekday a week ago up to the same time. The ledger is the whole club's. */
  async function takings(now: Date) {
    const tz = await clubTz(), today = localDate(now, tz), from = onDate(today, "00:00", tz);
    const sum = (a: Date, b: Date) => db.selectFrom("ledger_entry").innerJoin("ledger_txn", "ledger_txn.id", "ledger_entry.txn_id").innerJoin("ledger_account", "ledger_account.id", "ledger_entry.account_id")
      .select(["ledger_account.revenue_type", sql<string>`sum(-ledger_entry.amount_cents)`.as("cents")])
      .where("ledger_account.kind", "=", "revenue").where("ledger_txn.at", ">=", a).where("ledger_txn.at", "<", b).groupBy("ledger_account.revenue_type").execute();
    const week = 7 * 86400_000, rows = await sum(from, now), before = await sum(new Date(from.getTime() - week), new Date(now.getTime() - week));
    const total = (xs: { cents: string }[]) => xs.reduce((n, x) => n + Number(x.cents), 0);
    return { total_cents: total(rows), last_week_cents: total(before),
      rows: [...rows.reduce((m, x) => { const k = REVENUE.includes(x.revenue_type ?? "") ? x.revenue_type! : "other"; return m.set(k, (m.get(k) ?? 0) + Number(x.cents)); }, new Map<string, number>())]
        .map(([type, cents]) => ({ type, cents })).filter((x) => x.cents !== 0).sort((a, b) => b.cents - a.cents) };
  }

  /** What happened since the reader last looked (their app says when; at most three days back): how many courts were
   *  booked and cancelled, places taken and questions the club answered, each where their roles read it; and for those
   *  who read Changes, the changes themselves, each in one short line (the rest apart), and never a plugin's card
   *  updates (Changes shows those when asked). */
  async function since(id: string, o: Lens, l: Lang, at: Date, now: Date) {
    const counts: Record<string, number> = {};
    const n = async (q: { executeTakeFirstOrThrow(): Promise<{ n: string | number | bigint }> }) => Number((await q.executeTakeFirstOrThrow()).n);
    if (o.reads("bookings")) {
      counts.booked = await n(db.selectFrom("booking").select((eb) => eb.fn.countAll<string>().as("n")).where("created_at", ">=", at).where("status", "in", ["confirmed", "completed", "cancelled"]).where("source", "!=", "import"));
      counts.cancelled = await n(db.selectFrom("booking").select((eb) => eb.fn.countAll<string>().as("n")).where("cancelled_at", ">=", at));
    }
    if (o.reads("programs")) counts.places = await n(db.selectFrom("enrolment").select((eb) => eb.fn.countAll<string>().as("n")).where("created_at", ">=", at).where("status", "in", ["booked", "attended"]));
    if (o.desk) counts.answered = await n(db.selectFrom("question_message").select((eb) => eb.fn.countAll<string>().as("n")).where("side", "=", "club").where("created_at", ">=", at));
    let changes: { id: string; summary: string; rest: string | null; by: string; at: Date; why: string | null; can_undo: boolean; no_undo: string | null; undone: boolean }[] | null = null, more = 0;
    if ((await decide(db, "changes.view", { personId: id, at: now })).mode === "allow") {
      const chats = await seesChats(db, id);
      const rows = await db.selectFrom("action_run").leftJoin("person", "person.id", "action_run.actor_person_id").leftJoin("support_grant", "support_grant.id", "action_run.support_grant_id")
        .select(["action_run.id", "action_run.action", "action_run.plan", "action_run.input", "action_run.status", "action_run.undo_kind", "action_run.undo_until", "action_run.applied_at",
          "person.display_name", "support_grant.name as support_name"])
        .where("action_run.status", "in", ["applied", "undone"]).where("action_run.applied_at", ">=", at).where("action_run.action", "not in", PLUGIN_OWN)
        .$if(!chats, (q) => q.where("action_run.action", "not like", "chat.%"))
        .orderBy("action_run.applied_at", "desc").limit(SINCE_LIST).execute();
      const all = await n(db.selectFrom("action_run").select((eb) => eb.fn.countAll<string>().as("n")).where("status", "in", ["applied", "undone"]).where("applied_at", ">=", at).where("action", "not in", PLUGIN_OWN)
        .$if(!chats, (q) => q.where("action", "not like", "chat.%")));
      more = Math.max(0, all - rows.length);
      changes = rows.map((x) => ({ id: x.id, ...shortSummary((x.plan as { summary?: Record<Lang, string> })?.summary?.[l] ?? x.action, l), at: x.applied_at!,
        by: x.support_name ? t(l, "ui.support_by", { name: x.support_name }) : x.display_name ?? productName(),
        // Why it was made, in the words it carried (a reason, a note), and whether it can be taken back from here (the
        // Changes page's rule: Undo previews first, and needs the same permission as the change).
        why: o.people ? ownWords(x.input) : null, undone: x.status === "undone",
        can_undo: x.status === "applied" && undoWhy(x, l, now) === null, no_undo: x.status === "applied" ? undoWhy(x, l, now) : null }));
    }
    return { from: at, counts, changes, more };
  }

  // ---- The menu's counts: how many asks wait for this person, questions wait, things on Today need someone, and
  // scores are disputed. One small read the menu repeats every minute and on each page change.
  app.get("/staff/counts", async (c) => {
    const id = me(c)!.id, o = await lens(id), now = clock();
    if (o.coachOnly) return c.json({ approvals: 0, questions: 0, today: 0, disputes: 0, moving: false });
    const ns = await needs(id, o, lang(c), now, false), of = (k: NeedKind) => ns.find((x) => x.kind === k)?.count ?? 0;
    // Whether the menu offers "Moving in" (the guided move, MoveSteps): until the move is marked finished, while the
    // club is still in practice or has said where it's coming from. A club that never moves in stops seeing it at
    // go-live; Settings links to it either way. The menu shows it only to those who may run the move (move.step).
    const mv = await db.selectFrom("move_in").select(["source", "finished_at"]).executeTakeFirst();
    const moving = !mv?.finished_at && (setting("PRACTICE") === "1" || Boolean(mv?.source));
    return c.json({ approvals: of("approvals"), questions: of("questions"), today: ns.reduce((s, x) => s + x.count, 0), disputes: of("disputes"), moving });
  });

  /** Now and next: what's on the courts now and what starts in the next few hours, across the club, earliest first.
   *  Bookings say who's checked in at the desk (booking.check_in) and whether it can be done now; program dates link to
   *  their page, where the coach or the desk marks who came. Who booked, only for those who read people. */
  async function nowNext(o: Lens, l: Lang, now: Date) {
    const tz = await clubTz(), to = new Date(now.getTime() + NEXT_HOURS * 3600_000);
    const rows = await db.selectFrom("court_time").innerJoin("court", "court.id", "court_time.court_id").innerJoin("location", "location.id", "court.location_id")
      .leftJoin("booking", "booking.id", "court_time.booking_id").leftJoin("person as org", "org.id", "booking.organiser_id").leftJoin("person as coach", "coach.id", "booking.coach_id")
      .leftJoin("session", "session.id", "court_time.session_id").leftJoin("program", "program.id", "session.program_id")
      .select(["court_time.id", "court_time.kind", "court_time.booking_id", "court_time.session_id", "court.name as court", "location.id as location_id", "location.name as location",
        "booking.code", "booking.kind as booking_kind", "booking.status", "org.display_name as who", "coach.display_name as coach", "program.name as program", "program.kind as program_kind",
        sql<Date>`lower(court_time.during)`.as("start"), sql<Date>`upper(court_time.during)`.as("end")])
      .select((eb) => eb.selectFrom("booking_player").select("guest_name").whereRef("booking_player.booking_id", "=", "booking.id").where("guest_name", "is not", null).limit(1).as("guest"))
      .select((eb) => eb.selectFrom("open_match").select("open_match.booking_id").whereRef("open_match.booking_id", "=", "booking.id").as("open_match"))
      .where("court_time.active", "=", true).where("court_time.kind", "in", ["booking", "session"]).where("location.archived_at", "is", null)
      .where(sql<boolean>`upper(court_time.during) > ${now} AND lower(court_time.during) < ${to}`)
      .where((eb) => eb.or([eb("booking.status", "=", "confirmed"), eb("court_time.kind", "=", "session")]))
      .orderBy(sql`lower(court_time.during)`).orderBy("court.sort").orderBy("court.name").limit(NEXT_LIST * 3).execute();
    // A program date on several courts is one row, with its courts together.
    const items: { kind: "booking" | "session"; id: string; start: Date; end: Date; courts: string[]; location_id: string; location: string; r: (typeof rows)[number] }[] = [];
    for (const r of rows) {
      const id = (r.booking_id ?? r.session_id)!, same = items.find((x) => x.id === id);
      if (same) { same.courts.push(r.court); continue; }
      items.push({ kind: r.booking_id ? "booking" : "session", id, start: new Date(r.start), end: new Date(r.end), courts: [r.court], location_id: r.location_id, location: r.location, r });
    }
    const shown = items.slice(0, NEXT_LIST), bookingIds = shown.filter((x) => x.kind === "booking").map((x) => x.id);
    const places = bookingIds.length ? await db.selectFrom("booking_player").select(["booking_id", "checked_in_at"]).where("booking_id", "in", bookingIds)
      .where("removed_at", "is", null).where("leaving_at", "is", null).execute() : [];
    const locations = new Set(items.map((x) => x.location_id)).size > 1;
    return { time_zone: tz, items: shown.map((x) => {
      const base = { kind: x.kind, id: x.id, start: x.start.toISOString(), end: x.end.toISOString(), court: x.courts.join(", "), location_id: x.location_id, location: locations ? x.location : null };
      if (x.kind === "session") return { ...base, title: x.r.program ?? "", sub: x.r.program_kind ? t(l, `kind.${x.r.program_kind}` as Key) : null, href: o.reads("programs") ? `/sessions/${x.id}` : null };
      const mine = places.filter((p) => p.booking_id === x.id);
      const what = x.r.booking_kind === "lesson" ? t(l, "ui.kind_lesson") : x.r.open_match ? t(l, "ui.kind_open_match") : t(l, "ui.kind_booking");
      return { ...base, title: o.people ? (x.r.who ?? x.r.guest ?? what) : what, sub: [o.people && x.r.booking_kind === "lesson" && x.r.coach ? x.r.coach : null, x.r.code].filter(Boolean).join(" · ") || null,
        href: `/courts?location=${x.location_id}`, places: mine.length, checked_in: mine.filter((p) => p.checked_in_at).length, check_in_open: checkInOpen(x.start, x.end, now) };
    }) };
  }

  // The demo (demo.ts) is set up already, and its visitors couldn't finish what's left (keys, going live): no list there.
  const startedFor = async (l: Lang) => { if (demoMode()) return null; const g = await gettingStartedView(db, l); return g.hidden_at ? null : g; };

  app.get("/staff/today", async (c) => {
    const id = me(c)!.id, o = await lens(id), now = clock(), l = lang(c);
    // Since the last look the app remembers, kept to the last three days; the start of yesterday evening when there's none.
    const asked = new Date(c.req.query("since") ?? ""), floor = new Date(now.getTime() - SINCE_MAX_HOURS * 3600_000);
    const at = isNaN(asked.getTime()) ? new Date(now.getTime() - 12 * 3600_000) : asked < floor ? floor : asked > now ? now : asked;
    return c.json({ now, time_zone: await clubTz(), people: o.people, needs: o.coachOnly ? [] : await needs(id, o, l, now, true),
      takings: o.money ? await takings(now) : null, since: await since(id, o, l, at, now), next: !o.coachOnly && o.reads("bookings") ? await nowNext(o, l, now) : null,
      // Each court now, by location (core coach_day.ts courtsNow), for those who read bookings.
      courts: !o.coachOnly && o.reads("bookings") ? await courtsNow(db, now, { people: o.people }) : null,
      // A new club's steps (getting_started.ts), for the owner and managers, until they put it away.
      getting_started: o.boss ? await startedFor(l) : null });
  });

  // ---- Money: today's takings, what's owed to the club, refunds and the credit members hold, for the club's money
  // people only (the same check as Reports' money reads). What's owed is the Today list over the last weeks, each with
  // what the desk's record-payment actions need; names (and links to people) only for those who read people.
  app.get("/staff/money", async (c) => {
    const id = me(c)!.id, o = await lens(id), now = clock();
    if (!o.money) throw new KumiError("error.staff_only", {}, 403);
    const tz = await clubTz(), today = localDate(now, tz), to = onDate(today, "24:00", tz);
    const day = (n: number) => onDate(localDate(new Date(now.getTime() - n * 86400_000), tz), "00:00", tz);
    const owed = await owedBetween(day(OWED_DAYS), to);
    const refunds = await db.selectFrom("refund").innerJoin("payment", "payment.id", "refund.payment_id").innerJoin("person", "person.id", "payment.person_id")
      .leftJoin("booking_player", "booking_player.id", "payment.booking_player_id").leftJoin("booking", "booking.id", "booking_player.booking_id")
      .leftJoin("enrolment", (j) => j.on(sql<boolean>`enrolment.id = coalesce(refund.enrolment_id, payment.enrolment_id)`)).leftJoin("program", "program.id", "enrolment.program_id")
      .leftJoin("membership", "membership.id", "payment.membership_id").leftJoin("membership_plan", "membership_plan.id", "membership.plan_id")
      .select(["refund.id", "refund.amount_cents", "refund.destination", "refund.status", "refund.created_at", "payment.person_id", "person.display_name",
        "booking.code", "program.name as program", "membership_plan.name as plan"])
      .where("refund.created_at", ">=", day(REFUND_DAYS)).orderBy("refund.created_at", "desc").execute();
    const week = day(REFUND_TILE_DAYS), counted = refunds.filter((r) => r.status !== "failed" && new Date(r.created_at) >= week);
    const credit = await outstandingCredit(db);
    const holders = o.people ? await db.selectFrom("member_credit_balance").innerJoin("person", "person.id", "member_credit_balance.person_id")
      .select(["person.id", "person.display_name", "member_credit_balance.cents"]).where(sql<boolean>`member_credit_balance.cents > 0`)
      .orderBy("member_credit_balance.cents", "desc").orderBy("person.display_name").limit(CREDIT_LIST).execute() : [];
    const name = (x: string | null) => (o.people ? x : null);
    return c.json({ now, time_zone: tz, people: o.people, takings: await takings(now),
      owed: { days: OWED_DAYS, count: owed.length, total_cents: owed.reduce((n, x) => n + x.cents, 0),
        rows: owed.slice(0, OWED_LIST).map((x) => ({ kind: x.kind, id: x.id, at: x.at.toISOString(), who: name(x.who), person_id: o.people ? x.person_id : null, location_id: x.location_id,
          cents: x.cents, code: x.code ?? null, court: x.court ?? null, program: x.program ?? null, program_id: x.program_id ?? null, session_id: o.reads("programs") ? x.session_id ?? null : null })) },
      refunds: { days: REFUND_DAYS, week_days: REFUND_TILE_DAYS, week_count: counted.length, week_cents: counted.reduce((n, r) => n + r.amount_cents, 0),
        rows: refunds.slice(0, REFUND_LIST).map((r) => ({ id: r.id, at: new Date(r.created_at).toISOString(), who: name(r.display_name), person_id: o.people ? r.person_id : null,
          cents: r.amount_cents, to: r.destination, status: r.status, what: r.code ? { kind: "booking", name: r.code } : r.program ? { kind: "place", name: r.program } : r.plan ? { kind: "membership", name: r.plan } : null })) },
      credit: { cents: credit.cents, people: credit.people, top: holders.map((h) => ({ person_id: h.id, name: h.display_name, cents: Number(h.cents) })) } });
  });

  // ---- Payouts: when the payment provider sent (or is sending) the club's money to its bank, newest first, asked of
  // the provider each time (nothing is kept here). Apart from /staff/money, so the page never waits on Stripe for the
  // rest, and a provider that can't be reached costs only this list. Same readers as the Money page.
  app.get("/staff/money/payouts", async (c) => {
    const id = me(c)!.id, o = await lens(id);
    if (!o.money) throw new KumiError("error.staff_only", {}, 403);
    const provider = paymentProvider();
    if (!provider.listPayouts) return c.json({ provider: provider.name, connected: false, payouts: [], bank: null, unavailable: false });
    let list: Payout[] | null;
    try { list = await provider.listPayouts(PAYOUT_LIST); }
    catch { return c.json({ provider: provider.name, connected: true, payouts: [], bank: null, unavailable: true }); }
    return c.json({ provider: provider.name, connected: list !== null, unavailable: false, bank: list?.find((p) => p.bank)?.bank ?? null,
      payouts: (list ?? []).map((p) => ({ id: p.ref, amount_cents: p.amountCents, currency: p.currency, status: p.status, arrives_on: p.arrivesOn, created_at: p.created.toISOString() })) });
  });

  // ---- Approvals: every ask waiting for this person's yes (who asked, what it changes, when the ask runs out); the asks
  // they made themselves still waiting for someone else's; and the asks of theirs or answered by them in the last week.
  app.get("/staff/approvals", async (c) => {
    const id = me(c)!.id, o = await lens(id), now = clock(), l = lang(c), nameOf = namer(o);
    // An ask still waiting for a second yes that nobody left can give (a role taken away since) says so, not just expires.
    const view = async (x: Parameters<typeof askView>[0] & { yeses: unknown; yeses_needed: number; location_id: string | null; actor_person_id: string | null; status?: string }) => ({
      ...askView(x, l, o), ...await yesView(x, id, nameOf),
      stuck: x.yeses_needed > 1 && (x.status ?? "awaiting_approval") === "awaiting_approval" && !(await yesesReachable(db, x, now)) });
    const waiting = await Promise.all((await waitingFor(id, now)).map(view));
    const base = () => db.selectFrom("action_run").leftJoin("person", "person.id", "action_run.actor_person_id").leftJoin("support_grant", "support_grant.id", "action_run.support_grant_id")
      .select(["action_run.id", "action_run.action", "action_run.plan", "action_run.input", "action_run.via", "action_run.created_at", "action_run.plan_expires_at", "action_run.money_cents", "action_run.status",
        "action_run.error", "action_run.approved_by", "action_run.applied_at", "action_run.ended_at", "action_run.yeses", "action_run.yeses_needed", "action_run.location_id", "action_run.actor_person_id", "person.display_name", "support_grant.name as support_name"]);
    const iSaidYes = sql<boolean>`action_run.yeses @> ${JSON.stringify([{ by: id }])}::jsonb`;
    // Still waiting: their own asks, and asks they said yes to that wait for a second yes.
    const mine = await Promise.all((await base().where("action_run.status", "=", "awaiting_approval").where("action_run.plan_expires_at", ">", now)
      .where((eb) => eb.or([eb("action_run.actor_person_id", "=", id), iSaidYes])).orderBy("action_run.created_at").limit(50).execute()).map(view));
    // Done today, in the club's time: a yes that made it happen, and an ask that ended without one (a no, out of date),
    // that they asked for or answered.
    const tz = await clubTz(), dayStart = onDate(localDate(now, tz), "00:00", tz);
    const ended = await base()
      .where((eb) => eb.or([eb.and([eb("action_run.approved_by", "is not", null), eb("action_run.applied_at", ">=", dayStart)]),
        eb.and([eb("action_run.status", "=", "failed"), eb("action_run.ended_at", ">=", dayStart), eb(sql<string>`action_run.error->>'code'`, "in", [...ASK_ENDED])])]))
      .where((eb) => eb.or([eb("action_run.actor_person_id", "=", id), eb("action_run.approved_by", "=", id), eb(sql<string>`action_run.error->'params'->>'by'`, "=", id), iSaidYes]))
      .orderBy(sql`coalesce(action_run.applied_at, action_run.ended_at)`, "desc").limit(50).execute();
    const done = [];
    for (const x of ended) {
      const e = x.error as { code?: string; params?: { by?: string; reason?: string | null } } | null;
      const outcome = x.approved_by ? "approved" : e?.code === "error.declined" ? "declined" : "ended";
      done.push({ ...await view(x), outcome, answered_by: await nameOf(x.approved_by ?? e?.params?.by), answered_at: x.applied_at ?? x.ended_at,
        reason: outcome === "declined" && o.people ? e?.params?.reason ?? null : null, ended: outcome === "ended" ? t(l, e!.code as Key, {}) : null });
    }
    return c.json({ people: o.people, waiting, mine, done });
  });

  return app;
}
