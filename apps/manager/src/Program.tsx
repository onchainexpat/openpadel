// A clinic or course's own page, the series editor (the WebSeries board): Basics, When and where, Players and price,
// Booking rules on the left; on the right, a change to the dates (time, court, coach, places) is applied to only one
// date, it and every one after, or every one still to come, with the server's own preview of what will happen line by
// line (series.edit's effects: ✓ fine, i worth knowing, ! in the way, which turns Apply into "Fix the clash first"), and
// the sessions, each with how it stands. Everything else the page did stays below: the roster, the waitlist, giving a
// place, date by date sign-ups, a draft's preview and Publish. Every change previews first; leaving and refunding stay
// separate decisions (Cancel series and removing someone each show what the refund rule gives).
import { useEffect, useState } from "preact/hooks";
import type { Key } from "@kumi/i18n";
import { amountInput, amountPattern, amountStep, fromMajor, parseDollars } from "@kumi/i18n/format";
import { Skeleton, api, lang, mayDo, needsStep, OtherLang, savedIn, t, shortTime, translationsOf, clubTime, serverNow, clubMoment, useStepUp, type ApiError } from "@kumi/ui";
import { usePreview, dollars, ProgramCard, type ProgramCardData } from "@kumi/ui";
import { DeskPay } from "./DeskPay.tsx";
import { PROGRAM_GENDERS } from "./genders.ts";

type Person = { id: string; person_id: string; display_name: string; status: string; waitlist_position: number | null; level: string | null;
  // What was paid, refunds and a free place's note come only to the club's money people (Data.money): a coach reads the roster without them.
  paid_by?: string; paid_cents?: number; price_cents?: number; price_basis?: string; comp_note?: string | null; left_how: string | null; left_reason: string | null; refund_outcome?: string | null; refund_cents?: number | null; offer_expires_at: string | null; session_id: string | null };
type Session = { id: string; starts_at: string; ends_at: string; status: string; courts: string[]; court_ids: string[]; has_draw: boolean; coach_id: string | null; places: number; booked: number; came: number;
  needs_cover: boolean; cover: string | null;
  /** Which of the date's pages the reader may open (the server's rule): a coach another coach's date's players, levels or night, none. */
  opens: { students: boolean; levels: boolean; night: boolean } };
type Data = { program: any; money: boolean; decide_hours: number; time_zone: string; coaches: { id: string; name: string }[]; roster: Person[]; sessions: Session[] };
type Court = { id: string; name: string };
type Look = { card: ProgramCardData; dates: { id: string; starts_at: string; ends_at: string; courts: string[]; coach: string | null }[]; blocks: string[]; warnings: string[] };
type Scope = "this" | "following" | "all";
type Effect = { mark: "ok" | "info" | "warn"; text: string; at?: string };
type Planned = { run_id: string; status: string; summary: string; effects?: Effect[] };
type Preview = (action: string, input: unknown) => Promise<void> | void;

const local = (iso: string, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso))
  .reduce((o, p) => ({ ...o, [p.type]: p.value }), {} as Record<string, string>);
/** The most common value, or "" when there's none. */
const most = (xs: string[]) => { const n = new Map<string, number>(); for (const x of xs) n.set(x, (n.get(x) ?? 0) + 1); return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ""; };
const WEEK = 7 * 86400_000;
const levelText = (x: string | null) => (x === null ? "" : String(Number(x)));

export function Program({ id }: { id: string }) {
  const [d, setD] = useState<Data | null>(null), [courts, setCourts] = useState<Court[]>([]), [look, setLook] = useState<Look | null>(null);
  const load = () => api<Data>(`/staff/programs/${id}`).then((x) => {
    setD(x); api<Court[]>(`/staff/courts?location_id=${x.program.location_id}`).then(setCourts);
    // A draft: the card as members will see it, its dates, and anything in the way, before publishing.
    if (x.program.status === "draft") api<Look>(`/staff/programs/${id}/preview`).then(setLook); else setLook(null);
  });
  const [gen, setGen] = useState(0);
  const { preview, sheet } = usePreview(() => { setGen((n) => n + 1); void load(); });
  useEffect(() => { void load(); }, [id]);
  if (!d) return <Skeleton />;
  return <Editor key={`${id}-${gen}`} d={d} courts={courts} look={look} preview={preview} sheet={sheet} reload={() => { setGen((n) => n + 1); void load(); }} />;
}

