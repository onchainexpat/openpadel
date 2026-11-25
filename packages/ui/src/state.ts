// Who is signed in, the club, and the language: the three things every screen reads.
import { signal, computed, effect } from "@preact/signals";
import { pageTitle, type AppKind } from "./title.ts";
import { h, type ComponentType } from "preact";
import { lazy } from "preact-iso";
import { useState } from "preact/hooks";
import { format, LANGS, pickLang, setAssistantName, setClubFormat, setHosted, type Catalog, type Key, type Lang, type Params, formatLocale } from "@kumi/i18n/format";
import { brandColours } from "./brand.ts";
import { wallToMoment } from "./club_clock.ts";
export { brandColours, contrastOf } from "./brand.ts";

export type Me = { person: { id: string; display_name: string; locale: string }; signed_in_with: "email_code" | "phone_code" | "passkey" | "two_factor"; lang: Lang;
  /** False for an account that joined by phone and hasn't added an email: the members' app asks for one, never requires it. */
  has_email?: boolean;
  email?: string | null;
  /** The club's email can't reach their address (email_suppression.ts): a bounce, a spam complaint, or the email service's own list. */
  email_problem?: { reason: "bounce" | "complaint" | "provider"; since: string; detail: string | null } | null;
  /** A role the club made has its own name; the built-in ones are worded by key. */
  roles: { key: string; name?: string | null; location_id: string | null }[];
  /** This session still owes its second step ("verify"), or has none set up yet ("setup"): the apps show only that. */
  gate?: "setup" | "verify" | null;
  /** Someone whose only staff roles are the club's own: the areas those cover (null for everyone else). */
  areas?: string[] | null;
  /** For those people: which of the staff screens' changes their roles allow (null: everyone else, as their role always has). */
  can?: string[] | null;
  /** Whether the server lets them read the Playtomic page (/staff/mirror): a role reading every area, or one the club
   *  made covering bookings; not bookings that come only from coaching. */
  playtomic?: boolean;
  /** For a staff role kept to one location: the whole club's changes it can't make, whose buttons stay hidden. */
  cannot?: string[];
  /** Which of the changes the Schedule's + Create starts any of their roles allows, built-in roles included. */
  creates?: string[];
  /** A junior with a login of their own: their parents' rules apply, and payments go on the family card. */
  kid?: { friends: boolean } | null;
  /** The day the club's Kumi ends (leaving.ts), for owners and managers: the staff app says so at the top. */
  leaving?: string | null;

  /** Signed in with support access the owner gave (it reads as a manager; what it may change is the server's call). */
  support?: { name: string; level: "view" | "manager"; ends_at: string } | null;
  /** For owners and managers: support access under way at the club, for the banner. */
  support_now?: { name: string; level: "view" | "manager"; ends_at: string }[];
  /** An account made for support access, whose access has ended. */
  support_ended?: boolean;
  /** Moved in from Playtomic and not welcomed yet: the members' app shows its welcome once (Welcome.tsx). */
  welcome?: boolean;
  /** Their first sign-in in that app: it plays its short welcome once (Greeting.tsx). The staff app's is only for staff. */
  greet_member?: boolean; greet_staff?: boolean };
