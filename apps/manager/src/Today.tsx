// Today, the manager's control room (the ManagerToday and WebToday boards): the date and time in the club's zone with
// what's waiting (chips that link), Ask {assistant} about today, each court right now, what needs a person (acted on in
// place where it can be: an ask answered, a payment taken, a cover approved), today's takings so far, now and next, and
// what happened since the person last looked, each change with why and Undo where it can be undone
// (apps/server/src/today.ts). The server sends only what the person's roles read, with no names for a role that doesn't
// read people. Every change here previews first like everywhere (or, for an ask, the same yes as on Approvals), and the
// note after it has Undo. A club with more than one location gets a switch that filters the courts and now and next.
import { useEffect, useState } from "preact/hooks";
import type { Key } from "@kumi/i18n";
import { Icon, Illustration, Skeleton, api, club, clubTime, coversLocation, dollars, EmptyState, lang, loadMe, mayDo, me, needsStep, PluginCards, serverNow, t, useBackCloses, usePluginCards, usePreview, useStepUp, type ApiError, type PluginCardData } from "@kumi/ui";
import { label } from "./words.ts";
import { allIn, bookingsIn, checkInInput } from "./check_in.ts";
import { DeskPay } from "./DeskPay.tsx";
import { payAction } from "./money_pay.ts";
import { chipsOf, courtWords, inPlace, yesLine, type CourtTile } from "./today_room.ts";

type Item = { text: string | null; sub?: string | null; at?: string | null; cents?: number | null; href?: string | null;
  ask?: { id: string; needed: number; yeses: { name: string | null; me: boolean }[]; undo: string | null };
  pay?: { kind: "booking" | "place"; id: string; location_id: string };
  act?: { action: string; input: Record<string, unknown>; label: string };
  others?: { label: string; why: string; input: Record<string, unknown> }[] };
type Need = { kind: "approvals" | "owed" | "disputes" | "levels" | "questions" | "cover" | "failed" | "alerts"; count: number; href: string; items: Item[] };
/** What's on now and next across the club (today.ts nowNext): a booking says how many of its places are checked in. */
type NextItem = { kind: "booking" | "session"; id: string; start: string; end: string; court: string; location_id: string; location: string | null; title: string; sub: string | null;
  href: string | null; places?: number; checked_in?: number; check_in_open?: boolean };
type Change = { id: string; summary: string; rest?: string | null; by: string; at: string; why?: string | null; can_undo?: boolean; no_undo?: string | null; undone?: boolean };
type Courts = { time_zone: string; date: string; locations: { id: string; name: string; courts: CourtTile[] }[] };
type TodayView = {
  now: string; time_zone: string; people: boolean; needs: Need[];
  takings: { total_cents: number; last_week_cents: number; rows: { type: string; cents: number }[] } | null;
  next: { time_zone: string; items: NextItem[] } | null;
  courts?: Courts | null;
  since: { from: string; counts: Partial<Record<"booked" | "cancelled" | "places" | "answered", number>>; changes: Change[] | null; more: number };
  /** A new club's steps, for the owner and managers until they put it away (getting_started.ts); null otherwise. */
  getting_started: Started | null;
};
type Started = { items: { key: string; done: boolean; optional: boolean; title: string; how: string; page: string | null }[]; done: number; required: number; required_done: number; ready: boolean };
const ICON: Record<Need["kind"], string> = { approvals: "✓", owed: "$", disputes: "!", levels: "L", questions: "?", cover: "C", failed: "$", alerts: "!" };

/** When this person last looked at Today, on this device: a look lasts half an hour, so reloading doesn't move it; the
 *  next one after that counts from the start of this one. Null the first time (the server says the last 12 hours). */
function lastLook(): string | null {
  const key = `kumi.today.${me.value?.person.id ?? ""}`, now = serverNow();
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null") as { at: number; prev: number | null } | null;
    if (v && now - v.at < 30 * 60_000) return v.prev ? new Date(v.prev).toISOString() : null;
    localStorage.setItem(key, JSON.stringify({ at: now, prev: v?.at ?? null }));
    return v?.at ? new Date(v.at).toISOString() : null;
  } catch { return null; }
}

