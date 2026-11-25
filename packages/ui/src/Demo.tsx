// The public demo (OPENPADEL_DEMO=1 on the server, docs/setup/demo.md): the bar on every screen of both apps, saying
// it's a demo with made-up people, that nothing is sent or charged and when it resets, and the role pickers on the
// sign-in page, which sign in as one of the demo's own people with one click. Loaded only when /club says demo
// (index.ts, lazyPage), so neither app's first screen carries this code or these words.
import { useEffect, useState } from "preact/hooks";
import { api, ApiError, club, clubMoment, clubTime, loadMe, serverNow, t } from "./state.ts";
import "./demo.css";

// The demo's pages stay out of search engines.
if (!document.querySelector('meta[name="robots"]')) document.head.append(Object.assign(document.createElement("meta"), { name: "robots", content: "noindex" }));

/** What demo_lazy.ts loads: the bar, or the sign-in page's picker for one app. */
export function Demo({ part }: { part: "bar" | "staff" | "member" }) { return part === "bar" ? <DemoBar /> : <DemoPicker app={part} />; }

type Staff = { role: "owner" | "desk" | "coach"; name: string };
type People = { staff: Staff[]; members: { id: string; name: string }[] };

/** The nightly reset's time on the club's clock, in the reader's words ("4:00 AM PST"). */
export function resetTime(at = club.value?.demo_resets_at ?? "04:00"): string {
  const zone = club.value?.time_zone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(serverNow()));
  return clubTime(clubMoment(`${today}T${at}`), { hour: "numeric", minute: "2-digit", timeZoneName: "short" });
}

export function DemoBar() {
  const url = club.value?.demo_signup_url;
  return (
    <aside class="demo-bar" aria-label={t("ui.demo_get")}>
      <span>{t("ui.demo_bar", { time: resetTime() })}</span>
      {url && <a href={url} target="_blank" rel="noopener">{t("ui.demo_get")}</a>}
    </aside>
  );
}

const ROLE_WORD = { owner: "role.owner", desk: "role.front_desk", coach: "role.coach" } as const;
const ROLE_HELP = { owner: "ui.demo_role_owner_help", desk: "ui.demo_role_desk_help", coach: "ui.demo_role_coach_help" } as const;

/** The sign-in page's "Try it as...": staff roles in the staff app, a few made-up members in the members' app. */
export function DemoPicker({ app }: { app: "staff" | "member" }) {
  const [people, setPeople] = useState<People | null>(null), [busy, setBusy] = useState<string | null>(null), [error, setError] = useState<string | null>(null);
  useEffect(() => { api<People>("/auth/demo").then(setPeople).catch(() => setPeople(null)); }, []);
  const pick = async (key: string, body: { role: string; member_id?: string }) => {
    setBusy(key); setError(null);
    try { await api("/auth/demo", body); await loadMe(); }
    catch (e) { setError(e instanceof ApiError ? e.message : String((e as Error).message)); }
    finally { setBusy(null); }
  };
  if (!people) return null;
  const choices = app === "staff"
    ? people.staff.map((s) => ({ key: s.role, title: t(ROLE_WORD[s.role]), name: s.name, help: t(ROLE_HELP[s.role]), body: { role: s.role } }))
    : people.members.map((m) => ({ key: m.id, title: m.name, name: "", help: "", body: { role: "member", member_id: m.id } }));
  return (
    <section class="demo-pick" aria-labelledby="demo-pick-title">
      <h2 id="demo-pick-title">{app === "staff" ? t("ui.demo_try_staff") : t("ui.demo_try_member")}</h2>
      {app === "member" && <p class="meta">{t("ui.demo_member_help")}</p>}
      <ul class="demo-choices">
        {choices.map((c) => <li key={c.key}>
          <button type="button" class="demo-choice" disabled={busy !== null} aria-busy={busy === c.key} onClick={() => pick(c.key, c.body)}>
            <strong>{c.title}</strong>
            {c.name && <span class="demo-name">{c.name}</span>}
            {c.help && <span class="meta">{busy === c.key ? t("ui.demo_signing_in") : c.help}</span>}
            {!c.help && busy === c.key && <span class="meta">{t("ui.demo_signing_in")}</span>}
          </button>
        </li>)}
      </ul>
      {app === "staff" && <p class="meta">{t("ui.demo_shared")}</p>}
      {error && <p class="error" role="alert">{error}</p>}
      <p class="meta demo-email">{t("ui.demo_email_below")}</p>
    </section>
  );
}
