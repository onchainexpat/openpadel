// Usage: the club's monthly meter (core's usage.ts and usage_page.ts): what AI, texts and email cost this month against
// the cap the owner sets, the rest of the month at this pace, each day (from when days were recorded), AI by what used
// it, what costs the club nothing, notes worth a look, the cap itself, where the AI runs, and the months before.
// Owners and managers see it; the owner changes the cap (a manager's change goes to the owner to approve), through
// the preview like everything else. openPadel bills nothing itself: there are no invoices or card here.
import { useEffect, useState } from "preact/hooks";
import { Skeleton, api, lang, me, t, usePreview, clubTime } from "@kumi/ui";
import { fromMajor, plainAmount, formatLocale, money, clubFormat } from "@kumi/i18n/format";
import { DayBars, Meter } from "./charts.tsx";

type Kind = "ai_decisions" | "ai_drafts" | "ai_assistant" | "texts" | "email";
type Line = { count: number; input_tokens: number; output_tokens: number; segments: number; cents: number };
type DayLine = { kind: Kind; agent: "" | "staff" | "member"; count: number; segments: number; cents: number };
type Agent = "decisions" | "drafts" | "assistant_staff" | "assistant_member" | "assistant_earlier";
type Note = { kind: "fact_wanted"; question_id: string; text: string; askers: number } | { kind: "turn_limit"; person_id: string; name: string; days: number; limit: number };
type U = { month: string; cap_cents: number; over_cents: number; limit_cents: number; alert_percent: number; spent_cents: number; share: number | null; state: "ok" | "near" | "over" | "paused"; resets: string;
  kinds: Record<Kind, Line>; history: { month: string; cents: number; kinds: Record<Kind, number> }[];
  today: string; days_in_month: number; day_of_month: number; days_from: string; days: { day: string; recorded: boolean; partial: boolean; today: boolean; cents: number | null; lines: DayLine[] }[];
  pace: { basis: "recent" | "month"; days: number; cents_per_day: number }; projection_cents: number; alert_cents: number; passed_alert_on: string | null;
  alert_on: string | null; cap_on: string | null; limit_on: string | null; last_month: string;
  ai: { agent: Agent; count: number; cents: number; each_cents: number | null; last_cents: number | null; last_count: number | null }[];
  facts: { asked: number; answered: number }; notes: Note[]; last_set: { by: string | null; at: string } | null };
type Src = "server" | "app" | null;
type Page = { usage: U | null; hosted: boolean; turns_per_hour: number; ai_keys: { anthropic: Src; typesafe: Src } };
const KINDS: Kind[] = ["ai_decisions", "ai_drafts", "ai_assistant", "texts", "email"];

