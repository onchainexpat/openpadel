// The courts on one day, as the desk sees them: a column per court with the time down the side, what's on now
// and next, and the alerts that need someone. Drag a booking (or a program date) to another time or court, or
// drag its bottom edge to make it longer or shorter: every drop opens the preview before anything changes, and
// the same changes are on buttons and keys for anyone not dragging. Times are the location's, whatever the
// device's clock says.
import { useEffect, useRef, useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import type { Key } from "@kumi/i18n";
import { formatLocale, weekOrder } from "@kumi/i18n/format";
import { Icon, Skeleton, api, club, coversLocation, dollars, lang, lazyPage, mayCreate, mayDo, me, PluginCards, t, usePluginCards, usePreview, serverNow, useBackCloses } from "@kumi/ui";
import { courtSlots, spanOfCourts } from "./open_times.ts";
import { playtomicParts } from "./paid_line.ts";
import { dayStats, kindOf, type Kind } from "./day_stats.ts";
import { NARROW, useDrawer, useMedia } from "./drawer.ts";
import { label } from "./words.ts";
import { ImportedMark } from "./ImportedMark.tsx";

// The desk's payment form comes when someone taps Record payment, so the first screen doesn't carry it.
const DeskPay = lazyPage(() => import("./DeskPay.tsx").then((m) => m.DeskPay));
// The desk's booking form, a program date's panel, what + Create opens and the Month view load when first opened
// (fetched while the person looks at the day, App.tsx), keeping the first screen small.
export const NewBooking = lazyPage(() => import("./NewBooking.tsx").then((m) => m.NewBooking));
export const SessionPanel = lazyPage(() => import("./SessionPanel.tsx").then((m) => m.SessionPanel));
const CreatePanel = lazyPage(() => import("./CreatePanel.tsx").then((m) => m.CreatePanel));
const DeskLesson = lazyPage(() => import("./DeskCreate.tsx").then((m) => m.DeskLesson));
const DeskMatch = lazyPage(() => import("./DeskCreate.tsx").then((m) => m.DeskMatch));
const MonthView = lazyPage(() => import("./Month.tsx").then((m) => m.MonthView));
// The card shown while the mouse rests on a block (or the keyboard is on it): loaded with the day's later parts.
export const HoverCard = lazyPage(() => import("./HoverCard.tsx").then((m) => m.HoverCard));

type Empty = { id: string; name: string; open: boolean };
type Late = { name: string; minutes: number; at: string };
type Seat = { id: string; name: string; booker: boolean };
/** Each place still in a booking, and whether its player is checked in at the desk (booking.check_in); for the hover
 *  card, their level and membership plan here when they have one (with the names), and what the place has paid and
 *  still owes (for money readers). */
type Arrival = { id: string; name: string; guest: boolean; in: boolean; level?: number; plan?: string; paid_cents?: number; owed_cents?: number };
/** A Playtomic copy's player, from the club's archive: their level and plan here when the archive matched them to someone. */
type RosterRow = { name: string; level?: number; plan?: string };
/** `who`, `players` and `roster` on a Playtomic copy: who booked it and plays in it, from the club's archive, only for
 *  staff who read people (never a coach on their own, never a member whose account was deleted here). `pt_type`: its
 *  type in Playtomic, which colours it (kindOf); `pt_price_cents` and `pt_payment`: its price and payment as Playtomic
 *  gave them, for money readers. `places`: a booking's places, when more than the players in it. */
export type Item = { start: string; end: string; kind: string; booking_id?: string; code?: string; who?: string; price_cents?: number; paid_cents?: number; off_cents?: number; pt_cents?: number; balance_cents?: number; booking_kind?: string;
  open_match?: boolean; coach?: string | null; status?: string; players?: string[]; late?: Late[]; whole?: boolean; invite_code?: string | null; seats?: Seat[]; block_id?: string; series?: boolean; session_id?: string;
  program_id?: string; program_kind?: string | null; label?: string; empty_places?: Empty[]; note?: string; player_note?: string; split?: boolean; arrivals?: Arrival[]; places?: number;
  pt_type?: string | null; roster?: RosterRow[]; pt_price_cents?: number | null; pt_payment?: string | null };
// `open`: that court's own hours that day (they can differ from the location's); null when it's closed all day.
export type Court = { id: string; name: string; kind: string; open: { opens: string; closes: string } | null; items: Item[] };
/** `money` false: a reader who doesn't see what members paid (a coach on their own lesson, a role the club made covering
 *  bookings only): the server leaves out each booking's price, paid, promo, Playtomic and balance, and the page shows
 *  no payment line, no Pay and no refund choices (the club's rule applies). */
export type Grid = { date: string; time_zone: string; open: { opens: string; closes: string } | null; now: string; today: string; money?: boolean; people?: boolean; courts: Court[] };
type Loc = { id: string; name: string; time_zone: string };
/** can_handle: false for one at another location than a desk kept to one (the server says so for each). */
type Alert = { event_id: string; kind: string; subject: string; body: string; link: string | null; at: string; can_handle?: boolean };
type Alerts = { open: Alert[]; handled: (Alert & { handled_at: string; handled_by: string })[] };
type Preview = (action: string, input: unknown) => Promise<void>;
/** Where a dragged (or keyed) item would go: a court, a start, and how long. */
type Target = { court: string; start: number; minutes: number };
const HALF = 30 * 60_000, SLOT = 44;   // one half hour is this many pixels tall
const ms = (iso: string) => new Date(iso).getTime();
const length = (it: Item) => Math.round((ms(it.end) - ms(it.start)) / 60_000);
// One item, wherever it is now: picked stays picked after it moves to another court.
export const keyOf = (it: Item, court: string) => it.booking_id ?? it.session_id ?? it.block_id ?? `${court}|${it.start}`;
const unpaid = (it: Item) => Math.max(0, (it.price_cents ?? 0) - (it.paid_cents ?? 0) - (it.off_cents ?? 0));
const isBooking = (it: Item) => Boolean(it.booking_id) && it.kind === "booking";

// The location on screen, for mayHere. A role kept to one location can look at the others, and only change its own.
let shown = "";
const mayHere = (action: string) => mayDo(action) && coversLocation(shown);
/** The location another page shows an item of (the Bookings list's side panel), for mayHere. */
export const showLocation = (id: string) => { shown = id; };

/** Every half hour the location is open that day, as instants: the same list for choosing a start or a block. */
export const daySlots = (g: Grid) => {
  const out: string[] = [];
  if (g.open) for (let s = ms(g.open.opens); s <= ms(g.open.closes); s += HALF) out.push(new Date(s).toISOString());
  return out;
};
/** Program dates are moved or made longer by those who edit programs. */
const seriesOk = () => { const roles = (me.value?.roles ?? []).map((r) => r.key); return roles.includes("owner") || roles.includes("manager") || (me.value?.can ?? []).includes("series.edit"); };
/** What can be moved, and what made longer or shorter: a confirmed booking (moved before it starts, its length changed
 *  until it ends), and a program date before it starts, for those who edit programs. */
export const canMove = (it: Item) => (isBooking(it) && it.status === "confirmed" && ms(it.start) > serverNow() && mayHere("booking.move")) || (Boolean(it.session_id) && seriesOk() && ms(it.start) > serverNow());
export const canResize = (it: Item) => (isBooking(it) && it.status === "confirmed" && ms(it.end) > serverNow() && mayHere("booking.extend")) || (Boolean(it.session_id) && seriesOk() && ms(it.start) > serverNow());
/** A program date on more than one court keeps its courts when moved: only its time changes. */
export const courtsOf = (g: Grid, it: Item) => g.courts.filter((c) => c.items.some((x) => it.session_id && x.session_id === it.session_id)).length;
/** A clock time in the location's time zone, in the reader's words. */
export const clockIn = (tz: string) => (iso: string | number) => new Intl.DateTimeFormat(formatLocale(lang.value), { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(iso));

export function Courts() {
  const { query } = useLocation();
  // Opened at a day (and a location) from elsewhere: the Bookings list's "See the day".
  const [locs, setLocs] = useState<Loc[]>([]), [loc, setLoc] = useState(""), [date, setDate] = useState(/^\d{4}-\d{2}-\d{2}$/.test(String(query.date ?? "")) ? String(query.date) : ""), [g, setG] = useState<Grid | null>(null);
  const [form, setForm] = useState<{ court: Court; start: string; weekly: boolean } | null>(null), [blocking, setBlocking] = useState(false);
  const [picked, setPicked] = useState<string | null>(null), [alerts, setAlerts] = useState<Alerts | null>(null), [done, setDone] = useState(0);
  // Create's panel, and choosing a court and a free time for a booking made from it (once, or every week).
  // Opened from the Bookings list's + Create: the same Create panel, over this day.
  // Opened from a person's page (Book for ...): their name goes in as the organiser of the booking made next, and the
  // court picker opens on the day. The server still decides everything about it.
  const [forWho, setForWho] = useState<{ id: string; display_name: string } | null>(() =>
    /^[0-9a-f-]{36}$/i.test(String(query.for ?? "")) && String(query.name ?? "").trim() ? { id: String(query.for), display_name: String(query.name).trim().slice(0, 80) } : null);
  const [creating, setCreating] = useState(query.create === "1"), [choosing, setChoosing] = useState<"once" | "weekly" | "match" | null>(forWho ? "once" : null);
  // A private lesson or an open match being made from + Create (an open match on the court and time chosen first).
  const [lesson, setLesson] = useState(false), [match, setMatch] = useState<{ court: Court; start: string } | null>(null);
  // The day (courts across, time down), or the week it's in (each court's days side by side).
  type View = "day" | "week" | "month";
  const [view, setView] = useState<View>(query.view === "week" || query.view === "month" ? query.view : "day"), [pending, setPending] = useState<string | null>(null);
  const narrow = useMedia(NARROW);
  // The side panel holds one thing at a time: what was picked on the grid, a booking or a block being made.
  const panel = Boolean(picked || form || blocking || choosing || lesson || match);
  const closePanel = () => { setPicked(null); setForm(null); setBlocking(false); setChoosing(null); setLesson(false); setMatch(null); };
  // The phone's back button closes what's open (the side panel or Create), not the page: one entry while anything is.
  useBackCloses(panel || creating, () => { setCreating(false); closePanel(); });
  // The phone's + sheet (QuickSheet.tsx): Book and Walk-in open the court picker on the day, Block court the block form.
  useEffect(() => { if (query.do === "block" || query.do === "book" || query.do === "walkin") { closePanel(); if (query.do === "block") setBlocking(true); else setChoosing("once"); } }, [query.do]);
  // The phone's + (PhoneTabs in App.tsx) opens + Create here when the Schedule is already open.
  useEffect(() => { const open = () => { closePanel(); setCreating(true); }; addEventListener("kumi:create", open); return () => removeEventListener("kumi:create", open); }, []);
  shown = loc;
  const load = () => loc && api<Grid>(`/staff/grid?location_id=${loc}${date ? `&date=${date}` : ""}`).then((x) => { setG(x); if (!date) setDate(x.date); });
  const loadAlerts = () => api<Alerts>("/staff/alerts").then(setAlerts).catch(() => setAlerts(null));
  const { preview, sheet } = usePreview(() => { load(); loadAlerts(); setForWho(null); setForm(null); setBlocking(false); setChoosing(null); setLesson(false); setMatch(null); setDone((n) => n + 1); });
  useEffect(() => { api<Loc[]>("/staff/locations").then((l) => { setLocs(l); setLoc((l.find((x) => x.id === query.location) ?? l.find((x) => coversLocation(x.id)) ?? l[0])?.id ?? ""); }); void loadAlerts(); }, []);
  useEffect(() => { load(); }, [loc, date]);
  // What was picked is gone (cancelled, unblocked, another day): the side panel closes rather than stay empty.
  useEffect(() => { if (picked && g && !g.courts.some((c) => c.items.some((it) => keyOf(it, c.id) === picked))) setPicked(null); }, [g, picked]);
  // Something tapped in the week: picked once its day has loaded.
  useEffect(() => { if (pending && g?.date === date) { setPicked(pending); setPending(null); } }, [g, pending]);
  // Today, what's on now moves on its own: look again every minute.
  useEffect(() => {
    if (!g || g.date !== g.today) return;
    const id = setInterval(() => { load(); loadAlerts(); }, 60_000);
    return () => clearInterval(id);
  }, [g?.date, g?.today, loc]);
  if (!g) return <Skeleton />;

  const clock = clockIn(g.time_zone);
  const today = g.date === g.today;
  const slots = daySlots(g);
  const gaps = (c: Court) => {
    if (!c.open) return [];
    const out: { from: string; to: string }[] = [];
    let cursor = ms(c.open.opens);
    for (const it of [...c.items].sort((a, b) => ms(a.start) - ms(b.start))) {
      if (ms(it.start) > cursor) out.push({ from: new Date(cursor).toISOString(), to: it.start });
      cursor = Math.max(cursor, ms(it.end));
    }
    if (cursor < ms(c.open.closes)) out.push({ from: new Date(cursor).toISOString(), to: c.open.closes });
    return out.filter((x) => ms(x.to) - ms(x.from) >= HALF && new Date(x.to) > new Date(serverNow()));
  };
  const shift = (days: number) => { const d = new Date(`${date}T12:00:00Z`);
    if (view === "month") { d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + days); } else d.setUTCDate(d.getUTCDate() + days * (view === "week" ? 7 : 1));
    setDate(d.toISOString().slice(0, 10)); };
  // From the week: that day, with what was tapped picked.
  const openDay = (day: string, key?: string) => { closePanel(); setView("day"); setDate(day); setPending(key ?? null); };
  const drop = (it: Item, from: Court, to: Target) => {
    const minutes = length(it), startsAt = new Date(to.start).toISOString();
    if (it.booking_id) return to.minutes !== minutes ? preview("booking.extend", { booking_id: it.booking_id, minutes: to.minutes })
      : preview("booking.move", { booking_id: it.booking_id, court_id: to.court, starts_at: startsAt });
    if (it.session_id) return preview("series.edit", { session_id: it.session_id, scope: "this", ...(to.minutes !== minutes ? { minutes: to.minutes } : { starts_at: startsAt }),
      ...(to.court !== from.id ? { court_ids: [to.court] } : {}) });
  };
  // Tapping free time books it at the desk, from that half hour (in the side panel, the day still in view).
  const book = (c: Court, at: number, weekly = false, open = false) => {
    if (!mayHere("booking.create")) return;
    const gap = gaps(c).find((x) => ms(x.from) <= at && at < ms(x.to));
    if (!gap) return;
    const starts = slots.filter((s) => ms(s) >= Math.max(at, ms(gap.from)) && ms(s) + HALF <= ms(gap.to) && new Date(s) > new Date(serverNow()));
    if (starts.length) { closePanel(); if (open) setMatch({ court: c, start: starts[0]! }); else setForm({ court: c, start: starts[0]!, weekly }); }
  };
  const pick = (k: string) => { const again = k === picked; closePanel(); if (!again) setPicked(k); };
  const sel = g.courts.flatMap((c) => c.items.map((it) => ({ it, c }))).find((x) => keyOf(x.it, x.c.id) === picked) ?? null;
  const stats = dayStats(g.courts);
  // What + Create offers this person: each choice their roles allow, opening the flow that already makes it.
  const go = (f: () => void) => () => { setCreating(false); closePanel(); setView("day"); f(); };
  const choices = createChoices(Boolean(g.open), (once) => go(() => setChoosing(once ? "once" : "weekly"))(), go(() => setBlocking(true)),
    go(() => setLesson(true)), go(() => setChoosing("match")));
  const playtomic = g.courts.some((c) => c.items.some((it) => it.kind === "mirror"));

  return (
    <main class="wide today">
      <div class="sched-bar">
        <h1>{label("ui.nav_day_schedule")}</h1>
        {locs.length > 1 && <select class="sched-loc" aria-label={t("ui.location")} value={loc} onChange={(e) => { setLoc(e.currentTarget.value); setDate(""); }}>{locs.map((l) => <option value={l.id}>{l.name}</option>)}</select>}
        <div class="day-nav">
          <button type="button" onClick={() => shift(-1)} aria-label={t(view === "month" ? "ui.month_before" : view === "week" ? "ui.week_before" : "ui.day_before")}>‹</button>
          <button type="button" onClick={() => setDate(g.today)} aria-current={today ? "date" : undefined}>{t("ui.today_button")}</button>
          <button type="button" onClick={() => shift(1)} aria-label={t(view === "month" ? "ui.month_after" : view === "week" ? "ui.week_after" : "ui.day_after")}>›</button>
        </div>
        <input type="date" class="sched-date" aria-label={t("ui.day")} value={date} onInput={(e) => setDate(e.currentTarget.value)} />
        {date && <span class="sched-day">{new Intl.DateTimeFormat(formatLocale(lang.value), { weekday: "long", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`))}</span>}
        <div class="seg-toggle view-toggle" role="group" aria-label={t("ui.sched_view")}>
          <button type="button" aria-pressed={view === "day"} onClick={() => setView("day")}>{t("ui.view_day")}</button>
          <button type="button" aria-pressed={view === "week"} onClick={() => { closePanel(); setView("week"); }}>{t("ui.view_week")}</button>
          <button type="button" aria-pressed={view === "month"} onClick={() => { closePanel(); setView("month"); }}>{t("ui.view_month")}</button>
        </div>
        {view === "day" && <span class="occ-chip" role="status">{t("ui.occupancy_day", { percent: stats.percent })} · {t("count.bookings", { count: stats.bookings })}</span>}
        {choices.length > 0 && <button type="button" class="primary sched-create" aria-haspopup="dialog" onClick={() => { closePanel(); setCreating(true); }}>
          <Icon name="plus" />{t("ui.create")}</button>}
      </div>
      {forWho && <p class="note" role="status">{t("ui.booking_for", { name: forWho.display_name })} <button type="button" class="link" onClick={() => setForWho(null)}>{t("ui.booking_for_clear")}</button></p>}
      <p class="meta">{g.open ? t("ui.open_from_to", { from: clock(g.open.opens), to: clock(g.open.closes) }) : t("ui.closed_this_day")}</p>
      <Legend playtomic={playtomic} />

      {view === "week" && <WeekView loc={loc} date={date} courts={g.courts} clock={clock} stamp={done} onDay={openDay} />}
      {view === "month" && <MonthView loc={loc} date={date} stamp={done} onDay={(day) => openDay(day)} />}
      {view === "day" && <div class="sched-layout">
        <div class="sched-grid">
          <TimeGrid g={g} clock={clock} picked={picked} onPick={pick} canMove={canMove} canResize={canResize}
            courtFixed={(it) => courtsOf(g, it) > 1} onDrop={drop} onFree={(c, at) => book(c, at)} />
          <p class="meta">{t("ui.today_hint")}</p>
        </div>
        <div class="sched-side">
          {panel && <SidePanel narrow={narrow} onClose={closePanel}>
            {sel && <Details key={`${picked}|${sel.c.id}|${sel.it.start}|${sel.it.end}`} it={sel.it} court={sel.c} g={g} clock={clock} slots={slots} preview={preview} canMove={canMove(sel.it)} canResize={canResize(sel.it)}
              courtFixed={courtsOf(g, sel.it) > 1} />}
            {choosing && <CourtPicker courts={g.courts} gaps={gaps} clock={clock} onPick={(c, at) => book(c, at, choosing === "weekly", choosing === "match")} />}
            {form && <NewBooking key={`${form.court.id}|${form.start}|${form.weekly}|${forWho?.id ?? ""}`} courts={g.courts} court={form.court} start={form.start} weekly={form.weekly} clock={clock} tz={g.time_zone} organiser={forWho}
              money={g.money !== false} people={g.people !== false} may={mayHere} preview={preview} onClose={closePanel} />}
            {blocking && <BlockForm courts={g.courts} g={g} slots={slots} clock={clock} preview={preview} />}
            {lesson && <DeskLesson loc={loc} date={date} tz={g.time_zone} clock={clock} money={g.money !== false} people={g.people !== false} may={mayHere} preview={preview} onClose={closePanel} />}
            {match && <DeskMatch key={`${match.court.id}|${match.start}`} courts={g.courts} court={match.court} start={match.start} tz={g.time_zone} clock={clock}
              money={g.money !== false} people={g.people !== false} may={mayHere} preview={preview} onClose={closePanel} />}
          </SidePanel>}
          {today && alerts && (alerts.open.length > 0 || alerts.handled.length > 0 || mayDo("alert.handle")) && <AlertList a={alerts} clock={clock} preview={preview} />}
          {today && <NowNext g={g} clock={clock} />}
        </div>
      </div>}
      {(mayHere("court.block_repeat_edit") || mayHere("court.block_repeat_end")) && <SeriesList loc={loc} courts={g.courts} stamp={done} preview={preview} />}
      {creating && <CreatePanel choices={choices} where={[locs.find((l) => l.id === loc)?.name, date && new Intl.DateTimeFormat(formatLocale(lang.value), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`))].filter(Boolean).join(" · ")}
        onClose={() => setCreating(false)} />}
      {sheet}
    </main>
  );
}

