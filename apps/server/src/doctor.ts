// `kumi doctor`: is this Kumi set up and working? Each check says what it found and, when it isn't fine,
// the next step. An agent setting up a club runs it first and after every step, and works on the first
// check that isn't fine. It only reads: nothing here changes the club or sends anything.
import { existsSync, readdirSync, statSync } from "node:fs";
import { both, money, type Key, type Params, type Text } from "@kumi/i18n";
import { answerCounts, heartbeat, monthOf, clubStripeAccount, dayText, emailDomain, suppressionCounts, heartbeats, heldSummary, leavingOn, localDate, localParts, movedAway, parseSecretKey, pendingMigrations, ownCatalog, pluginSecrets, problemText, readOnlySince, StripeProvider, textCounts, textingRegistration, usageGaps, usageView, type Db, type Manifest } from "@kumi/core";
import { s3FromEnv } from "./s3.ts";
import { offsitePrunes } from "./backups.ts";
import { archiverFailing, archiverState, PITR_CONF, PITR_TEST_WAIT_MS } from "./pitr.ts";
import { checkTwilio, hasSender, twilioFromEnv } from "./twilio.ts";
import { checkSendingDomain } from "./mailer.ts";
import { answerModels, checkAnswerKeys } from "./answerer.ts";
import { memberUrl, walletDomainOf } from "./addresses.ts";
import { VERSION } from "./version.ts";
import { pluginsHealth } from "./plugins.ts";
import { demoAsked, demoMark, demoStartProblems, namesThatDiffer, oldNamesInUse, serviceEnv, SERVICES, setting, settingName } from "@kumi/core";

export type CheckState = "ok" | "warn" | "fail" | "off";
export interface Check { id: string; state: CheckState; text: Text; doc?: string;
  /** Which of the check's sentences it is (doctor.<key>), for the Connectors page to tell waiting from a problem. */ key?: string;
  /** The raw detail behind a plain sentence (a plugin's network error), for `doctor --json` and the logs. */ detail?: string }
