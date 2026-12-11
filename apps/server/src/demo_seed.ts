// The demo club's seed (`openpadel demo seed`, and the nightly reset: demo.md): Kestrel Padel as it looks on a busy
// week, built through the actions like any club (setup.ts, then each change as the owner, the desk, a coach or a
// member would make it), so everything it holds is checked, audited and undoable like the rest. Every name, address
// and number is made up (addresses on .test only), from a fixed seed, so two runs on different days make the same
// club with only the dates moved: screenshots and tests stay stable. Every date is relative to today on the club's
// clock. The only row it writes itself is the demo mark (demo_club), at the end: no action or import can.
import { sql } from "kysely";
import { atLocal, localDate, run, runAsSystem, syncMirror, PlaytomicClient, writeDemoMark, type Actor, type Db, type DemoPeople } from "@kumi/core";
import { setupClub } from "./setup.ts";

export const DEMO_SEED_VERSION = "kestrel-1";
const TZ = "America/Los_Angeles";

/** A small, fast, seeded random number generator (mulberry32): the same numbers every run. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p };
}

const FIRST_EN = ["Avery", "Jordan", "Casey", "Riley", "Morgan", "Taylor", "Quinn", "Harper", "Emerson", "Rowan", "Skyler", "Parker", "Reese", "Sawyer", "Logan", "Peyton",
  "Hayden", "Dakota", "Elliot", "Finley", "Blair", "Cameron", "Drew", "Jamie", "Kendall", "Lane", "Marlow", "Noel", "Oakley", "Phoenix"] as const;
const LAST_EN = ["Whitaker", "Lindqvist", "Ashby", "Marlowe", "Thornton", "Pemberton", "Caldwell", "Hollis", "Brennan", "Faraday", "Kingsley", "Langford", "Mercer", "Northcott",
  "Prescott", "Radcliffe", "Sterling", "Tolliver", "Underwood", "Vance", "Wexler", "Yardley", "Ellery", "Galloway", "Hartwell"] as const;
const FIRST_ES = ["Mateo", "Valentina", "Santiago", "Camila", "Sebastián", "Lucía", "Diego", "Isabela", "Emiliano", "Renata", "Joaquín", "Ximena", "Tomás", "Mariana", "Andrés",
  "Paula", "Nicolás", "Daniela", "Gael", "Sofía", "Rodrigo", "Fernanda", "Iván", "Regina", "Óscar"] as const;
const LAST_ES = ["Arreola", "Bustamante", "Cisneros", "Duarte", "Escobedo", "Figueroa", "Galindo", "Herrera", "Ibarra", "Jaramillo", "Lozano", "Montoya", "Navarrete", "Orozco",
  "Peralta", "Quintero", "Rivas", "Saldaña", "Treviño", "Urquidi", "Valdivia", "Zamora"] as const;
const JUNIORS = ["Milo", "Nora", "Theo", "Luna", "Inés", "Bruno"] as const;

/** The email address made from a name: plain letters only, on the made-up club's own .test domain. */
const addressOf = (name: string, n: number) => `${name.normalize("NFD").replace(/[^A-Za-z ]/g, "").toLowerCase().replace(/ +/g, ".")}${n}@kestrel.test`;

/** A fake Playtomic for the mirror's own path (syncMirror): a few bookings this week on two linked courts, made-up players. */
function fakePlaytomic(bookings: unknown[]): PlaytomicClient {
  const fetch = async (url: string) => new Response(JSON.stringify(url.includes("/oauth/token") ? { token: "demo", expires_in: 3600 } : url.includes("page=0") ? bookings : []), { headers: { "content-type": "application/json" } });
  return new PlaytomicClient({ clientId: "demo", secret: "demo", tenantId: "demo", fetch, pageDelayMs: 0 });
}