export type Club = { /** Where a sign-in code emailed goes: "log" with no email service set up, "practice" to test addresses only. */
  mail?: "sent" | "log" | "practice"; name: string; brand_colour: string; /** The software staff used before (presets.ts in the staff app): its words and order. */ coming_from?: string; languages: string[]; default_language: Lang; drafts?: boolean; court_bookings?: boolean; players_chat?: boolean; gift_cards?: boolean; passes?: boolean; promos?: boolean; gift_card_min_cents?: number; gift_card_max_cents?: number; memberships?: boolean; lessons?: boolean; competitions?: boolean; public_page?: boolean; phone_sign_in?: boolean; member_url?: string;
  /** The club's host made it read-only (read_only.ts): both apps say so at the top. */
  read_only?: boolean;
  /** The club's Kumi moved to another server (club_exit.ts): this one says where, and sends nothing. */
  moved?: boolean; moved_to?: string | null;
  /** The club's logo as its icon (the logo on the colour or tile it reads on), for the apps' headers; null: none. */
  logo?: string | null;
  /** The start screen's mark (the logo, or the one drawn from the name), named for the brand so a change shows at once. */
  mark?: string;
  /** The club's own terms and privacy policy for members (Policies.tsx), when it has set them. */
  terms_url?: string | null; privacy_policy_url?: string | null;
  /** The club's own clock (IANA zone): every time the apps show is on it, wherever the reader's phone is set. */
  time_zone?: string;
  /** The club's currency (ISO 4217) and formats (BCP 47): every amount the apps show and read is in them. */
  currency?: string; format_locale?: string;
  /** The club's country (ISO 3166-1): the billing country the card form starts on. */
  country?: string;
  /** Prices that include the tax, and what the club calls it (VAT, IVA...). */
  prices_include_tax?: boolean; tax_label?: string | null;
  /** Kumi's hosted service runs this install: "Runs on Kumi" shows, and staff read Kumi for the product. */
  hosted?: boolean;
  /** The club's own name for its assistant ("Ask Kumi"), or null for the install's (the product's name). */
  assistant_name?: string | null;
  /** The public demo (OPENPADEL_DEMO=1 on the server): the demo bar and role pickers show (Demo.tsx, loaded only then), with
   *  the "Get it for your club" link (none when null) and the nightly reset's time on the club's clock ("04:00"). */
  demo?: boolean; demo_signup_url?: string | null; demo_resets_at?: string };

export const me = signal<Me | null | undefined>(undefined);      // undefined: not loaded yet
/** Whether to offer a button for a change: a role the club made may not allow it, and a role kept to one location
 *  doesn't make the whole club's changes (the server decides either way). */
export const mayDo = (action: string) => (!me.value?.can || me.value.can.includes(action)) && !me.value?.cannot?.includes(action);
/** Whether to offer a way to make something new (+ Create, New program): mayDo, and one of their roles allows it at all
 *  (a built-in role too: a front desk doesn't make programs). */
export const mayCreate = (action: string) => mayDo(action) && (me.value?.creates?.includes(action) ?? true);
/** Whether the signed-in person's staff roles reach a location: a role kept to none reaches every one. Only to hide
 *  what the server would refuse ("your role doesn't cover this location"); the server still decides. */
export const coversLocation = (locationId: string | null | undefined) =>
  !locationId || (me.value?.roles ?? []).some((r) => r.key !== "member" && (!r.location_id || r.location_id === locationId));
/** The account was just deleted: the sign-in page says so. */
export const farewell = signal(false);
export const club = signal<Club | null>(null);
// The club's currency and formats reach every amount the app shows or reads (format.ts) as soon as /club loads.
// Hosted by Kumi: staff read "Kumi" for the product name ({product}), and both apps show "Runs on Kumi".
// The assistant's name the club set fills {assistant} (Ask Kumi); without one, the product's name.
effect(() => { const c = club.value; if (c) { setHosted(Boolean(c.hosted)); setAssistantName(c.assistant_name ?? null); } });
effect(() => { const c = club.value; if (c) setClubFormat({ ...(c.currency ? { currency: c.currency } : {}), ...(c.format_locale ? { locale: c.format_locale } : {}) }); });
export const lang = signal<Lang>(pickLang(navigator.language));

