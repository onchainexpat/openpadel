// The phone's + (the ManagerQuick board's tiles): what the desk and managers do most, each opening the flow that already
// does it (the Schedule's court booking and block form, Now and next on Today, Messages, a booking's refund on Bookings,
// People's Add person, a new program), and "or just say it", which opens Ask {assistant} when it's on. Nothing changes
// here: every flow previews before anything does. Loaded when + is first pressed, so the first screen doesn't carry it.
import { useEffect, useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import { api, Icon, t, type IconName } from "@kumi/ui";
import { useDrawer } from "./drawer.ts";
import { quickTiles, type QuickAccess } from "./quick_tiles.ts";

const ICONS: Record<string, IconName> = { book: "calendar-plus", walk_in: "volleyball", check_in: "user-check", block: "lock-keyhole", message: "mail", refund: "receipt", member: "user-plus", session: "graduation-cap" };

export function QuickSheet({ access, onClose }: { access: QuickAccess; onClose: () => void }) {
  const ref = useDrawer<HTMLElement>(true, onClose, true), { route } = useLocation();
  const [ask, setAsk] = useState(false);
  useEffect(() => { api<{ on: boolean; turned_off: boolean }>("/assistant?app=staff").then((s) => setAsk(s.on && !s.turned_off)).catch(() => setAsk(false)); }, []);
  const go = (href: string) => { onClose(); route(href); };
  return <>
    <div class="scrim" onClick={onClose} />
    <section ref={ref} class="drawer quick-sheet" role="dialog" aria-modal="true" aria-labelledby="quick-title">
      <div class="drawer-head">
        <div><h2 id="quick-title">{t("ui.quick_title")}</h2><p class="meta">{t("ui.create_help")}</p></div>
        <button type="button" class="icon" onClick={onClose} aria-label={t("ui.close")}>×</button>
      </div>
      <ul class="plain quick-tiles">{quickTiles(access).map((x) => <li>
        <button type="button" class="quick-tile" onClick={() => go(x.href)}><Icon name={ICONS[x.key] ?? "plus"} /><span>{t(`ui.quick_${x.key}`)}</span></button></li>)}</ul>
      {ask && <p><button type="button" class="link quick-say" onClick={() => { onClose(); dispatchEvent(new Event("kumi:ask")); }}>{t("ui.quick_say")}</button></p>}
    </section>
  </>;
}