export type Choice = { key: string; href?: string; go?: () => void };
/** + Create's choices, grouped as staff from other club software know them. Each is shown only to someone whose roles
 *  allow it here, and opens the flow that makes it: a program's form (clinics, courses, events, leagues), the desk's
 *  booking (once, or every week for a member), a private lesson, an open match (on a court and time chosen first), and
 *  the block form. */
function createChoices(open: boolean, booking: (once: boolean) => void, block: () => void, lesson: () => void, match: () => void): { group: string; items: Choice[] }[] {
  const here = coversLocation(shown);
  const programs = mayCreate("program.create"), desk = here && mayCreate("booking.create"), courts = open && desk;
  const groups: { group: string; items: (Choice | false)[] }[] = [
    { group: "learning", items: [
      here && mayCreate("booking.create_lesson") && { key: "lesson", go: lesson },
      programs && { key: "clinic", href: "/programs?new=clinic" },
      programs && { key: "course", href: "/programs?new=course" }] },
    { group: "play", items: [
      courts && { key: "open_match", go: match },
      programs && { key: "event", href: "/programs?new=social" },
      programs && { key: "league", href: "/programs?new=league" }] },
    { group: "courts", items: [
      courts && { key: "booking", go: () => booking(true) },
      courts && mayCreate("booking.repeat") && { key: "weekly", go: () => booking(false) }] },
    { group: "closures", items: [
      open && here && mayCreate("court.block") && { key: "block", go: block }] },
    // Not something added: who's arrived for what's on now and next, on Today (booking.check_in).
    { group: "desk", items: [here && mayDo("booking.check_in") && { key: "check_in", href: "/today#now-next" }] },
  ];
  return groups.map((x) => ({ group: x.group, items: x.items.filter((i): i is Choice => Boolean(i)) })).filter((x) => x.items.length > 0);
}