// The wording: only this app's keys, one language at a time, fetched when it's first needed (the build
// makes the modules: packages/i18n/src/vite.ts). Each language comes in two parts: what the first screen says,
// and the rest, which the pages loaded later wait for (lazyPage). Until a new language arrives whole, text stays
// in the old one.
type Part = () => Promise<{ default: Catalog }>;
const wordingIn: Record<Lang, { first: Part; rest: Part }> = {
  en: { first: () => import("virtual:kumi-wording/en"), rest: () => import("virtual:kumi-wording/en/rest") },
  es: { first: () => import("virtual:kumi-wording/es"), rest: () => import("virtual:kumi-wording/es/rest") },
};
const catalogs = signal<Partial<Record<Lang, Catalog>>>({});
const fetching = new Map<string, Promise<Catalog>>();
function part(l: Lang, p: "first" | "rest"): Promise<Catalog> {
  const k = `${l}/${p}`;
  if (!fetching.has(k)) fetching.set(k, wordingIn[l][p]().then((m) => m.default, (e) => { fetching.delete(k); throw e; }));
  return fetching.get(k)!;
}
const add = (l: Lang, c: Catalog) => { catalogs.value = { ...catalogs.peek(), [l]: { ...catalogs.peek()[l], ...c } }; };
/** Just what the first screen says, in this language. */
const firstWording = (l: Lang): Promise<void> => part(l, "first").then((c) => add(l, c));
/** All of a language's wording, put in at once. */
const loadWording = (l: Lang): Promise<void> => Promise.all([part(l, "first"), part(l, "rest")]).then(([a, b]) => add(l, { ...a, ...b }));
/** Settles once the first language's first-screen wording is in; the apps draw their first screen after it. */
export const wordingReady: Promise<void> = firstWording(lang.peek()).catch(() => undefined);
// The rest of the wording follows once the app knows who's here (loadMe), in their language, not the browser's.
let following = false;
const followLanguage = () => { if (!following) { following = true; effect(() => { loadWording(lang.value).catch(() => undefined); }); } };
/** A page loaded when it's first opened (preact-iso's lazy), which also waits for the rest of the wording. Each is
 *  tried twice. Still missing, the page never draws without its words: if the server now runs another release
 *  (this page's files have gone with the old one), the app reloads once for it; otherwise (offline, a network
 *  blip) it says the page didn't load, with a button that tries again, no reload. */
/** What to say when a code has been emailed: that it was, or, on a server that doesn't send email yet (or only to its
 *  test addresses), the truth: it's in the server's log, and whoever runs the server has it. */
export const emailedNote = (sent: string): string => club.value?.mail === "log" ? t("ui.code_in_log") : club.value?.mail === "practice" ? t("ui.code_practice") : sent;
export const lazyPage = <T extends ComponentType<any>>(load: () => Promise<T>) =>
  lazy(() => loadPage(load).catch(async () => (await newRelease() && reloadOnce() ? new Promise<never>(() => {}) : unloaded(load)) as Promise<T> | T));
const twice = <R>(f: () => Promise<R>) => f().catch(() => f());
const loadPage = <T,>(load: () => Promise<T>) => Promise.all([twice(load), twice(() => loadWording(lang.peek()))]).then(([c]) => c);
/** Whether the server runs another release than this page came from: its page answers and names another entry
 *  file. False when it can't be reached, answers with an error or with no app page, or names this one. */
async function newRelease(): Promise<boolean> {
  const mine = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src");
  if (!mine || !navigator.onLine) return false;
  try {
    const res = await fetch("/", { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return false;
    const entry = /<script[^>]*type="module"[^>]*src="([^"]+)"/.exec(await res.text())?.[1];
    return Boolean(entry) && entry !== mine;
  } catch { return false; }
}
const RELOADED = "kumi:reloaded";
function reloadOnce(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED) ?? 0) < 60_000) return false;
    sessionStorage.setItem(RELOADED, String(Date.now()));
  } catch { return false; }   // no storage: no way to tell a second reload from the first, so none
  location.reload();
  return true;
}
/** In place of a page that wouldn't load, with the first screen's words (always here): try again, and draw the
 *  page once it comes; or, for a release since replaced that a reload a minute ago didn't fix, reload. */
