// Coaches (the WebCoaches board): who coaches what this week, their lesson prices and what they're owed. A list of
// coaches with today's state on the left, the one picked on the right: a time-off ask waiting with the classes it
// affects and the cover suggested (said yes or no to through /runs/:id/approve and /decline, as on Today), the week
// from what's actually on, lesson prices for members and everyone else, and what a coach can change, from the
// permission catalogue. Coach pay for the month so far below: a report and a file, never a payment. One column on a
// phone. Front desk and up see every coach; a coach sees their own. The profile, hours and time off are kept below.
import { useEffect, useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import type { Key } from "@kumi/i18n";
import { amountInput, amountPattern, parseDollars, formatLocale, weekOrder } from "@kumi/i18n/format";
import { Skeleton, api, FileInput, dollars, lang, mayDo, needsStep, OtherLang, savedIn, t, translationsOf, usePreview, useStepUp, type ApiError } from "@kumi/ui";

type Profile = { bio: string | null; translations?: unknown; level_min: string | null; level_max: string | null; languages: string[]; rates: Record<string, number>; member_rates: Record<string, number>;
  photo: string | null; lessons: boolean; max_players: number; group_rate_cents: number | null; lesson_share_pct: number | null };
type Stretch = { location_id: string; weekday: number; starts: string; ends: string };
type Item = { kind: "session" | "lesson" | "open" | "cover_offer" | "needs_cover"; start: string; end: string; title: string; courts: string[]; players: number | null; places: number | null; other: string | null; session_id: string | null; program_id: string | null };
type Today = { state: "off"; note: string | null } | { state: "covering"; title: string } | { state: "asked" } | { state: "busy"; count: number } | { state: "free" };
type Ask = { run_id: string; from: string; to: string; note: string | null; asked_at: string; undo: string; lessons: number;
  dates: { session_id: string; title: string; start: string; cover: { coach_id: string; name: string; why: string } | null }[] };
type Decided = { run_id: string; outcome: "approved" | "declined"; from: string; to: string; undoable: boolean; undone: boolean };
type Coach = { id: string; name: string; email: string | null; roles: { key: string; name: string | null }[]; levels: { min: number; max: number } | null; locations: string[]; today: Today;
  week: { date: string; off: { note: string | null } | null; items: Item[] }[]; requests: Ask[]; decided: Decided[]; profile: Profile | null; hours: Stretch[];
  time_off: { id: string; note: string | null; from: string; to: string }[] };
type Can = { action: string; title: string; scope?: string; approval?: boolean };
type Data = { time_zone: string; now: string; days: string[]; can_edit_all: boolean; lengths: number[]; locations: { id: string; name: string }[]; club_share_pct: number | null; pay: boolean;
  counts: { coaches: number; off_today: number; waiting: number }; coaches: Coach[]; coach_can: { can: Can[]; cannot: Can[] } };
type Preview = (action: string, input: unknown) => void;

/** A picture the browser shrinks to 400 px and re-encodes as JPEG, as base64: the server checks it again. */
async function shrink(file: File): Promise<string> {
  const url = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(file); });
  const img = await new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error("unreadable")); i.src = url; });
  const scale = Math.min(1, 400 / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
  for (const q of [0.85, 0.7, 0.5]) {
    const data = canvas.toDataURL("image/jpeg", q).split(",")[1]!;
    if (data.length * 0.75 <= 140_000) return data;
  }
  throw new Error("too big");
}
const fmt = (o: Intl.DateTimeFormatOptions, tz = "UTC") => new Intl.DateTimeFormat(formatLocale(lang.value), { timeZone: tz, ...o });
const dayName = (w: number) => fmt({ weekday: "long" }).format(new Date(Date.UTC(2026, 0, 4 + w)));
/** A club date ("2026-12-14") as "Mon, Dec 14". */
const dayText = (d: string) => fmt({ weekday: "short", day: "numeric", month: "short" }).format(new Date(`${d}T12:00:00Z`));
const span = (from: string, to: string) => (from === to ? dayText(from) : t("ui.date_range", { from: dayText(from), to: dayText(to) }));
const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
const money = (c: number) => dollars(c, lang.value);
const band = (l: { min: number; max: number } | null) => (l ? t("ui.coach_levels_band", { min: l.min.toFixed(1), max: l.max.toFixed(1) }) : null);
const roleWords = (c: Coach) => c.roles.map((r) => r.name ?? t(`role.${r.key}` as Key)).join(", ");

