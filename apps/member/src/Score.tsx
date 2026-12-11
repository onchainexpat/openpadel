// Add the score: one court's game on a screen of its own (the "Add the score" board). The teams as the booking has
// them (or the fair ones to start from, with a partner to pick), the games of each set tapped rather than typed, then
// both teams confirming with each player's answer, the rule for when it locks, and once it counts each player's level
// move (or "Level hidden", as that player chose). The court camera's card comes from its plugin when it has one for
// this game. Loaded only when opened, so none of it is on the first screen.
import { useEffect, useState } from "preact/hooks";
import { api, ApiError, Icon, lang, me, PluginCards, Skeleton, t, usePluginCards, usePreview } from "@kumi/ui";
import { formatLocale } from "@kumi/i18n/format";
import { moveOf } from "./level_moves.ts";
import "./score.css";

type Answer = "confirmed" | "confirm_below" | "waiting" | "disputed" | "no_answer";
type S = {
  booking_id: string; court: string; start: string; time_zone: string; rated: boolean; cancelled: boolean; played: boolean; set_aside: boolean;
  can_enter: boolean; enter_until: string; enter_days: number; four: { person_id: string; name: string }[]; teams: { set: boolean; a: string[]; b: string[] } | null;
  result: null | {
    id: string; status: "awaiting_confirmation" | "confirmed" | "disputed"; sets: { a: number; b: number }[]; a: string[]; b: string[]; entered_by: string | null; my_side: "a" | "b" | null;
    people: { person_id: string; name: string; side: "a" | "b"; state: Answer }[]; confirm_by: string | null; editable_until: string | null; dispute_until: string | null;
    can_confirm: boolean; can_correct: boolean; can_dispute: boolean; decided: { outcome: "kept" | "corrected" | "set_aside"; note: string | null } | null;
    levels: { person_id: string; name: string; hidden: boolean; before: number | null; after: number | null }[] | null; why: string | null;
  };
};
type Sets = [number | null, number | null][];
const GAMES = [0, 1, 2, 3, 4, 5, 6, 7];
/** Most sets a score can have (results.ts takes up to five); three to start with. */
const MAX_SETS = 5;