/** The side panel: what was picked on the grid, or a booking or block being made, beside the day on a wide screen and
 *  over it on a phone. */
export function SidePanel({ narrow, onClose, children }: { narrow: boolean; onClose: () => void; children: any }) {
  const ref = useDrawer<HTMLDivElement>(true, onClose, narrow);
  return <>
    {narrow && <div class="scrim" onClick={onClose} />}
    <div ref={ref} class={`side-panel${narrow ? " drawer" : ""}`} role={narrow ? "dialog" : "region"} aria-modal={narrow ? "true" : undefined} aria-label={t("ui.side_panel")} tabIndex={-1}>
      <div class="side-close"><button type="button" class="icon" onClick={onClose} aria-label={t("ui.close")}>×</button></div>
      {children}
    </div>
  </>;
}

/** The legend: what each colour on the grid is, in words; and, on a day with Playtomic copies, their mark. */
const kindWords = (k: Kind) => t(`ui.kind_${k}` as Key);
function Legend({ playtomic }: { playtomic: boolean }) {
  const kinds: Kind[] = ["booking", "open_match", "learning", "event", "blocked"];
  return <ul class="legend" aria-label={t("ui.legend")}>{kinds.map((k) => <li><span class={`swatch k-${k}`} aria-hidden="true" />{kindWords(k)}</li>)}
    {playtomic && <li><ImportedMark beside />{t("ui.imported_playtomic")}</li>}</ul>;
}

/** Making a booking from + Create: each court's free time that day, to choose from. */
function CourtPicker({ courts, gaps, clock, onPick }: { courts: Court[]; gaps: (c: Court) => { from: string; to: string }[]; clock: (s: string) => string; onPick: (c: Court, at: number) => void }) {
  return (
    <section>
      <h2>{t("ui.pick_court_time")}</h2>
      <ul class="plain">{courts.map((c) => { const free = gaps(c); return (
        <li><strong>{c.name}</strong>
          {free.length ? <div class="chips">{free.map((x) => <button type="button" class="chip" onClick={() => onPick(c, ms(x.from))}>{t("ui.free_from_to", { from: clock(x.from), to: clock(x.to) })}</button>)}</div>
            : <p class="meta">{t("ui.no_free_time")}</p>}
        </li>); })}</ul>
    </section>
  );
}

/** What needs someone: each staff alert once, until one of the staff marks it handled. */
function AlertList({ a, clock, preview }: { a: Alerts; clock: (s: string) => string; preview: Preview }) {
  return (
    <section class="card alerts">
      <h2>{t("ui.alerts_title")}{a.open.length > 0 && <span class="badge warn">{a.open.length}</span>}</h2>
      {a.open.length === 0 ? <p class="meta">{t("ui.alerts_none")}</p> : (
        <ul class="plain">{a.open.map((x) => (
          <li><strong>{x.subject}</strong><p class="meta">{x.body}</p>
            <div class="row"><span class="meta">{clock(x.at)}</span>
              {/* The Playtomic wallets alert is done only on the move-in page, by saying they're at zero (brought_in.ts). */}
              {x.kind === "playtomic_wallets_staff" ? <span><a href={x.link ?? "/playtomic/move-in"}>{t("ui.alert_wallets_go")}</a></span>
                : <span>{x.link && <a href={x.link}>{t("ui.open")}</a>}{" "}
                  {mayDo("alert.handle") && x.can_handle !== false && <button class="small" onClick={() => preview("alert.handle", { event_id: x.event_id, kind: x.kind })}>{t("ui.alert_handled_button")}</button>}</span>}</div>
          </li>))}</ul>
      )}
      {a.handled.length > 0 && <details><summary class="meta">{t("count.alerts_handled", { count: a.handled.length })}</summary>
        <ul class="plain">{a.handled.map((x) => <li class="meta">{x.handled_by ? t("ui.alert_handled_by", { subject: x.subject, name: x.handled_by, time: clock(x.handled_at) })
          : t("ui.alert_closed", { subject: x.subject, time: clock(x.handled_at) })}</li>)}</ul></details>}
    </section>
  );
}

/** Who and what an item is, in a few words: the organiser (and coach), a program's or a block's name, and who booked a
 *  Playtomic copy when the server says (only to those who read people) with its type in Playtomic (its mark says where
 *  it came from). */
const labelOf = (it: Item) => it.booking_id ? (it.kind === "hold" ? t("ui.being_paid") : [it.who, it.booking_kind === "lesson" && it.coach ? t("ui.lesson_with", { coach: it.coach }) : ""].filter(Boolean).join(" · "))
  : [it.kind === "mirror" ? it.who ?? "" : "", it.label ?? "", it.series ? t("ui.repeats_weekly") : ""].filter(Boolean).join(" · ");