function todayWords(x: Today) {
  if (x.state === "off") return { text: x.note ? t("ui.coach_state_off_note", { note: x.note }) : t("ui.coach_state_off"), tone: "pill-paused" };
  if (x.state === "covering") return { text: t("ui.coach_state_covering", { title: x.title }), tone: "pill-in_progress" };
  if (x.state === "asked") return { text: t("ui.coach_state_asked"), tone: "pill-in_progress" };
  if (x.state === "busy") return { text: t("count.coach_state_busy", { count: x.count }), tone: "pill-cancelled" };
  return { text: t("ui.coach_state_free"), tone: "pill-cancelled" };
}

export function Coaches() {
  const [d, setD] = useState<Data | null>(null), [pick, setPick] = useState<string | null>(null), [only, setOnly] = useState<"all" | "off" | "waiting">("all");
  const [askOn, setAskOn] = useState(false), [askText, setAskText] = useState(""), { query } = useLocation();
  // Picked first: the coach named in the address, else the first with an ask waiting, off today, or the first.
  const first = (x: Data) => (typeof query.coach === "string" && x.coaches.find((c) => c.id === query.coach)) || x.coaches.find((c) => c.requests.length) || x.coaches.find((c) => c.today.state === "off") || x.coaches[0];
  const load = () => api<Data>("/staff/coaches").then((x) => { setD(x); setPick((p) => p ?? first(x)?.id ?? null); });
  const { preview, sheet } = usePreview(load);
  useEffect(() => { void load(); api<{ on: boolean; turned_off: boolean }>("/assistant?app=staff").then((s) => setAskOn(s.on && !s.turned_off)).catch(() => setAskOn(false)); }, [lang.value]);
  if (!d) return <Skeleton />;
  const shown = d.coaches.filter((c) => only === "all" || (only === "off" ? c.today.state === "off" : c.requests.length > 0 || c.week.some((w) => w.items.some((x) => x.kind === "needs_cover"))));
  const sel = d.coaches.find((c) => c.id === pick) ?? null;
  const chip = (key: typeof only, words: string) => <button type="button" class="count-chip" aria-pressed={only === key} onClick={() => setOnly(only === key ? "all" : key)}>{words}</button>;
  return (
    <main class="wide coaches">
      <div class="page-head"><h1>{t("ui.coaches_title")}</h1>
        <div class="chips">{chip("all", t("count.coaches_chip", { count: d.counts.coaches }))}{d.counts.off_today > 0 && chip("off", t("count.coaches_off_chip", { count: d.counts.off_today }))}
          {d.counts.waiting > 0 && chip("waiting", t("count.coaches_waiting_chip", { count: d.counts.waiting }))}</div></div>
      <p class="meta">{t("ui.coaches_lead")}</p>
      {askOn && <form class="ask-today" onSubmit={(e) => { e.preventDefault(); dispatchEvent(new CustomEvent("kumi:ask", { detail: askText.trim() })); setAskText(""); }}>
        <label class="visually-hidden" for="ask-coaches">{t("ui.coaches_ask")}</label>
        <input id="ask-coaches" value={askText} maxLength={2000} placeholder={t("ui.coaches_ask")} onInput={(e) => setAskText(e.currentTarget.value)} />
        <button type="submit">{t("ui.ask_today_button")}</button></form>}
      {sheet}
      {!d.coaches.length && <p class="card">{t("ui.no_coaches")}</p>}
      {d.coaches.length > 0 && <div class="coaches-layout">
        <section class="card coach-list" aria-labelledby="coaches-today">
          <h2 id="coaches-today">{t("ui.coaches_today", { date: dayText(d.days[0]!) })}</h2>
          <ul class="plain">{shown.map((c) => { const w = todayWords(c.today); return <li key={c.id}>
            <button type="button" class="coach-row" aria-pressed={c.id === pick} onClick={() => { setPick(c.id); if (matchMedia("(max-width: 899px)").matches) setTimeout(() => document.getElementById("coach-detail")?.scrollIntoView(), 0); }}>
              <Face c={c} small /><span class="coach-who"><strong>{c.name}</strong><span class="meta">{[roleWords(c), band(c.levels)].filter(Boolean).join(" · ")}</span>
                <span class={`pill ${w.tone}`}>{w.text}</span></span></button></li>; })}</ul>
        </section>
        {sel && <CoachDetail key={sel.id} c={sel} d={d} preview={preview} reload={load} />}
      </div>}
      {d.pay && <CoachPay d={d} preview={preview} />}
    </main>
  );
}