export function Usage() {
  const [d, setD] = useState<Page | null>(null), [picked, setPicked] = useState<number | null>(null), [view, setView] = useState<"charts" | "tables">("charts");
  const load = () => api<Page>("/staff/usage").then(setD);
  const { preview, sheet } = usePreview(load);
  useEffect(() => { load(); }, [lang.value]);
  // "Ask about the club's usage" opens the assistant with the words, when the club has it on.
  const [askOn, setAskOn] = useState(false), [askText, setAskText] = useState("");
  useEffect(() => { api<{ on: boolean; turned_off: boolean }>("/assistant?app=staff").then((x) => setAskOn(x.on && !x.turned_off)).catch(() => setAskOn(false)); }, []);
  if (!d?.usage) return <Skeleton />;
  const u = d.usage, l = lang.value === "es" ? "es" : "en", loc = formatLocale(lang.value);
  const usd = (cents: number) => money(Math.round(cents), l, "USD"), cents2 = (c: number) => money(c, l, "USD");   // the meter is in US dollars
  const each = (c: number) => c >= 1 ? money(Math.round(c * 100) / 100, l, "USD") : t("ui.usage_cents_each", { cents: (Math.round(c * 100) / 100).toLocaleString(loc) });
  const monthName = (m: string) => new Intl.DateTimeFormat(loc, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}T12:00:00Z`));
  const monthOnly = (m: string) => new Intl.DateTimeFormat(loc, { month: "long", timeZone: "UTC" }).format(new Date(`${m}T12:00:00Z`));
  const dayName = (x: string) => new Intl.DateTimeFormat(loc, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${x}T12:00:00Z`));
  const lastDay = `${u.month.slice(0, 8)}${String(u.days_in_month).padStart(2, "0")}`;
  const resets = clubTime(u.resets, { day: "numeric", month: "long" });
  const left = u.cap_cents - u.projection_cents;
  const status = u.state === "paused" ? t("ui.usage_status_paused", { resets }) : u.state === "over" ? t("ui.usage_status_over")
    : u.state === "near" ? t("ui.usage_status_near", { percent: u.alert_percent }) : u.cap_on ? t("ui.usage_status_pace_over", { date: dayName(u.cap_on) }) : t("ui.usage_status_ok");
  const warn = u.state !== "ok" || Boolean(u.cap_on);
  const projection = u.cap_on ? (u.over_cents > 0 && !u.limit_on ? t("ui.usage_projection_over", { cap: usd(u.cap_cents), date: dayName(u.cap_on), total: usd(u.projection_cents) })
      : t("ui.usage_projection_stops", { amount: usd(u.limit_cents), date: dayName(u.limit_on ?? u.cap_on), resets }))
    : u.spent_cents >= u.cap_cents ? t("ui.usage_projection_total", { total: usd(u.projection_cents), end: dayName(lastDay) })
    : t("ui.usage_projection_under", { total: usd(u.projection_cents), end: dayName(lastDay), left: usd(left) });
  const how = u.pace.basis === "recent" ? t("count.usage_pace_recent", { count: u.pace.days, pace: cents2(u.pace.cents_per_day) }) : t("ui.usage_pace_month", { pace: cents2(u.pace.cents_per_day) });
  const ai = KINDS.filter((k) => k.startsWith("ai_")).reduce((n, k) => n + u.kinds[k].cents, 0);
  const day = picked === null ? null : u.days[picked] ?? null;
  const tick = (i: number) => { const n = i + 1; return n === 1 || n % 7 === 1 ? String(n) : ""; };
  const bars = [...u.days.map((x, i) => ({ value: x.cents === null ? null : x.cents / 100, label: x.day, tick: tick(i),
      title: x.cents === null ? t("ui.usage_day_not_recorded", { day: dayName(x.day) }) : t("ui.usage_day_bar", { day: dayName(x.day), amount: cents2(x.cents) }) })),
    ...Array.from({ length: u.days_in_month - u.days.length }, (_, k) => { const i = u.days.length + k; return { value: null, label: "", future: true, tick: tick(i), title: t("ui.usage_day_future", { amount: cents2(u.pace.cents_per_day) }) }; })];
  const daysLabel = t("ui.usage_days_label", { month: monthOnly(u.month), pace: cents2(u.pace.cents_per_day) });
  const lineName = (x: DayLine) => x.kind === "ai_assistant" ? t(x.agent === "member" ? "ui.usage_agent_assistant_member" : x.agent === "staff" ? "ui.usage_agent_assistant_staff" : "ui.usage_agent_assistant_earlier") : t(`ui.usage_${x.kind}`);
  const lineCount = (x: DayLine) => t(`ui.usage_${x.kind}_count`, { count: x.kind === "texts" ? x.segments : x.count });
  const vs = (a: { cents: number; last_cents: number | null }) => a.last_cents === null ? t("ui.usage_not_recorded") : a.last_cents === 0 ? (a.cents ? t("ui.usage_new") : t("ui.usage_same"))
    : (() => { const p = Math.round((a.cents - a.last_cents) / a.last_cents * 100); return p === 0 ? t("ui.usage_same") : `${p > 0 ? "+" : ""}${p}%`; })();
  const factShare = u.facts.asked ? Math.round(u.facts.answered / u.facts.asked * 100) : null;
  const decisions = u.ai.find((a) => a.agent === "decisions");
  const keyWords = (k: Src) => k === "server" ? t("ui.usage_ai_key_server") : k === "app" ? t("ui.usage_ai_key_app") : t("ui.usage_ai_key_none");
  return (
    <main class="wide usage">
      <div class="page-head"><h1>{t("ui.usage_title")}</h1>
        <span class={`pill ${warn ? "pill-paused" : "pill-yes"}`} role="status">{status}</span></div>
      <p class="meta">{t("ui.usage_lead")} {d.hosted ? <strong>{t("ui.usage_hosted")}</strong> : t("ui.usage_own_providers")}</p>
      {askOn && <form class="ask-today" onSubmit={(e) => { e.preventDefault(); dispatchEvent(new CustomEvent("kumi:ask", { detail: askText.trim() })); setAskText(""); }}>
        <label class="visually-hidden" for="ask-usage">{t("ui.usage_ask")}</label>
        <input id="ask-usage" value={askText} maxLength={2000} placeholder={t("ui.usage_ask")} onInput={(e) => setAskText(e.currentTarget.value)} />
        <button type="submit">{t("ui.ask_today_button")}</button></form>}
      <div class="usage-cols">
        <div>
          <section class="card">
            <div class="page-head"><h2>{t("ui.usage_so_far", { month: monthOnly(u.month) })}</h2><span class="meta">{t("count.usage_days_of", { count: u.days_in_month, day: u.day_of_month })}</span></div>
            <p class="usage-spent"><strong>{usd(u.spent_cents)}</strong> {t("ui.usage_of_cap", { cap: usd(u.cap_cents) })}</p>
            <Meter spent={u.spent_cents} projected={u.projection_cents} cap={u.cap_cents} alert={u.alert_cents} alertLabel={t("ui.usage_alert_mark", { amount: usd(u.alert_cents) })}
              label={t("ui.usage_meter_label", { spent: usd(u.spent_cents), cap: usd(u.cap_cents), total: usd(u.projection_cents), alert: usd(u.alert_cents) })} />
            <h3>{t("ui.usage_rest_of_month")}</h3>
            <p>{projection}</p>
            <p class="meta">{how}</p>
            {u.state === "over" && <p class="note" role="status">{t("ui.usage_state_over", { limit: usd(u.limit_cents) })}</p>}
            {u.state === "paused" && <p class="note" role="status">{t("ui.usage_state_paused", { resets })}</p>}
            <ul class="plain usage-lines">
              <li><span><strong>{t("ui.usage_line_ai")}</strong><span class="meta">{t("ui.usage_line_ai_detail")}</span></span><span>{usd(ai)}</span></li>
              <li><span><strong>{t("ui.usage_email")}</strong><span class="meta">{t("ui.usage_email_count", { count: u.kinds.email.count })}</span></span><span>{usd(u.kinds.email.cents)}</span></li>
              <li><span><strong>{t("ui.usage_texts")}</strong><span class="meta">{t("ui.usage_texts_count", { count: u.kinds.texts.segments })}</span></span><span>{usd(u.kinds.texts.cents)}</span></li>
            </ul>
          </section>
          <section class="card">
            <div class="page-head"><h2>{t("ui.usage_each_day", { month: monthOnly(u.month) })}</h2>
              <div class="seg-toggle" role="group" aria-label={t("ui.reports_view")}>{(["charts", "tables"] as const).map((v) => <button type="button" aria-pressed={view === v} onClick={() => setView(v)}>{t(`ui.reports_view_${v}`)}</button>)}</div></div>
            <p class="meta">{u.days.some((x) => !x.recorded) ? t("ui.usage_days_from", { day: dayName(u.days_from) }) : t("ui.usage_pick_day")}</p>
            {view === "charts" ? <>
              <DayBars days={bars} pace={u.pace.cents_per_day / 100} picked={picked} onPick={setPicked} label={daysLabel} axis={(v) => money(Math.round(v * 100), l, "USD")} />
              <ul class="chart-legend"><li><span class="chart-swatch chart-bar" />{t("ui.usage_key_spent")}</li><li><span class="chart-swatch chart-pace-key" />{t("ui.usage_key_pace")}</li>
                <li><span class="chart-swatch chart-future" />{t("ui.usage_key_future")}</li></ul>
            </> : <div class="table-scroll"><table class="stack">
              <thead><tr><th>{t("ui.day")}</th><th>{t("ui.usage_col_spent")}</th><th /></tr></thead>
              <tbody>{u.days.map((x, i) => <tr><td data-label={t("ui.day")}>{dayName(x.day)}</td><td data-label={t("ui.usage_col_spent")}>{x.cents === null ? t("ui.usage_not_recorded") : cents2(x.cents)}{x.partial ? ` (${t("ui.usage_partial")})` : ""}</td>
                <td>{x.cents !== null && <button class="small" aria-pressed={picked === i} onClick={() => setPicked(i)}>{t("ui.usage_see_day")}</button>}</td></tr>)}</tbody>
            </table></div>}
            {day && <div class="usage-day">
              <h3>{dayName(day.day)}: {cents2(day.cents ?? 0)}</h3>
              {day.lines.length ? <ul class="plain usage-lines">{day.lines.map((x) => <li><span><strong>{lineName(x)}</strong><span class="meta">{lineCount(x)}</span></span><span>{cents2(x.cents)}</span></li>)}</ul>
                : <p class="meta">{t("ui.usage_day_nothing")}</p>}
              {day.partial && <p class="meta">{t("ui.usage_partial_help")}</p>}
              <p><a href={`/changes?day=${day.day}`}>{t("ui.usage_day_changes")}</a></p>
            </div>}
          </section>
          <section class="card">
            <h2>{t("ui.usage_ai_title")}</h2>
            <p class="meta">{t("ui.usage_ai_help")}</p>
            <div class="table-scroll"><table class="stack usage-ai">
              <thead><tr><th>{t("ui.usage_col_agent")}</th><th>{t("ui.usage_col_month")}</th><th>{t("ui.usage_col_cost")}</th><th>{t("ui.usage_col_each")}</th><th>{t("ui.usage_col_vs", { month: monthOnly(u.last_month) })}</th></tr></thead>
              <tbody>{u.ai.map((a) => <tr><td data-label={t("ui.usage_col_agent")}><strong>{t(`ui.usage_agent_${a.agent}`)}</strong><br /><span class="meta">{t(`ui.usage_agent_${a.agent}_help`)}</span></td>
                <td data-label={t("ui.usage_col_month")}>{t(a.agent === "drafts" ? "ui.usage_ai_drafts_count" : a.agent === "decisions" ? "ui.usage_ai_decisions_count" : "ui.usage_ai_assistant_count", { count: a.count })}</td>
                <td data-label={t("ui.usage_col_cost")}>{cents2(a.cents)}</td><td data-label={t("ui.usage_col_each")}>{a.each_cents === null ? "" : each(a.each_cents)}</td>
                <td data-label={t("ui.usage_col_vs", { month: monthOnly(u.last_month) })}>{vs(a)}</td></tr>)}</tbody>
            </table></div>
            <p class="meta">{t("ui.usage_ai_no_own_limit", { limit: d.turns_per_hour })}</p>
          </section>
          <section class="card">
            <h2>{t("ui.usage_free_title")}</h2>
            {factShare !== null ? <p><strong class="usage-big">{factShare}%</strong> {t("count.usage_facts_share", { count: u.facts.asked, answered: u.facts.answered.toLocaleString(loc) })}
              {decisions && decisions.each_cents !== null ? ` ${t("ui.usage_facts_cost", { each: each(decisions.each_cents) })}` : ""}</p>
              : <p class="meta">{t("ui.usage_facts_none")}</p>}
            <ul class="plain usage-free"><li>{t("ui.usage_free_levels")}</li><li>{t("ui.usage_free_own_ai")}</li></ul>
          </section>
          {u.notes.length > 0 && <section class="card">
            <h2>{t("ui.usage_look_title")}</h2>
            <ul class="plain usage-notes">{u.notes.map((n) => n.kind === "fact_wanted"
              ? <li><p>{t("count.usage_look_fact", { count: n.askers, text: n.text })}</p><p><a class="button" href={`/facts?from=${n.question_id}`}>{t("ui.usage_look_add_fact")}</a></p></li>
              : <li><p>{t("count.usage_look_limit", { count: n.days, limit: n.limit })}</p><p><a href={`/people/${n.person_id}`}>{n.name}</a> <span class="meta">{t("ui.usage_look_private")}</span></p></li>)}</ul>
          </section>}
        </div>
        <div>
          <CapForm key={`${u.cap_cents}:${u.over_cents}:${u.alert_percent}`} u={u} send={preview} usd={usd} />
          <section class="card">
            <h2>{t("ui.usage_where_title")}</h2>
            <p>{d.hosted ? t("ui.usage_where_hosted") : t("ui.usage_where_own")}</p>
            <ul class="plain"><li><strong>{t("ui.usage_key_anthropic")}</strong> <span class="meta">{keyWords(d.ai_keys.anthropic)}</span></li>
              <li><strong>{t("ui.usage_key_typesafe")}</strong> <span class="meta">{keyWords(d.ai_keys.typesafe)}</span></li></ul>
            <p class="meta">{t("ui.usage_where_budget")}</p>
            <p><a href="/connectors#connector-ai">{t("ui.usage_where_link")}</a></p>
          </section>
          {u.history.length > 0 && <section class="card"><h2>{t("ui.usage_history")}</h2><ul class="plain usage-lines">
            {u.history.map((m) => <li><span>{monthName(m.month)}</span><span>{usd(m.cents)}</span></li>)}
          </ul></section>}
        </div>
      </div>
      {sheet}
    </main>
  );
}