/** A clock time in the location's time zone, as a club writes it: "18:00", and "24:00" for midnight at the end of the day. */
const clubTime = (iso: string, tz: string, end = false) => {
  const s = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  return end && s === "00:00" ? "24:00" : s;
};
/** The kind of anything but a plain court booking, in words on the block, so colour is never the only sign. */
const tagOf = (it: Item) => {
  const k = kindOf(it);
  if (k === "booking" || k === "hold" || it.kind === "mirror") return "";   // a Playtomic copy's label says its type
  if (it.kind === "session") return it.program_kind ? t(`kind.${it.program_kind}` as Key) : "";
  if (k === "learning") return t("ui.kind_lesson");
  if (k === "open_match") return t("ui.kind_open_match");
  return t("ui.kind_blocked");
};
const dayName = (w: number) => new Intl.DateTimeFormat(formatLocale(lang.value), { weekday: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 4 + w)));

/** The parts of the grid's hours a court is closed: before it opens and after it closes, or all of it. */
function closedBands(c: Court, from: number, to: number) {
  if (!c.open) return [{ from, to }];
  return [{ from, to: Math.min(ms(c.open.opens), to) }, { from: Math.max(ms(c.open.closes), from), to }].filter((b) => b.to > b.from);
}

/** On each court: what's on now, and what starts next, with money owed and any word about running late. */
function NowNext({ g, clock }: { g: Grid; clock: (s: string) => string }) {
  const now = serverNow();
  return (
    <section class="card">
      <h2>{t("ui.now_next")}</h2>
      <ul class="plain">{g.courts.map((c) => {
        const live = c.items.filter((it) => it.kind !== "hold");
        const cur = live.find((it) => ms(it.start) <= now && now < ms(it.end));
        const next = live.filter((it) => ms(it.start) > now).sort((a, b) => ms(a.start) - ms(b.start))[0];
        return (
          <li><strong>{c.name}</strong>
            <div>{cur ? t("ui.now_on", { who: labelOf(cur), until: clock(cur.end) }) : t("ui.now_free")}
              {cur && isBooking(cur) && g.money !== false && unpaid(cur) > 0 && <span class="badge warn">{t("ui.unpaid_amount", { amount: dollars(unpaid(cur), lang.value) })}</span>}</div>
            {[cur, next].flatMap((it) => it?.late ?? []).map((l) => <div class="note">{t("ui.late_note", { name: l.name || t("ui.player"), minutes: l.minutes })}</div>)}
            <div class="meta">{next ? t("ui.next_on", { who: labelOf(next), at: clock(next.start) }) : t("ui.next_none")}</div>
          </li>
        );
      })}</ul>
    </section>
  );
}

/** The hover card's state: which block it's for, shown after the mouse rests on a block for a moment or as soon as the
 *  keyboard lands on one; never from a finger (a tap opens the side panel, as before). Gone when the mouse leaves, the
 *  focus moves or a drag starts; the card itself (HoverCard.tsx) goes on Escape, a scroll or a resize. */
const CARD_ID = "tg-card";
type Tip = { key: string; it: Item; court: string; anchor: HTMLElement };
function useHoverCard(clock: (s: string | number) => string, money: boolean) {
  const [tip, setTip] = useState<Tip | null>(null), want = useRef<string | null>(null), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hide = () => { clearTimeout(timer.current); want.current = null; setTip(null); };
  const show = (x: Tip, wait: number) => { clearTimeout(timer.current); want.current = x.key;
    timer.current = setTimeout(() => HoverCard.preload!().then(() => { if (want.current === x.key) setTip(x); }, hide), wait); };
  /** What a block's button takes: the hover and focus that show the card, and aria-describedby while it's shown. */
  const on = (key: string, it: Item, court: string) => ({
    onPointerEnter: (e: PointerEvent) => { if (e.pointerType === "mouse" && !e.buttons) show({ key, it, court, anchor: e.currentTarget as HTMLElement }, 150); },
    onPointerLeave: hide, onPointerDown: hide, onBlur: hide,
    onFocus: (e: FocusEvent) => { const el = e.currentTarget as HTMLElement; if (el.matches(":focus-visible")) show({ key, it, court, anchor: el }, 0); },
    "aria-describedby": tip?.key === key ? CARD_ID : undefined,
  });
  return { on, hide, card: tip && <HoverCard id={CARD_ID} it={tip.it} court={tip.court} clock={clock} money={money} anchor={tip.anchor} onClose={hide} /> };
}

/** The day as a grid: courts across, time down. Each booking can be dragged by its handle to another time or
 *  court, or by its bottom edge to another length; arrow keys do the same on the one picked. */
function TimeGrid({ g, clock, picked, onPick, canMove, canResize, courtFixed, onDrop, onFree }: { g: Grid; clock: (s: string | number) => string; picked: string | null;
  onPick: (k: string) => void; canMove: (it: Item) => boolean; canResize: (it: Item) => boolean; courtFixed: (it: Item) => boolean; onDrop: (it: Item, from: Court, to: Target) => void;
  onFree: (c: Court, at: number) => void }) {
  const cols = useRef<(HTMLDivElement | null)[]>([]);
  const hover = useHoverCard(clock, g.money !== false);
  const [drag, setDrag] = useState<{ it: Item; from: Court; mode: "move" | "resize"; y0: number; orig: Target; to: Target; pointer: boolean } | null>(null);
  // The hours shown: opening to closing, stretched to anything outside them that day.
  const all = g.courts.flatMap((c) => c.items);
  const first = Math.min(...[g.open ? ms(g.open.opens) : Infinity, ...all.map((it) => ms(it.start))]);
  const last = Math.max(...[g.open ? ms(g.open.closes) : -Infinity, ...all.map((it) => ms(it.end))]);
  if (!Number.isFinite(first) || !Number.isFinite(last) || last <= first) return null;
  const from = Math.floor(first / HALF) * HALF, rows = Math.ceil((last - from) / HALF);
  const y = (at: number) => ((at - from) / HALF) * SLOT;
  const clampStart = (start: number, minutes: number) => Math.min(Math.max(start, from), from + rows * HALF - minutes * 60_000);

  const begin = (e: PointerEvent, it: Item, c: Court, mode: "move" | "resize") => {
    e.preventDefault(); e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const orig = { court: c.id, start: ms(it.start), minutes: length(it) };
    setDrag({ it, from: c, mode, y0: e.clientY, orig, to: orig, pointer: true });
  };
  const follow = (e: PointerEvent) => {
    if (!drag?.pointer) return;
    const steps = Math.round((e.clientY - drag.y0) / SLOT);
    if (drag.mode === "resize") { setDrag({ ...drag, to: { ...drag.orig, minutes: Math.max(30, drag.orig.minutes + steps * 30) } }); return; }
    let court = drag.orig.court;
    if (!courtFixed(drag.it)) {
      const i = cols.current.findIndex((el) => { if (!el) return false; const r = el.getBoundingClientRect(); return e.clientX >= r.left && e.clientX < r.right; });
      if (i >= 0) court = g.courts[i]!.id;
    }
    setDrag({ ...drag, to: { court, minutes: drag.orig.minutes, start: clampStart(drag.orig.start + steps * HALF, drag.orig.minutes) } });
  };
  const finish = () => {
    const d = drag;
    setDrag(null);
    if (d && (d.to.court !== d.orig.court || d.to.start !== d.orig.start || d.to.minutes !== d.orig.minutes)) onDrop(d.it, d.from, d.to);
  };
  // The same, from the keyboard, on the item picked: arrows move it, Shift with up or down changes its length.
  const keys = (e: KeyboardEvent, it: Item, c: Court) => {
    const move = canMove(it), resize = canResize(it);
    if (!move && !resize) return;
    const orig = { court: c.id, start: ms(it.start), minutes: length(it) };
    const cur = drag && !drag.pointer && drag.it === it ? drag : { it, from: c, mode: "move" as const, y0: 0, orig, to: orig, pointer: false };
    const at = g.courts.findIndex((x) => x.id === cur.to.court);
    let to = cur.to, mode: "move" | "resize" = cur.mode;
    // Esc puts back an item being moved by keys, and only that: the side panel stays open.
    if (e.key === "Escape") { if (drag) { e.preventDefault(); setDrag(null); } return; }
    if (e.key === "Enter" && drag && !drag.pointer) { e.preventDefault(); finish(); return; }
    if (e.shiftKey && resize && (e.key === "ArrowUp" || e.key === "ArrowDown")) { mode = "resize"; to = { ...cur.orig, minutes: Math.max(30, to.minutes + (e.key === "ArrowDown" ? 30 : -30)) }; }
    else if (move && (e.key === "ArrowUp" || e.key === "ArrowDown")) { mode = "move"; to = { ...to, minutes: cur.orig.minutes, start: clampStart(to.start + (e.key === "ArrowDown" ? HALF : -HALF), cur.orig.minutes) }; }
    else if (move && !courtFixed(it) && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { mode = "move"; to = { ...to, minutes: cur.orig.minutes, court: g.courts[Math.min(g.courts.length - 1, Math.max(0, at + (e.key === "ArrowRight" ? 1 : -1)))]!.id }; }
    else return;
    e.preventDefault();
    setDrag({ ...cur, mode, to });
  };
  const nowLine = g.date === g.today ? serverNow() : null;

  return (
    <div class="tgrid" style={`--slot:${SLOT}px`}>
      <div class="tg-times" aria-hidden="true">
        <div class="tg-head" />
        <div class="tg-body" style={`height:${rows * SLOT}px`}>
          {Array.from({ length: rows }, (_, i) => (from + i * HALF) % 3600_000 === 0 || i === 0
            ? <span class="tg-hour" style={`top:${i * SLOT}px`}>{clock(from + i * HALF)}</span> : null)}
        </div>
      </div>
      {g.courts.map((c, ci) => (
        <div class="tg-col">
          <div class="tg-head">{c.name}<span class="tg-sub">{courtKind(c.kind)}</span></div>
          <div class="tg-body tg-lines" ref={(el) => { cols.current[ci] = el; }} style={`height:${rows * SLOT}px`}
            onClick={(e) => { if (e.target !== e.currentTarget) return; const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); onFree(c, from + Math.floor((e.clientY - r.top) / SLOT) * HALF); }}>
            {nowLine !== null && nowLine >= from && nowLine <= from + rows * HALF && <div class="tg-now" style={`top:${y(nowLine)}px`} />}
            {/* Times this court is closed (its own hours can differ from the location's), shaded. */}
            {closedBands(c, from, from + rows * HALF).map((b) => <div class="tg-closed" aria-hidden="true" style={`top:${y(b.from)}px;height:${y(b.to) - y(b.from)}px`} />)}
            {c.items.map((it) => {
              const k = keyOf(it, c.id), top = y(ms(it.start)), h = Math.max(SLOT / 2, y(ms(it.end)) - top - 2);
              const kind = kindOf(it), tag = tagOf(it);
              return (
                <div class={`tg-item k-${kind}${picked === k ? " sel" : ""}${drag?.it === it ? " dragging" : ""}`} style={`top:${top}px;height:${h}px`}>
                  <button type="button" class="tg-face" aria-pressed={picked === k} onClick={() => onPick(k)} {...(drag ? {} : hover.on(k, it, c.name))}
                    onKeyDown={(e) => { if (e.key !== "Shift" && e.key !== "Tab") hover.hide(); keys(e, it, c); }}>
                    <span class="tg-time">{clock(it.start)} - {clock(it.end)}</span>
                    <span class="tg-who">{labelOf(it)}</span>
                    {tag && <span class="tg-kind">{tag}</span>}
                    {/* Owed money is for those who see what members paid (the server sends none to anyone else). */}
                    {g.money !== false && isBooking(it) && unpaid(it) > 0 && <span class="pill-unpaid">{t("ui.unpaid_pill")} · {dollars(unpaid(it), lang.value)}</span>}
                    {(it.late?.length ?? 0) > 0 && <span class="badge">{t("ui.late_note", { name: it.late![0]!.name || t("ui.player"), minutes: it.late![0]!.minutes })}</span>}
                    {it.kind === "mirror" && <ImportedMark class="tg-mark" />}
                  </button>
                  {canMove(it) && <span class="tg-grip" aria-hidden="true" title={t("ui.drag_handle")} onPointerDown={(e) => begin(e, it, c, "move")} onPointerMove={follow} onPointerUp={finish} onPointerCancel={() => setDrag(null)}>⠿</span>}
                  {canResize(it) && <span class="tg-resize" aria-hidden="true" onPointerDown={(e) => begin(e, it, c, "resize")} onPointerMove={follow} onPointerUp={finish} onPointerCancel={() => setDrag(null)} />}
                </div>
              );
            })}
            {drag && drag.to.court === c.id && <div class="tg-ghost" style={`top:${y(drag.to.start)}px;height:${Math.max(SLOT / 2, (drag.to.minutes * 60_000 / HALF) * SLOT - 2)}px`}>
              {clock(drag.to.start)} - {clock(drag.to.start + drag.to.minutes * 60_000)}</div>}
          </div>
        </div>
      ))}
      {hover.card}
    </div>
  );
}