function Face({ c, small }: { c: Coach; small?: boolean }) {
  return c.profile?.photo ? <img class={small ? "face face-s" : "face"} src={c.profile.photo} alt="" /> : <span class={small ? "face face-s" : "face"} aria-hidden="true">{initials(c.name)}</span>;
}

function CoachDetail({ c, d, preview, reload }: { c: Coach; d: Data; preview: Preview; reload: () => void }) {
  const first = c.name.split(/\s+/)[0] ?? c.name;
  return (
    <section class="card coach-detail" id="coach-detail" aria-labelledby="coach-name">
      <div class="coach-head"><Face c={c} />
        <div><h2 id="coach-name">{c.name}</h2><p class="meta">{[roleWords(c), band(c.levels), c.locations.join(", ")].filter(Boolean).join(" · ")}</p></div>
        <div class="coach-actions">
          <a class="button small" href={d.can_edit_all ? `/schedule?coach=${c.id}` : "/schedule"}>{t("ui.coach_open_calendar")}</a>
          {c.email && <a class="button small" href={`mailto:${c.email}`}>{t("ui.coach_message")}</a>}
        </div></div>
      {c.requests.map((r) => <AskCard key={r.run_id} c={c} r={r} tz={d.time_zone} answers={d.can_edit_all} reload={reload} />)}
      {c.decided.map((x) => <p class="note-line" key={x.run_id}>{t(x.undone ? "ui.coach_decided_undone" : x.outcome === "approved" ? "ui.coach_decided_approved" : "ui.coach_decided_declined", { dates: span(x.from, x.to) })}
        {x.undoable && d.can_edit_all && mayDo("coach.time_off_add") && <> <button type="button" class="link" onClick={() => preview("action.undo", { run_id: x.run_id })}>{t("ui.undo")}</button></>}</p>)}
      <Week c={c} d={d} preview={preview} />
      <div class="coach-two">
        <Rates c={c} d={d} preview={preview} />
        <section aria-labelledby="coach-can"><h3 id="coach-can">{t("ui.coach_can_title", { name: first })}</h3><CanList d={d} /></section>
      </div>
      {d.pay && c.profile && <PayLine c={c} d={d} preview={preview} />}
      <details class="coach-more"><summary>{t("ui.coach_profile_edit")}</summary><CoachEdit key={JSON.stringify(c)} c={c} d={d} preview={preview} /></details>
    </section>
  );
}

/** A time-off ask waiting: its dates, the classes it affects with the cover suggested for each, and Approve / Decline
 *  (the same yes and no as Today and Approvals, with a second step when the change needs one). */
function AskCard({ c, r, tz, answers, reload }: { c: Coach; r: Ask; tz: string; answers: boolean; reload: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), step = useStepUp();
  const at = fmt({ weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }, tz);
  const answer = async (yes: boolean) => {
    setBusy(true); setError(null);
    try { await api(`/runs/${r.run_id}/${yes ? "approve" : "decline"}`, {}); reload(); }
    catch (e) { if (needsStep(e)) step.ask(() => void answer(yes)); else setError((e as ApiError).message); }
    finally { setBusy(false); }
  };
  return (
    <div class="coach-ask" role="group" aria-label={t("ui.coach_ask_head", { when: "" })}>
      {step.sheet}
      <p class="meta">{t("ui.coach_ask_head", { when: at.format(new Date(r.asked_at)) })}</p>
      <p><strong>{t("ui.coach_ask_title", { name: c.name, dates: span(r.from, r.to) })}</strong>{r.note ? ` · ${r.note}` : ""}</p>
      {!r.dates.length ? <p class="meta">{t("ui.coach_ask_none")}</p> : <ul class="plain">{r.dates.map((x) => <li key={x.session_id}>
        <span>{at.format(new Date(x.start))} · {x.title}</span><br /><span class="meta">{x.cover ? t("ui.coach_ask_cover", { coach: x.cover.name, why: x.cover.why }) : t("ui.coach_ask_nobody")}</span></li>)}</ul>}
      {r.lessons > 0 && <p class="meta">{t("count.coach_ask_lessons", { count: r.lessons })}</p>}
      {error && <p class="error" role="alert">{error}</p>}
      {answers ? <p><button type="button" class="primary" disabled={busy} onClick={() => void answer(true)}>{t("ui.coach_ask_approve")}</button>{" "}
        <button type="button" disabled={busy} onClick={() => void answer(false)}>{t("ui.decline")}</button></p> : <p class="meta">{t("ui.coach_ask_waiting")}</p>}
      {r.dates.length > 0 && <p class="meta">{t("ui.coach_ask_after")}</p>}
    </div>
  );
}

