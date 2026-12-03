// My day's sums and the changes its buttons preview (MyDay.tsx), apart from the page so they're tested on their own. A
// tap is attendance.mark for that one player (here, or taken back); All here marks everyone not yet here. No Preact.

/** A player on the coach's card, as /staff/my-day sends them (core coach_day.ts rosterNotes). `pay` only for someone
 *  who reads that money. */
export type DayPlayer = { person_id: string; name: string; came: boolean | null; level: string | null; provisional: boolean | null; desk_in: boolean; first: boolean; level_check: boolean;
  pay?: { how: "paid" | "pass" | "credit" | "membership" | "free" | "unpaid"; pass?: { name: string; left: number } | null } | null };
type Target = { kind: "lesson" | "session"; id: string };

const where = (c: Target) => (c.kind === "lesson" ? { booking_id: c.id } : { session_id: c.id });
/** How many are here (marked as having come). */
export const hereCount = (players: DayPlayer[]) => players.filter((p) => p.came === true).length;
/** One tap: this player is here, or (tapped again) the mark is taken back, as if never made. */
export const markOne = (c: Target, personId: string, here: boolean) => ({ ...where(c), marks: [{ person_id: personId, came: here ? true : null }] });
/** All here: everyone not marked as here yet; null when they all are. */
export function markAll(c: Target & { players: DayPlayer[] }) {
  const rest = c.players.filter((p) => p.came !== true);
  return rest.length ? { ...where(c), marks: rest.map((p) => ({ person_id: p.person_id, came: true })) } : null;
}
/** Whole minutes from now to a start: more than 0 before it, 0 or less once it's started. */
export const minutesFrom = (start: string, now: number) => Math.ceil((Date.parse(start) - now) / 60_000);

/** How a player paid, in the coach's words: "5-pack, 3 left", "Paid", "Member credit", "Not paid yet · pay at the desk". */
export function payNote(p: DayPlayer, t: (key: any, params?: any) => string): string | null {
  const x = p.pay;
  if (!x) return null;
  if (x.how === "pass") return x.pass ? t("ui.my_day_pass", { name: x.pass.name, count: x.pass.left }) : t("ui.my_day_pay_pass");
  return t(`ui.my_day_pay_${x.how}`);
}