function unloaded<T extends ComponentType<any>>(load: () => Promise<T>) {
  return function Unloaded(props: Record<string, unknown>) {
    const [page, setPage] = useState<{ c: T } | null>(null), [state, setState] = useState<"failed" | "trying" | "updated">("failed");
    if (page) return h(page.c, props);
    if (state === "updated") return h("p", { class: "notice" }, t("ui.app_updated"), " ", h("button", { class: "small", onClick: () => location.reload() }, t("ui.reload")));
    const again = () => { setState("trying"); loadPage(load).then((c) => setPage({ c }), async () => setState(await newRelease() ? "updated" : "failed")); };
    // The oops drawing, as Illustration.tsx draws it (this file stays plain TypeScript, which the tests load).
    return h("div", { class: "card empty page-not-loaded" }, h("span", { class: "illus illus-oops illus-s", "aria-hidden": "true" }),
      h("p", null, t("ui.page_not_loaded")), h("p", null, h("button", { class: "small", disabled: state === "trying", onClick: again }, t("ui.try_again"))));
  };
}
export const t = (key: Key, params?: Params) => {
  const all = catalogs.value, l = all[lang.value] ? lang.value : lang.value === "en" ? "es" : "en";
  // A key the language's first part doesn't have yet (a page opened before the rest arrived) comes from the other.
  const has = (x: Lang) => all[x]?.[key] !== undefined, from = has(l) ? l : LANGS.find(has) ?? l;
  // Words that name the assistant draw again when the club gives it another name (Settings).
  const m = all[from]?.[key];
  if (m !== undefined && (typeof m === "string" ? m : m.other).includes("{assistant}")) void club.value;
  return format(all[from] ?? {}, from, key, params);
};
// ---- Passkeys, in plain words ----
/** The browser's name for a passkey failure (its own message is for developers), or null when it isn't one:
 *  each screen says it in plain words (sign-in: "didn't work"; the profile: why it wasn't saved). */
export function passkeyFailure(e: unknown): string | null {
  const name = (e as { name?: string } | null)?.name ?? "";
  return ["NotAllowedError", "AbortError", "InvalidStateError", "NotSupportedError", "SecurityError"].includes(name) ? name : null;
}

// ---- The club's colour, readable on both themes (brand.ts) ----
/** The club's colour as the apps paint it (styles.css): as it is for fills, with white or near-black text on them,
 *  whichever reads; and a tint of it for links, outlines and notes that reads at 4.5:1 on the light theme's
 *  background and cards and on the dark theme's (a club's dark green, as it is, is unreadable on the dark theme). */
/** The tab's title, from the club's name (title.ts): set when the club is known, and again when it's renamed. */
export function applyTitle(name: string | null | undefined, app: AppKind) { if (name?.trim()) document.title = pageTitle(name, app); }

export function applyBrand(colour: string) {
  const st = document.documentElement.style, b = brandColours(colour);
  // The fill is the club's colour, darkened only where neither white nor near-black text would read on it.
  st.setProperty("--brand", b?.fill ?? colour);
  // The phone's status bar in the same colour, as the installed app's manifest has it.
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) { meta = document.createElement("meta"); meta.name = "theme-color"; document.head.appendChild(meta); }
  meta.content = b?.fill ?? colour;
  if (!b) return;
  st.setProperty("--brand-ink-light", b.inkLight); st.setProperty("--brand-ink-dark", b.inkDark); st.setProperty("--on-brand", b.onBrand);
}

/** The server's clock, as its last answer gave it (its Date header): a phone's own can be hours out. */
let skew = 0;
export const serverNow = () => Date.now() + skew;
/** A moment on the club's clock, in the reader's language: a member away from home, or a phone set to the wrong
 *  zone, still sees the club's times. `zone` is for a location of its own; without one it's the club's. Every date
 *  and time the apps show goes through here (club_time.test.ts holds them to it). */
export function clubTime(at: string | number | Date, opts: Intl.DateTimeFormatOptions, zone?: string | null): string {
  return new Intl.DateTimeFormat(formatLocale(lang.value), { ...opts, timeZone: zone || club.value?.time_zone || undefined }).format(new Date(at));
}
/** What staff type into a date and time box ("2026-11-06T17:00") is the club's clock, not the device's: the exact
 *  moment it names, as the server takes it (UTC; club_clock.ts). Every typed date and time goes through here
 *  (club_time.test.ts holds them to it). `zone` is for a location of its own. */