/** The week from today: each day's sessions and lessons, a day off, a class to cover or covered, and open lesson slots. */
function Week({ c, d, preview }: { c: Coach; d: Data; preview: Preview }) {
  const time = fmt({ hour: "numeric", minute: "2-digit" }, d.time_zone), head = fmt({ weekday: "short", day: "numeric" });
  const count = c.week.reduce((n, w) => n + w.items.filter((x) => x.kind === "session" || x.kind === "lesson" || x.kind === "needs_cover").length, 0);
  const sub = (x: Item) => x.kind === "open" ? t("ui.coach_item_open_sub", { time: time.format(new Date(x.end)) })
    : x.kind === "cover_offer" ? t("ui.coach_item_cover_offer", { coach: x.other ?? "" })
    : x.kind === "needs_cover" ? (x.other ? t("ui.coach_item_needs_cover", { coach: x.other }) : t("ui.coach_item_needs_nobody"))
    : [x.courts.join(", "), x.kind === "session" && x.places ? t("ui.coach_item_places", { booked: x.players ?? 0, places: x.places }) : ""].filter(Boolean).join(" · ");
  return (
    <section aria-labelledby="coach-week">
      <div class="section-head"><h3 id="coach-week">{t("ui.coach_week")}</h3><span class="meta">{t("count.coach_week_sum", { count })}</span></div>
      <ol class="week-strip">{c.week.map((w, k) => <li class={`week-day${w.off ? " week-off" : ""}${k === 0 ? " week-today" : ""}`} key={w.date}>
        <strong>{head.format(new Date(`${w.date}T12:00:00Z`))}</strong>
        {w.off && <span class="week-off-label">{w.off.note ? t("ui.coach_state_off_note", { note: w.off.note }) : t("ui.coach_state_off")}</span>}
        {w.items.map((x) => <div class={`week-item week-${x.kind}`}>
          <span class="meta">{time.format(new Date(x.start))}</span>
          <span class="week-title">{x.kind === "lesson" ? t("ui.coach_item_lesson", { players: x.title }) : x.kind === "open" ? t("ui.coach_item_open") : x.title}</span>
          <span class="week-sub">{sub(x)}</span>
          {x.kind === "needs_cover" && x.other && x.session_id && mayDo("session.cover") && <span><button type="button" class="link" onClick={() => preview("session.cover", { session_id: x.session_id, coach_id: coverId(d, x.other!) })}>{t("ui.cover_approve", { coach: x.other })}</button></span>}
        </div>)}
      </li>)}</ol>
    </section>
  );
}
const coverId = (d: Data, name: string) => d.coaches.find((c) => c.name === name)?.id ?? "";

