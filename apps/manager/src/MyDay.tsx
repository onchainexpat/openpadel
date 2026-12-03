// A coach's day (the CoachToday board), their first page: what's on now or next with its players, one tap each to say
// who's here, the rest of today, a date they're asked to cover, the level check after class, and time off and Ask at
// the foot. Read from /staff/my-day (core coach_day.ts). Saying who's here is attendance.mark like everywhere, so it
// previews first and the note after it has Undo, the same as the desk's check-in on Today. The two weeks ahead stay on
// My schedule, linked from here.
import { useEffect, useState } from "preact/hooks";
import { api, clubTime, lang, mayDo, me, serverNow, Skeleton, t, usePreview, type ApiError } from "@kumi/ui";
import { hereCount, markAll, markOne, minutesFrom, payNote, type DayPlayer } from "./my_day.ts";

type Item = { kind: "lesson" | "session"; id: string; start: string; end: string; title: string; program_kind: string | null; courts: string[]; players: number; level: string | null; program_id: string | null };
type Card = Item & { marking: { open: boolean; until: string }; players: DayPlayer[] };
type Ask = { session_id: string; program_id: string; title: string; start: string; end: string; courts: string[]; players: number; coach: string | null; why_words: string };
type Day = { time_zone: string; now: string; current: Card | null; later: Item[]; cover: Ask[]; level_check: { session_id: string; title: string } | null; no_show_minutes: number | null };

export function MyDay() {
  const [d, setD] = useState<Day | null>(null), [error, setError] = useState<string | null>(null), [ask, setAsk] = useState(false);
  const load = () => api<Day>("/staff/my-day").then((x) => { setD(x); setError(null); }).catch((e: ApiError) => setError(e.message));
  const { preview, sheet } = usePreview(() => { void load(); });
  useEffect(() => {
    void load();
    const id = setInterval(load, 60_000);
    return () => clearInterval(id);
  }, [lang.value]);
  // Ask at the foot only when the club's assistant is on for this person (as the menu's own button).
  useEffect(() => { api<{ on: boolean; turned_off: boolean }>("/assistant?app=staff").then((s) => setAsk(s.on && !s.turned_off)).catch(() => setAsk(false)); }, []);
  if (error && !d) return <main class="card"><p class="error" role="alert">{error}</p></main>;
  if (!d) return <Skeleton />;
  const at = (iso: string, o: Intl.DateTimeFormatOptions) => clubTime(iso, o, d.time_zone);
  const clock = (iso: string) => at(iso, { hour: "numeric", minute: "2-digit" });
  const c = d.current;
  return (
    <main class="my-day">
      <div class="page-head"><h1>{t("ui.my_day")}</h1><span class="meta num">{clock(d.now)}</span></div>
      <p class="meta">{[me.value?.person.display_name, at(d.now, { weekday: "short", day: "numeric", month: "short" })].filter(Boolean).join(" · ")}</p>
      {sheet}
      {c ? <NowCard c={c} now={d.now} clock={clock} rule={d.no_show_minutes} preview={preview} /> : <section class="card"><p>{t("ui.my_day_nothing")}</p></section>}
      {(d.later.length > 0 || d.cover.length > 0) && <section class="card" aria-labelledby="my-day-later">
        <h2 id="my-day-later">{t("ui.my_day_later")}</h2>
        <ul class="plain day-later">
          {[...d.later.map((x) => ({ at: x.start, el: <LaterRow x={x} clock={clock} /> })), ...d.cover.map((x) => ({ at: x.start, el: <CoverRow x={x} clock={clock} /> }))]
            .sort((a, b) => a.at.localeCompare(b.at)).map((r) => r.el)}
        </ul>
      </section>}
      {d.level_check && mayDo("level.set_session") && <p><a class="button" href={`/sessions/${d.level_check.session_id}/levels`}>{t("ui.my_day_level_check")}</a>
        <span class="meta"> {d.level_check.title}</span></p>}
      <p><a href="/schedule">{t("ui.my_day_two_weeks")}</a></p>
      <Foot ask={ask} preview={preview} />
    </main>
  );
}

/** Now or next: when (starts in, started ago), what and where, and its players, each with Check in (or Here, to take it
 *  back) once attendance opens at the start, and All here for the rest. */
