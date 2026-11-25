// The demo's bar and role pickers (Demo.tsx), loaded only when /club says demo: neither app's first screen carries
// their code or words. Each waits inside its own boundary (preact-iso's ErrorBoundary), as TwoFactor does.
import { h } from "preact";
import { ErrorBoundary } from "preact-iso";
import { club, lazyPage } from "./state.ts";

const Demo = lazyPage(() => import("./Demo.tsx").then((m) => m.Demo));
/** The bar, or the sign-in page's picker for this app: nothing unless this is the demo. */
export const demo = (part: "bar" | "staff" | "member") => (club.value?.demo ? h(ErrorBoundary, null, h(Demo, { part })) : null);