/** Private lesson prices: each length, what members pay and what everyone else pays; owners and managers change them. */
function Rates({ c, d, preview }: { c: Coach; d: Data; preview: Preview }) {
  const p = c.profile, [edit, setEdit] = useState<Record<number, { m: string; o: string }> | null>(null);
  const lengths = [...new Set([...d.lengths, ...Object.keys(p?.rates ?? {}).map(Number)])].sort((a, b) => a - b);
  const shown = lengths.filter((m) => p?.rates[String(m)] !== undefined);
  const share = p ? p.lesson_share_pct ?? d.club_share_pct : null;
  const start = () => setEdit(Object.fromEntries(lengths.map((m) => [m, { o: p?.rates[String(m)] !== undefined ? amountInput(p.rates[String(m)]!) : "", m: p?.member_rates[String(m)] !== undefined ? amountInput(p.member_rates[String(m)]!) : "" }])));
  const save = (e: Event) => {
    e.preventDefault();
    const rows = (k: "o" | "m") => lengths.filter((m) => edit![m]![k].trim() !== "").map((m) => ({ minutes: m, cents: parseDollars(edit![m]![k]) ?? NaN }));
    preview("coach.set_rates", { person_id: c.id, rates: rows("o"), member_rates: rows("m") });
  };
  return (
    <section aria-labelledby="coach-rates">
      <h3 id="coach-rates">{t("ui.coach_rates")}</h3>
      {!edit ? (shown.length ? <table class="rates-table"><thead><tr><th scope="col">{t("ui.coach_rate_length")}</th><th scope="col">{t("ui.coach_rate_members")}</th><th scope="col">{t("ui.coach_rate_others")}</th></tr></thead>
        <tbody>{shown.map((m) => <tr><td>{t("ui.minutes", { count: m })}</td><td><strong>{money(p!.member_rates[String(m)] ?? p!.rates[String(m)]!)}</strong></td><td>{money(p!.rates[String(m)]!)}</td></tr>)}</tbody></table>
        : <p class="meta">{t("ui.coach_rates_none")}</p>)
        : <form class="card-form" onSubmit={save}><table class="rates-table"><thead><tr><th scope="col">{t("ui.coach_rate_length")}</th><th scope="col">{t("ui.coach_rate_members")}</th><th scope="col">{t("ui.coach_rate_others")}</th></tr></thead>
          <tbody>{lengths.map((m) => <tr><td>{t("ui.minutes", { count: m })}</td>
            <td><input aria-label={`${t("ui.coach_rate_members")}, ${t("ui.minutes", { count: m })}`} inputMode="decimal" pattern={amountPattern()} title={t("ui.amount_format")} value={edit[m]!.m} onInput={(e) => setEdit({ ...edit, [m]: { ...edit[m]!, m: e.currentTarget.value } })} /></td>
            <td><input aria-label={`${t("ui.coach_rate_others")}, ${t("ui.minutes", { count: m })}`} inputMode="decimal" pattern={amountPattern()} title={t("ui.amount_format")} value={edit[m]!.o} onInput={(e) => setEdit({ ...edit, [m]: { ...edit[m]!, o: e.currentTarget.value } })} /></td></tr>)}</tbody></table>
          <button class="primary">{t("ui.preview")}</button> <button type="button" onClick={() => setEdit(null)}>{t("ui.cancel")}</button></form>}
      <p class="meta">{[t("ui.coach_rates_note"), share !== null && share !== undefined ? t("ui.coach_rates_share", { name: c.name.split(/\s+/)[0] ?? c.name, pct: `${share}%` }) : "", t("ui.coach_rates_managers")].filter(Boolean).join(" ")}</p>
      {!edit && p && mayDo("coach.set_rates") && <button type="button" class="small" onClick={start}>{t("ui.coach_rates_edit")}</button>}
    </section>
  );
}

/** What the coach role lets a coach do, as the permission catalogue has it, and what people ask about that it doesn't. */
/** Their own classes first: coaches' own things, who came, levels, lessons; then the rest, as the catalogue has them. */
const FIRST = ["coach.", "attendance.", "session.", "level.", "lesson.", "booking."];
const rank = (a: string) => { const k = FIRST.findIndex((p) => a.startsWith(p)); return k < 0 ? FIRST.length : k; };
function CanList({ d }: { d: Data }) {
  const [all, setAll] = useState(false), sorted = [...d.coach_can.can].sort((a, b) => rank(a.action) - rank(b.action)), can = all ? sorted : sorted.slice(0, 6);
  const words = (x: Can) => x.approval ? t("ui.coach_can_ask", { action: x.title }) : x.scope === "own" ? t("ui.coach_can_own", { action: x.title }) : x.title;
  return <>
    <ul class="plain can-list">{can.map((x) => <li><span class="can-mark can-yes" aria-hidden="true">✓</span><span class="visually-hidden">{t("ui.coach_can_sr")} </span>{words(x)}</li>)}
      {d.coach_can.cannot.map((x) => <li><span class="can-mark can-no" aria-hidden="true">✕</span><span class="visually-hidden">{t("ui.coach_cannot_sr")} </span>{x.title}</li>)}</ul>
    {!all && d.coach_can.can.length > 6 && <p><button type="button" class="link" onClick={() => setAll(true)}>{t("count.coach_can_more", { count: d.coach_can.can.length })}</button></p>}
    <p><a href="/roles">{t("ui.coach_can_edit")}</a></p>
  </>;
}