function NowCard({ c, now, clock, rule, preview }: { c: Card; now: string; clock: (iso: string) => string; rule: number | null; preview: (a: string, i: unknown) => Promise<void> }) {
  const mins = minutesFrom(c.start, serverNow() || Date.parse(now));
  const when = mins > 0 ? (mins < 60 ? t("count.starts_in", { count: mins }) : t("ui.starts_at", { time: clock(c.start) })) : t("count.started_ago", { count: -mins });
  const here = hereCount(c.players), all = c.players.length > 0 && here === c.players.length, rest = markAll(c);
  const where = [c.courts.join(", "), c.level, t("count.players", { count: c.players.length })].filter(Boolean).join(" · ");
  return (
    <section class="card now-card" aria-labelledby="now-card-title">
      <p class="now-when"><strong>{when}</strong></p>
      <h2 id="now-card-title">{t("ui.my_day_time", { from: clock(c.start), to: clock(c.end) })} · {c.kind === "lesson" ? t("ui.my_day_lesson", { players: c.title }) : c.title}</h2>
      <p class="meta">{where}</p>
      {c.marking.open && rest && <p><button type="button" class="primary small" onClick={() => preview("attendance.mark", rest)}>{t("ui.all_here")}</button></p>}
      {!c.marking.open && c.players.length > 0 && <p class="meta">{t("ui.my_day_check_in_opens", { time: clock(c.start) })}</p>}
      {!c.players.length ? <p class="meta">{t("ui.no_players_session")}</p> : <ul class="plain day-roster">{c.players.map((p) => {
        const note = [payNote(p, t), p.desk_in ? t("ui.my_day_desk_in") : null, p.first ? t("ui.my_day_first") : null,
          p.level_check ? (p.level ? t("ui.my_day_level_check_one", { level: p.level }) : t("ui.my_day_no_level")) : null].filter(Boolean).join(" · ");
        const on = p.came === true;
        return <li class="row">
          <span><strong>{p.name}</strong>{note && <><br /><span class={`meta${p.pay?.how === "unpaid" ? " owed" : ""}`}>{note}</span></>}</span>
          {c.marking.open && <button type="button" class={`small${on ? " checked" : ""}`} aria-pressed={on} aria-label={on ? t("ui.my_day_here_undo", { name: p.name }) : t("ui.my_day_check_in_one", { name: p.name })}
            onClick={() => preview("attendance.mark", markOne(c, p.person_id, !on))}>{on ? t("ui.my_day_here") : t("ui.check_in")}</button>}
        </li>; })}</ul>}
      {c.players.length > 0 && <p class="meta" role="status">{t("count.here_of", { count: here, total: c.players.length })}{" "}
        {all ? t("ui.my_day_all_in") : rule !== null ? t("count.no_show_rule_note", { count: rule }) : ""}</p>}
    </section>
  );
}

function LaterRow({ x, clock }: { x: Item; clock: (iso: string) => string }) {
  const minutes = Math.round((Date.parse(x.end) - Date.parse(x.start)) / 60_000);
  const what = x.kind === "lesson" ? t("ui.my_day_lesson", { players: x.title }) : x.title;
  return <li class="row"><span class="meta num day-time">{clock(x.start)}</span>
    <span class="day-body"><strong>{x.kind === "session" && x.program_id ? <a href={`/programs/${x.program_id}`}>{what}</a> : what}</strong>
      <span class="meta">{[x.courts.join(", "), t("ui.minutes_short", { count: minutes }), x.level, x.kind === "session" ? t("count.players", { count: x.players }) : null].filter(Boolean).join(" · ")}</span></span>
    <a class="button small" href={`/roster/${x.kind}/${x.id}`}>{t("ui.students")}</a></li>;
}

/** A date today they're the first one suggested to cover: theirs if a manager says yes. */
function CoverRow({ x, clock }: { x: Ask; clock: (iso: string) => string }) {
  return <li class="row cover-ask"><span class="meta num day-time">{clock(x.start)}</span>
    <span class="day-body"><strong>{x.title}</strong><span class="pill pill-attention">{t("ui.my_day_cover_if")}</span>
      <span class="meta">{[x.courts.join(", "), t("count.players", { count: x.players })].filter(Boolean).join(" · ")}. {x.why_words}. {t("ui.my_day_cover_suggested")}</span></span></li>;
}

/** Time off (asked for: it waits for a yes from the desk or a manager) and Ask, when the assistant is on. */
function Foot({ ask, preview }: { ask: boolean; preview: (a: string, i: unknown) => Promise<void> }) {
  const [off, setOff] = useState<{ from: string; to: string; note: string } | null>(null);
  const id = me.value?.person.id ?? "";
  return <>
    {off && <form class="card card-form" onSubmit={(e) => { e.preventDefault(); void preview("coach.time_off_request", { person_id: id, from: off.from, to: off.to || off.from, ...(off.note.trim() ? { note: off.note.trim() } : {}) }); }}>
      <h2>{t("ui.time_off")}</h2>
      <p class="meta">{t("ui.my_day_time_off_help")}</p>
      <div class="court-row"><label>{t("ui.from")}<input type="date" required value={off.from} onInput={(e) => setOff({ ...off, from: e.currentTarget.value })} /></label>
        <label>{t("ui.to")}<input type="date" value={off.to} onInput={(e) => setOff({ ...off, to: e.currentTarget.value })} /></label></div>
      <label>{t("ui.note")}<input value={off.note} maxLength={200} onInput={(e) => setOff({ ...off, note: e.currentTarget.value })} /></label>
      <p><button class="primary">{t("ui.preview")}</button> <button type="button" onClick={() => setOff(null)}>{t("ui.cancel")}</button></p>
    </form>}
    <div class="day-foot">
      {mayDo("coach.time_off_request") && <button type="button" onClick={() => setOff(off ? null : { from: "", to: "", note: "" })} aria-expanded={Boolean(off)}>{t("ui.time_off")}</button>}
      {ask && <button type="button" onClick={() => dispatchEvent(new Event("kumi:ask"))} aria-haspopup="dialog">{t("ui.assistant_title")}</button>}
    </div>
  </>;
}