/** A court's kind under its name: indoor, covered or outdoor. */
const courtKind = (k: string) => (["indoor", "covered_outdoor", "outdoor"].includes(k) ? t(`ui.kind_${k}` as Key) : "");

/** The week the day is in, from the club's first weekday: each court a row, each day a column, what's on in each in
 *  order. Read a day at a time, as the day view reads it (the same rules for names and money). Tapping something opens
 *  that day with it picked; tapping a day opens the day. */
function WeekView({ loc, date, courts, clock, stamp, onDay }: { loc: string; date: string; courts: Court[]; clock: (s: string | number) => string; stamp: number; onDay: (day: string, key?: string) => void }) {
  const first = (() => { const d = new Date(`${date}T12:00:00Z`), back = (d.getUTCDay() - weekOrder()[0]! + 7) % 7; d.setUTCDate(d.getUTCDate() - back); return d; })();
  const days = Array.from({ length: 7 }, (_, n) => { const d = new Date(first); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); });
  const [grids, setGrids] = useState<Record<string, Grid | null>>({});
  useEffect(() => {
    let live = true;
    setGrids({});
    for (const day of days) api<Grid>(`/staff/grid?location_id=${loc}&date=${day}`).then((x) => { if (live) setGrids((was) => ({ ...was, [day]: x })); })
      .catch(() => { if (live) setGrids((was) => ({ ...was, [day]: null })); });
    return () => { live = false; };
  }, [loc, days[0], stamp]);
  const head = (day: string) => new Intl.DateTimeFormat(formatLocale(lang.value), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
  // Each day is read with the same reader's rules: the card sees money when the days do.
  const hover = useHoverCard(clock, Object.values(grids).every((x) => x?.money !== false));
  return (
    <div class="table-scroll table-box week">
      <table class="data week-grid">
        <caption class="sr-only">{t("ui.view_week")}</caption>
        <thead><tr><th scope="col">{t("ui.court_label")}</th>{days.map((day) => <th scope="col"><button type="button" class="link" aria-current={day === date ? "date" : undefined} onClick={() => onDay(day)}>{head(day)}</button></th>)}</tr></thead>
        <tbody>{courts.map((c) => <tr>
          <th scope="row">{c.name}<span class="tg-sub">{courtKind(c.kind)}</span></th>
          {days.map((day) => { const g = grids[day], ct = g?.courts.find((x) => x.id === c.id);
            return <td>{g === undefined ? <Skeleton shape="line" /> : !ct ? null : !ct.open && !ct.items.length ? <span class="meta">{t("ui.closed")}</span>
              : <ul class="plain week-items">{ct.items.filter((it) => it.kind !== "hold").map((it) => { const k = kindOf(it), tag = tagOf(it);
                return <li><button type="button" class={`week-item k-${k}`} onClick={() => onDay(day, keyOf(it, c.id))} {...hover.on(`${day}|${keyOf(it, c.id)}`, it, c.name)}>
                  <span class="tg-time">{clock(it.start)} - {clock(it.end)}</span> <span>{labelOf(it) || tag || kindWords(k)}</span>
                  {g!.money !== false && isBooking(it) && unpaid(it) > 0 && <span class="pill-unpaid">{t("ui.unpaid_pill")}</span>}
                  {it.kind === "mirror" && <ImportedMark class="week-mark" />}</button></li>; })}</ul>}</td>; })}
        </tr>)}</tbody>
      </table>
      {hover.card}
    </div>
  );
}

