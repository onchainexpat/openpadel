// Today's control room, worked out from what /staff/today sends (Today.tsx), kept apart from the page so it's tested on
// its own: the header's chips for what's waiting, each court's words now and next, which needs can be acted on in place,
// and the second-yes line on an ask. No Preact here.

type T = (key: any, params?: any) => string;
/** A kind's word starts a tile's line ("Clinic · to 6:00"). */
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A court now (core coach_day.ts courtsNow): what's on it and until when, or free and what's next today. */
export type CourtNow = { state: "free" | "in_use" | "walk_in" | "lesson" | "program" | "blocked"; start: string; end: string; program: string | null; program_kind: string | null;
  reason: string | null; who: string | null; open_match: boolean };
export type CourtTile = { id: string; name: string; now: CourtNow | null; next: CourtNow | null };

/** "In use · to 7:00", "Walk-in · to 6:30", "Clinic · to 6:00", "Blocked · lights", "Free · clinic 6:00"; and the next
 *  thing on it after what's on now ("Next: 7:30 open match"). */
export function courtWords(c: CourtTile, clock: (iso: string) => string, t: T): { now: string; next: string | null } {
  const what = (x: CourtNow) => x.state === "program" ? (x.program ?? t("ui.court_program"))
    : x.state === "lesson" ? t("ui.court_lesson") : x.open_match ? t("ui.kind_open_match") : x.state === "walk_in" ? t("ui.court_walk_in") : x.who ?? t("ui.kind_booking");
  if (!c.now) return { now: c.next ? t("ui.court_free_until", { what: what(c.next), time: clock(c.next.start) }) : t("ui.court_free"), next: null };
  const n = c.now, until = clock(n.end);
  const now = n.state === "blocked" ? t("ui.court_blocked", { reason: t(`block.${n.reason ?? "other"}`), time: until })
    : n.state === "walk_in" ? t("ui.court_walk_in_to", { time: until })
    : n.state === "program" ? t("ui.court_program_to", { kind: cap(n.program_kind ? t(`kind.${n.program_kind}`) : t("ui.court_program")), time: until })
    : n.state === "lesson" ? t("ui.court_lesson_to", { time: until }) : t("ui.court_in_use", { time: until });
  return { now, next: c.next ? t("ui.court_next", { time: clock(c.next.start), what: what(c.next) }) : null };
}

/** The header's chips (WebToday): asks waiting for this person's yes, levels to review, members' messages for staff;
 *  each only when there are some, linking where they're answered. */
export function chipsOf(needs: { kind: string; count: number; href: string }[]) {
  const chip = (kind: string, key: string) => { const n = needs.find((x) => x.kind === kind); return n && n.count ? [{ key, count: n.count, href: n.href }] : []; };
  return [...chip("approvals", "count.today_chip_approvals"), ...chip("levels", "count.today_chip_levels"), ...chip("questions", "count.today_chip_questions")];
}

/** Whether a row of a need has something to do right there (an ask to answer, a payment to take, a change to preview). */
export const inPlace = (x: { ask?: unknown; pay?: unknown; act?: unknown }) => Boolean(x.ask || x.pay || x.act);

/** For an ask under the club's second-yes rule: who said yes so far, and that this person's would be the second
 *  ("Jordan said yes · you'd be the second yes"). Null for an ask that needs one yes. */
export function yesLine(a: { needed: number; yeses: { name: string | null; me: boolean }[] }, t: T): string | null {
  if (a.needed < 2) return null;
  const others = a.yeses.filter((y) => !y.me).map((y) => y.name ?? t("ui.someone"));
  if (!others.length) return t("count.yeses_needed", { count: a.needed });
  const parts = [t("count.yes_from", { count: others.length, names: others.join(", ") })];
  if (a.yeses.length === a.needed - 1) parts.push(t("ui.yes_you_second"));
  return parts.join(" · ");
}
