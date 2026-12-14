// The Usage page's numbers (usage_page.ts), on a fixed clock: each day adding up to the month, days before the
// records began, the pace and projection, AI by what used it, the facts' share, the notes, the alert's share (80%
// for a club that never chose) and who set the cap last.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sql } from "kysely";
import { freshDb } from "./helpers.ts";
import { countUsage, run, runAsSystem, usagePage, uuidv7, type Actor, type Db } from "../src/index.ts";

let db: Db, drop: () => Promise<void>, owner: Actor;
const TZ = "America/Los_Angeles", NOW = new Date("2026-12-20T20:00:00Z");   // Sunday 20 December, noon in Los Angeles
const day = (d: string, hh = 18) => new Date(`${d}T${String(hh).padStart(2, "0")}:00:00Z`);   // 10 am in Los Angeles
const page = (now = NOW) => usagePage(db, now, { turnsPerHour: 40 }).then((p) => p!);
const people: Record<string, string> = {};

before(async () => {
  ({ db, drop } = await freshDb());
  const s = await runAsSystem(db, "club.setup", { name: "Kestrel Padel", time_zone: TZ, owner_email: "robin@example.test", owner_name: "Robin Hale" }, "setup");
  owner = { personId: (s.result as any).owner_person_id, via: "test", lang: "en", auth: "passkey" } as Actor;
  for (const n of ["Ann", "Ben", "Cal", "Dee"])
    people[n] = ((await run(db, "person.create", { display_name: n, email: `${n.toLowerCase()}@example.test` }, owner, { now: day("2026-11-01") })).result as { person_id: string }).person_id;
  // The days are recorded from midnight on 3 December; what Ask openPadel cost before then is in the month only.
  await db.updateTable("club").set({ usage_days_from: new Date("2026-12-03T08:00:00Z") }).execute();
  await run(db, "club.usage_cap_set", { cap_cents: 3000, over_cents: 0 }, owner, { now: day("2026-12-01") });
  await db.insertInto("usage_month").values({ month: "2026-12-01", kind: "ai_assistant", count: 2, input_tokens: 0, output_tokens: 0, segments: 0, cents: "40" } as any).execute();
  for (let d = 3; d <= 19; d++) await countUsage(db, "texts", { segments: 4, cents: 100 }, day(`2026-12-${String(d).padStart(2, "0")}`));
  for (let i = 0; i < 3; i++) await countUsage(db, "ai_assistant", { input_tokens: 2000, output_tokens: 300, cents: 10, agent: "staff" }, day("2026-12-19"));
  await countUsage(db, "ai_assistant", { input_tokens: 4000, output_tokens: 600, cents: 20, agent: "member" }, day("2026-12-19"));
  await countUsage(db, "texts", { segments: 2, cents: 50 }, day("2026-12-20", 19));
});
after(async () => drop());

test("each day adds up to the month, and days before the records began say so", async () => {
  const p = await page();
  // Every cent counted since the records began is in a day: the month less the $0.40 from before.
  const days = await db.selectFrom("usage_day").select(["kind", sql<string>`sum(count)`.as("count"), sql<string>`sum(cents)`.as("cents")]).where("day", ">=", "2026-12-01" as any).groupBy("kind").orderBy("kind").execute();
  const month = await db.selectFrom("usage_month").select(["kind", "count", sql<string>`cents::text`.as("cents")]).where("month", "=", "2026-12-01" as any).orderBy("kind").execute();
  assert.deepEqual(days.map((d) => [d.kind, Number(d.count), Number(d.cents)]), [["ai_assistant", 4, 50], ["texts", 18, 1750]]);
  assert.deepEqual(month.map((m) => [m.kind, m.count, Number(m.cents)]), [["ai_assistant", 6, 90], ["texts", 18, 1750]]);
  assert.equal(p.spent_cents, 1840);
  assert.deepEqual([p.today, p.day_of_month, p.days_in_month, p.days_from, p.days_from_partial], ["2026-12-20", 20, 31, "2026-12-03", false]);
  assert.equal(p.days.length, 20);
  assert.deepEqual(p.days.slice(0, 3).map((d) => [d.day, d.recorded, d.cents]), [["2026-12-01", false, null], ["2026-12-02", false, null], ["2026-12-03", true, 100]]);
  const d19 = p.days.find((d) => d.day === "2026-12-19")!;
  assert.equal(d19.cents, 150);
  assert.deepEqual(d19.lines.map((l) => [l.kind, l.agent, l.count, l.cents]), [["ai_assistant", "member", 1, 20], ["ai_assistant", "staff", 3, 30], ["texts", "", 1, 100]]);
  assert.deepEqual([p.days.at(-1)!.today, p.days.at(-1)!.cents], [true, 50]);
});

test("the pace is the last 7 whole days, and the projection runs it to the month's end", async () => {
  const p = await page();
  // 13 to 19 December: six days of $1.00 and one of $1.50, $7.50 in 7 days.
  assert.deepEqual(p.pace, { basis: "recent", days: 7, cents_per_day: 107.14 });
  // $18.40 now, and 11.5 days left at $1.0714 a day.
  assert.equal(p.projection_cents, 3072);
  assert.deepEqual([p.alert_cents, p.alert_on, p.cap_on, p.limit_on, p.passed_alert_on], [2400, "2026-12-25", "2026-12-31", null, null]);
  // Fewer than 7 whole days recorded: the month so far.
  await db.updateTable("club").set({ usage_days_from: new Date("2026-12-15T08:00:00Z") }).execute();
  const early = await page();
  assert.equal(early.pace.basis, "month");
  assert.equal(early.pace.cents_per_day, Math.round(1840 / 19.5 * 100) / 100);
  await db.updateTable("club").set({ usage_days_from: new Date("2026-12-03T08:00:00Z") }).execute();
});