const fmt = (s: S, at: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(formatLocale(lang.value), { timeZone: s.time_zone, ...o }).format(new Date(at));
const until = (s: S, at: string) => fmt(s, at, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** The games of each set, by tapping: a row of 0 to 7 for each team. */
function Taps({ sets, setSets, us, them }: { sets: Sets; setSets: (x: Sets) => void; us: string; them: string }) {
  const put = (k: number, side: 0 | 1, n: number) => setSets(sets.map((x, j) => (j === k ? (side === 0 ? [n, x[1]] : [x[0], n]) : x)) as Sets);
  return <>
    {sets.map((x, k) => <fieldset class="score-set">
      <legend>{t("ui.set_n", { n: k + 1 })}{k >= 3 && <button type="button" class="link" onClick={() => setSets(sets.filter((_, j) => j !== k))}>{t("ui.score_remove_set", { n: k + 1 })}</button>}</legend>
      {([0, 1] as const).map((side) => <div class="score-team">
        <span class="score-team-name">{side === 0 ? us : them}</span>
        <div class="seg-buttons score-taps" role="group" aria-label={`${t("ui.set_n", { n: k + 1 })}, ${side === 0 ? us : them}`}>
          {GAMES.map((n) => <button type="button" class={x[side] === n ? "on" : undefined} aria-pressed={x[side] === n}
            aria-label={t("ui.score_games_aria", { n: k + 1, team: side === 0 ? us : them, games: n })} onClick={() => put(k, side, n)}>{n}</button>)}
        </div>
      </div>)}
    </fieldset>)}
    {sets.length < MAX_SETS && <p><button type="button" class="small" onClick={() => setSets([...sets, [null, null]])}><Icon name="plus" />{t("ui.score_add_set")}</button></p>}
  </>;
}
const filled = (sets: Sets) => sets.filter((x): x is [number, number] => x[0] !== null && x[1] !== null).map(([us, them]) => ({ us, them }));
const fresh = (): Sets => [[null, null], [null, null], [null, null]];

export function ScorePage({ id }: { id: string }) {
  const pid = me.value!.person.id;
  const [s, setS] = useState<S | null>(null), [error, setError] = useState<string | null>(null);
  const [partner, setPartner] = useState(""), [sets, setSets] = useState<Sets>(fresh()), [fixing, setFixing] = useState(false);
  const [disputing, setDisputing] = useState(false), [note, setNote] = useState("");
  const load = () => api<S>(`/matches/${id}/score`).then((x) => {
    setS(x); setFixing(false); setDisputing(false); setNote("");
    // The teams to start from: my partner as the booking (or the fair suggestion) has them.
    const mine = x.teams?.a.includes(pid) ? x.teams.a : x.teams?.b.includes(pid) ? x.teams.b : null;
    setPartner(mine?.find((p) => p !== pid) ?? "");
  }).catch((e) => setError(e instanceof ApiError ? e.message : String(e)));
  const { preview, sheet } = usePreview(() => void load());
  useEffect(() => { void load(); }, [id, lang.value]);
  // The court camera's card (its plugin), on this game's page as on the match's: its players and organiser only.
  const cards = usePluginCards(s ? `/matches/${id}/cards` : null);
  if (error) return <main class="card"><p class="error">{error}</p></main>;
  if (!s) return <Skeleton />;
  const r = s.result, nameOf = (p: string) => s.four.find((x) => x.person_id === p)?.name ?? r?.people.find((x) => x.person_id === p)?.name ?? "";
  const team = (ids: string[]) => ids.includes(pid) ? t("ui.team_you_and", { name: nameOf(ids.find((x) => x !== pid) ?? "") }) : t("ui.team_pair", { a: nameOf(ids[0] ?? ""), b: nameOf(ids[1] ?? "") });
  const line = t("ui.score_line", { when: fmt(s, s.start, { weekday: "short", day: "numeric", month: "short" }), court: s.court, counts: t(s.rated ? "ui.score_counts_rated" : "ui.score_counts_friendly") });
  // Entering: my team and theirs, from the partner picked.
  const others = s.four.filter((p) => p.person_id !== pid).map((p) => p.person_id);
  const myTeam = partner ? [pid, partner] : [pid], theirTeam = others.filter((p) => p !== partner);
  const entering = !r && s.can_enter, editing = entering || fixing;
  const ready = filled(sets).length > 0 && (fixing || Boolean(partner));
  const bar = editing || (r && (r.can_confirm || r.can_dispute || r.can_correct) && !disputing);
  return (
    <main class={bar ? "has-bar score-page" : "score-page"}>
      <p><a href={`/match/${s.booking_id}`}>{t("ui.back")}</a></p>
      <h1>{t("ui.score_title")}</h1>
      {sheet}
      <section class="card" aria-label={t("ui.score")}>
        <p class="meta">{line}</p>
        {s.cancelled ? <p class="meta">{t("ui.score_cancelled")}</p>
          : !r && !s.can_enter ? <p class="meta">{!s.played ? t("ui.score_not_played") : s.four.length !== 4 ? t("ui.score_need_four") : !s.four.some((p) => p.person_id === pid) ? t("ui.score_players_only") : t("ui.score_too_late", { count: s.enter_days })}</p>
          : editing ? <>
            {s.set_aside && !r && <p class="meta">{t("ui.score_set_aside_before")}</p>}
            {entering && !s.teams?.set && <>
              <p class="meta">{t(s.teams ? "ui.score_teams_suggested" : "ui.score_partner")}</p>
              <div class="chips" role="radiogroup" aria-label={t("ui.score_partner")}>{s.four.filter((p) => p.person_id !== pid).map((p) =>
                <button type="button" role="radio" class={partner === p.person_id ? "chip on" : "chip"} aria-checked={partner === p.person_id} onClick={() => setPartner(p.person_id)}>{p.name}</button>)}</div>
            </>}
            {fixing && <p class="meta">{t("ui.score_fix_help")}</p>}
            {(fixing || partner) && <Taps sets={sets} setSets={setSets} us={fixing ? team(r!.a) : team(myTeam)} them={fixing ? team(r!.b) : team(theirTeam)} />}
          </>
          : r && <table class="score-grid">
            <thead><tr><th scope="col"><span class="visually-hidden">{t("ui.score")}</span></th><th scope="col">{team(r.a)}</th><th scope="col">{team(r.b)}</th></tr></thead>
            <tbody>{r.sets.map((x, k) => <tr><th scope="row">{t("ui.set_n", { n: k + 1 })}</th><td class={x.a > x.b ? "won" : undefined}>{x.a}</td><td class={x.b > x.a ? "won" : undefined}>{x.b}</td></tr>)}</tbody>
          </table>}
      </section>
      {r && <Answers s={s} pid={pid} />}
      {r && <Levels s={s} pid={pid} />}
      <PluginCards cards={cards} />
      {disputing && r?.can_dispute && <section class="card card-form">
        <label>{t("ui.dispute_why")}<textarea maxLength={300} value={note} onInput={(e) => setNote(e.currentTarget.value)} /></label>
        <p><button class="primary" disabled={note.trim().length < 3} onClick={() => preview("result.dispute", { game_id: r.id, person_id: pid, note: note.trim() })}>{t("ui.preview")}</button>{" "}
          <button onClick={() => setDisputing(false)}>{t("ui.cancel")}</button></p>
      </section>}
      {bar && <div class="book-bar score-bar">
        {entering && <button class="primary" disabled={!ready} onClick={() => preview("result.enter", { booking_id: s.booking_id, person_id: pid, partner_id: partner, sets: filled(sets) })}>{t("ui.score_enter")}</button>}
        {fixing && <><button class="primary" disabled={!ready} onClick={() => preview("result.fix", { game_id: r!.id, person_id: pid, sets: filled(sets) })}>{t("ui.preview")}</button>
          <button onClick={() => setFixing(false)}>{t("ui.score_fix_keep")}</button></>}
        {!editing && r && <>
          {r.can_confirm && <button class="primary" onClick={() => preview("result.confirm", { game_id: r.id, person_id: pid })}>{t("ui.score_confirm")}</button>}
          {r.can_correct && <button class="primary" onClick={() => { setSets(r.sets.map((x) => [x.a, x.b]) as Sets); setFixing(true); }}>{t("ui.score_fix")}</button>}
          {r.can_dispute && <button onClick={() => setDisputing(true)}>{t("ui.score_not_what_happened")}</button>}
        </>}
      </div>}
    </main>
  );
}

/** Both teams confirm: each of the four with where they stand, and the rule for when it locks (the real times). */
function Answers({ s, pid }: { s: S; pid: string }) {
  const r = s.result!;
  const rule = r.status === "disputed" ? t("ui.score_disputed")
    : r.status === "awaiting_confirmation" ? (r.my_side === "a" ? t("ui.score_rule_fix", { time: until(s, r.confirm_by!) }) : t("ui.score_rule_answer", { time: until(s, r.confirm_by!) }))
    : r.decided ? (r.decided.outcome === "corrected" ? t("ui.score_decided_corrected", { score: r.sets.map((x) => `${x.a}-${x.b}`).join(" ") }) : t(r.decided.outcome === "kept" ? "ui.score_decided_kept" : "ui.score_decided_set_aside"))
    : r.dispute_until ? t(r.people.some((p) => p.state === "no_answer") ? "ui.score_rule_auto" : "ui.score_rule_locked", { time: until(s, r.dispute_until) })
    : t("ui.score_rule_final");
  return (
    <section class="card" aria-labelledby="confirm-title">
      <h2 id="confirm-title">{t("ui.both_confirm")}</h2>
      <ul class="plain score-answers">{r.people.map((p) => <li class="row"><span>{p.person_id === pid ? t("ui.answer_you") : p.name}</span>
        <span class={`tag${p.state === "confirmed" || p.state === "no_answer" ? " on" : p.state === "disputed" ? " warn" : ""}`}>{t(`ui.answer_${p.state}`)}</span></li>)}</ul>
      <p class="meta">{rule}</p>
      {r.decided?.note && <p class="meta">{t("ui.score_club_said", { note: r.decided.note })}</p>}
    </section>
  );
}

/** Levels after it counts: each player's move from the level events this game made, or "Level hidden"; and why mine moved. */
function Levels({ s, pid }: { s: S; pid: string }) {
  const r = s.result!;
  if (!s.rated) return r.status === "confirmed" ? <p class="card meta">{t("ui.levels_after_friendly")}</p> : null;
  if (!r.levels) return r.status === "awaiting_confirmation" ? <p class="card meta">{t("ui.levels_after_wait")}</p> : null;
  return (
    <section class="card" aria-labelledby="levels-title">
      <h2 id="levels-title">{t("ui.levels_after")}</h2>
      <ul class="plain level-moves">{r.levels.map((l) => {
        const name = l.person_id === pid ? t("ui.answer_you") : l.name;
        if (l.hidden || l.after === null) return <li><span>{name}</span><span class="meta">{t("ui.level_hidden")}</span></li>;
        const mv = l.before === null ? null : moveOf({ kind: "game", level_before: l.before.toFixed(2), level_after: l.after.toFixed(2) });
        return <li aria-label={t("ui.level_move_aria", { name, before: l.before?.toFixed(2) ?? "", after: l.after.toFixed(2) })}>
          <span class="level-why">{name} <span class="meta">{l.before !== null ? `${l.before.toFixed(2)} → ${l.after.toFixed(2)}` : l.after.toFixed(2)}</span></span>
          {mv && mv.kind !== "floor" && <span class={`level-move ${mv.kind}`}>{mv.text}</span>}</li>;
      })}</ul>
      {r.why && <p class="meta">{r.why}</p>}
    </section>
  );
}