function Editor({ d, courts, look, preview, sheet, reload }: { d: Data; courts: Court[]; look: Look | null; preview: Preview; sheet: preact.JSX.Element; reload: () => void }) {
  const p = d.program, tz = d.time_zone, now = serverNow(), live = p.status !== "cancelled";
  const at = (iso: string, o: Intl.DateTimeFormatOptions) => clubTime(iso, o, tz);
  const dayShort = (iso: string) => at(iso, { day: "numeric", month: "short" });
  const kept = d.sessions.filter((s) => s.status !== "cancelled"), upcoming = kept.filter((s) => new Date(s.starts_at).getTime() > now);
  const base = upcoming.length ? upcoming : kept;
  // The series as it usually is: its time, length, court and coach (most of its dates still to come).
  const usual = {
    time: most(base.map((s) => { const l = local(s.starts_at, tz); return `${l.hour}:${l.minute}`; })),
    minutes: Number(most(base.map((s) => String(Math.round((Date.parse(s.ends_at) - Date.parse(s.starts_at)) / 60_000))))) || 60,
    court: most(base.map((s) => s.court_ids.join(","))), coach: most(base.map((s) => s.coach_id ?? "")), places: p.capacity as number };
  const courtName = (ids: string) => ids.split(",").filter(Boolean).map((x) => courts.find((c) => c.id === x)?.name ?? "").join(", ");
  const weekdays = new Set(kept.map((s) => local(s.starts_at, tz).weekday)), weekly = kept.length > 1 && weekdays.size === 1;
  const gaps: number[] = [];
  if (weekly) for (let w = Date.parse(kept[0]!.starts_at) + WEEK; w < Date.parse(kept.at(-1)!.starts_at); w += WEEK)
    if (!kept.some((s) => Math.abs(Date.parse(s.starts_at) - w) < 2 * 86400_000)) gaps.push(w);

  // The date fields: a change to them is applied with a scope, on the right.
  const [draft, setDraft] = useState({ time: usual.time, minutes: String(usual.minutes), court: usual.court, coach: usual.coach, places: String(usual.places) });
  const [from, setFrom] = useState(upcoming[0]?.id ?? ""), [scope, setScope] = useState<Scope>("following");
  const [planned, setPlanned] = useState<Planned | null>(null), [planError, setPlanError] = useState<string | null>(null), [note, setNote] = useState<{ run: string } | null>(null);
  const step = useStepUp();
  const changes = {
    ...(draft.time && draft.time !== usual.time ? { start_time: draft.time } : {}),
    ...(Number(draft.minutes) && Number(draft.minutes) !== usual.minutes ? { minutes: Number(draft.minutes) } : {}),
    ...(draft.court && draft.court !== usual.court ? { court_ids: draft.court.split(",") } : {}),
    ...(draft.coach !== usual.coach ? { coach_id: draft.coach || null } : {}),
    ...(Number(draft.places) && Number(draft.places) !== usual.places ? { capacity: Number(draft.places) } : {}),
  };
  const dirty = Object.keys(changes).length > 0;
  const input = { session_id: from, scope, ...changes };
  useEffect(() => {
    setPlanned(null); setPlanError(null);
    if (!dirty || !from || !live) return;
    const timer = setTimeout(() => { api<Planned>("/actions/series.edit/plan?ask=hold", input).then(setPlanned).catch((e) => setPlanError((e as ApiError).message)); }, 400);
    return () => clearTimeout(timer);
  }, [JSON.stringify(input)]);
  const clash = planned?.effects?.some((e) => e.mark === "warn") ?? false;
  const apply = async () => {
    if (!planned) return;
    if (planned.status === "would_ask") { void preview("series.edit", input); return; }   // someone else's yes: the usual sheet asks for it
    try {
      const r = await api<{ undoable?: boolean }>(`/runs/${planned.run_id}/apply`, {}, { "idempotency-key": planned.run_id });
      setNote(r.undoable ? { run: planned.run_id } : null); reload();
    } catch (e) { if (needsStep(e)) step.ask(() => void apply()); else setPlanError((e as ApiError).message); }
  };
  const discard = () => setDraft({ time: usual.time, minutes: String(usual.minutes), court: usual.court, coach: usual.coach, places: String(usual.places) });

  // Which dates each scope covers, for its card and for "Court 2 → Court 4" beside each session.
  const chosen = upcoming.find((s) => s.id === from) ?? upcoming[0];
  const inScope = (s: Session, k: Scope) => s.status !== "cancelled" && Date.parse(s.starts_at) > now && (k === "all" || (k === "this" ? s.id === chosen?.id : Date.parse(s.starts_at) >= Date.parse(chosen?.starts_at ?? "")));
  const scopeSub = (k: Scope) => { const xs = upcoming.filter((s) => inScope(s, k)); return k === "this" ? t("ui.series_scope_one") : t("count.series_scope_dates", { count: xs.length, first: dayShort(xs[0]?.starts_at ?? ""), last: dayShort(xs.at(-1)?.starts_at ?? "") }); };
  const warnAt = new Set((planned?.effects ?? []).filter((e) => e.at).map((e) => Date.parse(e.at!)));
  const kindWords = t(weekly ? "ui.series_kind_weekly" : "ui.series_kind", { kind: t(`kind.${p.kind}` as Key) }), kindLabel = kindWords.charAt(0).toUpperCase() + kindWords.slice(1);
  const byDate = p.sign_up === "per_session";
  const [day, setDay] = useState<string | null>(null);
  const [ending, setEnding] = useState<{ refund: "rule" | "full" | "none"; note: string } | null>(null);
  const field = (label: string, el: preact.JSX.Element, extra?: preact.JSX.Element | string | null) => <label class="series-field"><span>{label}{extra ? <span class="meta"> · {extra}</span> : null}</span>{el}</label>;

  return (
    <main class="wide series">
      <nav class="crumbs meta" aria-label={t("ui.series_crumbs")}><a href="/programs">{t("ui.series_crumb_programs")}</a> / <a href="/programs">{t(`ui.series_crumb_${p.kind}` as Key)}</a> / <span aria-current="page">{p.name}</span></nav>
      <div class="page-head series-head"><h1>{p.name}</h1><span class="pill pill-paused">{kindLabel}</span>
        {p.status !== "published" && <span class={`pill pill-${p.status === "cancelled" ? "cancelled" : "in_progress"}`}>{t(`ui.status_${p.status}` as Key)}</span>}
        <span class="head-actions">{mayDo("program.duplicate") && <button type="button" onClick={() => preview("program.duplicate", { program_id: p.id })}>{t("ui.series_duplicate")}</button>}
          {live && mayDo("program.cancel") && <button type="button" class="danger" onClick={() => setEnding(ending ? null : { refund: "rule", note: "" })} aria-expanded={Boolean(ending)}>{t("ui.series_cancel")}</button>}</span></div>
      {ending && <form class="card card-form" onSubmit={(e) => { e.preventDefault(); void preview("program.cancel", { program_id: p.id, refund: ending.refund, ...(ending.note.trim() ? { note: ending.note.trim() } : {}) }); }}>
        <p class="meta">{t("ui.series_cancel_help")}</p>
        <RefundPick value={ending.refund} onPick={(v) => setEnding({ ...ending, refund: v })} />
        <label>{t("ui.note")}<input value={ending.note} onInput={(e) => setEnding({ ...ending, note: e.currentTarget.value })} /></label>
        <button class="primary">{t("ui.preview")}</button> <button type="button" onClick={() => setEnding(null)}>{t("ui.back")}</button></form>}
      {sheet}
      {step.sheet}
      {look && <section class="card">
        <h2>{t("ui.members_will_see")}</h2>
        <ul class="changes"><ProgramCard p={look.card} /></ul>
        {look.dates.length > 0 && <ul class="plain">{look.dates.map((x) => <li class="meta">{at(x.starts_at, { dateStyle: "medium", timeStyle: "short" })} · {x.courts.join(", ")}{x.coach ? ` · ${x.coach}` : ""}</li>)}</ul>}
        {look.blocks.length > 0 && <div class="error"><strong>{t("ui.publish_blocked")}</strong> {look.blocks.join(" ")}</div>}
        {look.warnings.length > 0 && <p class="meta">{t("ui.worth_knowing")} {look.warnings.join(" ")}</p>}
        {mayDo("program.publish") && <button class="primary" disabled={look.blocks.length > 0} onClick={() => preview("program.publish", { program_id: p.id })}>{t("ui.publish")}</button>}
      </section>}
      {(p.kind === "tournament" || p.kind === "league") && <p><a class="button" href={`/programs/${p.id}/competition`}>{t("ui.open_competition")}</a></p>}

      <div class="series-layout">
        <div class="series-main">
          <Basics d={d} live={live} preview={preview} draft={draft} setDraft={setDraft} usual={usual} field={field} />
          <section class="card" aria-labelledby="s-when"><h2 id="s-when">{t("ui.series_when")}</h2><div class="series-grid">
            {field(t("ui.series_repeats"), <output>{weekly ? t("ui.series_every", { day: at(kept[0]!.starts_at, { weekday: "long" }) }) : t("ui.series_dates_vary")}</output>)}
            {field(t("ui.series_time"), <span class="series-pair"><input type="time" disabled={!live || !mayDo("series.edit")} value={draft.time} onInput={(e) => setDraft({ ...draft, time: e.currentTarget.value })} />
              <input type="number" min={15} max={720} step={15} aria-label={t("ui.length_minutes")} disabled={!live || !mayDo("series.edit")} value={draft.minutes} onInput={(e) => setDraft({ ...draft, minutes: e.currentTarget.value })} /></span>,
              draft.time !== usual.time || Number(draft.minutes) !== usual.minutes ? t("ui.series_changed_was", { was: `${usual.time}, ${t("ui.minutes", { count: usual.minutes })}` }) : t("ui.minutes", { count: Number(draft.minutes) || usual.minutes }))}
            {field(t("ui.series_runs"), <output>{kept.length ? `${t("ui.date_range", { from: dayShort(kept[0]!.starts_at), to: dayShort(kept.at(-1)!.starts_at) })}${gaps.length ? ` · ${t("ui.series_skips", { dates: gaps.map((g) => dayShort(new Date(Number(g)).toISOString())).join(", ") })}` : ""}` : t("ui.series_no_dates")}</output>)}
            {field(t("ui.series_court"), <select class={draft.court !== usual.court ? "changed" : undefined} disabled={!live || !mayDo("series.edit")} value={draft.court} onChange={(e) => setDraft({ ...draft, court: e.currentTarget.value })}>
              {!courts.some((c) => c.id === usual.court) && <option value={usual.court}>{courtName(usual.court) || t("ui.series_courts_vary")}</option>}
              {courts.map((c) => <option value={c.id}>{c.name}</option>)}</select>, draft.court !== usual.court ? t("ui.series_changed_was", { was: courtName(usual.court) }) : null)}
          </div></section>
          <PlayersPrice d={d} live={live} preview={preview} draft={draft} setDraft={setDraft} usual={usual} field={field} />
          <Rules d={d} live={live} preview={preview} field={field} />
          <Roster d={d} preview={preview} day={day} />
        </div>

        <aside class="series-side">
          {live && mayDo("series.edit") && <section class={`card scope-card${dirty ? " on" : ""}`} aria-labelledby="s-apply">
            <h2 id="s-apply">{t("ui.series_apply_to")}</h2>
            {!dirty ? <p class="meta">{t("ui.series_apply_hint")}</p> : <>
              <div class="scope-cards" role="group" aria-label={t("ui.series_apply_to")}>{(["this", "following", "all"] as const).map((k) => <button type="button" class="scope-option" aria-pressed={scope === k} onClick={() => setScope(k)}>
                <strong>{k === "this" ? t("ui.series_scope_this", { date: dayShort(chosen?.starts_at ?? "") }) : k === "following" ? t("ui.series_scope_following", { date: dayShort(chosen?.starts_at ?? "") }) : t("ui.series_scope_all")}</strong>
                <span class="meta">{scopeSub(k)}</span></button>)}</div>
              <p class="meta">{t("ui.series_scope_pick")}</p>
              <div class="section-head"><h3>{t("ui.series_what_happens")}</h3><span class="meta">{t("ui.series_nothing_yet")}</span></div>
              {planError && <p class="error" role="alert">{planError}</p>}
              {!planned && !planError && <p class="meta" aria-live="polite">{t("ui.series_previewing")}</p>}
              {planned && <ul class="plain effects" aria-live="polite">{(planned.effects ?? [{ mark: "info" as const, text: planned.summary }]).map((e) => <li class={`effect effect-${e.mark}`}>
                <span class="effect-mark" aria-hidden="true">{e.mark === "ok" ? "✓" : e.mark === "warn" ? "!" : "i"}</span><span class="visually-hidden">{t(`ui.series_mark_${e.mark}` as Key)} </span>{e.text}</li>)}</ul>}
              <p><button type="button" class="primary" disabled={!planned || clash} onClick={() => void apply()}>{clash ? t("ui.series_fix_first") : t("ui.series_apply")}</button>{" "}
                <button type="button" onClick={discard}>{t("ui.series_discard")}</button></p>
            </>}
            {note && <p class="note-line" role="status">{t("ui.done")} <button type="button" class="link" onClick={() => { const run = note.run; setNote(null); void preview("action.undo", { run_id: run }); }}>{t("ui.undo")}</button></p>}
          </section>}
          <Sessions d={d} upcoming={upcoming} gaps={gaps} from={chosen?.id ?? ""} setFrom={setFrom} preview={preview} live={live} byDate={byDate} day={day} setDay={setDay}
            moved={(s) => dirty && planned && changes.court_ids && inScope(s, scope) ? courtName(changes.court_ids.join(",")) : null} warn={(s) => warnAt.has(Date.parse(s.starts_at))} courts={courts} />
        </aside>
      </div>
    </main>
  );
}