type Env = Record<string, string | undefined>;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export async function doctor(db: Db, fileEnv: Env = process.env, deps: { fetch?: Fetch; now?: Date; resolveTxt?: (name: string) => Promise<string[][]> } = {}): Promise<Check[]> {
  // Every check reads the settings as the services do: the settings file, then what the owner set in the app (the vault).
  const env = await serviceEnv(db, fileEnv);
  const checks: Check[] = [], now = deps.now ?? new Date(), production = env.NODE_ENV === "production";
  // Docker installs (the image sets KUMI_INSTALL=docker, read as OPENPADEL_INSTALL) run backups from a service, not systemd timers.
  const docker = setting("INSTALL", env) === "docker", opsDoc = docker ? "deploy/docker/README.md" : "deploy/README.md", d = docker ? "_docker" : "";
  const add = (id: string, state: CheckState, key: string, params: Params = {}, doc?: string) =>
    checks.push({ id, state, text: both(`doctor.${key}` as Key, params), key, ...(doc ? { doc } : {}) });
  add("version", "ok", "version", { version: VERSION });

  // A missing table (42P01) only means a new database: connected, nothing set up yet.
  try { await db.selectFrom("club").select("name").limit(1).execute().catch(async (e) => { if (e?.code === "42P01") return []; throw e; }); add("database", "ok", "database.ok"); }
  catch (e) { add("database", "fail", "database.fail", { error: (e as Error).message.split("\n")[0]! }, "docs/setup/accounts/server.md"); return checks; }

  const m = await pendingMigrations(db);
  add("migrations", m.pending.length ? "warn" : "ok", m.pending.length ? "migrations.pending" : "migrations.ok", { count: m.pending.length || m.applied });
  if (m.applied === 0) { add("club", "fail", "club.missing", {}, "docs/setup/README.md"); return checks; }

  // The settings' names (settings.ts): the old KUMI_ ones still work, so it's only ever a gentle warning; and one set under
  // both names with different values says which is used.
  const old = oldNamesInUse(fileEnv), differ = namesThatDiffer(fileEnv);
  if (differ.length) add("setting_names", "warn", "setting_names.differ", { names: differ.map((n) => settingName(n)).join(", ") }, "docs/settings.md");
  else if (old.length) add("setting_names", "warn", "setting_names.old", { count: old.length }, "docs/settings.md");
  // Where each service's settings come from: the ones the owner set in the app, and any the settings file has as well
  // (which wins there).
  const inApp = SERVICES.flatMap((s) => s.fields.map((x) => settingName(x.setting))).filter((n) => env[n]?.trim() && !setting(n, fileEnv)?.trim());
  const pinned = (await db.selectFrom("vault_item").select("setting").where("active", "=", true).where("setting", "is not", null).execute().catch(() => []))
    .map((h) => h.setting!).filter((n) => setting(n, fileEnv)?.trim()).sort();
  if (inApp.length || pinned.length) add("service_settings", "ok", pinned.length ? (inApp.length ? "service_settings.both" : "service_settings.pinned") : "service_settings.in_app",
    { names: inApp.join(", "), pinned: pinned.join(", ") });

  const club = await db.selectFrom("club").select(["name", "time_zone", "terms_url", "privacy_policy_url"]).executeTakeFirst();
  if (!club) { add("club", "fail", "club.missing", {}, "docs/setup/README.md"); return checks; }
  add("club", "ok", "club.ok", { name: club.name, tz: club.time_zone });
  // The demo club (docs/setup/demo.md): one line when the settings file turns it on, or the database is the demo seed's.
  const mark = await demoMark(db).catch(() => null);
  if (demoAsked(fileEnv) || mark) {
    const problem = demoAsked(fileEnv) ? demoStartProblems({ env: fileEnv, vault: env, marked: Boolean(mark) }) : null;
    const reset = await heartbeat(db, "demo_reset").catch(() => null);
    if (!demoAsked(fileEnv)) add("demo", "off", "demo.marked_off", {}, "docs/setup/demo.md");
    else if (problem) add("demo", "fail", "demo.refused", { reason: problem }, "docs/setup/demo.md");
    else if (reset?.last_error) add("demo", "fail", "demo.reset_failed", { error: reset.last_error }, "docs/setup/demo.md");
    else add("demo", "ok", "demo.on", { when: dayText(localDate(reset?.last_ok_at ?? mark!.seeded_at, club.time_zone)) }, "docs/setup/demo.md");
  }
  // Read-only (read_only.ts), the host's switch: said while it's on, and nothing when it's off.
  const readOnly = await readOnlySince(db).catch(() => null);
  if (readOnly) add("read_only", "warn", "read_only.on", { since: dayText(localDate(readOnly, club.time_zone)) });
  // Moved (club_exit.ts): this server sends members nothing and takes nothing new; said while it's on.
  const moved = await movedAway(db).catch(() => null);
  if (moved) add("moved", "warn", moved.to ? "moved.on_to" : "moved.on", { since: dayText(localDate(moved.at, club.time_zone)), to: moved.to ?? "" });
  // The day the club's Kumi ends (leaving.ts), set by whoever runs its server: said while there is one.
  const leaving = await leavingOn(db).catch(() => null);
  if (leaving) add("leaving", "warn", "leaving.on", { date: dayText(leaving) });
  // What a restored export brought that was still waiting to go out on the old server (held.ts): said until it's sent or dropped.
  const held = await heldSummary(db).catch(() => null);
  if (held && held.messages + held.events) add("held", "warn", "held.on", { count: held.messages + held.events });
  const owner = await db.selectFrom("person_role").innerJoin("role", "role.id", "person_role.role_id").innerJoin("person", "person.id", "person_role.person_id")
    .select(["person.display_name", "person.email"]).where("role.key", "=", "owner").where("person_role.active", "=", true).where("person.email", "is not", null).executeTakeFirst();
  add("owner", owner ? "ok" : "fail", owner ? "owner.ok" : "owner.missing", owner ? { name: owner.display_name, email: owner.email! } : {});
  const courts = Number((await db.selectFrom("court").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n);
  add("courts", courts ? "ok" : "warn", courts ? "courts.ok" : "courts.none", { count: courts }, courts ? undefined : "docs/setup/README.md");

  // The address people use. In production it must be HTTPS and answer from outside.
  const reach = async (id: string, url: string) => {
    if (production && !url.startsWith("https://")) return add(id, "fail", `${id}.not_https`, { url }, "docs/setup/accounts/server.md");
    if (!production) return add(id, "ok", `${id}.dev`, { url });
    try {
      const r = await (deps.fetch ?? fetch)(`${url.replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(8000) });
      add(id, r.ok ? "ok" : "fail", r.ok ? `${id}.ok` : `${id}.down`, { url, error: `HTTP ${r.status}` }, r.ok ? undefined : "docs/setup/accounts/server.md");
    } catch (e) { add(id, "fail", `${id}.down`, { url, error: (e as Error).message }, "docs/setup/accounts/server.md"); }
  };
  const url = setting("PUBLIC_URL", env);
  if (!url) add("address", production ? "fail" : "warn", "address.unset", {}, "docs/setup/accounts/server.md");
  else {
    await reach("address", url);
    // The members' app's address, which the links members are sent use: checked too, when it isn't the same one.
    let members: string | null = null;
    try { members = memberUrl(url, env); } catch { /* OPENPADEL_PUBLIC_URL isn't an address: the check above says so */ }
    if (members && members !== url.replace(/\/$/, "")) await reach("members_address", members);
  }

  // Email: without it, sign-in codes and messages only reach the server's log.
  // Live (production, out of practice) with no email: the server refuses to start, since sign-in codes would only
  // reach the log, where anyone who can read it could sign in as any member.
  if (!setting("RESEND_API_KEY", env)) add("email", production && setting("PRACTICE", env) !== "1" ? "fail" : production ? "warn" : "off", production && setting("PRACTICE", env) !== "1" ? "email.off_live" : "email.off", {}, "docs/setup/accounts/resend.md");
  else if (!setting("MAIL_FROM", env)) add("email", "fail", "email.no_from", {}, "docs/setup/accounts/resend.md");
  else if (!production || setting("PRACTICE", env) === "1") add("email", "warn", "email.practice", { from: setting("MAIL_FROM", env)!, count: (setting("MAIL_TEST_TO", env) ?? "").split(",").filter((a) => a.trim()).length });
  else add("email", "ok", "email.ok", { from: setting("MAIL_FROM", env)! });
  // Practice mode (OPENPADEL_PRACTICE=1, the default on a new server; always outside production): real email only to the test
  // addresses, texts only to the test numbers. Said while it's on, so an agent setting up a club sees it stays until go-live.
  const practice = !production || setting("PRACTICE", env) === "1";
  const testTo = (setting("MAIL_TEST_TO", env) ?? "").split(",").filter((a) => a.trim()).length;
  if (!practice) add("practice", "ok", "practice.off");
  else if (!setting("RESEND_API_KEY", env)) add("practice", "warn", "practice.on_log", {}, "docs/setup/README.md");
  else add("practice", "warn", testTo ? "practice.on" : "practice.on_nobody", { count: testTo }, "docs/setup/README.md");
  // Live, the domain the email comes from must be verified (or it's refused, or lands in spam), and the email
  // service's reports must reach the club (email_events.ts), or it keeps emailing addresses that bounce.
  const mailDomain = setting("MAIL_FROM", env) ? emailDomain(setting("MAIL_FROM", env)!) : null;
  if (production && setting("RESEND_API_KEY", env) && mailDomain) {
    const s = await checkSendingDomain(setting("RESEND_API_KEY", env)!, mailDomain, { fetch: deps.fetch, resolveTxt: deps.resolveTxt });
    if (s.state === "verified") add("email_domain", "ok", "email_domain.verified", { domain: mailDomain });
    else if (s.state === "status") add("email_domain", "fail", "email_domain.status", { domain: mailDomain, status: s.status }, "docs/setup/accounts/resend.md");
    else if (s.state === "missing") add("email_domain", "fail", "email_domain.missing", { domain: mailDomain }, "docs/setup/accounts/resend.md");
    else if (s.state === "dkim") add("email_domain", s.found ? "ok" : "warn", s.found ? "email_domain.dkim" : "email_domain.no_dkim", { domain: mailDomain }, s.found ? undefined : "docs/setup/accounts/resend.md");
    else add("email_domain", "warn", "email_domain.unknown", { domain: mailDomain, error: s.error }, "docs/setup/accounts/resend.md");
  }
  if (setting("RESEND_API_KEY", env)) {
    const held = await suppressionCounts(db, now).catch(() => null);
    const counts = { held: held?.held ?? 0, bounce: held?.bounce ?? 0, complaint: held?.complaint ?? 0 };
    if (!setting("RESEND_WEBHOOK_SECRET", env)) add("email_reports", production ? "warn" : "off", "email_reports.off", {}, "docs/setup/accounts/resend.md");
    // Spam complaints are what get a sending account stopped: more than a few in a month is worth a look.
    else add("email_reports", counts.complaint >= 3 ? "warn" : "ok", counts.held ? "email_reports.held" : "email_reports.ok", counts);
  }

  // Texts: optional. Set up, Twilio is asked whether it takes the account and token (reading only), and the
  // last day's texts say whether they're getting through (an unapproved registration shows up as failures).
  const twDoc = "docs/setup/accounts/twilio.md";
  let tw: ReturnType<typeof twilioFromEnv> = null, twErr: string | null = null;
  try { tw = twilioFromEnv(env); } catch (e) { twErr = (e as Error).message; }
  // Keys without a sender: the registration `kumi texting` runs gives one once Twilio approves it.
  const reg = tw && !hasSender(tw) ? await textingRegistration(db).catch(() => null) : null;
  if (twErr) add("texts", "fail", "texts.bad", { error: twErr }, twDoc);
  else if (!tw) add("texts", "off", "texts.off", {}, twDoc);
  else if (!hasSender(tw) && reg?.status !== "approved") {
    if (!reg) add("texts", "warn", "texts.no_sender", {}, twDoc);
    else add("texts", reg.status === "rejected" ? "fail" : "warn", `texts.reg_${reg.status}`, { number: reg.phone_number ?? "" }, twDoc);
  } else {
    const answer = await checkTwilio(tw, deps.fetch);
    const sent = await textCounts(db, now), total = sent.sent + sent.failed;
    if (typeof answer === "object") add("texts", "fail", "texts.refused", { error: answer.error }, twDoc);
    else if (answer === "test") add("texts", production ? "warn" : "ok", "texts.test");
    else if (total >= 5 && sent.failed / total > 0.2) add("texts", "warn", "texts.failing", { failed: sent.failed, total }, twDoc);
    else if (!production || setting("PRACTICE", env) === "1") add("texts", "warn", "texts.practice", { count: (setting("SMS_TEST_TO", env) ?? "").split(",").filter((n) => n.trim()).length });
    else add("texts", "ok", "texts.ok", { sent: sent.sent, failed: sent.failed });
  }
  // The club's own terms and privacy policy for members (Settings, docs/templates): optional, except that carriers
  // look for the privacy policy beside the yes to texts.
  const polDoc = "docs/templates/README.md";
  if (tw && !club.privacy_policy_url) add("policies", "warn", "policies.texts_no_privacy", {}, polDoc);
  else if (club.terms_url || club.privacy_policy_url) add("policies", "ok", "policies.ok");
  else add("policies", "off", "policies.off", {}, polDoc);
  // This month on the club's meter (usage.ts): what AI, texts and email cost against the owner's cap. A look once
  // 80% of it is used; past the limit, what can wait waits for the 1st.
  const use = await usageView(db, now).catch(() => null);
  if (use) {
    const usd = (cents: number) => ({ en: money(cents, "en", "USD"), es: money(cents, "es", "USD") });   // the meter is in US dollars
    const p = { spent: usd(use.spent_cents), cap: usd(use.cap_cents), share: use.share === null ? 100 : Math.round(use.share * 100) };
    add("usage", use.state === "ok" ? "ok" : "warn", use.state === "paused" ? "usage.paused" : "usage.month", p);
    // A restore with nothing to carry the meter over from (after_restore.ts): this month may be short.
    const tz = (await db.selectFrom("club").select("time_zone").executeTakeFirst())?.time_zone;
    const gap = tz ? (await usageGaps(db, use.month, tz).catch(() => [])).at(-1) : undefined;
    if (gap && tz) add("usage", "warn", "usage.gap", { date: dayText(localDate(gap.restored_at, tz)) });
  }

  // Ask the club: optional. Each model is asked whether it takes its key (listing models, which costs nothing), and
  // the last day's questions say whether decisions are coming back. Nothing is sent to a model from here.
  const atcDoc = "docs/setup/accounts/ask-the-club.md", models = answerModels(env);
  const named = (m: string) => (m === "jev" ? "Jev" : "Claude Haiku");
  const keys = models.length ? await checkAnswerKeys(env, deps.fetch) : [];
  if (!models.length) add("answers", "off", "answers.off", {}, atcDoc);
  else {
    const refused = keys.find((k) => k.error);
    const on = (await db.selectFrom("club").select("auto_answers").executeTakeFirst())?.auto_answers ?? true;
    const n = await answerCounts(db, now), list = models.map(named).join(" + ");
    if (refused) add("answers", "fail", "answers.refused", { model: named(refused.model), error: refused.error! }, atcDoc);
    else if (!on) add("answers", "off", "answers.club_off", { models: list });
    else if (n.total >= 5 && n.errors / n.total > 0.2) add("answers", "warn", "answers.failing", { errors: n.errors, total: n.total }, atcDoc);
    else add("answers", "ok", "answers.ok", { models: list, total: n.total, answered: n.answered });
  }

  // Ask openPadel, the hosted assistant (assistant.ts): optional, on the same Anthropic key, whose check above is reused.
  const askDoc = "docs/setup/accounts/ask-openpadel.md";
  if (!setting("ANTHROPIC_API_KEY", env)?.trim()) add("assistant", "off", "assistant.off", {}, askDoc);
  else {
    const refused = keys.find((k) => k.model === "haiku" && k.error);
    const month = monthOf(now, club.time_zone);
    const used = await db.selectFrom("usage_month").select("count").where("month", "=", month).where("kind", "=", "ai_assistant").executeTakeFirst();
    if (refused) add("assistant", "fail", "assistant.refused", { error: refused.error! }, askDoc);
    else add("assistant", "ok", "assistant.ok", { count: used?.count ?? 0 });
  }

  // Card payments.
  const sk = setting("STRIPE_SECRET_KEY", env);
  if (!sk) add("payments", production ? "warn" : "off", "payments.off", {}, "docs/setup/accounts/stripe.md");
  else if (sk.includes("_live_") && !production) add("payments", "fail", "payments.live_outside", {}, "docs/setup/accounts/stripe.md");
  else if (!setting("STRIPE_PUBLISHABLE_KEY", env)) add("payments", "fail", "payments.no_publishable", {}, "docs/setup/accounts/stripe.md");
  else if (!setting("STRIPE_WEBHOOK_SECRET", env)) add("payments", "warn", "payments.no_webhook", {}, "docs/setup/accounts/stripe.md");
  else add("payments", sk.includes("_live_") ? "ok" : production ? "warn" : "ok", sk.includes("_live_") ? "payments.live" : "payments.test");
  // Apple Pay and Google Pay: the members' address registered with Stripe (the server does it as it starts). Reading only.
  const walletHost = (() => { try { return setting("PUBLIC_URL", env) ? walletDomainOf(memberUrl(setting("PUBLIC_URL", env)!, env)) : null; } catch { return null; } })();
  if (sk && setting("STRIPE_PUBLISHABLE_KEY", env) && !(sk.includes("_live_") && !production)) {
    const stDoc = "docs/setup/accounts/stripe.md";
    if (!walletHost) add("wallets", "off", "wallets.no_domain", {}, stDoc);
    else {
      try {
        const st = new StripeProvider({ secretKey: sk, ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(setting("STRIPE_CONNECT", env) === "1" ? { connect: clubStripeAccount(db) } : {}) });
        const w = await st.walletDomain(walletHost);
        if (!w || !w.enabled) add("wallets", "warn", "wallets.missing", { domain: walletHost }, stDoc);
        else if (w.applePay !== "active") add("wallets", "warn", "wallets.apple_inactive", { domain: walletHost, problem: w.problem ?? w.applePay }, stDoc);
        else add("wallets", "ok", "wallets.ok", { domain: walletHost });
      } catch (e) { add("wallets", "warn", "wallets.unknown", { domain: walletHost, error: (e as Error).message }, stDoc); }
    }
  }

  // The club's currency against the Stripe account's: a mismatch means Stripe converts every payment, with a fee.
  if (sk && !(sk.includes("_live_") && !production)) {
    try {
      const st = new StripeProvider({ secretKey: sk, ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(setting("STRIPE_CONNECT", env) === "1" ? { connect: clubStripeAccount(db) } : {}) });
      const [stripe, club] = [await st.defaultCurrency(), (await db.selectFrom("club").select("currency").executeTakeFirst())?.currency ?? "USD"];
      if (stripe && stripe !== club) add("currency", "warn", "currency.mismatch", { club, stripe }, "docs/setup/README.md");
      else if (stripe) add("currency", "ok", "currency.ok", { currency: club });
    } catch { /* Stripe unreachable: the payments check says so */ }
  }

  // Playtomic, only for a club that also runs on it.
  if (!setting("PLAYTOMIC_CLIENT_ID", env)) add("playtomic", "off", "playtomic.off");
  else {
    const s = await db.selectFrom("connector_status").selectAll().where("system", "=", "playtomic").executeTakeFirst();
    if (!s?.last_sync_at) add("playtomic", "warn", "playtomic.waiting", {}, "docs/setup/accounts/playtomic.md");
    else if (s.last_error && (!s.last_ok_at || s.last_ok_at < s.last_sync_at)) add("playtomic", "fail", "playtomic.failing", { error: s.last_error }, "docs/setup/accounts/playtomic.md");
    else add("playtomic", "ok", "playtomic.ok", { minutes: Math.round((now.getTime() - s.last_ok_at!.getTime()) / 60_000) });
  }

  // Backups, where the one-server setup keeps them.
  const dir = setting("BACKUP_DIR", env) ?? "/var/backups/kumi";
  let newest: number | null = null;
  // An update's snapshot (update-*.dump, deploy/release.sh) isn't counted: it has no manifest of the rows to check a
  // restore against, isn't sealed and sent offsite, isn't what the restore test opens, and only the last few are kept.
  // It's there to undo that update. When it's all there is, the check says so, so it isn't read as a backup.
  let snapshot = false;
  try { for (const f of readdirSync(dir)) { if (/^kumi-.*\.dump$/.test(f)) newest = Math.max(newest ?? 0, statSync(`${dir}/${f}`).mtimeMs); else if (/^update-.*\.dump$/.test(f)) snapshot = true; } } catch { /* no folder: no backups here */ }
  if (newest === null) add("backups", production ? "warn" : "off", snapshot ? "backups.only_update" : "backups.none", { dir }, "docs/setup/accounts/server.md");
  else { const hours = Math.round((now.getTime() - newest) / 3600_000); add("backups", hours > 36 ? "warn" : "ok", hours > 36 ? `backups.old${d}` : "backups.ok", { hours, dir }); }
  // The server's key for the secrets it keeps (sealed.ts): production won't start without it.
  if (!setting("SECRET_KEY", env)?.trim()) add("secret_key", production ? "fail" : "warn", "secret_key.missing", {}, opsDoc);
  else { try { parseSecretKey(setting("SECRET_KEY", env)!); add("secret_key", "ok", "secret_key.ok"); } catch { add("secret_key", "fail", "secret_key.bad", {}, opsDoc); } }

  // The offsite copy and the monthly restore test, as their last runs recorded them.
  const hb = await heartbeats(db).catch(() => ({} as Awaited<ReturnType<typeof heartbeats>>));
  const ago = (d: Date | null | undefined) => (d ? (now.getTime() - new Date(d).getTime()) / 3600_000 : null);
  const off = hb.offsite, offDoc = "docs/setup/accounts/offsite-backups.md";
  if (!s3FromEnv(env)) add("offsite", production ? "warn" : "off", "offsite.off", {}, offDoc);
  else if (!setting("BACKUP_KEY", env)?.trim()) add("offsite", "fail", "offsite.no_key", {}, offDoc);
  else if (off?.last_error) add("offsite", "fail", "offsite.failing", { error: off.last_error }, offDoc);
  else if (!off?.last_ok_at) add("offsite", "warn", "offsite.waiting", {}, offDoc);
  else {
    const h = Math.round(ago(off.last_ok_at)!), keeps = offsitePrunes(env) ? "offsite.pruned_by_kumi" : "offsite.pruned_by_storage";
    add("offsite", h > 36 ? "warn" : "ok", h > 36 ? `offsite.old${d}` : keeps, { hours: h }, h > 36 ? offDoc : undefined);
  }
  // The 30-second jobs (jobs.ts): one failing three runs in a row is recorded here until every job works again.
  if (hb.jobs?.last_error) add("jobs", "fail", "jobs.failing", { error: hb.jobs.last_error });
  const rt = hb.restore_test;
  if (rt?.last_error) add("restore_test", "fail", "restore_test.failing", { error: rt.last_error }, opsDoc);
  else if (!rt?.last_ok_at) add("restore_test", production ? "warn" : "off", "restore_test.never", {}, opsDoc);
  else { const days = Math.round(ago(rt.last_ok_at)! / 24); add("restore_test", days > 40 ? "warn" : "ok", days > 40 ? `restore_test.old${d}` : "restore_test.ok", { days }); }

  // Plugins (plugins.ts): each one's health, asked at its health address within the webhooks' rules and a few seconds;
  // one waiting for its registration or for keys says so. None installed, nothing said.
  // A catalog other than openPadel's (OPENPADEL_PLUGIN_CATALOG_URL): whatever is in it counts as reviewed, so it's said.
  if (!ownCatalog(setting("PLUGIN_CATALOG_URL", env))) add("plugin_catalog", "warn", "plugin_catalog.other", { url: setting("PLUGIN_CATALOG_URL", env)!.trim() }, "docs/plugins/README.md");
  const plugins = await pluginsHealth(db, production).catch(() => []);
  const hostOfUrl = (u: string | null) => { try { return u ? new URL(u).host : ""; } catch { return u ?? ""; } };
  for (const pl of plugins) {
    const keys = await db.selectFrom("plugin").select(["manifest", "settings"]).where("name", "=", pl.name).where("status", "!=", "removed").executeTakeFirst()
      .then(async (r) => r ? (await pluginSecrets(db, pl.name, r.manifest as Manifest, (r.settings ?? {}) as Record<string, unknown>)).filter((k) => k.needed).map((k) => k.name) : []).catch(() => [] as string[]);
    const id = `plugin:${pl.name}`, pdoc = "docs/plugins/README.md";
    if (pl.status === "paused") add(id, "off", "plugin.paused", { name: pl.name });
    else if (keys.length) add(id, "warn", "plugin.keys", { name: pl.name, keys: keys.join(", ") }, pdoc);
    else if (!pl.registered) {
      add(id, "warn", "plugin.waiting", { name: pl.name, error: pl.registration_error ? { en: ` (${problemText(pl.registration_error, hostOfUrl(pl.base_url)).en})`, es: ` (${problemText(pl.registration_error, hostOfUrl(pl.base_url)).es})` } : "" }, pdoc);
      if (pl.registration_error) checks.at(-1)!.detail = pl.registration_error;
    }
    else if (pl.health.state === "ok") add(id, "ok", "plugin.ok", { name: pl.name, ms: pl.health.ms ?? 0 });
    else { add(id, "fail", "plugin.down", { name: pl.name, error: problemText(pl.health.error, hostOfUrl(pl.base_url)) }, pdoc); checks.at(-1)!.detail = pl.health.error ?? ""; }
  }

  // Point-in-time backups (pitr.ts): Postgres handing its log to the archive, and the nightly base backups as the
  // postgres user's job recorded them (the kumi user can't read the archive itself). In Docker that job is the pitr
  // service, which holds pgBackRest's settings itself: the server's container never sees them.
  const pitrDoc = docker ? "deploy/docker/README.md" : "docs/setup/accounts/offsite-backups.md";
  if (setting("PITR_HOST", env) === "1") { add("pitr", "ok", "pitr.hosted"); return checks; }
  const a = await archiverState(db).catch(() => null), p = hb.pitr;
  const pd = (p?.details ?? {}) as { newest_at?: string | null; restorable_from?: string | null; repos?: number[]; offsite?: string };
  if (setting("PITR", env)?.trim() === "0") { add("pitr", production ? "warn" : "off", "pitr.off_setting", {}, pitrDoc); return checks; }
  if (!a || a.mode !== "on") { add("pitr", production ? "warn" : "off", `pitr.off${d}`, {}, pitrDoc); return checks; }
  if (!docker && !existsSync(setting("PITR_CONF", env) ?? PITR_CONF)) add("pitr", "warn", "pitr.not_set_up", {}, pitrDoc);
  else if (archiverFailing(a)) add("pitr", "fail", `pitr.archive_failing${d}`, { wal: a.lastFailedWal ?? "" }, pitrDoc);
  else if (p?.last_error) add("pitr", "fail", "pitr.base_failing", { error: p.last_error }, pitrDoc);
  else if (!pd.newest_at || !pd.restorable_from) add("pitr", "warn", `pitr.waiting${d}`, {}, pitrDoc);
  else {
    const tz = (await db.selectFrom("club").select("time_zone").executeTakeFirst().catch(() => undefined))?.time_zone ?? "UTC";
    const lp = localParts(new Date(pd.restorable_from), tz), z = (n: number) => String(n).padStart(2, "0");
    const from = `${lp.y}-${z(lp.m)}-${z(lp.d)} ${z(lp.h)}:${z(lp.min)}`, h = Math.round(ago(new Date(pd.newest_at))!);
    if (h > 36) add("pitr", "warn", `pitr.old${d}`, { hours: h }, pitrDoc);
    else if (pd.offsite === "no_prune") add("pitr", "ok", "pitr.ok_local_no_prune", { from });
    else add("pitr", "ok", "pitr.ok", { from, copies: both((pd.repos ?? []).includes(2) ? "doctor.pitr.copies_both" : "doctor.pitr.copies_local") });
  }
  const tzOf = async () => (await db.selectFrom("club").select("time_zone").executeTakeFirst().catch(() => undefined))?.time_zone ?? "UTC";
  const pt = pitrTestCheck(hb.pitr_test ?? null, pd.restorable_from ?? null, { now, production, docker, tz: await tzOf() });
  add("pitr_test", pt.state, pt.key, pt.params, pt.state === "ok" ? undefined : pitrDoc);
  return checks;
}

/** The point-in-time test's check, from its heartbeat and the first base backup (`restorableFrom`). It goes back to a
 *  minute between that backup and ten minutes ago (pitr.ts, pitrTestRun): on a new server it can't run until
 *  PITR_TEST_WAIT_MS after the backup, so the check says from when, on the club's clock, rather than "run it now". */
export function pitrTestCheck(pt: { last_error: string | null; last_ok_at: Date | null; details: Record<string, unknown> } | null, restorableFrom: string | null,
  o: { now: Date; production: boolean; docker: boolean; tz: string }): { state: CheckState; key: string; params: Params } {
  const d = o.docker ? "_docker" : "";
  if (pt?.last_error) return { state: "fail", key: "pitr_test.failing", params: { error: pt.last_error } };
  if (!pt?.last_ok_at) {
    const from = restorableFrom ? new Date(restorableFrom) : null;
    const ready = from ? new Date(Math.ceil((from.getTime() + PITR_TEST_WAIT_MS + 1000) / 60_000) * 60_000) : null;
    const state: CheckState = o.production ? "warn" : "off";
    if (!ready || ready <= o.now) return { state, key: `pitr_test.never${d}`, params: {} };
    const lp = localParts(ready, o.tz), z = (n: number) => String(n).padStart(2, "0");
    return { state, key: `pitr_test.too_new${d}`, params: { time: `${z(lp.h)}:${z(lp.min)}` } };
  }
  const days = Math.round((o.now.getTime() - new Date(pt.last_ok_at).getTime()) / 86400_000), minutes = Math.max(1, Math.round(Number((pt.details as { seconds?: number }).seconds ?? 0) / 60));
  return days > 40 ? { state: "warn", key: `pitr_test.old${d}`, params: { days, minutes } } : { state: "ok", key: "pitr_test.ok", params: { days, minutes } };
}
