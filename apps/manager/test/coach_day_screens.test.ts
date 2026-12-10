// The coach's My day, Today as the control room and the phone's + sheet (0.11), worked out apart from their pages: what
// a tap and All here preview, the coach's words for how someone paid, each court's words, the header's chips, the
// second-yes line, and which quick tiles a role gets. Every word in both languages, with no long dashes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { en, es, format, type Key } from "@kumi/i18n";
import { hereCount, markAll, markOne, minutesFrom, payNote, type DayPlayer } from "../src/my_day.ts";
import { chipsOf, courtWords, inPlace, yesLine, type CourtTile } from "../src/today_room.ts";
import { quickTiles } from "../src/quick_tiles.ts";

const say = (lang: "en" | "es") => (key: any, params: Record<string, unknown> = {}) => format(lang === "en" ? en : es, lang, key as Key, params as any);
const t = say("en");
const src = (f: string) => readFileSync(join(import.meta.dirname, "../src", f), "utf8");
const player = (name: string, came: boolean | null, extra: Partial<DayPlayer> = {}): DayPlayer =>
  ({ person_id: `id-${name}`, name, came, level: null, provisional: null, desk_in: false, first: false, level_check: false, ...extra });
const clock = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

test("My day: a tap marks one player (or takes it back), All here marks the rest, and the count is who's here", () => {
  const card = { kind: "session" as const, id: "s1", players: [player("Sam", true), player("Rita", null), player("Bea", false)] };
  assert.deepEqual(markOne(card, "id-Rita", true), { session_id: "s1", marks: [{ person_id: "id-Rita", came: true }] });
  assert.deepEqual(markOne({ kind: "lesson", id: "b1" }, "id-Sam", false), { booking_id: "b1", marks: [{ person_id: "id-Sam", came: null }] });
  assert.deepEqual(markAll(card), { session_id: "s1", marks: [{ person_id: "id-Rita", came: true }, { person_id: "id-Bea", came: true }] });
  assert.equal(markAll({ ...card, players: [player("Sam", true)] }), null);
  assert.equal(hereCount(card.players), 1);
  // A fixed clock: 2 minutes before the start, and 12 after.
  const start = "2026-12-07T18:00:00.000Z";
  assert.equal(minutesFrom(start, Date.parse("2026-12-07T17:58:00.000Z")), 2);
  assert.equal(minutesFrom(start, Date.parse("2026-12-07T18:12:00.000Z")), -12);
});

test("how a player paid, in the coach's words, only when the server sent it", () => {
  assert.equal(payNote(player("Sam", null), t), null);
  assert.equal(payNote(player("Sam", null, { pay: { how: "pass", pass: { name: "5-pack", left: 3 } } }), t), "5-pack, 3 uses left");
  assert.equal(payNote(player("Sam", null, { pay: { how: "unpaid" } }), t), "Not paid yet · pay at the desk");
  assert.equal(payNote(player("Sam", null, { pay: { how: "credit" } }), say("es")), "Crédito del club");
});

test("courts right now: in use, a walk-in, a program date, blocked with its reason, free with what's next", () => {
  const x = (state: string, extra: Record<string, unknown> = {}) => ({ state, start: "2026-12-07T17:30:00.000Z", end: "2026-12-07T19:00:00.000Z", program: null, program_kind: null, reason: null, who: null, open_match: false, ...extra }) as any;
  const tile = (now: unknown, next: unknown = null): CourtTile => ({ id: "c", name: "Court 1", now: now as any, next: next as any });
  assert.deepEqual(courtWords(tile(x("in_use")), clock, t), { now: "In use · to 11:00 AM", next: null });
  assert.equal(courtWords(tile(x("walk_in")), clock, t).now, "Walk-in · to 11:00 AM");
  assert.equal(courtWords(tile(x("program", { program: "Volley drills", program_kind: "clinic" })), clock, t).now, "Clinic · to 11:00 AM");
  assert.equal(courtWords(tile(x("blocked", { reason: "fault" })), clock, t).now, "Blocked · something broken, to 11:00 AM");
  assert.deepEqual(courtWords(tile(null, x("program", { program: "Volley drills", start: "2026-12-08T02:00:00.000Z" })), clock, t), { now: "Free · Volley drills 6:00 PM", next: null });
  assert.equal(courtWords(tile(null), clock, t).now, "Free");
  assert.equal(courtWords(tile(x("in_use"), x("in_use", { open_match: true, start: "2026-12-07T19:30:00.000Z" })), clock, t).next, "Next: 11:30 AM Open match");
  assert.equal(courtWords(tile(x("lesson")), (iso) => clock(iso).replace("AM", "a.m."), say("es")).now, "Clase privada · hasta las 11:00 a.m.");
});