type Field = (label: string, el: preact.JSX.Element, extra?: preact.JSX.Element | string | null) => preact.JSX.Element;
type Draft = { time: string; minutes: string; court: string; coach: string; places: string };
type Usual = { time: string; minutes: number; court: string; coach: string; places: number };

/** Basics: name, type (read-only), level band, coach (a date field) and backup. */
function Basics({ d, live, preview, draft, setDraft, usual, field }: { d: Data; live: boolean; preview: Preview; draft: Draft; setDraft: (x: Draft) => void; usual: Usual; field: Field }) {
  const p = d.program;
  const [f, setF] = useState({ name: p.name as string, tr: savedIn(p.translations, "name"), min: levelText(p.level_min), max: levelText(p.level_max), backup: (p.backup_coach_id ?? "") as string, gender: (p.gender ?? "") as string });
  const nameChanged = f.name.trim() !== p.name || f.tr !== savedIn(p.translations, "name"), levelChanged = f.min !== levelText(p.level_min) || f.max !== levelText(p.level_max);
  const save = (show: boolean, onClick: () => void) => show && <button type="button" class="small primary" onClick={onClick}>{t("ui.preview")}</button>;
  const coachName = (cid: string) => d.coaches.find((c) => c.id === cid)?.name ?? t("ui.no_coach");
  return (
    <section class="card" aria-labelledby="s-basics"><h2 id="s-basics">{t("ui.series_basics")}</h2><div class="series-grid">
      <div class="series-field">{field(t("ui.name"), <input maxLength={120} disabled={!live || !mayDo("program.set_name")} value={f.name} onInput={(e) => setF({ ...f, name: e.currentTarget.value })} />)}
        {live && mayDo("program.set_name") && <OtherLang value={f.tr} onInput={(v) => setF({ ...f, tr: v })} source={f.name} maxLength={120} />}
        {save(nameChanged && Boolean(f.name.trim()), () => preview("program.set_name", { program_id: p.id, name: f.name.trim(), translations: translationsOf({ name: f.tr }) }))}</div>
      <div class="series-field">{field(t("ui.series_type"), <select disabled><option>{t(`kind.${p.kind}` as Key)}</option></select>)}<p class="meta">{t("ui.series_type_fixed")}</p></div>
      <div class="series-field">{field(t("ui.level"), <span class="series-pair">
        <input type="number" min={0.5} max={7} step={0.25} aria-label={t("ui.from")} placeholder={t("ui.from")} disabled={!live || !mayDo("program.set_level")} value={f.min} onInput={(e) => setF({ ...f, min: e.currentTarget.value })} />
        <input type="number" min={0.5} max={7} step={0.25} aria-label={t("ui.to")} placeholder={t("ui.to")} disabled={!live || !mayDo("program.set_level")} value={f.max} onInput={(e) => setF({ ...f, max: e.currentTarget.value })} /></span>, !f.min && !f.max ? t("ui.series_every_level") : null)}
        {save(levelChanged, () => preview("program.set_level", { program_id: p.id, level_min: f.min ? Number(f.min) : null, level_max: f.max ? Number(f.max) : null }))}</div>
      <div class="series-field">{field(t("ui.series_coach_backup"), <span class="series-pair">
        <select aria-label={t("ui.coach")} class={draft.coach !== usual.coach ? "changed" : undefined} disabled={!live || !mayDo("series.edit")} value={draft.coach} onChange={(e) => setDraft({ ...draft, coach: e.currentTarget.value })}>
          <option value="">{t("ui.no_coach")}</option>{d.coaches.map((c) => <option value={c.id}>{c.name}</option>)}</select>
        <select aria-label={t("ui.series_backup")} disabled={!live || !mayDo("program.set_backup")} value={f.backup} onChange={(e) => setF({ ...f, backup: e.currentTarget.value })}>
          <option value="">{t("ui.series_no_backup")}</option>{d.coaches.map((c) => <option value={c.id}>{c.name}</option>)}</select></span>,
        draft.coach !== usual.coach ? t("ui.series_changed_was", { was: coachName(usual.coach) }) : null)}
        {save(f.backup !== (p.backup_coach_id ?? ""), () => preview("program.set_backup", { program_id: p.id, backup_coach_id: f.backup || null }))}</div>
      {live && <div class="series-field">{field(t("ui.gender"), <select disabled={!mayDo("program.set_gender")} value={f.gender} onChange={(e) => setF({ ...f, gender: e.currentTarget.value })}>
        <option value="">{t("ui.gender_any")}</option>{PROGRAM_GENDERS.map((g) => <option value={g}>{t(`gender.${g}` as Key)}</option>)}</select>)}
        {save(f.gender !== (p.gender ?? ""), () => preview("program.set_gender", { program_id: p.id, gender: f.gender || null }))}</div>}
    </div></section>
  );
}

