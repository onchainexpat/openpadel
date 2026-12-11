// A coach's own two weeks: their lessons (who's coming, which court) and the dates they run, day by day, each
// with its list of players (and who came). A lesson can be called off from here; its players get all their
// money back. Their calendar link sits on top: a phone's calendar subscribes to it.
import { useEffect, useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import { Skeleton, api, EmptyState, lang, me, t, usePreview, serverNow } from "@kumi/ui";
import { formatLocale } from "@kumi/i18n/format";

type Item = { kind: "lesson" | "session"; id: string; start: string; end: string; court?: string; players_names?: string | null; code?: string; name?: string; program_id?: string; booked?: number };

/** Only a coach has a calendar link (calendar.ts): for anyone else (an owner opening the page) it isn't asked for. */
export const hasCalendarLink = (roles: { key: string }[] | undefined) => Boolean(roles?.some((r) => r.key === "coach"));

function CalendarLink() {
  const [link, setLink] = useState<{ path: string | null } | null>(null), [copied, setCopied] = useState(false), [asked, setAsked] = useState(false);
  const coach = hasCalendarLink(me.value?.roles);
  useEffect(() => { if (coach) api<{ path: string | null }>("/staff/calendar-link").then(setLink).catch(() => setLink(null)); }, [coach]);
  if (!link) return null;
  const url = link.path ? `${location.origin}${link.path}` : "";
  const make = async () => { setLink(await api<{ path: string }>("/staff/calendar-link", {})); setCopied(false); setAsked(false); };
  const copy = async () => { await navigator.clipboard?.writeText(url).catch(() => {}); setCopied(true); };
  return (
    <section class="card">
      <h2>{t("ui.calendar_title")}</h2>
      <p class="meta">{t("ui.calendar_help")}</p>
      {link.path ? <>
        <input readOnly value={url} aria-label={t("ui.calendar_title")} onFocus={(e) => e.currentTarget.select()} />
        <p><button onClick={copy}>{copied ? t("ui.link_copied") : t("ui.calendar_copy")}</button>{" "}
          {asked ? <button class="small" onClick={make}>{t("ui.calendar_new")}</button> : <button class="link" onClick={() => setAsked(true)}>{t("ui.calendar_new")}</button>}</p>
        {asked && <p class="meta">{t("ui.calendar_new_note")}</p>}
      </> : <p><button class="primary" onClick={make}>{t("ui.calendar_make")}</button></p>}
    </section>
  );
}

/** The signed-in coach's own; front desk and up open any coach's from Coaches (?coach=, Open in Calendar). */
export function Schedule() {
  const { query } = useLocation(), whose = typeof query.coach === "string" ? query.coach : "";
  const [d, setD] = useState<{ time_zone: string; items: Item[]; coach?: { id: string; name: string } | null } | null>(null);
  const load = () => api<{ time_zone: string; items: Item[]; coach?: { id: string; name: string } | null }>(`/staff/my-schedule${whose ? `?coach=${encodeURIComponent(whose)}` : ""}`).then(setD);
  const { preview, sheet } = usePreview(load);
  useEffect(() => { load(); }, [whose]);
  if (!d) return <Skeleton />;
  const fmt = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(formatLocale(lang.value), { timeZone: d.time_zone, ...o }).format(new Date(iso));
  const days = [...new Set(d.items.map((x) => fmt(x.start, { weekday: "long", day: "numeric", month: "long" })))];
  return (
    <main>
      <h1>{d.coach ? t("ui.schedule_of", { name: d.coach.name }) : t("ui.schedule_title")}</h1>
      <p><a href={d.coach ? `/students?coach=${d.coach.id}` : "/students"}>{t("ui.my_students")}</a></p>
      {sheet}
      {!d.coach && <CalendarLink />}
      {!d.items.length && <EmptyState art="court" size="s">{t("ui.schedule_empty")}</EmptyState>}
      {days.map((day) => <section class="card">
        <h2>{day}</h2>
        <ul class="plain">{d.items.filter((x) => fmt(x.start, { weekday: "long", day: "numeric", month: "long" }) === day).map((x) => (
          <li class="row"><span><strong>{fmt(x.start, { hour: "numeric", minute: "2-digit" })} - {fmt(x.end, { hour: "numeric", minute: "2-digit" })}</strong>{" "}
            {x.kind === "lesson" ? t("ui.lesson_item", { players: x.players_names ?? "", court: x.court ?? "" }) : <a href={`/programs/${x.program_id}`}>{t("ui.session_item", { program: x.name ?? "", count: x.booked ?? 0 })}</a>}
            {" "}<a href={`/roster/${x.kind}/${x.id}`}>{t("ui.students")}</a></span>
            {x.kind === "lesson" && new Date(x.start) > new Date(serverNow()) && <button class="small" onClick={() => preview("booking.cancel", { booking_id: x.id })}>{t("ui.cancel_lesson")}</button>}</li>))}</ul>
      </section>)}
    </main>
  );
}
