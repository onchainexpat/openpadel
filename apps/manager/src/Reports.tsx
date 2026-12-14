// Reports: how the courts, money and members are doing, for one location or all of them, over the last 4 or 12
// weeks or any dates (core's reports.ts says what each measure counts). Charts drawn here (charts.tsx), each with its
// words and a Tables view of the same numbers; the days' occupancy and revenue, coach earnings, the desk's takings,
// receipts, gift cards and payments found below them, as before.
import { useEffect, useState } from "preact/hooks";
import type { Key } from "@kumi/i18n";
import { api, club, clubTime, dollars, lang, mayDo, me, ReceiptSheet, t, usePreview, type ReceiptView, serverNow } from "@kumi/ui";
import { formatLocale } from "@kumi/i18n/format";
import { Heatmap, HeatLegend, HBars, LineChart } from "./charts.tsx";

type Row = { date: string; court_hours: number; booked_hours: number; program_hours: number; playtomic_hours: number; blocked_hours: number; occupancy_percent: number; court_revenue_cents: number; lesson_revenue_cents: number; program_revenue_cents: number; membership_revenue_cents: number; found_revenue_cents?: number; tax_cents?: number };
type Stretch = { days: "weekdays" | "weekends"; from_hour: number; to_hour: number; percent: number } | null;
type Part = { count: number; of: number; percent: number | null };
type Report = { location: string | null; from: string; to: string; rows: Row[];
  court_use: { first_hour: number; last_hour: number; percent: number | null; fullest: Stretch; emptiest: Stretch; cells: { weekday: number; hour: number; open_hours: number; used_hours: number; percent: number | null }[] };
  revenue: { types: { type: RevType; cents: number; share_percent: number | null; previous_cents: number; change_percent: number | null }[]; total_cents: number; previous_total_cents: number; change_percent: number | null; previous: { from: string; to: string } };
  members: { weeks: { week_ending: string; count: number; change: number | null; exact: boolean }[]; exact_from: string | null; accounts: number };
  play: { no_shows: Part; late_cancels: Part & { rebooked: number; rebooked_percent: number | null }; teams_kept: Part; close_games: Part & { suggested: Part; own: Part } } };
type RevType = "courts" | "lessons" | "memberships" | "clinics" | "events" | "other";
type Receipt = { id: string; number: string; kind: "payment" | "refund"; when: string; paid_by: string; for: string | null; what: string; more: number; total_cents: number };
type ByMethod = { cash: number; terminal: number; other: number };
type DeskDay = { date: string; in: ByMethod; back: ByMethod; drawer: number };
type DeskLine = { time: string; kind: "in" | "back"; method: string; cents: number; person_id: string; person: string; what: string; by: string | null };
type Earnings = { coaches: { coach_id: string; coach: string; lessons: number; lesson_minutes: number; net_cents: number; sessions: number; session_minutes: number }[] };
/** The date on the club's calendar (not UTC's, which is already tomorrow on a US evening, nor the phone's). */
const ymd = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: club.value?.time_zone }).format(d);
const daysBack = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
/** Monday first, as the club's week runs. */
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];