/** Players and price: places (a date field), the minimum to run, the prices, and what the waitlist does. */
function PlayersPrice({ d, live, preview, draft, setDraft, usual, field }: { d: Data; live: boolean; preview: Preview; draft: Draft; setDraft: (x: Draft) => void; usual: Usual; field: Field }) {
  const p = d.program, waiting = d.roster.filter((r) => r.status === "waitlisted").length;
  const [f, setF] = useState({ min: p.min_players ? String(p.min_players) : "", hours: p.decide_hours ? String(p.decide_hours) : "", price: amountInput(p.price_cents), member: p.member_price_cents === null ? "" : amountInput(p.member_price_cents) });
  const minChanged = f.min !== (p.min_players ? String(p.min_players) : "") || f.hours !== (p.decide_hours ? String(p.decide_hours) : "");
  const priceChanged = f.price !== amountInput(p.price_cents) || f.member !== (p.member_price_cents === null ? "" : amountInput(p.member_price_cents));
  return (
    <section class="card" aria-labelledby="s-players"><h2 id="s-players">{t("ui.series_players")}</h2><div class="series-grid">
      {field(t(p.sign_up === "per_session" ? "ui.places_each" : "ui.series_places"), <input type="number" min={1} class={Number(draft.places) !== usual.places ? "changed" : undefined} disabled={!live || !mayDo("series.edit")} value={draft.places}
        onInput={(e) => setDraft({ ...draft, places: e.currentTarget.value })} />, Number(draft.places) !== usual.places ? t("ui.series_changed_was", { was: String(usual.places) }) : null)}
      <div class="series-field">{field(t("ui.series_runs_if"), <span class="series-pair">
        <input type="number" min={1} max={p.capacity} aria-label={t("ui.min_players")} placeholder={t("ui.series_no_minimum")} disabled={!live || !mayDo("program.set_minimum")} value={f.min} onInput={(e) => setF({ ...f, min: e.currentTarget.value })} />
        <input type="number" min={1} max={336} aria-label={t("ui.decide_hours")} placeholder={String(d.decide_hours)} disabled={!live || !mayDo("program.set_minimum")} value={f.hours} onInput={(e) => setF({ ...f, hours: e.currentTarget.value })} /></span>,
        f.min ? t("ui.series_checked_before", { hours: t("count.hours", { count: Number(f.hours) || d.decide_hours }) }) : null)}
        {minChanged && <button type="button" class="small primary" onClick={() => preview("program.set_minimum", { program_id: p.id, min_players: f.min.trim() ? Number(f.min) : null, decide_hours: f.hours.trim() ? Number(f.hours) : null })}>{t("ui.preview")}</button>}</div>
      <div class="series-field">{field(t("ui.series_price"), <span class="series-pair">
        <input inputMode="decimal" pattern={amountPattern()} title={t("ui.amount_format")} aria-label={t("ui.series_price_members")} placeholder={t("ui.series_price_members")} disabled={!live || !mayDo("program.set_prices")} value={f.member} onInput={(e) => setF({ ...f, member: e.currentTarget.value })} />
        <input inputMode="decimal" pattern={amountPattern()} title={t("ui.amount_format")} aria-label={t("ui.series_price_others")} required disabled={!live || !mayDo("program.set_prices")} value={f.price} onInput={(e) => setF({ ...f, price: e.currentTarget.value })} /></span>,
        t("ui.series_price_words", { members: f.member ? dollars(parseDollars(f.member) ?? 0, lang.value) : t("ui.series_price_plan"), others: dollars(parseDollars(f.price) ?? 0, lang.value) }))}
        {priceChanged && <><p class="meta">{d.roster.some((r) => r.status !== "cancelled") ? t("ui.member_price_note") : ""}</p><button type="button" class="small primary" onClick={() => preview("program.set_prices", { program_id: p.id, price_cents: parseDollars(f.price) ?? NaN, member_price_cents: f.member.trim() ? parseDollars(f.member) ?? NaN : null })}>{t("ui.preview")}</button></>}</div>
      {field(t("ui.waitlist"), <output>{t("ui.series_waitlist_rule")}</output>, t("count.series_waiting", { count: waiting }))}
    </div></section>
  );
}