test("Today's header chips link to what's waiting, an ask says whose yes it waits for, and a need row knows if it has a button", () => {
  const needs = [{ kind: "approvals", count: 3, href: "/approvals" }, { kind: "owed", count: 2, href: "/bookings" }, { kind: "levels", count: 5, href: "/levels" }, { kind: "questions", count: 0, href: "/questions" }];
  assert.deepEqual(chipsOf(needs).map((c) => [t(`count.today_chip_${c.kind}`, { count: c.count }), c.href]), [["3 approvals waiting", "/approvals"], ["5 level reviews", "/levels"]]);
  assert.equal(yesLine({ needed: 1, yeses: [] }, t), null);
  assert.equal(yesLine({ needed: 2, yeses: [{ name: "Jordan", me: false }] }, t), "Jordan said yes · you'd be the second yes");
  assert.equal(yesLine({ needed: 2, yeses: [{ name: "Jordan", me: false }] }, say("es")), "Jordan dijo que sí · tu sí sería el segundo");
  assert.equal(yesLine({ needed: 2, yeses: [] }, t), t("count.yeses_needed", { count: 2 }));
  assert.ok(inPlace({ ask: {} }) && inPlace({ pay: {} }) && inPlace({ act: {} }) && !inPlace({}));
});

test("the + sheet: each tile only for a role that opens its flow, in the board's order", () => {
  const all = () => true;
  assert.deepEqual(quickTiles({ create: all, may: all, show: all, messages: true }).map((x) => x.key), ["book", "walk_in", "check_in", "block", "message", "refund", "member", "session"]);
  // A role the club made that reads bookings only, and may book and check in.
  const desk = quickTiles({ create: (a) => a === "booking.create", may: (a) => a === "booking.check_in", show: (a) => a === "bookings", messages: false });
  assert.deepEqual(desk.map((x) => [x.key, x.href]), [["book", "/courts?do=book"], ["walk_in", "/courts?do=walkin"], ["check_in", "/today#now-next"]]);
  assert.deepEqual(quickTiles({ create: () => false, may: () => false, show: all, messages: true }), []);
});

test("every new word is in both languages, Spanish with tú, and none has a long dash", () => {
  const files = ["MyDay.tsx", "my_day.ts", "Today.tsx", "today_room.ts", "QuickSheet.tsx"].map(src).join("\n");
  const keys = [...files.matchAll(/["'`]((?:ui|count)\.(?:my_day|cover|court|quick|today_chip|courts_now|ask_today|all_here|here_of|starts_in|started_ago|no_show)[a-z_]*)["'`]/g)].map((m) => m[1]!);
  assert.ok(keys.length > 20, String(keys.length));
  for (const k of new Set(keys)) {
    for (const [name, cat] of [["en", en], ["es", es]] as const) {
      const v = (cat as Record<string, unknown>)[k];
      assert.ok(v !== undefined, `${name} ${k}`);
      assert.ok(!/[—–]/.test(JSON.stringify(v)), `${name} ${k} has a long dash`);
    }
  }
  for (const k of Object.keys(en).filter((x) => /^(ui\.(my_day|cover|court|quick|no_show)|count\.(cover|here_of|time_off_cover|no_show)|plan\.(session\.cover|attendance\.no_show_rule)|msg\.session_c)/.test(x))) {
    for (const cat of [en, es]) assert.ok(!/[—–]/.test(JSON.stringify((cat as Record<string, unknown>)[k])), k);
    // Spain's words stay out of the Spanish.
    assert.ok(!/\b(pista|apuntarse|plaza|añadir|caducar|importe|Hecho|vosotros)\b/i.test(JSON.stringify((es as Record<string, unknown>)[k])), k);
  }
});
