// Development only: set up a club if the database has none. Email goes to the server log.
// `--demo`: the demo club instead (demo_seed.ts), Kestrel Padel on a busy week with made-up members, as
// `openpadel demo seed` makes it.
import { connect, migrate, runAsSystem } from "@kumi/core";
import { setting } from "@kumi/core";

const db = connect();
await migrate(db);
if (await db.selectFrom("club").select("name").executeTakeFirst()) console.log("a club already exists; nothing to do");
else if (process.argv.includes("--demo")) {
  const { seedDemo } = await import("./demo_seed.ts");
  const r = await seedDemo(db);
  console.log(`demo club set up in ${(r.ms / 1000).toFixed(1)} s (${r.counts.actions} changes); sign in as owner@kestrel.test (the code appears in the server log)`);
}
else {
  await runAsSystem(db, "club.setup", {
    name: setting("CLUB_NAME") ?? "Kestrel Padel", time_zone: setting("TIME_ZONE") ?? "America/Los_Angeles",
    owner_email: setting("OWNER_EMAIL") ?? "owner@kestrel.test", owner_name: setting("OWNER_NAME") ?? "Robin Hale",
  }, "setup");
  console.log("demo club set up; sign in as owner@kestrel.test (the code appears in the server log)");
}
await db.destroy();