const OPENS = [0, 24, 48, 72, 168, 336];
/** Booking rules: when sign-up opens before each date, leaving for credit (or money back) until a time before, and who
 *  can sign up. Each is enforced on the server (enrolment.join), and leaving shows what the rule gives in its preview. */
function Rules({ d, live, preview, field }: { d: Data; live: boolean; preview: Preview; field: Field }) {
  const p = d.program, may = live && mayDo("program.set_rules");
  const was = { opens: String(p.sign_up_opens_hours ?? 0), window: String(p.refund_window_hours), before: p.refund_before_window as string, inside: p.refund_inside_window as string, who: p.who_can_join as string };
  const [f, setF] = useState(was);
  const changed = (Object.keys(was) as (keyof typeof was)[]).filter((k) => f[k] !== was[k]);
  const band = p.level_min !== null && p.level_max !== null;
  const opens = [...new Set([...OPENS, Number(was.opens)])].sort((a, b) => a - b);
  const save = () => preview("program.set_rules", { program_id: p.id,
    ...(f.opens !== was.opens ? { sign_up_opens_hours: Number(f.opens) || null } : {}), ...(f.window !== was.window ? { refund_window_hours: Number(f.window) } : {}),
    ...(f.before !== was.before ? { refund_before_window: f.before } : {}), ...(f.inside !== was.inside ? { refund_inside_window: f.inside } : {}), ...(f.who !== was.who ? { who_can_join: f.who } : {}) });
  return (
    <section class="card" aria-labelledby="s-rules"><h2 id="s-rules">{t("ui.series_rules")}</h2><div class="series-grid">
      {field(t("ui.series_opens"), <select disabled={!may} value={f.opens} onChange={(e) => setF({ ...f, opens: e.currentTarget.value })}>
        {opens.map((h) => <option value={String(h)}>{h === 0 ? t("ui.series_opens_now") : h % 24 === 0 ? t("count.series_days_before", { count: h / 24 }) : t("count.series_hours_before", { count: h })}</option>)}</select>)}
      <div class="series-field">{field(t(f.before === "credit" ? "ui.series_cancel_credit" : "ui.series_cancel_money"), <span class="series-pair">
        <select aria-label={t("ui.series_leaving_gives")} disabled={!may} value={f.before} onChange={(e) => setF({ ...f, before: e.currentTarget.value })}>
          <option value="credit">{t("ui.series_gives_credit")}</option><option value="full">{t("ui.series_gives_money")}</option></select>
        <input type="number" min={0} max={720} aria-label={t("ui.series_hours_before")} disabled={!may} value={f.window} onInput={(e) => setF({ ...f, window: e.currentTarget.value })} /></span>,
        t("ui.series_up_to", { hours: f.window }))}
        {field(t("ui.series_after_that"), <select disabled={!may} value={f.inside} onChange={(e) => setF({ ...f, inside: e.currentTarget.value })}>
          <option value="none">{t("ui.series_gives_nothing")}</option><option value="credit">{t("ui.series_gives_credit")}</option><option value="full">{t("ui.series_gives_money")}</option></select>)}</div>
      <div class="series-field">{field(t("ui.series_who"), <select disabled={!may} value={f.who} onChange={(e) => setF({ ...f, who: e.currentTarget.value })}>
        <option value="anyone">{t("ui.series_who_anyone")}</option><option value="in_level" disabled={!band}>{t("ui.series_who_in_level")}</option><option value="in_level_or_coach" disabled={!band}>{t("ui.series_who_in_level_or_coach")}</option></select>)}
        {!band && <p class="meta">{t("ui.series_who_needs_band")}</p>}</div>
      {/* How people sign up: only before anyone has (clinics and socials can go date by date). */}
      {d.roster.length === 0 && live && (p.kind === "clinic" || p.kind === "social" || p.sign_up === "per_session") && mayDo("program.set_sign_up") &&
        field(t("ui.series_sign_up_how"), <span><button type="button" class="small" onClick={() => preview("program.set_sign_up", { program_id: p.id, sign_up: p.sign_up === "per_session" ? "whole_program" : "per_session" })}>
          {t(p.sign_up === "per_session" ? "ui.make_whole" : "ui.make_per_date")}</button></span>, p.sign_up === "per_session" ? t("ui.per_date_label") : null)}
    </div>
    {changed.length > 0 && <p><button type="button" class="primary" onClick={save}>{t("ui.preview")}</button> <button type="button" onClick={() => setF(was)}>{t("ui.series_discard")}</button></p>}</section>
  );
}