/** The front desk and up choose what goes back when they cancel a paid booking (booking.cancel's refund). */
const deskUp = () => (me.value?.roles ?? []).some((r) => ["owner", "manager", "front_desk"].includes(r.key));
/** The item picked: who's playing, what's paid, and every change for it on buttons. */
export function Details({ it, court, g, clock, slots, preview, canMove, canResize, courtFixed }: { it: Item; court: Court; g: Grid; clock: (s: string | number) => string; slots: string[];
  preview: Preview; canMove: boolean; canResize: boolean; courtFixed: boolean }) {
  const [changing, setChanging] = useState(false), [paying, setPaying] = useState(false), [cancelling, setCancelling] = useState(false);
  // Paid in Playtomic: said, with what's still owed here (time added here) beside it.
  const pt = playtomicParts({ paid: it.paid_cents ?? 0, pt: it.pt_cents ?? 0, owed: unpaid(it) });
  const kind = kindOf(it);
  // Plugins' cards on the game (connectors.ts): a camera's highlights, say.
  const cards = usePluginCards(it.booking_id ? `/staff/bookings/${it.booking_id}/cards` : null);
  return (
    <section>
      <span class={`kind-tag k-${kind}`}>{tagOf(it) || kindWords(kind)}</span>
      <h2>{clock(it.start)} - {clock(it.end)} · {court.name}</h2>
      <p>{labelOf(it)}{it.code ? ` · ${it.code}` : ""}</p>
      {(it.players?.length ?? 0) > 0 && <p class="meta">{t("ui.today_players", { names: it.players!.join(", ") })}</p>}
      <PluginCards cards={cards} bare />
      {isBooking(it) && g.money !== false && <p class="meta">{pt ? pt.map((x) => t(x.key, { amount: dollars(x.cents, lang.value) })).join(" · ")
        : unpaid(it) > 0 ? t("ui.unpaid_amount", { amount: dollars(unpaid(it), lang.value) }) : (it.off_cents ?? 0) > 0 ? t("ui.paid_off", { amount: dollars(it.paid_cents ?? 0, lang.value), off: dollars(it.off_cents ?? 0, lang.value) })
        : t("ui.today_paid", { amount: dollars(it.paid_cents ?? 0, lang.value) })}</p>}
      {it.late?.map((l) => <p class="note">{t("ui.late_note", { name: l.name || t("ui.player"), minutes: l.minutes })} · {clock(l.at)}</p>)}
      <div class="chips">
        {isBooking(it) && g.money !== false && unpaid(it) > 0 && mayHere("booking.record_payment") && <button class="small" onClick={() => setPaying(!paying)}>{t("ui.record_payment")}</button>}
        {(canMove || canResize) && <button class="small" onClick={() => setChanging(!changing)}>{t("ui.move_or_resize")}</button>}
        {isBooking(it) && mayHere("booking.cancel") && <button class="small" onClick={() => (it.paid_cents ?? 0) > 0 && deskUp() ? setCancelling(!cancelling) : preview("booking.cancel", { booking_id: it.booking_id })}>{t((it.paid_cents ?? 0) > 0 && deskUp() ? "ui.cancel_booking_choose" : "ui.cancel_booking")}</button>}
        {it.block_id && !it.series && mayHere("court.unblock") && <button class="small" onClick={() => preview("court.unblock", { block_id: it.block_id })}>{t("ui.unblock")}</button>}
        {it.block_id && it.series && mayHere("court.block_repeat_end") && <>
          <button class="small" onClick={() => preview("court.block_repeat_end", { block_id: it.block_id, scope: "this" })}>{t("ui.open_this_date")}</button>
          <button class="small" onClick={() => preview("court.block_repeat_end", { block_id: it.block_id, scope: "following" })}>{t("ui.end_from_here")}</button>
          <button class="small" onClick={() => preview("court.block_repeat_end", { block_id: it.block_id, scope: "all" })}>{t("ui.end_series")}</button>
        </>}
        {it.block_id && it.series && mayHere("court.block_repeat_edit") && ms(it.start) > serverNow() && <button class="small" onClick={() => setChanging(!changing)}>{t("ui.change_series")}</button>}
        {it.program_id && <a href={`/programs/${it.program_id}`}>{t("ui.open")}</a>}
      </div>
      {it.session_id && <SessionPanel sessionId={it.session_id} tz={g.time_zone} preview={preview} stamp={g.now} />}
      {it.note && <p class="note"><strong>{t("ui.nb_staff_note")}</strong>: {it.note}</p>}
      {it.player_note && <p class="meta"><strong>{t("ui.nb_player_note_short")}</strong>: {it.player_note}</p>}
      {cancelling && <form class="card card-form" onSubmit={(e) => { e.preventDefault(); preview("booking.cancel", { booking_id: it.booking_id, refund: ((e.currentTarget as HTMLFormElement).elements.namedItem("refund") as HTMLSelectElement).value }); }}>
        <label>{t("ui.refund")}<select name="refund"><option value="rule">{t("ui.refund_by_rule")}</option><option value="full">{t("ui.refund_everything")}</option><option value="none">{t("ui.refund_nothing")}</option><option value="credit">{t("ui.refund_as_credit")}</option></select></label>
        <button class="small primary">{t("ui.cancel_booking")}</button></form>}
      {paying && isBooking(it) && unpaid(it) > 0 && <DeskPay key={`${it.booking_id}-${unpaid(it)}`} owed={unpaid(it)} label={t("ui.unpaid_amount", { amount: dollars(unpaid(it), lang.value) })}
        onCancel={() => setPaying(false)} send={(cents, method) => { setPaying(false); preview("booking.record_payment", { booking_id: it.booking_id, cents, method }); }} />}
      {it.empty_places?.map((e) => <EmptyPlace e={e} preview={preview} money={g.money !== false} />)}
      {it.whole && mayHere("booking.add_player") && <Players it={it} preview={preview} />}
      {isBooking(it) && it.status === "confirmed" && (it.arrivals?.length ?? 0) > 0 && <CheckIn it={it} preview={preview} />}
      {changing && !it.series && <ChangeForm it={it} court={court} g={g} clock={clock} slots={slots} preview={preview} canMove={canMove} canResize={canResize} courtFixed={courtFixed} />}
      {changing && it.series && <SeriesChange it={it} g={g} slots={court.open ? courtSlots(court.open) : slots} clock={clock} preview={preview} />}
    </section>
  );
}

/** The players on a member's court paid in full: the desk names them (anyone, by search), or takes one off. Nobody
 *  named pays, and taking someone off moves no money. */
function Players({ it, preview }: { it: Item; preview: Preview }) {
  const [q, setQ] = useState(""), [found, setFound] = useState<{ id: string; display_name: string }[]>([]), [copied, setCopied] = useState(false);
  const find = async (v: string) => { setQ(v); setFound(v.length > 1 ? await api(`/staff/people?q=${encodeURIComponent(v)}`) : []); };
  // The players link opens in the members' app, at the members' address.
  const copy = async () => { await navigator.clipboard?.writeText(`${club.value?.member_url ?? location.origin}/join/${it.invite_code}`).catch(() => {}); setCopied(true); };
  return (
    <div class="card-form">
      <h3>{t("ui.players_title")}</h3>
      <ul class="plain">{(it.seats ?? []).map((p) => <li class="row"><span>{p.name || t("ui.player")}{p.booker ? ` · ${t("ui.booker")}` : ""}</span>
        {!p.booker && mayHere("booking.remove_player") && <button type="button" class="small" onClick={() => preview("booking.remove_player", { booking_player_id: p.id })}>{t("ui.remove")}</button>}</li>)}</ul>
      {it.invite_code && (it.seats?.length ?? 0) < 4 && <p><button type="button" class="small" onClick={copy}>{copied ? t("ui.link_copied") : t("ui.copy_players_link")}</button></p>}
      {(it.seats?.length ?? 0) < 4 && <>
        <label>{t("ui.add_player")}<input type="search" value={q} onInput={(e) => find(e.currentTarget.value)} /></label>
        {found.length > 0 && <ul class="plain">{found.slice(0, 6).map((p) => <li class="row"><span>{p.display_name}</span>
          <button type="button" class="small" onClick={() => { setFound([]); setQ(""); void preview("booking.add_player", { booking_id: it.booking_id, person_id: p.id }); }}>{t("ui.choose")}</button></li>)}</ul>}
      </>}
    </div>
  );
}

/** Who's arrived: each place checked in (or taken back) on its own, or everyone at once. The server says when it can be
 *  done (from a while before the start); outside that the preview says so. Nobody is told and no money moves. */
function CheckIn({ it, preview }: { it: Item; preview: Preview }) {
  const all = it.arrivals!, n = all.filter((a) => a.in).length, may = mayHere("booking.check_in");
  const mark = (ids: string[] | undefined, on: boolean) => preview("booking.check_in", { booking_id: it.booking_id, ...(ids ? { booking_player_ids: ids } : {}), ...(on ? {} : { checked_in: false }) });
  return (
    <div class="card-form check-in">
      <h3>{t("ui.check_in_title")} <span class="meta">{t("count.checked_in_of", { count: n, total: all.length })}</span></h3>
      <ul class="plain">{all.map((a) => <li class="row"><span>{a.name || t("ui.player")}{a.guest ? ` · ${t("ui.guest")}` : ""}</span>
        {may ? <button type="button" class={`small${a.in ? " checked" : ""}`} aria-pressed={a.in} onClick={() => mark([a.id], !a.in)}><Icon name={a.in ? "circle-check-big" : "user-check"} />{t(a.in ? "ui.checked_in" : "ui.check_in")}</button>
          : <span class="meta">{a.in ? t("ui.checked_in") : ""}</span>}</li>)}</ul>
      {may && n < all.length && all.length > 1 && <p><button type="button" class="small primary" onClick={() => mark(undefined, true)}><Icon name="user-check" />{t("ui.check_in_everyone")}</button></p>}
    </div>
  );
}

/** Moving or changing the length on buttons: a court, a start and a length, then the preview. */
function ChangeForm({ it, court, g, clock, slots, preview, canMove, canResize, courtFixed }: { it: Item; court: Court; g: Grid; clock: (s: string | number) => string; slots: string[];
  preview: Preview; canMove: boolean; canResize: boolean; courtFixed: boolean }) {
  const was = length(it), [f, setF] = useState({ court: court.id, start: new Date(it.start).toISOString(), minutes: was, reprice: false, refund: "rule" }), [error, setError] = useState("");
  const moved = f.court !== court.id || ms(f.start) !== ms(it.start), resized = f.minutes !== was;
  // The court it would be on: only the times that court is open that day.
  const open = g.courts.find((c) => c.id === f.court)?.open ?? null;
  const lengths = Array.from({ length: 16 }, (_, i) => (i + 1) * 30).filter((m) => (open && ms(f.start) + m * 60_000 <= ms(open.closes)) || m === was);
  const starts = courtSlots(open).filter((s) => new Date(s) > new Date(serverNow()) && ms(s) + f.minutes * 60_000 <= ms(open!.closes));
  const submit = (e: Event) => {
    e.preventDefault(); setError("");
    if (it.session_id) return void preview("series.edit", { session_id: it.session_id, scope: "this", ...(moved ? { starts_at: f.start } : {}), ...(resized ? { minutes: f.minutes } : {}),
      ...(f.court !== court.id ? { court_ids: [f.court] } : {}) });
    if (moved && resized) return setError(t("ui.change_one_thing"));
    if (moved) return void preview("booking.move", { booking_id: it.booking_id, court_id: f.court, starts_at: f.start, reprice: f.reprice || undefined, refund: f.refund });
    if (resized) return void preview("booking.extend", { booking_id: it.booking_id, minutes: f.minutes, refund: f.refund });
  };
  return (
    <form class="card-form" onSubmit={submit}>
      {canMove && !courtFixed && <label>{t("ui.court_label")}<select value={f.court} onChange={(e) => setF({ ...f, court: e.currentTarget.value })}>{g.courts.map((c) => <option value={c.id}>{c.name}</option>)}</select></label>}
      {canMove && <label>{t("ui.starts")}<select value={f.start} onChange={(e) => setF({ ...f, start: e.currentTarget.value })}>
        {!starts.includes(f.start) && <option value={f.start}>{clock(f.start)}</option>}{starts.map((s) => <option value={s}>{clock(s)}</option>)}</select></label>}
      {canResize && <label>{t("ui.length")}<select value={f.minutes} onChange={(e) => setF({ ...f, minutes: Number(e.currentTarget.value) })}>{lengths.map((m) => <option value={m}>{t("ui.minutes", { count: m })}</option>)}</select></label>}
      {isBooking(it) && it.booking_kind !== "lesson" && canMove && <label class="check"><input type="checkbox" checked={f.reprice} onChange={(e) => setF({ ...f, reprice: e.currentTarget.checked })} /> {t("ui.reprice")}</label>}
      {isBooking(it) && g.money !== false && <label>{t("ui.refund_if_less")}<select value={f.refund} onChange={(e) => setF({ ...f, refund: e.currentTarget.value })}>
        <option value="rule">{t("ui.refund_by_rule")}</option><option value="full">{t("ui.refund_all")}</option><option value="none">{t("ui.refund_nothing_more")}</option></select></label>}
      {error && <p class="error" role="alert">{error}</p>}
      <button class="primary" disabled={!moved && !resized}>{t("ui.preview")}</button>
    </form>
  );
}