/** The coach's pay settings (owners and managers change them): an hourly rate for group sessions, a share of lessons. */
function PayLine({ c, d, preview }: { c: Coach; d: Data; preview: Preview }) {
  const p = c.profile!, [f, setF] = useState<{ rate: string; share: string } | null>(null);
  const share = p.lesson_share_pct !== null ? t("ui.coach_pay_share", { pct: `${p.lesson_share_pct}%` }) : d.club_share_pct !== null ? t("ui.coach_pay_share_club", { pct: `${d.club_share_pct}%` }) : t("ui.coach_pay_share_none");
  return <div class="coach-pay-line">
    <p class="meta">{t("ui.coach_pay_line", { group: p.group_rate_cents !== null ? t("ui.coach_pay_rate", { rate: money(p.group_rate_cents) }) : t("ui.coach_pay_rate_none"), share })}{" "}
      {!f && mayDo("coach.set_pay") && <button type="button" class="link" onClick={() => setF({ rate: p.group_rate_cents === null ? "" : amountInput(p.group_rate_cents), share: p.lesson_share_pct === null ? "" : String(p.lesson_share_pct) })}>{t("ui.coach_pay_edit")}</button>}</p>
    {f && <form class="card-form court-row" onSubmit={(e) => { e.preventDefault(); preview("coach.set_pay", { person_id: c.id, group_rate_cents: f.rate.trim() ? parseDollars(f.rate) ?? NaN : null, lesson_share_pct: f.share.trim() ? Number(f.share) : null }); }}>
      <label>{t("ui.coach_pay_rate_label")}<input inputMode="decimal" pattern={amountPattern()} value={f.rate} onInput={(e) => setF({ ...f, rate: e.currentTarget.value })} /></label>
      <label>{t("ui.coach_pay_share_label")}<input type="number" min={0} max={100} value={f.share} placeholder={d.club_share_pct !== null ? String(d.club_share_pct) : ""} onInput={(e) => setF({ ...f, share: e.currentTarget.value })} /></label>
      <span><button class="primary">{t("ui.preview")}</button> <button type="button" onClick={() => setF(null)}>{t("ui.cancel")}</button></span></form>}
  </div>;
}

type Pay = { month: string; time_zone: string; pay_run: string | null; pay_day: number | null; club_share_pct: number | null; total_cents: number; all: boolean; accounting: boolean;
  coaches: { coach_id: string; coach: string; group_hours: number; group_pay_cents: number | null; lessons: number; lesson_share_cents: number | null; total_cents: number;
    held: { session_id: string; name: string; start: string; hours: number }[]; pending: { session_id: string; name: string; start: string }[]; missing: string[] }[] };

/** Coach pay for the month so far: a report and a file for payroll (nothing here pays anyone), with what to check first. */
function CoachPay({ d, preview }: { d: Data; preview: Preview }) {
  const [p, setP] = useState<Pay | null>(null), [rules, setRules] = useState<{ share: string; day: string } | null>(null);
  useEffect(() => { api<Pay>("/staff/coach-pay").then(setP).catch(() => setP(null)); }, [d]);
  if (!p) return null;
  const month = fmt({ month: "long" }).format(new Date(`${p.month}-15T12:00:00Z`)), day = fmt({ weekday: "short", day: "numeric", month: "short" }, p.time_zone);
  const hours = (n: number) => t("count.hours_decimal", { count: n, hours: n.toLocaleString(formatLocale(lang.value)) });
  const checks = p.coaches.flatMap((c) => [...c.held.map((h) => t("ui.coachpay_held", { name: c.coach, program: h.name, date: day.format(new Date(h.start)), hours: hours(h.hours) })),
    ...c.pending.map((x) => t("ui.coachpay_pending", { name: c.coach, program: x.name, date: day.format(new Date(x.start)) }))]);
  const cents = (n: number | null) => (n === null ? t("ui.coachpay_not_set") : money(n));
  return (
    <section class="card coach-pay" aria-labelledby="coach-pay">
      <div class="section-head"><h2 id="coach-pay">{t("ui.coachpay_title", { month })}</h2>
        <span class="meta">{p.pay_run ? t("ui.coachpay_run", { date: day.format(new Date(p.pay_run)) }) : t("ui.coachpay_run_none")} <strong>{money(p.total_cents)}</strong></span></div>
      <p class="meta">{t("ui.coachpay_lead")}</p>
      {checks.length > 0 && <div class="pay-check" role="note">{checks.map((x) => <p>{x}</p>)}</div>}
      {!p.coaches.length ? <p class="meta">{t("ui.coachpay_none")}</p> : <div class="table-scroll"><table class="pay-table">
        <thead><tr>{(["ui.coachpay_coach", "ui.coachpay_hours", "ui.coachpay_group", "ui.coachpay_lessons", "ui.coachpay_share", "ui.coachpay_total", "ui.coachpay_check"] as const).map((k) => <th scope="col">{t(k)}</th>)}</tr></thead>
        <tbody>{p.coaches.map((c) => <tr>
          <th scope="row">{c.coach}</th><td>{hours(c.group_hours)}</td><td>{cents(c.group_pay_cents)}</td><td>{c.lessons}</td><td>{cents(c.lesson_share_cents)}</td><td><strong>{money(c.total_cents)}</strong></td>
          <td>{c.held.map((h) => <span class="pay-flag">{t("ui.coachpay_check_held", { hours: hours(h.hours) })}{mayDo("session.confirm_pay") && <> <button type="button" class="link" onClick={() => preview("session.confirm_pay", { session_id: h.session_id })}>{t("ui.coachpay_confirm")}</button></>}</span>)}
            {c.pending.length > 0 && <span class="pay-flag">{t("ui.coachpay_check_pending")}</span>}
            {c.missing.length > 0 && <span class="pay-flag">{t("ui.coachpay_check_missing")}</span>}
            {!c.held.length && !c.pending.length && !c.missing.length && t("ui.coachpay_check_ok")}</td></tr>)}</tbody></table></div>}
      <p class="pay-foot"><a class="button" href={`/staff/coach-pay.csv?month=${p.month}`} download>{t("ui.coachpay_export")}</a>{" "}
        {!p.accounting && p.all && <span class="meta">{t("ui.coachpay_xero")} <a href="/connectors">{t("ui.coachpay_xero_link")}</a>.</span>}</p>
      {mayDo("coach.set_pay_rules") && (!rules ? <p><button type="button" class="small" onClick={() => setRules({ share: p.club_share_pct === null ? "" : String(p.club_share_pct), day: p.pay_day === null ? "" : String(p.pay_day) })}>{t("ui.coachpay_settings")}</button></p>
        : <form class="card-form court-row" onSubmit={(e) => { e.preventDefault(); preview("coach.set_pay_rules", { lesson_share_pct: rules.share.trim() ? Number(rules.share) : null, pay_day: rules.day.trim() ? Number(rules.day) : null }); setRules(null); }}>
          <label>{t("ui.coachpay_settings_share")}<input type="number" min={0} max={100} value={rules.share} onInput={(e) => setRules({ ...rules, share: e.currentTarget.value })} /></label>
          <label>{t("ui.coachpay_settings_day")}<input type="number" min={1} max={28} value={rules.day} onInput={(e) => setRules({ ...rules, day: e.currentTarget.value })} /></label>
          <span><button class="primary">{t("ui.preview")}</button> <button type="button" onClick={() => setRules(null)}>{t("ui.cancel")}</button></span></form>)}
    </section>
  );
}