/** Each date with how it stands (done and how many came, today, cover pending, sign-up not open yet, skipped,
 *  cancelled), its court (before → after while a court change is previewed), and its own pages and changes. */
function Sessions({ d, upcoming, gaps, from, setFrom, preview, live, byDate, day, setDay, moved, warn, courts }: { d: Data; upcoming: Session[]; gaps: number[]; from: string; setFrom: (id: string) => void; preview: Preview; live: boolean;
  byDate: boolean; day: string | null; setDay: (id: string) => void; moved: (s: Session) => string | null; warn: (s: Session) => boolean; courts: Court[] }) {
  const p = d.program, tz = d.time_zone, now = serverNow(), at = (iso: string, o: Intl.DateTimeFormatOptions) => clubTime(iso, o, tz);
  const today = at(new Date(Number(now)).toISOString(), { year: "numeric", month: "numeric", day: "numeric" });
  const [cancelling, setCancelling] = useState<{ session: string; scope: Scope; refund: "rule" | "full" | "none"; note: string } | null>(null);
  const [adding, setAdding] = useState(false), [date, setDate] = useState({ starts: "", ends: "", courts: [] as string[], coach: "", weeks: 1 });
  const noteOf = (s: Session) => {
    if (s.status === "cancelled") return t("ui.status_cancelled");
    const start = Date.parse(s.starts_at), end = Date.parse(s.ends_at), cover = s.needs_cover ? ` · ${s.cover ? t("ui.series_cover_pending", { coach: s.cover }) : t("ui.series_cover_needed")}` : "";
    if (end <= now) return t("ui.series_done", { count: s.came || s.booked, places: s.places });
    if (at(s.starts_at, { year: "numeric", month: "numeric", day: "numeric" }) === today) return `${t(Number(at(s.starts_at, { hour: "numeric", hourCycle: "h23" })) >= 17 ? "ui.series_tonight" : "ui.series_today", { booked: s.booked, places: s.places })}${cover}`;
    if (p.sign_up_opens_hours && now < start - p.sign_up_opens_hours * 3600_000) return `${t("ui.series_opens_on", { date: at(new Date(start - p.sign_up_opens_hours * 3600_000).toISOString(), { day: "numeric", month: "short" }) })}${cover}`;
    return `${t("ui.date_roster", { booked: s.booked, places: s.places })}${cover}`;
  };
  const rows = [...d.sessions.map((s) => ({ at: Date.parse(s.starts_at), s })), ...gaps.map((g) => ({ at: g, s: null as Session | null }))].sort((a, b) => a.at - b.at);
  const short = (names: string[]) => names.join(", ");
  return (
    <section class="card" aria-labelledby="s-sessions"><h2 id="s-sessions">{t("ui.series_sessions")}</h2>
      <ul class="plain session-list">{rows.map(({ at: when, s }) => !s ? <li class="session-row session-gap"><span class="session-date">{at(new Date(Number(when)).toISOString(), { day: "numeric", month: "short" })}</span><span class="meta">{t("ui.series_skipped")}</span><span /></li>
        : <li class={`session-row${s.id === from ? " session-from" : ""}${warn(s) ? " session-clash" : ""}`}>
          {upcoming.some((u) => u.id === s.id) ? <button type="button" class="session-date link" aria-pressed={s.id === from} title={t("ui.series_from_here")} onClick={() => setFrom(s.id)}>{at(s.starts_at, { day: "numeric", month: "short" })}</button>
            : <span class="session-date">{at(s.starts_at, { day: "numeric", month: "short" })}</span>}
          <span class="meta">{noteOf(s)}</span>
          <span class="session-court">{moved(s) && moved(s) !== short(s.courts) ? `${short(s.courts)} → ${moved(s)}` : short(s.courts)}</span>
          {s.status !== "cancelled" && <span class="session-links">
            {byDate && <button type="button" class={s.id === day ? "small primary" : "small"} onClick={() => setDay(s.id)}>{t("ui.date_roster", { booked: s.booked, places: s.places })}</button>}
            {p.format && s.opens.night && <a href={`/sessions/${s.id}`}>{t("ui.open_night")}</a>}
            {s.opens.students && <a href={`/roster/session/${s.id}`}>{t("ui.students")}</a>}
            {s.opens.levels && Date.parse(s.starts_at) <= now && <a href={`/sessions/${s.id}/levels`}>{t("ui.set_levels")}</a>}
            {live && Date.parse(s.starts_at) > now && mayDo("series.cancel") && <button type="button" class="link" onClick={() => setCancelling({ session: s.id, scope: "this", refund: "rule", note: "" })}>{t("ui.cancel_date")}</button>}
          </span>}</li>)}</ul>
      {cancelling && <form class="card sheet" onSubmit={(e) => { e.preventDefault(); void preview("series.cancel", { session_id: cancelling.session, scope: cancelling.scope, refund: cancelling.refund, ...(cancelling.note.trim() ? { note: cancelling.note.trim() } : {}) }); }}>
        <label>{t("ui.scope")}<select value={cancelling.scope} onChange={(e) => setCancelling({ ...cancelling, scope: e.currentTarget.value as Scope })}>
          {(["this", "following", "all"] as const).map((k) => <option value={k}>{t(`ui.scope_${k}` as Key)}</option>)}</select></label>
        <RefundPick value={cancelling.refund} onPick={(v) => setCancelling({ ...cancelling, refund: v })} />
        <label>{t("ui.note")}<input value={cancelling.note} onInput={(e) => setCancelling({ ...cancelling, note: e.currentTarget.value })} /></label>
        <button class="primary">{t("ui.preview")}</button> <button type="button" onClick={() => setCancelling(null)}>{t("ui.back")}</button>
      </form>}
      {live && mayDo("session.add") && (!adding ? <button type="button" class="small" onClick={() => setAdding(true)}>{t("ui.add_date")}</button> : <form class="card-form" onSubmit={(e) => { e.preventDefault();
        void preview("session.add", { program_id: p.id, starts_at: clubMoment(date.starts), ends_at: clubMoment(date.ends), court_ids: date.courts, ...(date.coach ? { coach_id: date.coach } : {}), ...(date.weeks > 1 ? { weeks: date.weeks } : {}) }); }}>
        <label>{t("ui.starts")}<input type="datetime-local" required value={date.starts} onInput={(e) => setDate({ ...date, starts: e.currentTarget.value })} /></label>
        <label>{t("ui.ends")}<input type="datetime-local" required value={date.ends} onInput={(e) => setDate({ ...date, ends: e.currentTarget.value })} /></label>
        <fieldset><legend>{t("ui.courts")}</legend>{courts.map((c) => <label class="check"><input type="checkbox" checked={date.courts.includes(c.id)} onChange={(e) => setDate({ ...date, courts: e.currentTarget.checked ? [...date.courts, c.id] : date.courts.filter((x) => x !== c.id) })} /> {c.name}</label>)}</fieldset>
        {d.coaches.length > 0 && <label>{t("ui.coach")}<select value={date.coach} onChange={(e) => setDate({ ...date, coach: e.currentTarget.value })}><option value="">{t("ui.no_coach")}</option>{d.coaches.map((c) => <option value={c.id}>{c.name}</option>)}</select></label>}
        <label>{t("ui.weeks")}<input type="number" min="1" max="52" value={date.weeks} onInput={(e) => setDate({ ...date, weeks: Math.max(1, Math.min(52, Number(e.currentTarget.value) || 1)) })} /></label>
        {!date.courts.length && <p class="meta">{t("issue.court")}</p>}
        <button class="primary" disabled={!date.courts.length}>{t("ui.preview")}</button> <button type="button" onClick={() => setAdding(false)}>{t("ui.cancel")}</button>
      </form>)}
    </section>
  );
}