/** A place a player gave up after the deadline: open it in the app, or give it to someone free. Leaving and
 *  refunding are separate: what the player gets back is the club's rule unless staff choose otherwise. */
function EmptyPlace({ e, preview, money }: { e: Empty; preview: Preview; money: boolean }) {
  const [refund, setRefund] = useState("rule"), [giving, setGiving] = useState(false);
  const [q, setQ] = useState(""), [found, setFound] = useState<{ id: string; display_name: string }[]>([]);
  const find = async (v: string) => { setQ(v); setFound(v.length > 1 ? await api(`/staff/people?q=${encodeURIComponent(v)}`) : []); };
  return (
    <div class="note">
      <p>{t(e.open ? "ui.empty_place_open" : "ui.empty_place", { name: e.name || t("ui.player") })}</p>
      {money && <label>{t("ui.refund_choice", { name: e.name || t("ui.player") })}<select value={refund} onChange={(x) => setRefund(x.currentTarget.value)}>
        <option value="rule">{t("ui.refund_by_rule")}</option><option value="full">{t("ui.refund_all")}</option><option value="none">{t("ui.refund_nothing_more")}</option></select></label>}
      <p>{!e.open && <><button class="small" onClick={() => preview("booking.reopen_place", { booking_player_id: e.id, refund })}>{t("ui.open_in_app")}</button>{" "}</>}
        <button class="small" onClick={() => setGiving(!giving)}>{t("ui.give_free")}</button></p>
      {giving && <>
        <label>{t("ui.search_person")}<input type="search" value={q} onInput={(x) => find(x.currentTarget.value)} /></label>
        {found.length > 0 && <ul class="plain">{found.slice(0, 6).map((p) => <li class="row"><span>{p.display_name}</span>
          <button type="button" class="small" onClick={() => { setFound([]); setQ(""); void preview("booking.give_place", { booking_player_id: e.id, person_id: p.id, refund }); }}>{t("ui.choose")}</button></li>)}</ul>}
      </>}
    </div>
  );
}

function BlockForm({ courts, g, slots: daySlots, clock, preview }: { courts: Court[]; g: Grid; slots: string[]; clock: (s: string) => string; preview: Preview }) {
  const [ids, setIds] = useState<string[]>([]), [f, setF] = useState({ from: daySlots[0] ?? "", to: daySlots.at(-1) ?? "", reason: "maintenance", note: "" });
  // The times the chosen courts are open that day (the earliest opening to the latest closing); the location's day
  // until a court is chosen. A time kept from before a court was chosen moves into the new hours.
  const slots = ids.length ? courtSlots(spanOfCourts(courts.filter((c) => ids.includes(c.id)))) : daySlots;
  const pick = (next: string[]) => {
    setIds(next);
    const s = next.length ? courtSlots(spanOfCourts(courts.filter((c) => next.includes(c.id)))) : daySlots;
    if (s.length) setF({ ...f, from: s.includes(f.from) && f.from !== s.at(-1) ? f.from : s[0]!, to: s.includes(f.to) && f.to !== s[0] ? f.to : s.at(-1)! });
  };
  // Every week: on these weekdays from this date, until a date or with no end; bookings in the way stay, or are called off.
  const [rep, setRep] = useState({ on: false, days: [new Date(`${g.date}T12:00:00Z`).getUTCDay()], until: "", way: "keep", refund: "full" });
  // Once: bookings in the way move to another court like theirs at the same time (the preview lists each), or the block
  // is refused while anything is on those courts then.
  const [move, setMove] = useState(true);
  const submit = (e: Event) => {
    e.preventDefault();
    if (!rep.on) return void preview("court.block", { court_ids: ids, starts_at: f.from, ends_at: f.to, reason: f.reason, note: f.note || undefined, ...(move ? { move_bookings: true } : {}) });
    preview("court.block_repeat", { court_ids: ids, weekdays: rep.days, starts: clubTime(f.from, g.time_zone), ends: clubTime(f.to, g.time_zone, true), from_date: g.date,
      ...(rep.until ? { until_date: rep.until } : {}), reason: f.reason, note: f.note || undefined, in_the_way: rep.way, ...(rep.way === "cancel" ? { refund: rep.refund } : {}) });
  };
  return (
    <form class="card card-form" onSubmit={submit}>
      <h2>{t("ui.block_courts")}</h2>
      {courts.map((c) => <label class="check"><input type="checkbox" checked={ids.includes(c.id)} onChange={(e) => pick(e.currentTarget.checked ? [...ids, c.id] : ids.filter((x) => x !== c.id))} /> {c.name}{!c.open ? ` (${t("ui.closed")})` : ""}</label>)}
      {ids.length > 0 && !slots.length && <p class="meta">{t("ui.courts_closed_day")}</p>}
      <label>{t("ui.from")}<select value={f.from} onChange={(e) => setF({ ...f, from: e.currentTarget.value })}>{slots.slice(0, -1).map((s) => <option value={s}>{clock(s)}</option>)}</select></label>
      <label>{t("ui.to")}<select value={f.to} onChange={(e) => setF({ ...f, to: e.currentTarget.value })}>{slots.slice(1).map((s) => <option value={s}>{clock(s)}</option>)}</select></label>
      <label>{t("ui.reason")}<select value={f.reason} onChange={(e) => setF({ ...f, reason: e.currentTarget.value })}>{["maintenance", "fault", "resurfacing", "event", "other"].map((r) => <option value={r}>{t(`block.${r}` as Key)}</option>)}</select></label>
      <label>{t("ui.block_note")}<input value={f.note} onInput={(e) => setF({ ...f, note: e.currentTarget.value })} /></label>
      {!rep.on && <><label class="check"><input type="checkbox" checked={move} onChange={(e) => setMove(e.currentTarget.checked)} /> {t("ui.block_move_bookings")}</label>
        <p class="meta">{t(move ? "ui.block_move_help" : "ui.block_no_move_help")}</p></>}
      <label class="check"><input type="checkbox" checked={rep.on} onChange={(e) => setRep({ ...rep, on: e.currentTarget.checked })} /> {t("ui.block_every_week")}</label>
      {rep.on && <>
        <fieldset><legend>{t("ui.block_on_days")}</legend>
          {weekOrder().map((w) => <label class="check"><input type="checkbox" checked={rep.days.includes(w)} onChange={(e) => setRep({ ...rep, days: e.currentTarget.checked ? [...rep.days, w] : rep.days.filter((x) => x !== w) })} /> {dayName(w)}</label>)}
        </fieldset>
        <label>{t("ui.block_until")}<input type="date" min={g.date} value={rep.until} onInput={(e) => setRep({ ...rep, until: e.currentTarget.value })} /></label>
        <InTheWay way={rep.way} refund={rep.refund} onChange={(way, refund) => setRep({ ...rep, way, refund })} />
      </>}
      <button class="primary" disabled={!ids.length || !slots.length || ms(f.to) <= ms(f.from) || (rep.on && !rep.days.length)}>{t("ui.preview")}</button>
    </form>
  );
}

/** Bookings already where a repeating block goes: they stay (the block leaves that court then), or they're called off,
 *  with what their players get back chosen separately. */
function InTheWay({ way, refund, onChange }: { way: string; refund: string; onChange: (way: string, refund: string) => void }) {
  return <>
    <label>{t("ui.in_the_way")}<select value={way} onChange={(e) => onChange(e.currentTarget.value, refund)}>
      <option value="keep">{t("ui.in_the_way_keep")}</option><option value="cancel">{t("ui.in_the_way_cancel")}</option></select></label>
    {way === "cancel" && <label>{t("ui.in_the_way_refund")}<select value={refund} onChange={(e) => onChange(way, e.currentTarget.value)}>
      <option value="full">{t("ui.refund_all")}</option><option value="rule">{t("ui.refund_by_rule")}</option><option value="none">{t("ui.refund_nothing_more")}</option></select></label>}
  </>;
}