export function Reports() {
  const [locs, setLocs] = useState<{ id: string; name: string }[]>([]), [loc, setLoc] = useState("");
  const today = ymd(new Date(serverNow()));
  // The last 4 weeks to start with (today the last of them), the last 12, or any dates.
  const [range, setRange] = useState<"4w" | "12w" | "custom">("4w"), [view, setView] = useState<"charts" | "tables">("charts");
  const [from, setFrom] = useState(daysBack(today, 27)), [to, setTo] = useState(today), [rep, setRep] = useState<Report | null>(null);
  const rows = rep?.rows ?? null;
  const preset = (r: "4w" | "12w") => { setRange(r); setFrom(daysBack(today, r === "4w" ? 27 : 83)); setTo(today); };
  // A coach on their own gets no club money (the server says "staff only"): their page is their lessons and sessions.
  const [money, setMoney] = useState<boolean | null>(null);
  useEffect(() => { api<{ id: string; name: string }[]>("/staff/locations").then((l) => { setLocs(l); setLoc(l.length > 1 ? "all" : l[0]?.id ?? "all"); }); }, []);
  useEffect(() => { if (loc && from && to && to >= from) api<Report>(`/staff/reports?location_id=${loc}&from=${from}&to=${to}`).then((r) => { setRep(r); setMoney(true); }).catch(() => { setRep(null); setMoney(false); }); }, [loc, from, to, lang.value]);
  // "Ask for a report" opens the assistant with the words, when the club has it on.
  const [askOn, setAskOn] = useState(false), [askText, setAskText] = useState("");
  useEffect(() => { api<{ on: boolean; turned_off: boolean }>("/assistant?app=staff").then((x) => setAskOn(x.on && !x.turned_off)).catch(() => setAskOn(false)); }, []);
  // Coaches' lessons and sessions, for payroll (for owners, managers and the accountant; a coach sees their own).
  const [earn, setEarn] = useState<Earnings | null>(null);
  const seesEarnings = (me.value?.roles ?? []).some((r) => ["owner", "manager", "accountant", "coach"].includes(r.key));
  useEffect(() => { if (seesEarnings && from && to) api<Earnings>(`/staff/coach-earnings?from=${from}&to=${to}`).then(setEarn).catch(() => setEarn(null)); }, [from, to]);
  // The club's receipts for the same dates (for whoever takes or sees the club's money: the server says who).
  const [receipts, setReceipts] = useState<Receipt[] | null>(null), [open, setOpen] = useState<ReceiptView | null>(null);
  useEffect(() => { if (from && to) api<Receipt[]>(`/staff/club-receipts?from=${from}&to=${to}`).then(setReceipts).catch(() => setReceipts(null)); setOpen(null); }, [from, to, lang.value]);
  // What was paid and given back at the desk, a line a day, for counting the drawer (the same people as receipts);
  // a day opens to each payment and who recorded it.
  const [desk, setDesk] = useState<DeskDay[] | null>(null), [deskDay, setDeskDay] = useState<{ date: string; lines: DeskLine[] } | null>(null);
  // The club credit members hold (credit.ts): what the club owes them, today.
  const [credit, setCredit] = useState<{ cents: number; people: number } | null>(null);
  useEffect(() => { api<{ cents: number; people: number }>("/staff/credit").then(setCredit).catch(() => setCredit(null)); }, []);
  // The club's gift cards (gift_cards.ts): what's owed on those not used yet, and each one, to void or remind.
  type Gift = { id: string; amount_cents: number; status: string; last4: string; buyer: string; redeemed_by: string | null };
  const [gifts, setGifts] = useState<{ outstanding: { cents: number; count: number }; cards: Gift[] } | null>(null);
  const loadGifts = () => api<{ outstanding: { cents: number; count: number }; cards: Gift[] }>("/staff/gift-cards").then(setGifts).catch(() => setGifts(null));
  useEffect(() => { void loadGifts(); }, []);
  // Card payments the payment provider took that nothing here records (payments_after_restore.ts): refund or record.
  type Found = { id: string; amount_cents: number; paid_at: string; email: string | null; description: string | null; status: string; kind: string; kept_as?: "income" | "already" | null; disputed_at?: string | null };
  type StillBooked = { bookings: { id: string; amount_cents: number; code: string; booking_id: string; person_id: string; display_name: string }[];
    places: { id: string; amount_cents: number; program: string; program_id: string; person_id: string; display_name: string }[] };
  const [found, setFound] = useState<Found[]>([]);
  const [still, setStill] = useState<StillBooked>({ bookings: [], places: [] });
  const loadFound = () => api<{ found: Found[]; still_booked: StillBooked }>("/staff/payments-found").then((r) => { setFound(r.found); setStill(r.still_booked); }).catch(() => setFound([]));
  useEffect(() => { void loadFound(); }, []);
  const { preview, sheet: giftSheet } = usePreview(() => { void loadGifts(); void loadFound(); });
  useEffect(() => { if (from && to) api<DeskDay[]>(`/staff/desk-days?from=${from}&to=${to}`).then(setDesk).catch(() => setDesk(null)); setDeskDay(null); }, [from, to, lang.value]);
  const openDay = (date: string) => deskDay?.date === date ? setDeskDay(null) : api<DeskLine[]>(`/staff/desk-days/${date}`).then((lines) => setDeskDay({ date, lines }));
  const all = (m: ByMethod) => m.cash + m.terminal + m.other, usd = (c: number) => dollars(c, lang.value), back = (c: number) => c ? `-${usd(c)}` : usd(0);
  const deskSum = (f: (x: DeskDay) => number) => (desk ?? []).reduce((n, x) => n + f(x), 0);
  // One opens as the printable receipt, the same as on the person's page.
  const show = (id: string) => api<ReceiptView>(`/staff/receipts/${id}`).then(setOpen);
  const sum = (k: keyof Row) => (rows ?? []).reduce((n, r) => n + Number(r[k] ?? 0), 0);
  const usable = sum("court_hours") - sum("blocked_hours"), used = sum("booked_hours") + sum("program_hours") + sum("playtomic_hours");
  const hrs = (n: number) => (Math.round(n * 10) / 10).toLocaleString(formatLocale(lang.value));
  const day = (d: string) => new Intl.DateTimeFormat(formatLocale(lang.value), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
  const dayLong = (d: string) => new Intl.DateTimeFormat(formatLocale(lang.value), { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
  const q = `location_id=${loc}&from=${from}&to=${to}`, many = locs.length > 1;
  return (
    <main class="wide reports">
      <div class="page-head"><h1>{t(money === false ? "ui.my_work_title" : "ui.reports_title")}</h1>
        {money !== false && rep && <a class="button" href={`/staff/reports/summary.csv?${q}`} download>{t("ui.reports_download")}</a>}</div>
      {money !== false && <>
        <p class="meta">{t("ui.reports_lead")}</p>
        {askOn && <form class="ask-today" onSubmit={(e) => { e.preventDefault(); dispatchEvent(new CustomEvent("kumi:ask", { detail: askText.trim() })); setAskText(""); }}>
          <label class="visually-hidden" for="ask-report">{t("ui.reports_ask")}</label>
          <input id="ask-report" value={askText} maxLength={2000} placeholder={t("ui.reports_ask")} onInput={(e) => setAskText(e.currentTarget.value)} />
          <button type="submit">{t("ui.ask_today_button")}</button></form>}
        <div class="report-bar">
          <div class="seg-toggle" role="group" aria-label={t("ui.reports_range")}>
            {(["4w", "12w", "custom"] as const).map((r) => <button type="button" aria-pressed={range === r} onClick={() => r === "custom" ? setRange("custom") : preset(r)}>{t(`ui.reports_range_${r}`)}</button>)}</div>
          {many && <label class="report-loc"><span class="visually-hidden">{t("ui.location")}</span><select value={loc} onChange={(e) => setLoc(e.currentTarget.value)}>
            <option value="all">{t("ui.all_locations")}</option>{locs.map((l) => <option value={l.id}>{l.name}</option>)}</select></label>}
          <div class="seg-toggle" role="group" aria-label={t("ui.reports_view")}>
            {(["charts", "tables"] as const).map((v) => <button type="button" aria-pressed={view === v} onClick={() => setView(v)}>{t(`ui.reports_view_${v}`)}</button>)}</div>
        </div>
        {range === "custom" ? <div class="court-row"><label>{t("ui.from")}<input type="date" value={from} max={to} onInput={(e) => setFrom(e.currentTarget.value)} /></label>
          <label>{t("ui.to")}<input type="date" value={to} min={from} onInput={(e) => setTo(e.currentTarget.value)} /></label></div>
          : <p class="meta">{t("ui.reports_dates", { from: dayLong(from), to: dayLong(to) })}</p>}
      </>}
      {rep && <ReportBody r={rep} view={view} many={many} />}
      {rows && <section class="card">
        <h2>{t("ui.reports_days")}</h2>
        <p><strong>{t("ui.occupancy_total", { percent: usable > 0 ? Math.round(used / usable * 100) : 0 })}</strong> · {t("ui.revenue_total", { courts: dollars(sum("court_revenue_cents"), lang.value), lessons: dollars(sum("lesson_revenue_cents"), lang.value), programs: dollars(sum("program_revenue_cents"), lang.value), memberships: dollars(sum("membership_revenue_cents"), lang.value) })}</p>
        {sum("tax_cents") > 0 && <p class="meta">{t("ui.revenue_before_tax", { tax: dollars(sum("tax_cents"), lang.value) })}</p>}
        {sum("found_revenue_cents") !== 0 && <p class="meta">{t("ui.revenue_after_restore", { amount: dollars(sum("found_revenue_cents"), lang.value) })}</p>}
        <details open={view === "tables"}><summary>{t("ui.reports_days_show")}</summary><div class="table-scroll"><table class="stack">
        <thead><tr><th>{t("ui.day")}</th><th>{t("ui.occupancy")}</th><th>{t("ui.court_hours_used")}</th><th>{t("ui.court_revenue")}</th><th>{t("ui.lesson_revenue")}</th><th>{t("ui.program_revenue")}</th><th>{t("ui.membership_revenue")}</th></tr></thead>
        <tbody>{rows.map((r) => <tr><td data-label={t("ui.day")}>{day(r.date)}</td><td data-label={t("ui.occupancy")}>{r.court_hours ? `${r.occupancy_percent}%` : t("ui.closed")}</td><td data-label={t("ui.court_hours_used")}>{hrs(r.booked_hours + r.program_hours + r.playtomic_hours)} / {hrs(r.court_hours - r.blocked_hours)}</td>
          <td data-label={t("ui.court_revenue")}>{dollars(r.court_revenue_cents, lang.value)}</td><td data-label={t("ui.lesson_revenue")}>{dollars(r.lesson_revenue_cents, lang.value)}</td><td data-label={t("ui.program_revenue")}>{dollars(r.program_revenue_cents, lang.value)}</td><td data-label={t("ui.membership_revenue")}>{dollars(r.membership_revenue_cents, lang.value)}</td></tr>)}</tbody>
      </table></div></details>
        <p><a href={`/staff/reports.csv?${q}`} download>{t("ui.download_csv")}</a></p>
      </section>}
      {earn && <section class="card">
        <h2>{t("ui.coach_earnings")}</h2>
        <p class="meta">{t("ui.coach_earnings_help")}</p>
        {!earn.coaches.length ? <p class="meta">{t("ui.no_coach_earnings")}</p> : <div class="table-scroll"><table class="stack">
          <thead><tr><th>{t("ui.coach")}</th><th>{t("ui.col_lessons")}</th><th>{t("ui.col_lesson_hours")}</th><th>{t("ui.col_net")}</th><th>{t("ui.col_sessions")}</th><th>{t("ui.col_session_hours")}</th></tr></thead>
          <tbody>{earn.coaches.map((c) => <tr><td data-label={t("ui.coach")}>{c.coach}</td><td data-label={t("ui.col_lessons")}>{c.lessons}</td><td data-label={t("ui.col_lesson_hours")}>{hrs(c.lesson_minutes / 60)}</td><td data-label={t("ui.col_net")}>{dollars(c.net_cents, lang.value)}</td><td data-label={t("ui.col_sessions")}>{c.sessions}</td><td data-label={t("ui.col_session_hours")}>{hrs(c.session_minutes / 60)}</td></tr>)}</tbody>
        </table></div>}
        <p><a href={`/staff/coach-earnings.csv?from=${from}&to=${to}`} download>{t("ui.download_csv")}</a></p>
      </section>}
      {desk && <section class="card">
        <h2>{t("ui.desk_title")}</h2>
        <p class="meta">{t("ui.desk_help")}</p>
        {credit && credit.cents > 0 && <p>{t("ui.credit_outstanding", { amount: dollars(credit.cents, lang.value), count: credit.people })}</p>}
        {gifts && gifts.cards.length > 0 && <details><summary>{t("ui.gift_card_outstanding", { amount: dollars(gifts.outstanding.cents, lang.value), count: gifts.outstanding.count })}</summary>
          <ul class="plain">{gifts.cards.map((g) => <li class="row" key={g.id}>
            <span>{dollars(g.amount_cents, lang.value)} · …{g.last4} · {g.buyer}{g.redeemed_by ? ` → ${g.redeemed_by}` : ""} · {t(`ui.gift_card_status_${g.status}` as Key)}</span>
            {g.status === "active" && <span>{mayDo("gift_card.resend") && <button class="small" onClick={() => preview("gift_card.resend", { gift_card_id: g.id })}>{t("ui.gift_card_resend")}</button>}{" "}
              {mayDo("gift_card.void") && <button class="small" onClick={() => preview("gift_card.void", { gift_card_id: g.id })}>{t("ui.gift_card_void")}</button>}</span>}
          </li>)}</ul></details>}
        {/* On a phone each day (and each line) stacks into rows of its own, each value beside its column's name (styles.css .stack). */}
        {!desk.length ? <p class="meta">{t("ui.desk_none")}</p> : <div class="table-scroll"><table class="stack">
          <thead><tr><th>{t("ui.day")}</th><th>{t("ui.col_cash")}</th><th>{t("ui.col_card_reader")}</th><th>{t("ui.col_other_way")}</th><th>{t("ui.col_given_back")}</th><th>{t("ui.col_drawer")}</th></tr></thead>
          <tbody>{desk.map((x) => <tr><td data-label={t("ui.day")}><button class="link" onClick={() => openDay(x.date)}>{day(x.date)}</button></td><td data-label={t("ui.col_cash")}>{usd(x.in.cash)}</td>
            <td data-label={t("ui.col_card_reader")}>{usd(x.in.terminal)}</td><td data-label={t("ui.col_other_way")}>{usd(x.in.other)}</td>
            <td data-label={t("ui.col_given_back")}>{back(all(x.back))}</td><td data-label={t("ui.col_drawer")}><strong>{usd(x.drawer)}</strong></td></tr>)}</tbody>
          {desk.length > 1 && <tfoot><tr><th>{t("ui.col_total")}</th><th data-label={t("ui.col_cash")}>{usd(deskSum((x) => x.in.cash))}</th><th data-label={t("ui.col_card_reader")}>{usd(deskSum((x) => x.in.terminal))}</th>
            <th data-label={t("ui.col_other_way")}>{usd(deskSum((x) => x.in.other))}</th><th data-label={t("ui.col_given_back")}>{back(deskSum((x) => all(x.back)))}</th><th data-label={t("ui.col_drawer")}>{usd(deskSum((x) => x.drawer))}</th></tr></tfoot>}
        </table></div>}
        {deskDay && <><h3>{day(deskDay.date)}</h3><div class="table-scroll"><table class="stack">
          <thead><tr><th>{t("ui.col_time")}</th><th>{t("ui.col_who")}</th><th>{t("ui.col_what")}</th><th>{t("ui.col_how")}</th><th>{t("ui.col_total")}</th><th>{t("ui.col_recorded_by")}</th></tr></thead>
          <tbody>{deskDay.lines.map((l) => <tr><td data-label={t("ui.col_time")}>{l.time}</td><td data-label={t("ui.col_who")}><a href={`/people/${l.person_id}`}>{l.person}</a></td><td data-label={t("ui.col_what")}>{l.what}</td>
            <td data-label={t("ui.col_how")}>{t(l.kind === "in" ? "ui.desk_paid_how" : "ui.desk_given_back_how", { how: t(`paid_by.${l.method}` as Key) })}</td><td data-label={t("ui.col_total")}>{l.kind === "back" ? back(l.cents) : usd(l.cents)}</td>
            <td data-label={t("ui.col_recorded_by")}>{l.by ?? ""}</td></tr>)}</tbody>
        </table></div></>}
        <p><a href={`/staff/desk.csv?from=${from}&to=${to}`} download>{t("ui.download_csv")}</a></p>
      </section>}
      {receipts && <section class="card">
        <h2>{t("ui.receipts_title")}</h2>
        <p class="meta">{t("ui.club_receipts_help")}</p>
        {!receipts.length ? <p class="meta">{t("ui.receipts_none")}</p> : <div class="table-scroll"><table class="stack">
          <thead><tr><th>{t("ui.col_receipt")}</th><th>{t("ui.day")}</th><th>{t("ui.col_paid_by")}</th><th>{t("ui.col_what")}</th><th>{t("ui.col_total")}</th></tr></thead>
          <tbody>{receipts.map((r) => <tr><td data-label={t("ui.col_receipt")}><button class="link" onClick={() => show(r.id)}>{r.number}</button></td><td data-label={t("ui.day")}>{r.when}</td><td data-label={t("ui.col_paid_by")}>{r.paid_by}{r.for ? ` (${r.for})` : ""}</td><td data-label={t("ui.col_what")}>{r.what}{r.more ? ` +${r.more}` : ""}</td>
            <td data-label={t("ui.col_total")}>{r.kind === "refund" ? `-${dollars(r.total_cents, lang.value)}` : dollars(r.total_cents, lang.value)}</td></tr>)}</tbody>
        </table></div>}
        <p><a href={`/staff/club-receipts.csv?from=${from}&to=${to}`} download>{t("ui.download_csv")}</a></p>
        {open && <><ReceiptSheet r={open} /><p class="no-print"><button onClick={() => window.print()}>{t("ui.receipt_print")}</button>{" "}
          <button class="secondary" onClick={() => setOpen(null)}>{t("ui.close")}</button></p></>}
      </section>}
      {found.length > 0 && <section class="card">
        <h2>{t("ui.found_title")}</h2>
        <p>{t("ui.found_lead")}</p>
        <p class="meta">{t("ui.found_keep_help")}</p>
        {/* A table like the others on Reports: column names on a wide screen, one line per date, rows stacked on a phone. */}
        <div class="table-scroll"><table class="stack">
          <thead><tr><th>{t("ui.col_date")}</th><th>{t("ui.col_total")}</th><th>{t("ui.found_who")}</th><th>{t("ui.found_col_next")}</th></tr></thead>
          <tbody>{found.map((f) => <tr>
          <td data-label={t("ui.col_date")}>{clubTime(f.paid_at, { dateStyle: "medium", timeStyle: "short" })}</td>
          <td data-label={t("ui.col_total")}>{dollars(f.amount_cents, lang.value)}</td>
          <td class="wrap" data-label={t("ui.found_who")}>{[f.kind === "kumi_charge" ? t("ui.found_kumi_charge") : null, f.email, f.description].filter(Boolean).join(" · ")}</td>
          <td data-label={t("ui.found_col_next")}>{f.status === "open" ? <span>{mayDo("payment_found.refund") && <button class="small" onClick={() => preview("payment_found.refund", { id: f.id })}>{t("ui.found_refund")}</button>}{" "}
            {/* Kept as paid elsewhere, two ways: counted as income, or already in the books (put right with a payment Kumi records). */}
            {mayDo("payment_found.paid_elsewhere") && <><button class="small secondary" onClick={() => preview("payment_found.paid_elsewhere", { id: f.id, books: "income" })}>{t("ui.found_keep_income")}</button>{" "}
              <button class="small secondary" onClick={() => preview("payment_found.paid_elsewhere", { id: f.id, books: "already" })}>{t("ui.found_keep_already")}</button></>}</span>
            : <span>{t(f.status === "handled" ? (f.kept_as === "income" ? "ui.found_status_handled_income" : f.kept_as === "already" ? "ui.found_status_handled_already" : "ui.found_status_handled")
              : ({ refund_asked: "ui.found_status_refund_asked", refunded: "ui.found_status_refunded", refund_failed: "ui.found_status_refund_failed", recorded: "ui.found_status_recorded" } as const)[f.status as "refunded"] ?? "ui.found_status_handled")}
              {f.disputed_at && <><br /><strong>{t("ui.found_disputed")}</strong></>}</span>}</td>
        </tr>)}</tbody></table></div>
      </section>}
      {(still.bookings.length > 0 || still.places.length > 0) && <section class="card">
        <h2>{t("ui.still_booked_title")}</h2>
        <p>{t("ui.still_booked_lead")}</p>
        {/* Each opens where it's settled: a booking on the person's page, at that booking (cancel it there); a place on its program. */}
        <ul>{still.bookings.map((b) => <li key={b.id}><a href={`/people/${b.person_id}#booking-${b.booking_id}`}>{t("ui.still_booked_booking", { code: b.code, person: b.display_name, amount: usd(b.amount_cents) })}</a></li>)}
          {still.places.map((p) => <li key={p.id}><a href={`/programs/${p.program_id}`}>{t("ui.still_booked_place", { program: p.program, person: p.display_name, amount: usd(p.amount_cents) })}</a></li>)}</ul>
      </section>}
      {giftSheet}
    </main>
  );
}

/** The new measures: court use, revenue by type, paying members, showing up and fair games, as charts or tables. */
function ReportBody({ r, view, many }: { r: Report; view: "charts" | "tables"; many: boolean }) {
  const loc = formatLocale(lang.value), usd = (c: number) => dollars(c, lang.value), n = (x: number) => x.toLocaleString(loc);
  const hour = (h: number) => new Intl.DateTimeFormat(loc, { hour: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 1, h)));
  const wday = (wd: number) => new Intl.DateTimeFormat(loc, { weekday: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 5 + wd)));
  const date = (d: string) => new Intl.DateTimeFormat(loc, { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
  const signed = (x: number) => (x > 0 ? `+${n(x)}` : n(x));
  const pc = (x: number | null) => x === null ? t("ui.reports_none") : `${x.toLocaleString(loc)}%`;
  const charts = view === "charts";

  // ---- Court use ----
  const u = r.court_use, hours: number[] = [];
  for (let h = u.first_hour; h <= u.last_hour; h++) hours.push(h);
  const cell = (wd: number, h: number) => u.cells.find((c) => c.weekday === wd && c.hour === h);
  const stretch = (s: Stretch, key: "ui.reports_use_fullest" | "ui.reports_use_emptiest") => s ? t(key, { days: t(`ui.reports_${s.days}`), from: hour(s.from_hour), to: hour(s.to_hour % 24), percent: s.percent }) : "";
  const useSummary = u.percent === null ? t("ui.reports_use_none") : [t("ui.reports_use_summary", { percent: u.percent }), stretch(u.fullest, "ui.reports_use_fullest"), stretch(u.emptiest, "ui.reports_use_emptiest")].filter(Boolean).join(" ");
  const cellTitle = (wd: number, h: number) => { const c = cell(wd, h); return c?.percent == null ? `${wday(wd)} ${hour(h)}: ${t("ui.closed")}` : t("ui.reports_use_cell", { day: wday(wd), hour: hour(h), percent: c.percent }); };

  // ---- Revenue ----
  const rv = r.revenue, days = Math.round((Date.parse(`${r.to}T12:00:00Z`) - Date.parse(`${r.from}T12:00:00Z`)) / 86_400_000) + 1;
  const ch = rv.change_percent;
  const revSummary = ch === null ? t("ui.reports_rev_none_before", { total: usd(rv.total_cents) })
    : t(ch > 0 ? "count.reports_rev_up" : ch < 0 ? "count.reports_rev_down" : "count.reports_rev_same", { count: days, total: usd(rv.total_cents), percent: Math.abs(ch).toLocaleString(loc) });
  const typeName = (x: RevType) => t(`ui.reports_type_${x}`);
  const change = (x: number | null) => x === null ? t("ui.reports_new") : `${x > 0 ? "+" : ""}${x.toLocaleString(loc)}%`;

  // ---- Paying members ----
  const w = r.members.weeks, first = w[0], last = w.at(-1);
  const memSummary = first && last ? `${t("count.reports_members_summary", { count: w.length, now: n(last.count), gain: signed(last.count - first.count) })} ${t("count.reports_accounts", { count: r.members.accounts })}` : "";

  // ---- Showing up, and fair games ----
  const p = r.play;
  const tiles = [
    { label: t("ui.reports_no_shows"), value: pc(p.no_shows.percent), sub: t("count.reports_of_bookings", { count: p.no_shows.of, n: n(p.no_shows.count) }) },
    { label: t("ui.reports_late_cancels"), value: pc(p.late_cancels.percent), sub: p.late_cancels.count ? t("count.reports_late_sub", { count: p.late_cancels.count, rebooked: p.late_cancels.rebooked_percent ?? 0 }) : t("count.reports_of_bookings", { count: p.late_cancels.of, n: "0" }) },
    { label: t("ui.reports_teams_kept"), value: pc(p.teams_kept.percent), sub: t("count.reports_of_matches", { count: p.teams_kept.of, n: n(p.teams_kept.count) }) },
    { label: t("ui.reports_close_games"), value: pc(p.close_games.percent), sub: p.close_games.suggested.of && p.close_games.own.of
      ? t("ui.reports_close_sub", { suggested: p.close_games.suggested.percent ?? 0, own: p.close_games.own.percent ?? 0 }) : t("count.reports_of_games", { count: p.close_games.of, n: n(p.close_games.count) }) },
  ];

  return <>
    <section class="card">
      <h2>{t("ui.reports_use_title")}</h2>
      <p>{useSummary}</p>
      {charts ? <>{u.percent !== null && <><Heatmap label={`${t("ui.reports_use_title")}. ${useSummary}`} hours={hours.map((h, i) => i % 3 === 0 ? hour(h) : "")}
          rows={WEEKDAYS.map((_, wd) => ({ label: wday(wd), cells: hours.map((h) => ({ value: cell(wd, h)?.percent ?? null, title: cellTitle(wd, h) })) }))} />
        <HeatLegend steps={[0, 1, 2, 3, 4].map((i) => t(`ui.reports_heat_${i}` as Key))} closed={t("ui.closed")} /></>}</>
        : <div class="table-scroll"><table class="compact">
          <thead><tr><th>{t("ui.day")}</th>{hours.map((h) => <th>{hour(h)}</th>)}</tr></thead>
          <tbody>{WEEKDAYS.map((_, wd) => <tr><th>{wday(wd)}</th>{hours.map((h) => { const c = cell(wd, h); return <td>{c?.percent == null ? "" : `${c.percent}%`}</td>; })}</tr>)}</tbody>
        </table></div>}
      <p class="meta">{t("ui.reports_use_help")}</p>
    </section>
    <section class="card">
      <h2>{t("ui.reports_rev_title")}</h2>
      <p>{revSummary}</p>
      {charts ? <HBars label={`${t("ui.reports_rev_title")}. ${revSummary}`} items={rv.types.map((x) => ({ label: typeName(x.type), value: x.cents, shown: `${usd(x.cents)} · ${pc(x.share_percent)}`,
          title: t("ui.reports_rev_bar", { type: typeName(x.type), amount: usd(x.cents), change: change(x.change_percent) }) }))} />
        : <div class="table-scroll"><table class="stack">
          <thead><tr><th>{t("ui.reports_col_type")}</th><th>{t("ui.reports_col_revenue")}</th><th>{t("ui.reports_col_share")}</th><th>{t("ui.reports_col_before")}</th><th>{t("ui.reports_col_change")}</th></tr></thead>
          <tbody>{rv.types.map((x) => <tr><td data-label={t("ui.reports_col_type")}>{typeName(x.type)}</td><td data-label={t("ui.reports_col_revenue")}>{usd(x.cents)}</td><td data-label={t("ui.reports_col_share")}>{pc(x.share_percent)}</td>
            <td data-label={t("ui.reports_col_before")}>{usd(x.previous_cents)}</td><td data-label={t("ui.reports_col_change")}>{change(x.change_percent)}</td></tr>)}</tbody>
          <tfoot><tr><th>{t("ui.col_total")}</th><th data-label={t("ui.reports_col_revenue")}>{usd(rv.total_cents)}</th><th /><th data-label={t("ui.reports_col_before")}>{usd(rv.previous_total_cents)}</th><th data-label={t("ui.reports_col_change")}>{change(rv.change_percent)}</th></tr></tfoot>
        </table></div>}
      <p class="meta">{t("ui.reports_rev_basis", { from: date(rv.previous.from), to: date(rv.previous.to) })}{many && r.location ? ` ${t("ui.reports_rev_club_wide")}` : ""}</p>
      <details><summary>{t("ui.reports_rev_includes")}</summary><ul class="plain">{rv.types.map((x) => <li><strong>{typeName(x.type)}</strong>: {t(`ui.reports_type_${x.type}_help`)}</li>)}</ul></details>
    </section>
    <section class="card">
      <h2>{t("ui.reports_members_title")}</h2>
      <p>{memSummary}</p>
      {charts ? w.length > 1 && <LineChart label={`${t("ui.reports_members_title")}. ${memSummary}`} values={w.map((x) => x.count)} labels={w.map((x) => date(x.week_ending))}
          titles={w.map((x) => t("ui.reports_members_point", { week: date(x.week_ending), count: n(x.count) }))} />
        : <div class="table-scroll"><table class="stack">
          <thead><tr><th>{t("ui.reports_col_week")}</th><th>{t("ui.reports_col_members")}</th><th>{t("ui.reports_col_change")}</th></tr></thead>
          <tbody>{[...w].reverse().map((x) => <tr><td data-label={t("ui.reports_col_week")}>{date(x.week_ending)}{x.exact ? "" : " *"}</td><td data-label={t("ui.reports_col_members")}>{n(x.count)}</td>
            <td data-label={t("ui.reports_col_change")}>{x.change === null ? "" : signed(x.change)}</td></tr>)}</tbody>
        </table></div>}
      <p class="meta">{t("ui.reports_members_help")}{r.members.exact_from && w.some((x) => !x.exact) ? ` ${t("ui.reports_members_exact", { date: date(r.members.exact_from) })}` : ""}</p>
    </section>
    <section class="card">
      <div class="page-head"><h2>{t("ui.reports_play_title")}</h2><a href="/levels">{t("ui.reports_levels")}</a></div>
      {charts ? <ul class="plain report-tiles">{tiles.map((x) => <li><span class="meta">{x.label}</span><strong>{x.value}</strong><span class="meta">{x.sub}</span></li>)}</ul>
        : <div class="table-scroll"><table class="stack">
          <thead><tr><th>{t("ui.reports_col_measure")}</th><th>{t("ui.reports_col_value")}</th><th>{t("ui.reports_col_out_of")}</th></tr></thead>
          <tbody>{tiles.map((x) => <tr><td data-label={t("ui.reports_col_measure")}>{x.label}</td><td data-label={t("ui.reports_col_value")}>{x.value}</td><td data-label={t("ui.reports_col_out_of")}>{x.sub}</td></tr>)}</tbody>
        </table></div>}
      <p class="meta">{t("ui.reports_play_note")}</p>
    </section>
  </>;
}