function RefundPick({ value, onPick }: { value: string; onPick: (v: "rule" | "full" | "none") => void }) {
  return <label>{t("ui.dates_refund_choice")}<select value={value} onChange={(e) => onPick(e.currentTarget.value as "rule" | "full" | "none")}>
    <option value="rule">{t("ui.refund_rule_dates")}</option><option value="full">{t("ui.refund_everything")}</option><option value="none">{t("ui.refund_nothing")}</option></select></label>;
}

/** The players: the roster (one date's, signed up date by date), payments at the desk, removing someone (its refund
 *  rule shown, changed only with a reason), the waitlist and giving a place, signing up for dates, and who left. */
function Roster({ d, preview, day }: { d: Data; preview: Preview; day: string | null }) {
  const p = d.program, id = p.id, money = (c: number) => dollars(c, lang.value);
  const [removing, setRemoving] = useState<Person | null>(null), [reason, setReason] = useState("late_cancel");
  const [paying, setPaying] = useState<Person | null>(null);
  const [override, setOverride] = useState(false), [outcome, setOutcome] = useState("full"), [amount, setAmount] = useState(0), [why, setWhy] = useState("");
  const [search, setSearch] = useState(""), [found, setFound] = useState<{ id: string; display_name: string }[]>([]), [compNote, setCompNote] = useState("");
  const [findError, setFindError] = useState<string | null>(null);
  const byDate = p.sign_up === "per_session";
  const shown = byDate ? (day ?? d.sessions.find((s) => s.status !== "cancelled" && new Date(s.starts_at) > new Date(serverNow()))?.id ?? d.sessions[0]?.id ?? null) : null;
  const roster = byDate ? d.roster.filter((r) => r.session_id === shown) : d.roster;
  const onDate = shown ? { session_id: shown } : {};
  const booked = roster.filter((r) => r.status === "booked"), waiting = roster.filter((r) => r.status === "waitlisted"), gone = roster.filter((r) => r.status === "cancelled");
  const find = (q: string) => { setSearch(q); setFindError(null); if (q.length <= 1) { setFound([]); return; }
    api<{ id: string; display_name: string }[]>(`/staff/people?q=${encodeURIComponent(q)}`).then(setFound).catch((e) => { setFound([]); setFindError(e instanceof Error ? e.message : String(e)); }); };
  const remove = (e: Event) => { e.preventDefault(); void preview("enrolment.remove", { enrolment_id: removing!.id, reason, ...(override ? { refund: { outcome, cents: fromMajor(amount), note: why } } : {}) }); };
  const when = (iso: string) => clubTime(iso, { dateStyle: "medium", timeStyle: "short" }, d.time_zone);
  return (
    <section class="card" aria-labelledby="s-roster">
      <h2 id="s-roster">{t("ui.roster")}{byDate && shown ? `: ${when(d.sessions.find((s) => s.id === shown)!.starts_at)}` : ""} <span class="meta">{t("ui.places_taken", { booked: booked.length, capacity: byDate ? d.sessions.find((s) => s.id === shown)?.places ?? p.capacity : p.capacity })}</span></h2>
      <ul class="plain">{booked.map((r) => (
        <li class="row"><div><a href={`/people/${r.person_id}/level`}>{r.display_name}</a>{r.level && <span class="meta"> · {t("ui.level")} {r.level}</span>}
          {d.money && <span class="meta"> · {r.paid_by === "comp" ? t("ui.comped", { note: r.comp_note ?? "" }) : r.price_basis === "included" ? t("ui.included_place") : r.paid_cents! > 0 ? t("ui.paid", { amount: money(r.paid_cents!) }) : t("ui.unpaid")}</span>}</div>
          <span>{d.money && r.paid_by !== "comp" && r.price_cents! > r.paid_cents! && mayDo("enrolment.record_payment") && <><button class="small" onClick={() => { setPaying(r); setRemoving(null); }}>{t("ui.record_payment")}</button>{" "}</>}
          {mayDo("enrolment.remove") && <button class="small" onClick={() => { setRemoving(r); setPaying(null); setOverride(false); setReason("late_cancel"); }}>{t("ui.remove")}</button>}</span></li>))}</ul>
      {paying && <div class="card sheet"><p><strong>{paying.display_name}</strong></p>
        <DeskPay key={paying.id} owed={paying.price_cents! - paying.paid_cents!} label={t("ui.place_owed", { amount: money(paying.price_cents! - paying.paid_cents!) })} onCancel={() => setPaying(null)}
          send={(cents, method) => { const e = paying.id; setPaying(null); void preview("enrolment.record_payment", { enrolment_id: e, cents, method }); }} /></div>}
      {removing && <form class="card sheet" onSubmit={remove}>
        <p><strong>{removing.display_name}</strong></p>
        <label>{t("ui.reason")}<select value={reason} onChange={(e) => setReason(e.currentTarget.value)}>{["late_cancel", "no_show", "found_sub", "club", "other"].map((k) => <option value={k}>{t(`reason.${k}` as Key)}</option>)}</select></label>
        <label class="check"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.currentTarget.checked)} /> {t("ui.change_refund")}</label>
        {override && <>
          <label>{t("ui.refund")}<select value={outcome} onChange={(e) => setOutcome(e.currentTarget.value)}>{["none", "full", "partial", "credit"].map((k) => <option value={k}>{t(`ui.outcome_${k}` as Key)}</option>)}</select></label>
          {outcome === "partial" && <label>{t("ui.amount")}<input type="number" min="0" step={amountStep()} value={amount} onInput={(e) => setAmount(Number(e.currentTarget.value))} /></label>}
          <label>{t("ui.note")}<input required value={why} onInput={(e) => setWhy(e.currentTarget.value)} /></label>
        </>}
        <button class="primary">{t("ui.preview")}</button> <button type="button" onClick={() => setRemoving(null)}>{t("ui.cancel")}</button>
      </form>}
      {waiting.length > 0 && <><h3>{t("ui.waitlist")}</h3><ol>{waiting.map((r) => <li>{r.display_name}{r.offer_expires_at && <span class="meta"> · {t("ui.offer_until", { time: shortTime(r.offer_expires_at) })}</span>}
        {mayDo("enrolment.comp") && <>{" "}<button class="small" onClick={() => preview("enrolment.comp", { program_id: id, person_id: r.person_id, note: compNote.trim() || t("ui.comp_waitlist_note"), ...onDate })}>{t("ui.give_place_now")}</button></>}</li>)}</ol></>}
      {byDate && p.status === "published" && mayDo("enrolment.join_dates") && <SignUpDates programId={id} sessions={d.sessions} when={when} preview={preview} />}
      {mayDo("enrolment.comp") && <>
        <h3>{t(byDate ? "ui.give_place_date" : "ui.comp")}</h3>
        <input placeholder={t("ui.search_person")} aria-label={t("ui.search_person")} value={search} onInput={(e) => find(e.currentTarget.value)} />
        <input placeholder={t("ui.note")} aria-label={t("ui.note")} value={compNote} onInput={(e) => setCompNote(e.currentTarget.value)} />
        {findError && <p class="error" role="alert">{findError}</p>}
        <ul class="plain">{found.map((f) => <li><button class="small" disabled={!compNote.trim()} onClick={() => preview("enrolment.comp", { program_id: id, person_id: f.id, note: compNote, ...onDate })}>{f.display_name}</button></li>)}</ul>
      </>}
      {gone.length > 0 && <><h3>{t("ui.gone")}</h3><ul class="plain">{gone.map((r) => <li class="meta">{[r.display_name, r.left_reason ? t(`reason.${r.left_reason}` as Key) : "",
        r.refund_outcome ? `${t(`ui.outcome_${r.refund_outcome}` as Key)}${r.refund_cents ? ` ${money(r.refund_cents)}` : ""}` : ""].filter(Boolean).join(" · ")}</li>)}</ul></>}
    </section>
  );
}