export function Today() {
  const [v, setV] = useState<TodayView | null>(null), [error, setError] = useState<string | null>(null), [since] = useState(lastLook);
  const [loc, setLoc] = useState(""), [askOn, setAskOn] = useState(false), [said, setSaid] = useState<{ text: string; run: string | null } | null>(null);
  const load = () => api<TodayView>(`/staff/today${since ? `?since=${encodeURIComponent(since)}` : ""}`).then(setV).catch((e: ApiError) => setError(e.message));
  // Every change from here previews first, like every change, then the page is read again.
  const { preview, sheet } = usePreview(() => { void load(); });
  useEffect(() => {
    void load();
    const id = setInterval(load, 60_000);
    return () => clearInterval(id);
  }, [lang.value]);
  // Ask about today, only when the club's assistant is on for this person.
  useEffect(() => { api<{ on: boolean; turned_off: boolean }>("/assistant?app=staff").then((s) => setAskOn(s.on && !s.turned_off)).catch(() => setAskOn(false)); }, []);
  // The note after answering an ask goes after a while (longer with Undo on it, to give time to reach it).
  useEffect(() => { if (!said) return; const id = setTimeout(() => setSaid(null), said.run ? 10000 : 5000); return () => clearTimeout(id); }, [said]);
  // Opened at Now and next (the + sheet's Check in): there once it's on the page.
  useEffect(() => { if (v && location.hash === "#now-next") document.getElementById("now-next")?.scrollIntoView?.(); }, [v !== null]);
  // Each court's tile with plugins' cards on it (lights on until 21:30, say), read again with the page.
  const cards = usePluginCards<{ court_id: string; court: string; cards: PluginCardData[] }[]>("/staff/grid/cards", v?.now);
  if (error && !v) return <main class="card"><p class="error" role="alert">{error}</p></main>;
  if (!v) return <Skeleton />;
  const at = (iso: string, o: Intl.DateTimeFormatOptions) => clubTime(iso, o, v.time_zone);
  const money = (c: number) => dollars(c, lang.value);
  const day = (iso: string) => at(iso, { year: "numeric", month: "numeric", day: "numeric" });
  // Another day than today (in the club's time) names the day, so "since 9:55 PM" never reads as tonight.
  const sinceWords = at(v.since.from, day(v.since.from) !== day(v.now) ? { weekday: "short", hour: "numeric", minute: "2-digit" } : { hour: "numeric", minute: "2-digit" });
  const counts = Object.entries(v.since.counts).filter(([, n]) => n);
  const top = v.takings ? Math.max(1, ...v.takings.rows.map((r) => r.cents)) : 1;
  const locs = v.courts?.locations ?? [], shown = locs.filter((l) => !loc || l.id === loc);
  const chips = chipsOf(v.needs);

  return (
    <main class="wide today">
      <div class="page-head"><h1>{label("ui.nav_today")}</h1><span class="meta">{at(v.now, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span></div>
      <p class="meta">{t("ui.today_lead")}</p>
      {chips.length > 0 && <div class="chips today-chips">{chips.map((c) => <a class="count-chip" href={c.href}>{t(`count.today_chip_${c.kind}`, { count: c.count })}</a>)}</div>}
      {askOn && <AskToday />}
      {v.getting_started && <GettingStarted g={v.getting_started} preview={preview} />}
      {locs.length > 1 && <div class="seg-toggle today-locs" role="group" aria-label={t("ui.location")}>
        <button type="button" aria-pressed={!loc} onClick={() => setLoc("")}>{t("ui.all_locations")}</button>
        {locs.map((l) => <button type="button" aria-pressed={loc === l.id} onClick={() => setLoc(l.id)}>{l.name}</button>)}</div>}
      {v.courts && shown.length > 0 && <section class="card today-courts-now" aria-labelledby="today-courts-now">
        <div class="section-head"><h2 id="today-courts-now">{t("ui.courts_now")}</h2><a href={`/courts${loc ? `?location=${loc}` : ""}`}>{t("ui.courts_now_open")}</a></div>
        {shown.map((l) => <>
          {locs.length > 1 && <h3 class="meta">{l.name}</h3>}
          <ul class="plain court-tiles">{l.courts.map((c) => {
            const w = courtWords(c, (iso) => at(iso, { hour: "numeric", minute: "2-digit" }), t), extra = cards?.find((x) => x.court_id === c.id);
            return <li class={`court-tile court-${c.now?.state ?? "free"}`}>
              <a href={`/courts?location=${l.id}&date=${v.courts!.date}`}><strong>{c.name}</strong>
                <span class="court-now"><span class="dot" aria-hidden="true" />{w.now}</span>
                {w.next && <span class="meta">{w.next}</span>}</a>
              {extra && extra.cards.length > 0 && <PluginCards cards={extra.cards} bare />}
            </li>; })}</ul>
        </>)}
      </section>}
      <div class="today-grid">
        <section class="today-needs" aria-labelledby="today-needs">
          <h2 id="today-needs">{t("ui.today_needs")}</h2>
          {v.needs.length === 0 ? <EmptyState art="youre-in" size="s">{t("ui.today_nothing")}</EmptyState> : (
            <ul class="plain need-list">{v.needs.map((n) => (
              <li class="card need" key={n.kind}>
                <span class={`need-icon need-${n.kind}`} aria-hidden="true">{ICON[n.kind]}</span>
                <div class="need-body">
                  <strong>{t(`count.today_${n.kind}` as Key, { count: n.count })}</strong>
                  {n.items.length > 0 && <ul class="plain need-items">{n.items.map((x) => <NeedRow x={x} money={money} preview={preview} reload={load} said={(text, run) => setSaid({ text, run })} />)}</ul>}
                </div>
                <a class="button small" href={n.href}>{t("ui.today_open")}</a>
              </li>))}
            </ul>)}
        </section>
        {v.takings && <section class="card today-takings" aria-labelledby="today-takings">
          <div class="section-head"><h2 id="today-takings">{t("ui.today_takings")}</h2>{mayPayments() && <a href="/payments">{t("ui.today_money_link")}</a>}</div>
          <p class="today-total num">{money(v.takings.total_cents)}</p>
          <p class="meta">{t("ui.today_takings_vs", { amount: money(v.takings.last_week_cents) })}</p>
          {v.takings.rows.length === 0 ? <p class="meta">{t("ui.today_takings_none")}</p> : (
            <ul class="plain take-rows">{v.takings.rows.map((r) => (
              <li><span>{t(`ui.today_rev_${r.type}` as Key)}</span><span class="num">{money(r.cents)}</span>
                <span class="take-bar" aria-hidden="true"><span style={{ width: `${Math.max(0, r.cents) / top * 100}%` }} /></span></li>))}
            </ul>)}
          <p class="meta">{t("ui.today_takings_note")}</p>
        </section>}
        {v.next && <NowNext next={{ ...v.next, items: v.next.items.filter((x) => !loc || x.location_id === loc) }} preview={preview} />}
        <section class="card today-since" aria-labelledby="today-since">
          <h2 id="today-since">{t("ui.today_since")}</h2>
          <p class="meta">{t("ui.today_since_at", { time: sinceWords })}</p>
          {counts.length > 0 && <div class="chips">{counts.map(([k, n]) => <span class="count-chip">{t(`count.since_${k}` as Key, { count: n! })}</span>)}</div>}
          {v.since.changes && v.since.changes.length > 0 && <ul class="plain since-list">{v.since.changes.map((c) => (
            <li class={c.undone ? "undone" : undefined}><span class="meta num">{at(c.at, { hour: "numeric", minute: "2-digit" })}</span>
              <span class="since-main"><span class="since-what">{c.summary}</span> <span class="meta">· {c.by}</span>
                {c.why && <span class="meta since-why">{c.why}</span>}
                {c.undone && <span class="meta since-why">{t("ui.since_undone")}</span>}
                {c.rest && <details class="since-rest"><summary class="meta">{t("ui.since_rest")}</summary><p>{c.rest}</p></details>}</span>
              {c.can_undo && <button type="button" class="small" onClick={() => preview("action.undo", { run_id: c.id })}>{t("ui.undo")}</button>}</li>))}</ul>}
          {counts.length === 0 && !v.since.changes?.length && <p class="meta">{t("ui.since_quiet")}</p>}
          {v.since.changes && <p>{v.since.more > 0 && <span class="meta">{t("count.since_more", { count: v.since.more })} · </span>}<a href="/changes">{t("ui.since_all_changes")}</a></p>}
        </section>
      </div>
      {sheet}
      {/* An ask answered from Needs a person: what came of it, with Undo when it can be taken back (previewed first). */}
      {said && <div class="dock"><p class="note" role="status" onClick={() => { if (!said.run) setSaid(null); }}>{said.text}
        {said.run && <> <button type="button" class="link" onClick={() => { const run = said.run!; setSaid(null); void preview("action.undo", { run_id: run }); }}>{t("ui.undo")}</button></>}</p></div>}
    </main>
  );
}

/** Whether the takings link to Payments goes anywhere for this person (Payments is for those who read money). */
const mayPayments = () => !me.value?.areas || me.value.areas.includes("money");

/** "Ask {assistant} about today": opens the assistant over the page with what was typed (App.tsx useAsk). */
function AskToday() {
  const [text, setText] = useState("");
  return <form class="ask-today" onSubmit={(e) => { e.preventDefault(); dispatchEvent(new CustomEvent("kumi:ask", { detail: text.trim() })); setText(""); }}>
    <label class="visually-hidden" for="ask-today">{t("ui.ask_today")}</label>
    <input id="ask-today" value={text} maxLength={2000} placeholder={t("ui.ask_today")} onInput={(e) => setText(e.currentTarget.value)} />
    <button type="submit">{t("ui.ask_today_button")}</button>
  </form>;
}

/** A row of a need, with what can be done about it here: Approve (the same yes as Approvals, confirmed first, with who
 *  said yes so far), Record payment (DeskPay, then its preview), or the change the server suggests (a cover: Approve Mo,
 *  and Other options), each previewed. Its own page is still a tap away. */
function NeedRow({ x, money, preview, reload, said }: { x: Item; money: (c: number) => string; preview: (a: string, i: unknown) => Promise<void>; reload: () => void;
  said: (text: string, undoRun: string | null) => void }) {
  const [paying, setPaying] = useState(false), [others, setOthers] = useState(false), [asking, setAsking] = useState(false);
  const words = <>{x.text && <span>{x.text}</span>}{x.text && x.sub && " · "}{x.sub && <span class="meta">{x.sub}</span>}
    {x.cents ? <> · <span class="num">{money(x.cents)}</span></> : null}</>;
  const pay = x.pay ? payAction(x.pay, x.cents ?? 0, "cash", mayDo, coversLocation) : null;
  const yes = x.ask ? yesLine(x.ask, t) : null;
  return <li class="need-row">
    <span>{x.href ? <a href={x.href}>{words}</a> : words}{yes && <span class="meta need-yes"> {yes}</span>}</span>
    {inPlace(x) && <span class="need-acts">
      {x.ask && <button type="button" class="small primary" onClick={() => setAsking(true)}>{t("ui.approve")}</button>}
      {x.act && x.act.action === "session.cover" && mayDo("session.cover") && <button type="button" class="small primary" onClick={() => preview(x.act!.action, x.act!.input)}>{x.act.label}</button>}
      {x.act && x.others && (x.others.length > 0 || x.href) && <button type="button" class="small" aria-expanded={others} onClick={() => setOthers(!others)}>{t("ui.cover_other_options")}</button>}
      {pay && !paying && <button type="button" class="small" onClick={() => setPaying(true)}>{t("ui.record_payment")}</button>}
    </span>}
    {others && x.others && <ul class="plain need-others">{x.others.map((o) => <li class="row"><span class="meta">{o.why}</span>
      {mayDo("session.cover") && <button type="button" class="small" onClick={() => preview("session.cover", o.input)}>{o.label}</button>}</li>)}
      {x.href && <li><a href={x.href}>{t("ui.cover_choose_other")}</a></li>}</ul>}
    {paying && x.pay && <DeskPay owed={x.cents ?? 0} label={t("ui.unpaid_amount", { amount: money(x.cents ?? 0) })} onCancel={() => setPaying(false)}
      send={(cents, method) => { const p = payAction(x.pay!, cents, method, mayDo, coversLocation); setPaying(false); if (p) void preview(p.action, p.input); }} />}
    {asking && x.ask && <AnswerAsk ask={x.ask} what={x.text ?? ""} onDone={(text, undo) => { setAsking(false); said(text, undo ? x.ask!.id : null); reload(); }} onCancel={() => setAsking(false)} />}
  </li>;
}

/** Saying yes to an ask from Today: what it changes and who said yes so far, then Approve (/runs/:id/approve, as on
 *  Approvals, with a second step when the change needs one). The first of two yeses is kept and waits for another. */
function AnswerAsk({ ask, what, onDone, onCancel }: { ask: NonNullable<Item["ask"]>; what: string; onDone: (note: string, undo: boolean) => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), step = useStepUp();
  useBackCloses(true, onCancel);
  const yes = async () => {
    setBusy(true);
    try {
      const r = await api<{ yes_waiting?: unknown }>(`/runs/${ask.id}/approve`, {});
      await loadMe();
      // Done and undoable: the note offers Undo, which previews taking it back like the note after any change.
      onDone(r.yes_waiting ? t("ui.yes_recorded") : t("ui.done"), !r.yes_waiting && Boolean(ask.undo) && ask.undo !== "none");
    } catch (e) {
      if (needsStep(e)) step.ask(() => void yes());
      else setError((e as ApiError).message);
    } finally { setBusy(false); }
  };
  return <div class="dock"><div class="card sheet" role="dialog" aria-modal="true" aria-label={t("ui.approve")}>
    {step.sheet}
    <p>{what}</p>
    {yesLine(ask, t) && <p class="meta">{yesLine(ask, t)}</p>}
    <p class="meta">{ask.undo && ask.undo !== "none" ? t("ui.ask_undoable") : t("ui.ask_final")}</p>
    {error && <p class="error" role="alert">{error}</p>}
    <button class="primary" disabled={busy} onClick={yes}>{t("ui.approve")}</button> <button onClick={onCancel}>{t("ui.back")}</button>
  </div></div>;
}

/** Now and next: what's on the courts now and what starts in the next few hours, each booking with Check in (or Checked
 *  in, to take it back) and how many bookings are checked in; a program date opens its page, where who came is marked. */
function NowNext({ next, preview }: { next: NonNullable<TodayView["next"]>; preview: (action: string, input: unknown) => Promise<void> }) {
  const clock = (iso: string) => clubTime(iso, { hour: "numeric", minute: "2-digit" }, next.time_zone), now = serverNow();
  const counts = bookingsIn(next.items);
  return (
    <section class="card today-next" id="now-next" aria-labelledby="today-next">
      <h2 id="today-next">{t("ui.now_next")}</h2>
      <p class="meta">{counts.total ? t("count.bookings_checked_in", counts) : t("ui.next_nothing_to_check_in")}</p>
      {next.items.length === 0 ? <p class="meta">{t("ui.next_none_today")}</p> : <ul class="plain next-list">{next.items.map((x) => {
        const on = Date.parse(x.start) <= now, may = x.kind === "booking" && x.check_in_open && (x.places ?? 0) > 0 && mayDo("booking.check_in") && coversLocation(x.location_id);
        return <li>
          <span class="meta num next-time">{on ? t("ui.next_now") : clock(x.start)}</span>
          <span class="next-body"><strong>{x.href ? <a href={x.href}>{x.title}</a> : x.title}</strong>
            <span class="meta">{[x.court, x.location, x.sub, x.kind === "booking" && (x.places ?? 0) > 0 ? t("count.checked_in_of", { count: x.checked_in ?? 0, total: x.places ?? 0 }) : null].filter(Boolean).join(" · ")}</span></span>
          {may && <button type="button" class={`small${allIn(x) ? " checked" : ""}`} aria-pressed={allIn(x)}
            onClick={() => preview("booking.check_in", checkInInput(x))}>{t(allIn(x) ? "ui.checked_in" : "ui.check_in")}</button>}
        </li>; })}</ul>}
    </section>
  );
}

/** Getting started, on a new club's Today: the drawing, how far along the club is, and each step with its tick (from the
 *  club itself, getting_started.ts) and the page that does it. Inviting members also offers the members' app link to
 *  copy. Once every required step is done it can be put away, previewed like any change. */
function GettingStarted({ g, preview }: { g: Started; preview: (action: string, input: unknown) => Promise<void> }) {
  const [copied, setCopied] = useState(false);
  const link = club.value?.member_url ?? "";
  const copy = async () => { await navigator.clipboard?.writeText(link).catch(() => {}); setCopied(true); };
  return (
    <section class="card start" aria-labelledby="start-title">
      <div class="start-head">
        <Illustration name="new-club" size="s" class="start-art" />
        <div>
          <h2 id="start-title">{t("ui.start_title")}</h2>
          <p class="meta">{t("ui.start_lead")}</p>
          <p class="start-progress"><strong>{t("ui.start_progress", { done: g.done, total: g.items.length })}</strong></p>
        </div>
      </div>
      <ol class="plain start-list">{g.items.map((x) => (
        <li key={x.key} class={x.done ? "start-item done" : "start-item"}>
          <span class="start-tick"><Icon name={x.done ? "circle-check-big" : "circle"} label={t(x.done ? "ui.start_done" : "ui.start_open")} /></span>
          <span class="start-body">
            <span><strong>{x.title}</strong>{x.optional && <span class="meta"> · {t("ui.start_optional")}</span>}</span>
            <span class="meta">{x.how}</span>
            {x.key === "members" && link && !x.done && <span><button type="button" class="small" onClick={copy}>{copied ? t("ui.link_copied") : t("ui.start_copy_link")}</button></span>}
          </span>
          {x.page && !x.done && <a class="button small" href={x.page}>{t("ui.start_open")}</a>}
        </li>))}
      </ol>
      {g.ready && <p class="start-ready"><span>{t("ui.start_ready")}</span> <button type="button" class="primary small" onClick={() => preview("getting_started.hide", {})}>{t("ui.start_hide")}</button></p>}
    </section>
  );
}