/** A coach's profile (what members see), photo, lesson hours by weekday and location, and time off. */
function CoachEdit({ c, d, preview }: { c: Coach; d: Data; preview: Preview }) {
  const p = c.profile;
  const [f, setF] = useState({ bio: p?.bio ?? "", bio_tr: savedIn(p?.translations, "bio"), lmin: p?.level_min ?? "", lmax: p?.level_max ?? "", languages: p?.languages ?? ["en"], lessons: p?.lessons ?? true, players: p?.max_players ?? 4 });
  const [loc, setLoc] = useState(d.locations[0]?.id ?? ""), [photoError, setPhotoError] = useState(false);
  const [hours, setHours] = useState<Stretch[]>(c.hours);
  const [off, setOff] = useState({ from: "", to: "", note: "" });
  const save = (e: Event) => {
    e.preventDefault();
    preview("coach.set_profile", { person_id: c.id, bio: f.bio.trim() || null, level_min: f.lmin === "" ? null : Number(f.lmin), level_max: f.lmax === "" ? null : Number(f.lmax), languages: f.languages,
      lessons: f.lessons, max_players: f.players, translations: translationsOf({ bio: f.bio_tr }) });
  };
  const photo = async (file: File | undefined) => {
    if (!file) return;
    setPhotoError(false);
    try { preview("coach.set_photo", { person_id: c.id, photo: await shrink(file) }); } catch { setPhotoError(true); }
  };
  const here = hours.filter((h) => h.location_id === loc);
  const setStretch = (h: Stretch, patch: Partial<Stretch>) => setHours(hours.map((x) => (x === h ? { ...x, ...patch } : x)));
  return (
    <div>
      <form class="card-form" onSubmit={save}>
        <label>{t("ui.coach_bio")}<textarea maxLength={600} value={f.bio} onInput={(e) => setF({ ...f, bio: e.currentTarget.value })} /></label>
        <OtherLang value={f.bio_tr} onInput={(v) => setF({ ...f, bio_tr: v })} source={f.bio} multiline rows={3} maxLength={600} />
        <fieldset><legend>{t("ui.coach_levels_taught")}</legend><div class="court-row">
          <label>{t("ui.from")}<input type="number" min={0.5} max={7} step={0.25} value={f.lmin} onInput={(e) => setF({ ...f, lmin: e.currentTarget.value })} /></label>
          <label>{t("ui.to")}<input type="number" min={0.5} max={7} step={0.25} value={f.lmax} onInput={(e) => setF({ ...f, lmax: e.currentTarget.value })} /></label></div></fieldset>
        <fieldset><legend>{t("ui.coach_langs")}</legend>{["en", "es"].map((x) => <label class="check"><input type="checkbox" checked={f.languages.includes(x)}
          onChange={(e) => setF({ ...f, languages: e.currentTarget.checked ? [...f.languages, x] : f.languages.filter((y) => y !== x) })} /> {t(`ui.lang_${x}` as Key)}</label>)}</fieldset>
        <label class="check"><input type="checkbox" checked={f.lessons} onChange={(e) => setF({ ...f, lessons: e.currentTarget.checked })} /> {t("ui.takes_lessons")}</label>
        <label>{t("ui.max_players")}<select value={f.players} onChange={(e) => setF({ ...f, players: Number(e.currentTarget.value) })}>{[1, 2, 3, 4].map((n) => <option value={n}>{n}</option>)}</select></label>
        <button class="primary">{p ? t("ui.preview") : t("ui.make_profile")}</button>
      </form>
      {p && <>
        <h3>{t("ui.photo")}</h3>
        <FileInput class="small" label={t("ui.change_photo")} accept="image/jpeg,image/png,image/webp" onFile={(f) => photo(f ?? undefined)} />
        {p.photo && <> <button class="small" onClick={() => preview("coach.set_photo", { person_id: c.id, photo: null })}>{t("ui.remove_photo")}</button></>}
        {photoError && <p class="error">{t("ui.photo_failed")}</p>}

        <h3>{t("ui.lesson_hours")}</h3>
        {d.locations.length > 1 && <label>{t("ui.location")}<select value={loc} onChange={(e) => setLoc(e.currentTarget.value)}>{d.locations.map((l) => <option value={l.id}>{l.name}</option>)}</select></label>}
        <form class="card-form" onSubmit={(e) => { e.preventDefault(); preview("coach.set_hours", { person_id: c.id, location_id: loc, stretches: here.map(({ weekday, starts, ends }) => ({ weekday, starts, ends })) }); }}>
          {weekOrder().map((w) => <div>
            <strong>{dayName(w)}</strong>
            {here.filter((h) => h.weekday === w).map((h) => <div class="court-row">
              <label>{t("ui.from")}<input type="time" required value={h.starts} onInput={(e) => setStretch(h, { starts: e.currentTarget.value })} /></label>
              <label>{t("ui.to")}<input type="time" required value={h.ends} onInput={(e) => setStretch(h, { ends: e.currentTarget.value })} /></label>
              <button type="button" class="small" onClick={() => setHours(hours.filter((x) => x !== h))}>{t("ui.remove")}</button></div>)}
            <button type="button" class="link" onClick={() => setHours([...hours, { location_id: loc, weekday: w, starts: "09:00", ends: "12:00" }])}>{t("ui.add_stretch")}</button>
          </div>)}
          <button class="primary">{t("ui.preview_hours")}</button>
        </form>

        <h3>{t("ui.time_off")}</h3>
        {!c.time_off.length ? <p class="meta">{t("ui.no_time_off")}</p> : <ul class="plain">{c.time_off.map((o) => <li class="row"><span>{t("ui.time_off_line", { from: dayText(o.from), to: dayText(o.to) })}{o.note ? ` · ${o.note}` : ""}</span>
          <button class="small" onClick={() => preview("coach.time_off_remove", { time_off_id: o.id })}>{t("ui.remove")}</button></li>)}</ul>}
        <form class="card-form" onSubmit={(e) => { e.preventDefault(); preview("coach.time_off_add", { person_id: c.id, from: off.from, to: off.to || off.from, ...(off.note.trim() ? { note: off.note.trim() } : {}) }); }}>
          <div class="court-row"><label>{t("ui.from")}<input type="date" required value={off.from} onInput={(e) => setOff({ ...off, from: e.currentTarget.value })} /></label>
            <label>{t("ui.to")}<input type="date" value={off.to} onInput={(e) => setOff({ ...off, to: e.currentTarget.value })} /></label></div>
          <label>{t("ui.note")}<input value={off.note} maxLength={200} onInput={(e) => setOff({ ...off, note: e.currentTarget.value })} /></label>
          <button class="primary">{t("ui.add_time_off")}</button>
        </form>
      </>}
    </div>
  );
}