/** Signed up date by date: the desk signs a member up for one or several dates in one go. A date with room is a place,
 *  a full one the waitlist; the member pays what's owed by card in the app, and hears once with every date and the
 *  amount. A place at no charge is "give a place" above. */
function SignUpDates({ programId, sessions, when, preview }: { programId: string; sessions: Data["sessions"]; when: (iso: string) => string; preview: Preview }) {
  const [q, setQ] = useState(""), [found, setFound] = useState<{ id: string; display_name: string }[]>([]);
  const [who, setWho] = useState<{ id: string; display_name: string } | null>(null), [picked, setPicked] = useState<string[]>([]), [findError, setFindError] = useState<string | null>(null);
  const ahead = sessions.filter((s) => s.status !== "cancelled" && new Date(s.starts_at) > new Date(serverNow()));
  const find = (v: string) => { setQ(v); setFindError(null); if (v.length <= 1) { setFound([]); return; }
    api<{ id: string; display_name: string }[]>(`/staff/people?q=${encodeURIComponent(v)}`).then(setFound).catch((e) => { setFound([]); setFindError(e instanceof Error ? e.message : String(e)); }); };
  if (!ahead.length) return null;
  return (
    <form class="card-form" onSubmit={(e) => { e.preventDefault(); void preview("enrolment.join_dates", { program_id: programId, person_id: who!.id, session_ids: picked }); }}>
      <h3>{t("ui.desk_sign_up_dates")}</h3>
      {who ? <p>{who.display_name} <button type="button" class="link" onClick={() => setWho(null)}>{t("ui.change")}</button></p> : <>
        <label>{t("ui.search_person")}<input type="search" value={q} onInput={(e) => find(e.currentTarget.value)} /></label>
        {findError && <p class="error" role="alert">{findError}</p>}
        {found.length > 0 && <ul class="plain">{found.slice(0, 6).map((f) => <li class="row"><span>{f.display_name}</span>
          <button type="button" class="small" onClick={() => { setWho(f); setFound([]); setQ(""); }}>{t("ui.choose")}</button></li>)}</ul>}
      </>}
      <fieldset><legend>{t("ui.dates")}</legend>{ahead.map((s) => <label class="check"><input type="checkbox" checked={picked.includes(s.id)}
        onChange={(e) => setPicked(e.currentTarget.checked ? [...picked, s.id] : picked.filter((x) => x !== s.id))} /> {when(s.starts_at)} · {t("ui.date_roster", { booked: s.booked, places: s.places })}</label>)}</fieldset>
      <p class="meta">{t("ui.desk_sign_up_dates_hint")}</p>
      <button class="primary" disabled={!who || !picked.length}>{t("ui.preview")}</button>
    </form>
  );
}