/** Changing a repeating block's times: this date, this and the following ones, or every date still to come. */
function SeriesChange({ it, g, slots, clock, preview }: { it: Item; g: Grid; slots: string[]; clock: (s: string) => string; preview: Preview }) {
  const near = (iso: string) => slots.find((s) => ms(s) === ms(iso)) ?? iso;
  const [f, setF] = useState({ from: near(it.start), to: near(it.end), scope: "this", way: "keep", refund: "full" });
  const submit = (e: Event) => {
    e.preventDefault();
    preview("court.block_repeat_edit", { block_id: it.block_id, scope: f.scope, starts: clubTime(f.from, g.time_zone), ends: clubTime(f.to, g.time_zone, true), in_the_way: f.way,
      ...(f.way === "cancel" ? { refund: f.refund } : {}) });
  };
  return (
    <form class="card-form" onSubmit={submit}>
      <label>{t("ui.from")}<select value={f.from} onChange={(e) => setF({ ...f, from: e.currentTarget.value })}>{slots.slice(0, -1).map((s) => <option value={s}>{clock(s)}</option>)}</select></label>
      <label>{t("ui.to")}<select value={f.to} onChange={(e) => setF({ ...f, to: e.currentTarget.value })}>{slots.slice(1).map((s) => <option value={s}>{clock(s)}</option>)}</select></label>
      <label>{t("ui.scope")}<select value={f.scope} onChange={(e) => setF({ ...f, scope: e.currentTarget.value })}>
        <option value="this">{t("ui.scope_this")}</option><option value="following">{t("ui.scope_following")}</option><option value="all">{t("ui.scope_all")}</option></select></label>
      <InTheWay way={f.way} refund={f.refund} onChange={(way, refund) => setF({ ...f, way, refund })} />
      <button class="primary">{t("ui.preview")}</button>
    </form>
  );
}

type Series = { id: string; courts: { id: string; name: string }[]; weekdays: number[]; starts: string; ends: string; from_date: string; until_date: string | null; reason: string;
  note: string | null; left: number; dates: { block_id: string; date: string }[] };
const shortDay = (date: string) => new Intl.DateTimeFormat(formatLocale(lang.value), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
/** Every half hour of a day as a club writes it, "00:00" to "24:00". */
const HALVES = Array.from({ length: 49 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);

/** The location's repeating blocks: each pattern and its next date, to change (one date, from a date, or every date
 *  still to come) or end, without finding a date of it on the grid first. */
function SeriesList({ loc, courts, stamp, preview }: { loc: string; courts: Court[]; stamp: number; preview: Preview }) {
  const [list, setList] = useState<Series[] | null>(null), [open, setOpen] = useState<string | null>(null);
  useEffect(() => { if (loc) api<Series[]>(`/staff/block-series?location_id=${loc}`).then(setList).catch(() => setList(null)); }, [loc, stamp]);
  if (!list) return null;
  return (
    <section class="card">
      <h2>{t("ui.repeating_blocks")}</h2>
      {list.length === 0 ? <p class="meta">{t("ui.repeating_blocks_none")}</p> : <ul class="plain">{list.map((s) => (
        <li>
          <div class="row"><div><strong>{s.courts.map((c) => c.name).join(", ")}</strong> · {weekOrder().filter((w) => s.weekdays.includes(w)).map(dayName).join(", ")} · {s.starts} - {s.ends}
            <p class="meta">{t(`block.${s.reason}` as Key)}{s.note ? `: ${s.note}` : ""} · {s.until_date ? t("ui.series_span", { from: shortDay(s.from_date), until: shortDay(s.until_date) })
              : t("ui.series_span_open", { from: shortDay(s.from_date) })} · {t("ui.series_next", { date: shortDay(s.dates[0]!.date) })} · {t("count.series_dates_left", { count: s.left })}</p></div>
            <button class="small" onClick={() => setOpen(open === s.id ? null : s.id)}>{t(open === s.id ? "ui.close" : "ui.change")}</button></div>
          {open === s.id && <SeriesEdit key={s.id} s={s} courts={courts} preview={preview} />}
        </li>))}</ul>}
    </section>
  );
}

/** Changing a repeating block from the list: its courts, days, times, end date, reason and note, for one date, from a
 *  date on, or every date still to come; or ending it. Only what changed is sent, and the preview names any booking
 *  in the way, as when it was made. */
function SeriesEdit({ s, courts, preview }: { s: Series; courts: Court[]; preview: Preview }) {
  const [f, setF] = useState({ block: s.dates[0]!.block_id, scope: "following", courts: s.courts.map((c) => c.id), days: s.weekdays, starts: s.starts, ends: s.ends,
    noEnd: !s.until_date, until: s.until_date ?? "", reason: s.reason, note: s.note ?? "", way: "keep", refund: "full" });
  const same = (a: (string | number)[], b: (string | number)[]) => [...a].sort().join() === [...b].sort().join();
  const one = f.scope === "this", until = f.noEnd ? null : f.until || null, note = f.note.trim() || null;
  // A weekday or an end date is the pattern's, so it only changes from a date on (or for all of it).
  const change = {
    ...(same(f.courts, s.courts.map((c) => c.id)) ? {} : { court_ids: f.courts }),
    ...(!one && !same(f.days, s.weekdays) ? { weekdays: f.days } : {}),
    ...(f.starts !== s.starts ? { starts: f.starts } : {}), ...(f.ends !== s.ends ? { ends: f.ends } : {}),
    ...(!one && until !== s.until_date ? { until_date: until } : {}),
    ...(f.reason !== s.reason ? { reason: f.reason } : {}), ...(note !== s.note ? { note } : {}),
  };
  const submit = (e: Event) => { e.preventDefault(); void preview("court.block_repeat_edit", { block_id: f.block, scope: f.scope, ...change, in_the_way: f.way, ...(f.way === "cancel" ? { refund: f.refund } : {}) }); };
  const end = (scope: string) => preview("court.block_repeat_end", { block_id: f.block, scope });
  const starts = (v: string) => setF({ ...f, starts: v, ends: f.ends > v ? f.ends : HALVES[HALVES.indexOf(v) + 1]! });
  return (
    <form class="card-form" onSubmit={submit}>
      <label>{t("ui.series_date")}<select value={f.block} onChange={(e) => setF({ ...f, block: e.currentTarget.value })}>{s.dates.map((d) => <option value={d.block_id}>{shortDay(d.date)}</option>)}</select></label>
      <label>{t("ui.scope")}<select value={f.scope} onChange={(e) => setF({ ...f, scope: e.currentTarget.value })}>
        <option value="this">{t("ui.scope_this")}</option><option value="following">{t("ui.scope_following")}</option><option value="all">{t("ui.scope_all")}</option></select></label>
      <fieldset><legend>{t("ui.courts")}</legend>{courts.map((c) => <label class="check"><input type="checkbox" checked={f.courts.includes(c.id)}
        onChange={(e) => setF({ ...f, courts: e.currentTarget.checked ? [...f.courts, c.id] : f.courts.filter((x) => x !== c.id) })} /> {c.name}</label>)}</fieldset>
      {!one && <fieldset><legend>{t("ui.block_on_days")}</legend>{weekOrder().map((w) => <label class="check"><input type="checkbox" checked={f.days.includes(w)}
        onChange={(e) => setF({ ...f, days: e.currentTarget.checked ? [...f.days, w] : f.days.filter((x) => x !== w) })} /> {dayName(w)}</label>)}</fieldset>}
      <label>{t("ui.from")}<select value={f.starts} onChange={(e) => starts(e.currentTarget.value)}>{HALVES.slice(0, -1).map((h) => <option value={h}>{h}</option>)}</select></label>
      <label>{t("ui.to")}<select value={f.ends} onChange={(e) => setF({ ...f, ends: e.currentTarget.value })}>{HALVES.filter((h) => h > f.starts).map((h) => <option value={h}>{h}</option>)}</select></label>
      {!one && <><label class="check"><input type="checkbox" checked={f.noEnd} onChange={(e) => setF({ ...f, noEnd: e.currentTarget.checked })} /> {t("ui.series_no_end")}</label>
        {!f.noEnd && <label>{t("ui.series_until")}<input type="date" min={s.dates[0]!.date} value={f.until} onInput={(e) => setF({ ...f, until: e.currentTarget.value })} /></label>}</>}
      <label>{t("ui.reason")}<select value={f.reason} onChange={(e) => setF({ ...f, reason: e.currentTarget.value })}>{["maintenance", "fault", "resurfacing", "event", "other"].map((r) => <option value={r}>{t(`block.${r}` as Key)}</option>)}</select></label>
      <label>{t("ui.block_note")}<input value={f.note} onInput={(e) => setF({ ...f, note: e.currentTarget.value })} /></label>
      <InTheWay way={f.way} refund={f.refund} onChange={(way, refund) => setF({ ...f, way, refund })} />
      {mayHere("court.block_repeat_edit") && <button class="primary" disabled={!Object.keys(change).length || !f.courts.length || (!one && !f.days.length) || (!one && !f.noEnd && !f.until)}>{t("ui.preview")}</button>}
      {mayHere("court.block_repeat_end") && <div class="chips">
        <button type="button" class="small" onClick={() => end("this")}>{t("ui.open_this_date")}</button>
        <button type="button" class="small" onClick={() => end("following")}>{t("ui.end_from_here")}</button>
        <button type="button" class="small" onClick={() => end("all")}>{t("ui.end_series")}</button></div>}
    </form>
  );
}
