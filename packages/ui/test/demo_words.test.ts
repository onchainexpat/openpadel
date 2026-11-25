// The demo's bar and role pickers (Demo.tsx): every word in both languages, plain (no em dash), and Latin American
// Spanish; and loaded only on the demo, so neither app's first screen carries their code or words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { en } from "../../i18n/src/en.ts";
import { es } from "../../i18n/src/es.ts";
import { firstScreenFiles, keysUsed, sourceFiles } from "../../i18n/src/wording.ts";

const at = (f: string) => fileURLToPath(new URL(`../../../${f}`, import.meta.url));
const demoKeys = keysUsed(sourceFiles([at("packages/ui/src")]).filter((f) => /Demo\.tsx$/.test(f)), Object.keys(en)).keys;

test("the demo's words are in English and Spanish, with no em dash and Spain's words kept out", () => {
  for (const k of ["ui.demo_bar", "ui.demo_get", "ui.demo_try_staff", "ui.demo_try_member", "ui.demo_shared", "ui.demo_email_below", "ui.demo_ask_off"]) assert.ok(demoKeys.includes(k) || k === "ui.demo_ask_off", k);
  for (const k of [...demoKeys, "ui.demo_ask_off"]) {
    const e = (en as Record<string, unknown>)[k], s = (es as Record<string, unknown>)[k];
    assert.equal(typeof e, "string", `${k} in English`);
    assert.equal(typeof s, "string", `${k} in Spanish`);
    for (const w of [e, s] as string[]) assert.doesNotMatch(w, /—/, k);
    assert.doesNotMatch(s as string, /\b(pista|apuntar|plaza|añadir|caducar|importe|Hecho)\b/i, k);
  }
  assert.match(en["ui.demo_bar"], /\{time\}/);
  assert.match(es["ui.demo_bar"], /\{time\}/);
  assert.match(en["ui.demo_get"], /\{product\}/);
});

test("the bar and pickers load only on the demo: neither app's first screen imports Demo.tsx", () => {
  for (const app of ["apps/manager", "apps/member"]) {
    const files = firstScreenFiles(at(`${app}/src/main.tsx`), [at(`${app}/src`), at("packages/ui/src")]);
    assert.ok(files.some((f) => f.endsWith("demo_lazy.ts")), `${app} has the small loader`);
    assert.ok(!files.some((f) => f.endsWith("Demo.tsx")), `${app}'s first screen leaves Demo.tsx out`);
    const first = new Set(keysUsed(files, Object.keys(en)).keys);
    for (const k of demoKeys) assert.ok(!first.has(k), `${k} isn't in ${app}'s first screen's words`);
  }
});