export const clubMoment = (local: string, zone?: string | null): string =>
  // Before the club has loaded (it loads with the app), the device's own zone, as clubTime shows times then.
  wallToMoment(local, zone || club.value?.time_zone || Intl.DateTimeFormat().resolvedOptions().timeZone);
/** A moment: the time when it's today, the day and time when it isn't (a place offered at night is held into the next day). */
export function shortTime(iso: string): string {
  const day = (x: string | number) => clubTime(x, { year: "numeric", month: "numeric", day: "numeric" });
  return clubTime(iso, { ...(day(iso) === day(serverNow()) ? {} : { weekday: "short" as const }), hour: "numeric", minute: "2-digit" });
}
/** How many inbox messages are unread, for the nav; checked when the app opens and every minute. */
export const unread = signal(0);
export async function loadUnread(): Promise<void> {
  try { unread.value = (await api<{ unread: number }>("/my/inbox")).unread; } catch { /* signed out or offline: keep the last count */ }
}
/** How many chat messages are unread in the member's games (chat.ts), for the nav; checked with the inbox. */
export const chatsUnread = signal(0);
export async function loadChatsUnread(): Promise<void> {
  if (!club.value?.players_chat) { chatsUnread.value = 0; return; }
  try { chatsUnread.value = (await api<{ unread: number }>("/my/chats/unread")).unread; } catch { /* signed out or offline: keep the last count */ }
}
export const isStaff = computed(() => (me.value?.roles ?? []).some((r) => r.key !== "member"));

export class ApiError extends Error { code: string; status: number; constructor(code: string, message: string, status: number) { super(message); this.code = code; this.status = status; } }

export async function api<T = any>(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(path, { method: body === undefined ? "GET" : "POST", credentials: "same-origin",
    headers: { "content-type": "application/json", "accept-language": lang.value, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  // The server's clock, for what the screens compare with now: only a real difference counts (the header is to the second).
  const said = Date.parse(res.headers.get("date") ?? "");
  if (!isNaN(said) && Math.abs(said - Date.now() - skew) > 5_000) skew = said - Date.now();
  const json = await res.json().catch(() => ({}));
  // Support access that ended mid-session: who they are now is read again, so the app says it ended.
  if (res.status === 403 && json.error === "error.staff_only" && me.value?.support && path !== "/me") void loadMe();
  if (!res.ok) throw new ApiError(json.error ?? "error", json.message ?? res.statusText, res.status);
  return json as T;
}

/** Sign out of this device. Its notifications go too: the server stops sending to it, and the browser drops the
 *  subscription, so on a shared phone the next person doesn't get the last one's messages (they turn notifications on
 *  for themselves on their profile). */
export async function signOutHere(): Promise<void> {
  let sub: PushSubscription | null = null;
  try { sub = (await (await navigator.serviceWorker?.getRegistration("/"))?.pushManager?.getSubscription()) ?? null; } catch { /* no service worker here */ }
  await api("/auth/sign-out", sub ? { endpoint: sub.endpoint } : {});
  await sub?.unsubscribe().catch(() => false);
  me.value = null;
}

/** The app couldn't reach the club while it started (no connection, or the server not answering): the start screen
 *  says so and tries again when the phone is back online (boot.ts), rather than showing sign-in to someone signed in. */
export const unreachable = signal(false);
export async function loadMe(): Promise<void> {
  try { const m = await api<Me>("/me"); await firstWording(m.lang).catch(() => undefined); unreachable.value = false; me.value = m; lang.value = m.lang; }
  catch (e) {
    // Only while starting: a signed-out answer (401) is sign-in; no answer, or the server failing, is "can't reach".
    if (me.peek() === undefined && !(e instanceof ApiError && e.status < 500)) unreachable.value = true;
    else me.value = null;
  }
  followLanguage();
}