test("AI by what used it: Ask openPadel split by staff and members, and the part from before the split", async () => {
  const p = await page();
  const by = Object.fromEntries(p.ai.map((a) => [a.agent, [a.count, a.cents, a.each_cents]]));
  assert.deepEqual(by, { decisions: [0, 0, null], drafts: [0, 0, null], assistant_staff: [3, 30, 10], assistant_member: [1, 20, 20], assistant_earlier: [2, 40, 20] });
  // Last month had none, and its split is known (nothing to split).
  assert.deepEqual(p.ai.find((a) => a.agent === "assistant_staff")!.last_cents, 0);
});

async function ask(who: string, body: string, outcome: "fact" | "staff", at: Date) {
  const q = uuidv7(), m = uuidv7();
  await db.insertInto("question").values({ id: q, person_id: people[who]!, asked_by: people[who]!, created_at: at } as any).execute();
  await db.insertInto("question_message").values({ id: m, question_id: q, side: "member", author_id: people[who]!, body, created_at: at } as any).execute();
  await db.insertInto("answer_decision").values({ id: uuidv7(), question_id: q, message_id: m, answerer: "jev", questions_version: "1", outcome, created_at: at } as any).execute();
}

test("the facts' share, and a question three members asked that no fact answers", async () => {
  await ask("Ann", "Is there parking?", "staff", day("2026-12-10"));
  await ask("Ben", "is there  parking", "staff", day("2026-12-11"));
  await ask("Cal", "Is there parking??", "staff", day("2026-12-12"));
  await ask("Dee", "Is there parking?", "staff", day("2026-11-28"));       // last month
  await ask("Dee", "When do you open?", "fact", day("2026-12-12"));
  const p = await page();
  assert.deepEqual(p.facts, { asked: 4, answered: 1 });
  assert.deepEqual(p.notes.map((n) => n.kind === "fact_wanted" ? [n.kind, n.askers, n.text] : [n.kind]), [["fact_wanted", 3, "Is there parking??"]]);
  // Once a fact asks it, the note goes.
  await db.insertInto("club_fact").values({ id: uuidv7(), topic: "parking", question_en: "Is there parking?", answer_en: "Yes, behind the club." } as any).execute();
  assert.deepEqual((await page()).notes, []);
});

test("a member who reached Ask openPadel's turns an hour, on how many days", async () => {
  const chat = uuidv7();
  await db.insertInto("assistant_chat").values({ id: chat, person_id: people.Ann!, surface: "member", title: "Courts" }).execute();
  const start = day("2026-12-15", 3);   // 7 pm on 14 December in Los Angeles
  for (let i = 0; i < 40; i++)
    await db.insertInto("assistant_message").values({ id: uuidv7(), chat_id: chat, seq: i, role: "user", content: JSON.stringify({ role: "user", content: `turn ${i}` }), created_at: new Date(start.getTime() + i * 60_000) } as any).execute();
  const n = (await page()).notes;
  assert.deepEqual(n.map((x) => x.kind === "turn_limit" ? [x.kind, x.name, x.days, x.limit] : [x.kind]), [["turn_limit", "Ann", 1, 40]]);
  // 39 in the hour is under it.
  await db.deleteFrom("assistant_message").where("chat_id", "=", chat).where("seq", "=", 39).execute();
  assert.deepEqual((await page()).notes, []);
});

test("when to tell: 80% for a club that never chose, a new share said again, and who set the cap last", async () => {
  let p = await page();
  assert.equal(p.alert_percent, 80);
  assert.deepEqual(p.last_set, { by: "Robin Hale", at: day("2026-12-01").toISOString() });
  // A new share: the preview says when they'll hear.
  const r = await run(db, "club.usage_cap_set", { cap_cents: 3000, alert_percent: 50 }, owner, { now: NOW });
  assert.match(r.plan.summary.en, /The owner and managers first hear at 50% of the cap \(\$15\.00\)\.$/);
  assert.doesNotMatch(r.plan.summary.es, /—/);
  p = await page();
  assert.deepEqual([p.alert_percent, p.alert_cents, p.last_set?.at], [50, 1500, NOW.toISOString()]);
  // $18.40 is past the new 50%: the next count says so, once, at 50%.
  await countUsage(db, "texts", { segments: 1, cents: 1 }, NOW);
  await countUsage(db, "texts", { segments: 1, cents: 1 }, NOW);
  const said = await db.selectFrom("event_outbox").select(sql<string>`payload->>'level'`.as("level")).select(sql<string>`payload->>'percent'`.as("percent")).where("topic", "=", "usage.cap").execute();
  assert.deepEqual(said.map((s) => [s.level, s.percent]), [["near", "50"]]);
  await assert.rejects(run(db, "club.usage_cap_set", { cap_cents: 3000, alert_percent: 70 } as any, owner, { now: NOW }));
});