export async function seedDemo(db: Db, o: { now?: Date } = {}): Promise<{ people: DemoPeople; counts: Record<string, number>; ms: number }> {
  const t0 = Date.now(), now = o.now ?? new Date();
  if (await db.selectFrom("club").select("name").executeTakeFirst()) throw new Error("the demo seed needs a database with no club yet: this one has one");
  const r = rng(0x6b657374);
  const counts: Record<string, number> = { actions: 0 };
  let lap = t0;
  const phase = (name: string) => { if (process.env.OPENPADEL_DEMO_SEED_TRACE) console.log(`demo seed: ${name} ${Date.now() - lap} ms, ${counts.actions} actions so far`); lap = Date.now(); };
  const today = localDate(now, TZ), [ty, tm, td] = today.split("-").map(Number) as [number, number, number];
  /** That day (days from today) at that time on the club's clock. */
  const at = (days: number, h: number, min = 0) => atLocal(ty, tm, td + days, h, TZ, min);
  const iso = (d: Date) => d.toISOString();
  const as = (personId: string): Actor => ({ personId, via: "demo_seed", lang: "en", auth: "system" });
  const ok = async (name: string, input: unknown, who: Actor, when?: Date): Promise<any> => {
    counts.actions!++;
    const x = await run(db, name, input, who, { now: when ?? now });
    if (x.status !== "planned") throw new Error(`demo seed: ${name} waits for approval (${x.status})`);
    return x.result;
  };
  /** The same, but a change refused (a clash the made-up data ran into) is let go: the club just has one less. */
  const tryOk = async (name: string, input: unknown, who: Actor, when?: Date): Promise<any> => { try { return (await ok(name, input, who, when)) ?? true; } catch (e) { if (process.env.OPENPADEL_DEMO_SEED_TRACE) console.log(`demo seed: ${name} left out: ${(e as Error).message}`); return null; } };

  // ---- The club, its courts, hours, price, owner and staff: as club.yaml would make it (setup.ts) ----
  await setupClub(db, {
    club: { name: "Kestrel Padel", time_zone: TZ, default_language: "en", currency: "USD", coming_from: "playtomic", brand_colour: "#0B5A55", phone: "+1 503 555 0142",
      website: "https://kestrelpadel.example", amenities: ["parking", "showers", "changing_rooms", "cafe", "racket_rental", "pro_shop"] },
    owner: { name: "Robin Hale", email: "owner@kestrel.test" },
    locations: [{ name: "Kestrel Padel", address: "100 Example St, Springfield, OR 97477",
      courts: [{ name: "Court 1", kind: "indoor" }, { name: "Court 2", kind: "covered_outdoor" }, { name: "Court 3", kind: "outdoor" }, { name: "Court 4", kind: "outdoor" }, { name: "Court 5", kind: "outdoor" }, { name: "Singles Court", kind: "outdoor" }],
      hours: [{ days: ["mon", "tue", "wed", "thu", "fri"], opens: "07:00", closes: "22:30" }, { days: ["sat", "sun"], opens: "08:00", closes: "22:00" }], price_per_hour: 32 }],
    staff: [
      { name: "Dana Ortiz", email: "dana.ortiz@kestrel.test", role: "manager" },
      { name: "Lee Chen", email: "lee.chen@kestrel.test", role: "front_desk" },
      { name: "Sam Patel", email: "sam.patel@kestrel.test", role: "coach" },
      { name: "Marisol Fuentes", email: "marisol.fuentes@kestrel.test", role: "coach" },
      { name: "Callum Reyes", email: "callum.reyes@kestrel.test", role: "coach" },
    ],
  }, { apply: true, lang: "en" });
  counts.actions! += 15;
  const staffRows = await db.selectFrom("person").select(["id", "email", "display_name"]).execute();
  const idOf = (email: string) => staffRows.find((p) => p.email === email)!.id;
  const owner = as(idOf("owner@kestrel.test")), desk = as(idOf("lee.chen@kestrel.test"));
  const coaches = ["sam.patel@kestrel.test", "marisol.fuentes@kestrel.test", "callum.reyes@kestrel.test"].map(idOf);
  const loc = (await db.selectFrom("location").select("id").executeTakeFirstOrThrow()).id;
  const courts = (await db.selectFrom("court").select(["id", "name"]).orderBy("sort").orderBy("name").execute());
  const doubles = courts.filter((c) => c.name !== "Singles Court"), singles = courts.find((c) => c.name === "Singles Court")!;

  await ok("club.update", { languages: ["en", "es"], gift_cards: true, court_bookings: true, about: "A six-court padel club with an indoor court, a singles court and a cafe. Leagues, clinics and open matches every week.",
    translations: { es: { about: "Un club de pádel con seis canchas, una techada, una de singles y una cafetería. Ligas, clínicas y partidos abiertos cada semana." } } }, owner);
  // Peak hours cost more: weekday evenings and weekend mornings. Members of either plan pay less off-peak.
  await ok("price.rule_set", { location_id: loc, name: "Weekday evenings", weekdays: [1, 2, 3, 4, 5], starts: "17:00", ends: "22:30", cents_per_hour: 4800, priority: 10,
    translations: { es: { name: "Tardes entre semana" } } }, owner);
  await ok("price.rule_set", { location_id: loc, name: "Weekend mornings", weekdays: [0, 6], starts: "08:00", ends: "13:00", cents_per_hour: 4400, priority: 10,
    translations: { es: { name: "Mañanas de fin de semana" } } }, owner);
  const planClub = (await ok("membership.plan_set", { name: "Club Monthly", description: "Book 14 days ahead, member prices off-peak, 10% off programs.", price_cents: 7900, period: "month",
    days_ahead: 14, join_in_app: true, sort: 1, program_percent_off: 10, translations: { es: { name: "Club mensual", description: "Reserva con 14 días de anticipación, precios de miembro en horas valle y 10% de descuento en programas." } } }, owner)).plan_id as string;
  const planFamily = (await ok("membership.plan_set", { name: "Family Monthly", description: "Two adults and their juniors, with everything in Club Monthly.", price_cents: 13900, period: "month",
    days_ahead: 14, join_in_app: true, sort: 2, program_percent_off: 10, family_size: 4, translations: { es: { name: "Familiar mensual", description: "Dos adultos y sus juniors, con todo lo de Club mensual." } } }, owner)).plan_id as string;
  await ok("price.rule_set", { location_id: loc, name: "Members off-peak", cents_per_hour: 2400, priority: 5, plan_ids: [planClub, planFamily], translations: { es: { name: "Miembros en horas valle" } } }, owner);

  phase("club");
  // ---- The made-up members: English and Spanish names, a spread of levels ----
  const members: { id: string; name: string; level: number; es: boolean }[] = [];
  const used = new Set<string>();
  for (let n = 0; members.length < 120; n++) {
    const es = r.chance(0.4), name = es ? `${r.pick(FIRST_ES)} ${r.pick(LAST_ES)}` : `${r.pick(FIRST_EN)} ${r.pick(LAST_EN)}`;
    if (used.has(name)) continue;
    used.add(name);
    const id = (await ok("person.create", { display_name: name, email: addressOf(name, members.length + 1), locale: es ? "es" : "en" }, desk)).person_id as string;
    const level = Math.round((1.5 + r.next() * 4.5) * 4) / 4;
    members.push({ id, name, level, es });
  }
  for (const m of members) await ok("level.set", { person_id: m.id, level: m.level, reason: "Assessed at the club" }, owner);
  // About half are members of a plan; a few households have a junior.
  const withPlan = members.filter((_, n) => n % 2 === 0 || n < 6);
  for (const [n, m] of withPlan.entries()) await ok("membership.grant", { person_id: m.id, plan_id: n % 9 === 4 ? planFamily : planClub, note: "Paid before the move to the app" }, owner);
  for (const [n, j] of JUNIORS.entries()) await ok("household.add_junior", { person_id: members[10 + n * 7]!.id, display_name: `${j} ${members[10 + n * 7]!.name.split(" ")[1]}`, birth_year: Number(today.slice(0, 4)) - 10 - (n % 5) }, desk);
  counts.members = members.length;

  phase("members");
  // Coaches who take lessons in the app, with their hours.
  const bios = ["Former college player, patient with beginners.", "Coaches every level, in English and Spanish.", "Tactics and match play for the competitive player."];
  const biosEs = ["Exjugador universitario, con mucha paciencia para quien empieza.", "Entrena a todos los niveles, en inglés y en español.", "Táctica y juego de partido para quien compite."];
  for (const [n, c] of coaches.entries()) {
    await ok("coach.set_profile", { person_id: c, bio: bios[n], level_min: n === 2 ? 3.5 : 1, level_max: 7, languages: n === 1 ? ["en", "es"] : ["en"], rates: [{ minutes: 60, cents: 8000 + n * 1000 }, { minutes: 90, cents: 11500 + n * 1500 }], lessons: true, max_players: 4, translations: { es: { bio: biosEs[n] } } }, owner);
    await ok("coach.set_hours", { person_id: c, location_id: loc, stretches: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, starts: n === 0 ? "08:00" : "14:00", ends: n === 0 ? "14:00" : "21:00" })) }, owner);
    // What a club sets on the Coaches page (0.13): a member price for each lesson length, and pay for the report.
    await ok("coach.set_rates", { person_id: c, rates: [{ minutes: 60, cents: 8000 + n * 1000 }, { minutes: 90, cents: 11500 + n * 1500 }], member_rates: [{ minutes: 60, cents: 7000 + n * 1000 }, { minutes: 90, cents: 10000 + n * 1500 }] }, owner);
    await ok("coach.set_pay", { person_id: c, group_rate_cents: n === 0 ? 5500 : 4500, lesson_share_pct: null }, owner);
  }
  await ok("coach.set_pay_rules", { lesson_share_pct: 70, pay_day: 1 }, owner);

  // ---- Programs: two clinics (one full, with a waitlist), a lesson series, a league mid-season, a social ----
  const program = async (input: Record<string, unknown>) => {
    const id = (await ok("program.create", { location_id: loc, ...input }, owner)).program_id as string;
    return id;
  };
    // Days from today, never weekdays: the club is the same whatever day it's built on.
  const nextDay = (days: number) => days;
  const clinicFull = await program({ kind: "clinic", name: "Beginners Clinic", capacity: 8, price_cents: 3500, member_price_cents: 2500, level_min: 1, level_max: 3, translations: { es: { name: "Clínica para principiantes" } } });
  await ok("session.add", { program_id: clinicFull, starts_at: iso(at(nextDay(1), 18)), ends_at: iso(at(nextDay(1), 19, 30)), court_ids: [doubles[2]!.id, doubles[3]!.id], coach_id: coaches[0] }, owner);
  await ok("program.publish", { program_id: clinicFull }, owner);
  const clinicOpen = await program({ kind: "clinic", name: "Intermediate Drills", capacity: 8, price_cents: 4000, member_price_cents: 3000, level_min: 3, level_max: 4.5, translations: { es: { name: "Ejercicios intermedios" } } });
  await ok("session.add", { program_id: clinicOpen, starts_at: iso(at(nextDay(3), 9)), ends_at: iso(at(nextDay(3), 10, 30)), court_ids: [doubles[0]!.id, doubles[1]!.id], coach_id: coaches[1] }, owner);
  await ok("program.publish", { program_id: clinicOpen }, owner);
  const course = await program({ kind: "course", name: "Junior Academy", capacity: 6, price_cents: 18000, member_price_cents: 15000, level_min: 1, level_max: 4, translations: { es: { name: "Academia junior" } } });
  await ok("session.add", { program_id: course, starts_at: iso(at(nextDay(2), 16)), ends_at: iso(at(nextDay(2), 17)), court_ids: [doubles[4]!.id], coach_id: coaches[2], weeks: 6 }, owner);
  await ok("program.publish", { program_id: course }, owner);
  const social = await program({ kind: "social", format: "americano", name: "Americano Night", capacity: 16, price_cents: 2000, member_price_cents: 1500, translations: { es: { name: "Noche de Americano" } } });
  await ok("session.add", { program_id: social, starts_at: iso(at(nextDay(4), 19)), ends_at: iso(at(nextDay(4), 21)), court_ids: doubles.slice(0, 4).map((c) => c.id) }, owner);
  await ok("program.publish", { program_id: social }, owner);
  const byLevel = [...members].sort((a, b) => a.level - b.level);
  for (const m of byLevel.slice(0, 11)) await tryOk("enrolment.join", { program_id: clinicFull, person_id: m.id }, desk);   // 8 places, then the waitlist
  for (const m of byLevel.filter((x) => x.level >= 3 && x.level <= 4.5).slice(0, 5)) await tryOk("enrolment.join", { program_id: clinicOpen, person_id: m.id }, desk);
  for (const m of members.filter((_, n) => n % 6 === 1).slice(0, 11)) await tryOk("enrolment.join", { program_id: social, person_id: m.id }, desk);
  // The demo coach's day: a class on Court 1 through today, so whoever picks Coach has one on now or next on My day,
  // whatever time they come. No fee: they'd each read owed on Today. Made before the week's courts, which go around them.
  const todayClasses: [number, number, string, string, number, number][] = [
    [9, 0, "Morning Drills", "Ejercicios matutinos", 2, 3.5], [12, 0, "Lunchtime Clinic", "Clínica del mediodía", 3, 4.5],
    [15, 0, "Afternoon Clinic", "Clínica de la tarde", 1.5, 3], [18, 0, "Evening Clinic", "Clínica de la noche", 3, 4.5],
    [20, 30, "Late Drills", "Ejercicios nocturnos", 2.5, 4]];
  for (const [n, [h, min, name, es, lo, hi]] of todayClasses.entries()) {
    const id = await program({ kind: "clinic", name, capacity: 8, price_cents: 0, level_min: lo, level_max: hi, translations: { es: { name: es } } });
    const start = at(0, h, min);
    await ok("session.add", { program_id: id, starts_at: iso(start), ends_at: iso(new Date(start.getTime() + 90 * 60_000)), court_ids: [doubles[0]!.id], coach_id: coaches[0] }, owner);
    await ok("program.publish", { program_id: id }, owner);
    for (const m of byLevel.filter((x) => x.level >= lo && x.level <= hi).slice(n * 2, n * 2 + 6 + (n % 2))) await tryOk("enrolment.join", { program_id: id, person_id: m.id }, desk);
  }

  phase("programs");
  // The league: eight pairs, a round-robin, the first weeks played. Made in the past, as it was then.
  const leagueStart = at(-35, 12);
  // No entry fee: its sixteen places would each read owed at the desk on every league night, and paid now they'd post
  // as today's takings (the books date a payment when it's made).
  const league = (await ok("program.create", { location_id: loc, kind: "league", name: "Autumn League", capacity: 16, price_cents: 0, translations: { es: { name: "Liga de otoño" } } }, owner, leagueStart)).program_id as string;
  // League night once a week on Courts 4 and 5, from five weeks ago to two weeks on.
  await ok("session.add", { program_id: league, starts_at: iso(at(-35, 19)), ends_at: iso(at(-35, 22)), court_ids: [doubles[3]!.id, doubles[4]!.id], weeks: 8 }, owner, leagueStart);
  await ok("program.publish", { program_id: league }, owner, leagueStart);
  const leaguers = [...members].sort((a, b) => b.level - a.level).slice(0, 16);
  for (const m of leaguers) await ok("enrolment.join", { program_id: league, person_id: m.id }, desk, leagueStart);
  for (let k = 0; k < 16; k += 2) await ok("entry.pair", { program_id: league, person_a: leaguers[k]!.id, person_b: leaguers[k + 1]!.id }, owner, leagueStart);
  await ok("competition.draw", { program_id: league, format: "league", match_format: "best_of_three", match_minutes: 90 }, owner, leagueStart);
  const fixtures = await db.selectFrom("fixture").select(["id"]).where("program_id", "=", league).orderBy("round").orderBy("slot").execute();
  // Placed week by week (Tuesday and Thursday evenings, from five weeks ago): those already played have their scores.
  let placed = 0, scored = 0;
  for (const [n, f] of fixtures.entries()) {
    const week = Math.floor(n / 4), slot = n % 4, start = at(-35 + week * 7, slot < 2 ? 19 : 20, slot < 2 ? 0 : 30);
    if (week > 7) break;
    const c = doubles[3 + (slot % 2)]!;
    const madeAt = new Date(Math.min(start.getTime() - 3 * 864e5, now.getTime()));
    if (!(await tryOk("fixture.place", { fixture_id: f.id, court_id: c.id, starts_at: iso(start) }, owner, madeAt))) continue;
    placed++;
    if (start.getTime() + 2 * 3600_000 < now.getTime()) {
      const won = r.chance(0.5), close = r.chance(0.4);
      const sets = close ? [{ a: won ? 6 : 4, b: won ? 4 : 6 }, { a: won ? 3 : 6, b: won ? 6 : 3 }, { a: won ? 10 : 7, b: won ? 7 : 10 }] : [{ a: won ? 6 : 3, b: won ? 3 : 6 }, { a: won ? 6 : 4, b: won ? 4 : 6 }];
      if (await tryOk("fixture.score", { fixture_id: f.id, sets, final: true }, owner, new Date(start.getTime() + 2 * 3600_000))) scored++;
    }
  }
  counts.league_fixtures_placed = placed; counts.league_fixtures_scored = scored;

  phase("league");
  // ---- Court bookings: this week mostly booked at peak and part-booked off-peak, and eight weeks behind ----
  const regulars = members;
  let bookings = 0;
  // How a court this week is paid: today's, most in the app by card ahead of time (the stand-in payment provider settles
  // it at once), some at the desk, and a deliberate few not yet ("balance due" at the desk). The books post a payment
  // when it's made, which is seed time (today, 4:00 after a reset), so only what a club takes in one day is paid: today's
  // courts, and a few later ones booked and paid today. The rest of the week is paid at the club on the day, as the
  // days behind today (like the eight weeks before them) are left in the books unpaid rather than counted as today's.
  type Pay = "app" | "desk" | "none";
  const inApp = new Map<string, number[]>();   // each organiser's courts this week, by when they end
  const settle = async (paymentId: string, when: Date) => {
    counts.actions!++;
    await runAsSystem(db, "payment.settle", { payment_id: paymentId, outcome: "succeeded" }, "demo_seed", { now: when });
  };
  const book = async (court: { id: string }, start: Date, minutes: number, o: { open?: boolean; players?: number; pay?: Pay; when?: Date; organiser?: { id: string; level: number } } = {}) => {
    const org = o.organiser ?? r.pick(regulars), others = regulars.filter((m) => m.id !== org.id);
    const count = o.players ?? 4, places: { person_id: string; paid?: boolean }[] = [{ person_id: org.id }];
    while (places.length < count) { const p = r.pick(others); if (!places.some((x) => x.person_id === p.id)) places.push({ person_id: p.id }); }
    // A member has at most three courts of their own ahead in the app (the club's limit): past that, the desk books it.
    const madeAt = o.when ?? new Date(Math.min(start.getTime() - (2 + r.int(5)) * 864e5, now.getTime()));
    const band = { level_min: Math.max(1, org.level - 0.75), level_max: Math.min(7, org.level + 0.75), rated: true };
  
    const ends = inApp.get(org.id) ?? [], mine = ends.filter((e) => e > madeAt.getTime()).length;
    inApp.set(org.id, [...ends, start.getTime() + minutes * 60_000]);
    if (o.pay === "app" && mine < 3) {
      // The organiser books and pays in the app; an open match's second player joins and pays their part the same way.
      const x = await tryOk("booking.request", { court_id: court.id, starts_at: iso(start), minutes, person_id: org.id, ...(o.open ? { pay: "split", players: 4, open: band } : { pay: "whole", players: count }) }, as(org.id), madeAt);
      if (x?.payment_id) {
        await settle(x.payment_id, new Date(madeAt.getTime() + 60_000));
        if (o.open) {
          const mate = others.find((m) => m.level >= band.level_min && m.level <= band.level_max) ?? others[0]!;
          const j = await tryOk("booking.join", { booking_id: x.booking_id, person_id: mate.id }, as(mate.id), new Date(madeAt.getTime() + 3600_000));
          if (j?.payment_id) await settle(j.payment_id, new Date(madeAt.getTime() + 3600_000 + 60_000));
        }
        bookings++;
        return x.booking_id as string;
      }
    }
    const paid = o.pay === "app" || o.pay === "desk";
    const input: Record<string, unknown> = o.open
      ? { court_id: court.id, starts_at: iso(start), minutes, pay: "split", places: paid ? places.map((p) => ({ ...p, paid: true })) : places, open: band, ...(paid ? { paid_method: "terminal" } : {}) }
      : { court_id: court.id, starts_at: iso(start), minutes, places: paid ? places.map((p, n) => (n ? p : { ...p, paid: true })) : places, ...(paid ? { paid_method: r.chance(0.3) ? "cash" : "terminal" } : {}) };
    const x = await tryOk("booking.create", input, desk, madeAt);
    if (x) bookings++;
    return x?.booking_id as string | undefined;
  };
  // One set of times for every day (the club's hours fit them all), so the club is the same whatever weekday it's built on.
  const SLOTS = [8, 9.5, 11, 12.5, 14, 15.5, 17, 18.5, 20] as const;
  const peak = (h: number) => h >= 17;
  const startOf = (days: number, h: number) => at(days, Math.floor(h), (h % 1) * 60);
  // The members' picker's three: each a member of a plan, with courts of their own this week (made first, so the
  // times are theirs) and a place in an open match.
  const pickers = [members[0]!, members[2]!, members[4]!];
  for (const m of pickers) inApp.set(m.id, [Infinity, Infinity]);
  for (const [n, m] of pickers.entries()) {
    const madeAt = at(-1, 20, n * 10);
    const x = await ok("booking.request", { court_id: doubles[n]!.id, starts_at: iso(startOf(1 + n, 18.5)), minutes: 90, pay: "whole", players: 4, person_id: m.id }, as(m.id), madeAt);
    await settle(x.payment_id, new Date(madeAt.getTime() + 60_000));
    for (const f of members.slice(60 + n * 3, 63 + n * 3)) await ok("booking.add_player", { booking_id: x.booking_id, person_id: f.id }, desk, new Date(madeAt.getTime() + 120_000));
    await ok("booking.create", { court_id: doubles[n + 1]!.id, starts_at: iso(startOf(4 + n, 9.5)), minutes: 90, places: [{ person_id: m.id, paid: true }, { person_id: members[70 + n]!.id }], paid_method: "terminal" }, desk, madeAt);
  }
  bookings += 6;
  // Late cancellations: paid courts called off an hour or two before, given back as club credit.
  let late = 0;
  for (const days of [-1, 1, 2]) {
    const c = courts[1 + late]!, start = startOf(days, 12.5);
    const id = await book(c, start, 90, { pay: "desk", when: new Date(Math.min(start.getTime() - 3 * 3600_000, now.getTime())) });
    if (!id) continue;
    if (await tryOk("booking.cancel", { booking_id: id, reason: "Running late from work", refund: "credit" }, desk, new Date(Math.min(start.getTime() - 3600_000, now.getTime())))) late++;
  }
  counts.late_cancellations = late;

  // A court closed for maintenance tomorrow morning.
  await ok("court.block", { court_ids: [doubles[3]!.id], starts_at: iso(at(1, 7)), ends_at: iso(at(1, 10)), reason: "maintenance", note: "Net and lines replaced", move_bookings: false }, owner);
  // ---- Playtomic copies on the Schedule: the mirror's own path, from a made-up Playtomic, on two linked courts ----
  // Before the club's own courts are booked, so each holds its court as a copy should.
  await ok("connector.map_court", { resource_id: "pt-court-4", resource_name: "Court 4", court_id: doubles[3]!.id }, owner);
  await ok("connector.map_court", { resource_id: "pt-court-5", resource_name: "Court 5", court_id: doubles[4]!.id }, owner);
  const ptNames = ["Alex Moreau", "Kit Branson", "Noa Sandoval", "Remy Castell", "Sasha Ilyin", "Tess Okafor", "Uma Rinaldi", "Wren Ashdown"];
  const pt = [];
  for (let k = 0; k < 6; k++) {
    const days = 1 + (k % 3), start = startOf(days, k < 3 ? 11 : 17), court = k % 2 ? "pt-court-5" : "pt-court-4";
    const players = [0, 1, 2, 3].map((j) => ({ participant_id: `pt-${k}-${j}`, name: ptNames[(k * 3 + j) % ptNames.length], email: null }));
    pt.push({ booking_id: `demo-${k + 1}`, resource_id: court, resource_name: court === "pt-court-4" ? "Court 4" : "Court 5", booking_type: k === 4 ? "OPEN_MATCH" : "REGULAR_BOOKING",
      booking_start_date: start.toISOString().slice(0, 19), booking_end_date: new Date(start.getTime() + 90 * 60_000).toISOString().slice(0, 19), price: "48 USD", payment_status: "PAID", origin: "APP",
      participant_info: { owner_id: `pt-${k}-0`, participants: players } });
  }
  const mirrored = await syncMirror(db, fakePlaytomic(pt), { now, daysBack: 1, daysAhead: 7 });
  counts.actions!++;
  counts.playtomic = (mirrored as { fetched?: number }).fetched ?? pt.length;

  // History: the regulars' weekly courts over the eight weeks before this one (one change books each series), each
  // ending before the days around today. Unpaid in the books: the books post a payment when the change is made, so
  // one made now for a past week would count today. They give occupancy, players' history and the reports' weeks.
  let series = 0;
  for (let dow = 0; dow < 7; dow++) for (const h of SLOTS) for (const c of courts) {
    if (!r.chance(peak(h) ? 0.4 : 0.1)) continue;
    const first = startOf(-58 + dow, h), org = r.pick(regulars);
    const x = await tryOk("booking.repeat", { court_id: c.id, starts_at: iso(first), minutes: 90, person_id: org.id, weeks: 8 }, desk, new Date(first.getTime() - 864e5));
    if (x) series++;
  }
  counts.weekly_series = series;
  phase("weekly series");
  // This week: from two days ago to six days ahead.
  const thisWeek: string[] = [], playedToday: string[] = [];
  let unpaidToday = 0;
  for (let days = -2; days <= 6; days++) {
    for (const h of SLOTS) {
      for (const [ci, c] of courts.entries()) {
        const p = peak(h) ? (days <= 2 ? 0.95 : 0.8) : (days <= 2 ? 0.25 : 0.12);
        if (!r.chance(p)) continue;
        const start = startOf(days, h), past = start.getTime() < now.getTime();
        // Open matches looking for a 4th: a few in the days ahead.
        const open = !past && days >= 2 && ci < 5 && r.chance(0.12);
        // Today's first three are still owed at the desk, the rest paid, mostly in the app; later days, a few paid in the
        // app today and the rest at the club on the day; the days behind, unpaid in the books like the weeks before.
        const roll = r.next();
        const pay: Pay = days < 0 ? "none" : days > 0 ? (roll < 0.1 ? "app" : "none")
          : unpaidToday < 3 && !open ? "none" : roll < 0.75 ? "app" : "desk";
        const id = await book(c, start, 90, { open, players: c.id === singles.id ? 2 : open ? 3 : 4, pay });
        if (id && days === 0 && pay === "none") unpaidToday++;
        if (!id) continue;
        thisWeek.push(id);
        if (days === 0 && past) playedToday.push(id);
      }
    }
  }
  counts.week_bookings = thisWeek.length;
  counts.unpaid_today = unpaidToday;
  counts.bookings = bookings;

  phase("week");
  // Today's played courts are checked in; a few are no-shows from earlier this week.
  for (const b of playedToday) await tryOk("booking.check_in", { booking_id: b }, desk);
  const pastWeek = await db.selectFrom("booking").innerJoin("court_time", "court_time.booking_id", "booking.id").innerJoin("booking_player", "booking_player.booking_id", "booking.id")
    .select(["booking.id", "booking_player.id as seat", sql<Date>`lower(court_time.during)`.as("starts")]).where("booking.id", "in", thisWeek).where(sql<boolean>`upper(court_time.during) < ${now} AND lower(court_time.during) > ${new Date(now.getTime() - 47 * 3600_000)}`).where("booking_player.removed_at", "is", null).where("booking_player.person_id", "is not", null).orderBy("booking.id").orderBy("booking_player.id").execute();
  let noShows = 0;
  for (const [n, s] of pastWeek.entries()) if (n % 37 === 5 && noShows < 4 && await tryOk("booking.mark_no_show", { booking_player_id: s.seat }, desk, new Date(new Date(s.starts).getTime() + 3600_000))) noShows++;
  counts.no_shows = noShows;

  // Lessons: a few private lessons this week with the coaches.
  let lessons = 0;
  for (let k = 0; k < 4; k++) {
    const m = members[20 + k * 3]!, days = 1 + k, start = at(days, k % 3 === 0 ? 10 : 15);
    if (await tryOk("booking.create_lesson", { coach_id: coaches[k % 3], starts_at: iso(start), minutes: 60, location_id: loc, pay: "whole", places: [{ person_id: m.id, paid: true }], paid_method: "terminal" }, desk)) lessons++;
  }
  counts.lessons = lessons;


  phase("extras");
  // ---- Money at the desk: passes, a gift card, memberships sold today ----
  const pass10 = (await ok("pass_product.set", { name: "10 Court Pass", covers: "courts", price_cents: 30000, uses: 10, valid_days: 365, on_sale: true }, owner)).product_id as string;
  await ok("pass_product.set", { name: "5 Clinic Pass", covers: "programs", program_kinds: ["clinic"], price_cents: 15000, uses: 5, valid_days: 365, on_sale: true }, owner);
  for (const m of members.slice(40, 41)) await ok("pass.sell", { person_id: m.id, product_id: pass10, cents: 30000, method: "terminal" }, desk);
  await ok("gift_card.sell", { person_id: members[44]!.id, cents: 10000, method: "cash", for_name: "Jamie", message: "Happy birthday! See you on court." }, desk);
  for (const m of members.filter((_, n) => n % 2 === 1 && n >= 6).slice(0, 2)) await ok("membership.sell", { person_id: m.id, plan_id: planClub, cents: 7900, method: "terminal" }, desk);

  // ---- Messages: the club's facts, members' questions (one still waiting), and a draft for next week ----
  const facts = [
    { topic: "parking", question_en: "Where do I park?", answer_en: "Free parking in the lot beside the courts, and bike racks by the entrance.", question_es: "¿Dónde me estaciono?", answer_es: "Hay estacionamiento gratis junto a las canchas y lugar para bicicletas en la entrada." },
    { topic: "facilities", question_en: "Can I rent a racket?", answer_en: "Yes, at the desk: $5 for a session, balls included.", question_es: "¿Puedo rentar una raqueta?", answer_es: "Sí, en la recepción: $5 por sesión, con pelotas incluidas." },
    { topic: "bookings", question_en: "How far ahead can I book?", answer_en: "Seven days ahead, or fourteen with a membership.", question_es: "¿Con cuánta anticipación puedo reservar?", answer_es: "Siete días antes, o catorce con una membresía." },
  ];
  for (const f of facts) await ok("fact.create", { ...f, public: true }, owner);
  const asks = [
    { who: members.filter((m) => !m.es)[3]!, body: "Is the indoor court open when it rains?", answer: "It is: Court 1 is indoor and Court 2 is covered, so both play in the rain." },
    { who: members.filter((m) => m.es)[5]!, body: "¿Hay clases para niños los sábados?", answer: "¡Sí! La Academia junior también tiene grupo los sábados en la mañana. Puedes inscribirte en la app." },
    { who: members.filter((m) => !m.es)[15]!, body: "Can I bring a guest who isn't a member?", answer: "Of course. Guests pay the regular price for their part of the court." },
    { who: members.filter((m) => !m.es)[22]!, body: "Do you have showers? I'd come before work.", answer: null },
  ];
  for (const q of asks) {
    const id = (await ok("question.ask", { person_id: q.who.id, body: q.body }, as(q.who.id))).question_id as string;
    if (q.answer) await ok("question.answer", { question_id: id, body: q.answer, close: true }, desk);
  }
  await ok("template.save", { name: "Holiday hours", subject_en: "Holiday hours at Kestrel Padel", body_en: "We're open 9 AM to 5 PM on the holiday, with the Americano moved to Saturday. See you on court!",
    subject_es: "Horario de fiestas en Kestrel Padel", body_es: "Abrimos de 9 AM a 5 PM el día festivo, y el Americano pasa al sábado. ¡Nos vemos en la cancha!" }, owner);

  phase("money+messages");
  phase("playtomic");
  // ---- Who the role pickers sign in as: the owner, the desk, a coach, and three members with this week's courts ----
  const people: DemoPeople = { owner: owner.personId!, desk: desk.personId!, coach: coaches[0]!, members: pickers.map((m) => m.id) };
  await writeDemoMark(db, people, DEMO_SEED_VERSION, now);
  return { people, counts, ms: Date.now() - t0 };
}