const CAPS = [15000, 25000, 40000];
/** The cap (chips for common ones, or another amount), when the owner and managers first hear, and what happens at the
 *  cap: hand over at once, or allow an amount over it first. One preview for all of it (club.usage_cap_set). */
function CapForm({ u, send, usd }: { u: U; send: (action: string, input: unknown) => Promise<void>; usd: (c: number) => string }) {
  const owner = me.value?.roles.some((r) => r.key === "owner"), support = Boolean(me.value?.support);
  const [cap, setCap] = useState(u.cap_cents), [other, setOther] = useState(!CAPS.includes(u.cap_cents)), [capText, setCapText] = useState(plainAmount(u.cap_cents, "USD"));
  const [alert, setAlert] = useState(u.alert_percent), [atCap, setAtCap] = useState<"handover" | "over">(u.over_cents > 0 ? "over" : "handover");
  const [overText, setOverText] = useState(plainAmount(u.over_cents || 5000, "USD"));
  const ok = (s: string) => s.trim() !== "" && Number.isFinite(Number(s)) && Number(s) >= 0;
  const capCents = other ? (ok(capText) ? fromMajor(Number(capText), "USD") : null) : cap;
  const overCents = atCap === "handover" ? 0 : ok(overText) ? fromMajor(Number(overText), "USD") : null;
  const changed = capCents !== null && overCents !== null && (capCents !== u.cap_cents || overCents !== u.over_cents || alert !== u.alert_percent);
  const set = u.last_set ? t(u.last_set.by ? "ui.usage_last_set" : "ui.usage_last_set_nobody", { name: u.last_set.by ?? "", date: clubTime(u.last_set.at, { day: "numeric", month: "long", year: "numeric" }) }) : null;
  const head = <><h2>{t("ui.usage_cap_title")}</h2><p class="meta">{t("ui.usage_cap_lead")}</p></>;
  // Support access never changes the cap, nor asks to: it's told so, with nothing to fill in.
  if (support) return <section class="card">{head}<p><strong>{usd(u.cap_cents)}</strong></p><p class="meta">{t("ui.usage_cap_support")}</p></section>;
  return (
    <section class="card card-form usage-cap">
      {head}
      {clubFormat().currency !== "USD" && <p class="meta">{t("ui.usage_in_usd")}</p>}
      <p class="chips" role="group" aria-label={t("ui.usage_cap")}>
        {CAPS.map((c) => <button type="button" class="chip" aria-pressed={!other && cap === c} onClick={() => { setOther(false); setCap(c); }}>{usd(c)}</button>)}
        <button type="button" class="chip" aria-pressed={other} onClick={() => setOther(true)}>{t("ui.usage_cap_other")}</button></p>
      {other && <label>{t("ui.usage_cap")}<input type="number" min={0} step={1} value={capText} onInput={(e) => setCapText(e.currentTarget.value)} /></label>}
      <h3>{t("ui.usage_alert_title")}</h3>
      <p class="chips" role="group" aria-label={t("ui.usage_alert_title")}>{[50, 80, 90].map((p) => <button type="button" class="chip" aria-pressed={alert === p} onClick={() => setAlert(p)}>{p}%</button>)}</p>
      {capCents !== null && <p class="meta">{t("ui.usage_alert_note", { amount: usd(Math.round(capCents * alert / 100)) })}</p>}
      <h3>{t("ui.usage_at_cap")}</h3>
      <div class="usage-choices" role="radiogroup" aria-label={t("ui.usage_at_cap")}>
        <label class={atCap === "handover" ? "usage-choice on" : "usage-choice"}><input type="radio" name="at-cap" checked={atCap === "handover"} onChange={() => setAtCap("handover")} />
          <span><strong>{t("ui.usage_at_cap_handover")}</strong><span class="meta">{t("ui.usage_at_cap_handover_help")}</span></span></label>
        <label class={atCap === "over" ? "usage-choice on" : "usage-choice"}><input type="radio" name="at-cap" checked={atCap === "over"} onChange={() => setAtCap("over")} />
          <span><strong>{t("ui.usage_at_cap_over", { amount: overCents ? usd(overCents) : "" })}</strong><span class="meta">{t("ui.usage_at_cap_over_help")}</span></span></label>
      </div>
      {atCap === "over" && <label>{t("ui.usage_over")}<input type="number" min={0} step={1} value={overText} onInput={(e) => setOverText(e.currentTarget.value)} /></label>}
      <p class="meta">{t("ui.usage_always_sent")}</p>
      {!owner && <p class="meta">{t("ui.usage_cap_ask")}</p>}
      <button class="primary" disabled={!changed} onClick={() => send("club.usage_cap_set", { cap_cents: capCents, ...(overCents !== u.over_cents ? { over_cents: overCents } : {}), ...(alert !== u.alert_percent ? { alert_percent: alert } : {}) })}>{t("ui.usage_save_cap")}</button>
      {set && <p class="meta">{set}</p>}
    </section>
  );
}
