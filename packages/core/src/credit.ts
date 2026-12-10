// Club credit: what the club owes a member, kept in the books as theirs (a member_credit account, money.ts). It comes
// from a staff refund given back as club credit, a program's "credit inside the window" rule, or money paid from
// credit coming back; members never choose credit over their card. It never expires and can't be bought outright.
// A member uses it on a payment before its card form opens ("Use my credit", on by default): all of it, or part of a
// program place (the card pays the rest). The owner or a manager can pay it out at the desk. One person's credit is
// spent one change at a time (a lock per person), so two checkouts at once can't both spend the same dollars.
import * as z from "zod/mini";
import { sql } from "kysely";
import { both, money, type Text } from "@kumi/i18n";
import { defineAction, readRow } from "./actions.ts";
import type { Db, Trx } from "./db.ts";
import { KumiError } from "./errors.ts";
import { uuidv7 } from "./ids.ts";
import { account, creditBalance, post } from "./money.ts";
import { kidOf, paymentWhat } from "./kids.ts";
import { askAgain, paidNow } from "./programs.ts";
import { creditee } from "./desk_pay.ts";

const usd = (cents: number): Text => ({ en: money(cents, "en"), es: money(cents, "es") });

/** One person's credit, spent or paid out one change at a time: held until this change commits. */
export async function lockCredit(trx: Trx, personId: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`credit:${personId}`}, 0))`.execute(trx);
}

/** What a member's credit has been: each time it came or went, newest first, with what the books say it was. */
export async function creditHistory(db: Db | Trx, personId: string, o: { all?: boolean } = {}) {
  const rows = await db.selectFrom("ledger_entry").innerJoin("ledger_account", "ledger_account.id", "ledger_entry.account_id").innerJoin("ledger_txn", "ledger_txn.id", "ledger_entry.txn_id")
    .select(["ledger_txn.at", "ledger_txn.kind", "ledger_txn.memo", "ledger_entry.amount_cents"]).where("ledger_account.kind", "=", "member_credit").where("ledger_account.person_id", "=", personId)
    // The app shows the latest; a member's download has all of it.
    .orderBy("ledger_txn.at", "desc").orderBy("ledger_entry.id", "desc").$if(!o.all, (q) => q.limit(200)).execute();
  // A liability: credit given is a negative entry, credit used a positive one.
  return rows.map((r) => ({ at: r.at, cents: -Number(r.amount_cents), kind: r.kind, memo: r.memo }));
}

/** All the club credit members hold (Reports): what the club owes them. */
export async function outstandingCredit(db: Db | Trx): Promise<{ cents: number; people: number }> {
  const r = await db.selectFrom("member_credit_balance").select([sql<string>`coalesce(sum(cents), 0)`.as("c"), sql<string>`count(*) FILTER (WHERE cents > 0)`.as("n")])
    .where("person_id", "is not", null).executeTakeFirst();
  return { cents: Number(r?.c ?? 0), people: Number(r?.n ?? 0) };
}

/** Why credit can't pay for this payment, if it can't: a membership (it renews from a card), one that saves a card
 *  for a later charge, several paid together, a kid's (the family card pays those), or a card form already open. */
async function whyNot(db: Db | Trx, pay: { person_id: string; status: string; provider_ref: string | null; group_id: string | null; save_card: boolean; membership_id: string | null; membership_plan_id: string | null; family_card_id: string | null; parent_to_pay_at: Date | null; gift_card_id: string | null; pass_id: string | null }) {
  if (pay.status !== "pending") return "error.credit_paid";
  if (pay.gift_card_id) return "error.credit_gift_card";
  if (pay.pass_id) return "error.credit_pass";
  if (pay.provider_ref) return "error.credit_card_open";
  if (pay.membership_id || pay.membership_plan_id) return "error.credit_membership";
  if (pay.save_card) return "error.credit_saves_card";
  if (pay.group_id) return "error.credit_group";
  if (pay.family_card_id || pay.parent_to_pay_at || await kidOf(db, pay.person_id)) return "error.credit_kid";
  return null;
}

/** A member pays (all or part of) one of their payments from their club credit, before its card form opens. All of
 *  it: the payment goes through from credit, as a card's would. Part (a program place only, as at the desk): that part
 *  is paid from credit and the card is asked for the rest, a new payment the app opens next. A court is paid from
 *  credit only all at once: a court held for a card that never comes is let go, and part paid would be stranded. */
export const paymentUseCredit = defineAction({
  name: "payment.use_credit", version: 1,
  selfOnly: async (db, i: { payment_id: string }) => (await db.selectFrom("payment").select("person_id").where("id", "=", i.payment_id).executeTakeFirst())?.person_id ?? null,
  input: z.object({ payment_id: z.uuid() }),
  async plan(ctx, i) {
    const { read } = await readRow(ctx.db, "payment", i.payment_id, "thing.payment");
    const pay = await ctx.db.selectFrom("payment").selectAll().where("id", "=", i.payment_id).executeTakeFirstOrThrow();
    // Only the member themselves, before anything about their credit is said.
    if (!ctx.actor.personId || ctx.actor.personId !== pay.person_id) throw new KumiError("error.forbidden", {}, 403);
    const why = await whyNot(ctx.db, pay);
    if (why) throw new KumiError(why);
    const have = await creditBalance(ctx.db, pay.person_id);
    if (have <= 0) throw new KumiError("error.credit_none");
    const cents = Math.min(have, pay.amount_cents), full = cents === pay.amount_cents;
    if (!full && !pay.enrolment_id) throw new KumiError("error.credit_part_court", { credit: usd(have), amount: usd(pay.amount_cents) });
    const what = await paymentWhat(ctx.db, pay);
    return { title: both("action.payment.use_credit"), reads: [read], ownerIds: [pay.person_id], moneyCents: cents, undo: { kind: "none", note: both("reason.refund_sent") },
      summary: full ? both("plan.payment.use_credit", { amount: usd(cents), what }) : both("plan.payment.use_credit_part", { amount: usd(cents), what, rest: usd(pay.amount_cents - cents) }),
      details: { cents, full } };
  },
  async apply(ctx, i, plan) {
    const planned = plan.details as { cents: number; full: boolean };
    const first = await ctx.trx.selectFrom("payment").select("person_id").where("id", "=", i.payment_id).executeTakeFirstOrThrow();
    await lockCredit(ctx.trx, first.person_id);
    const pay = await ctx.trx.selectFrom("payment").selectAll().where("id", "=", i.payment_id).forUpdate().executeTakeFirstOrThrow();
    // Again under the locks: another checkout may have spent the credit, or the card form opened, meanwhile.
    if (await whyNot(ctx.trx, pay)) throw new KumiError("error.changed");
    const have = await creditBalance(ctx.trx, pay.person_id), cents = Math.min(have, pay.amount_cents);
    if (cents !== planned.cents || (cents === pay.amount_cents) !== planned.full) throw new KumiError("error.changed");
    if (planned.full) { await paidNow(ctx, pay, { from: "member_credit" }); return { paid: true, payment_id: pay.id }; }
    // Part of a place: paid from credit (as the desk records part), and the card asked for the rest.
    const id = uuidv7();
    await ctx.insert("payment", { id, person_id: pay.person_id, amount_cents: cents, method: "credit", provider: "none", provider_ref: null, status: "succeeded", enrolment_id: pay.enrolment_id });
    await post(ctx.trx, ctx.runId, "payment", "program place from club credit", [
      { account: await account(ctx.trx, "member_credit", { personId: pay.person_id }), cents },
      { account: await account(ctx.trx, "revenue", { revenueType: "programs" }), cents: -cents }], { at: ctx.now });
    const rest = await askAgain(ctx, pay.id, pay.amount_cents - cents);
    return { paid: false, credit_payment_id: id, payment_id: rest, rest_cents: pay.amount_cents - cents };
  },
});

/** Where what a member holds came from, as far as it was card money (credit.pay_out warns of these; a Playtomic
 *  take-back counts the other way, playtomicLeft): gift cards redeemed (and of those, any bought by card),
 *  card money given back as credit, and Playtomic's wallets. What they spent or had paid out is taken from what wasn't
 *  card money first, so what's left is card money as far as it can be: gift cards bought by card are said first, then card
 *  refunds, then what came from Playtomic. */
export async function creditSources(db: Db | Trx, personId: string, have?: number) {
  have ??= await creditBalance(db, personId);
    // Where their credit came from: gift cards redeemed (and of those, any bought by card) or refunds (and of those,
    // any of card money given back as credit: a card payment, or a use of a pass bought by card). Paying out credit
    // that card money became, in cash or another way, is how a stolen card is cashed out: the preview says so for
    // both, and the owner or manager decides.
    const g = await db.selectFrom("gift_card").leftJoin("payment", (j) => j.onRef("payment.gift_card_id", "=", "gift_card.id").on("payment.status", "=", "succeeded"))
      .select([sql<string>`coalesce(sum(gift_card.amount_cents), 0)`.as("all"),
        sql<string>`coalesce(sum(gift_card.amount_cents) FILTER (WHERE payment.provider <> 'none' OR payment.method = 'terminal'), 0)`.as("card")])
      .where("gift_card.redeemed_by", "=", personId).where("gift_card.status", "=", "redeemed").executeTakeFirstOrThrow();
    // Card money the club gave back as this person's credit (a junior's goes to the parent who paid: creditee).
    const refunds = await db.selectFrom("refund").innerJoin("payment", "payment.id", "refund.payment_id")
      .select(["refund.amount_cents", "payment.person_id", "payment.family_card_id", "payment.paid_by"])
      .where("refund.destination", "=", "credit").where("refund.status", "=", "sent")
      .where((w) => w.or([w("payment.provider", "<>", "none"), w("payment.method", "=", "terminal"),
        // A use of a pass that comes back as credit (the pass refunded since, passes.ts) is the pass's own money.
        w.and([w("payment.method", "=", "pass"), w.exists(w.selectFrom("pass_use").innerJoin("payment as bought", "bought.pass_id", "pass_use.pass_id").select("pass_use.id")
          .whereRef("pass_use.payment_id", "=", "payment.id").where("bought.status", "=", "succeeded").where((x) => x.or([x("bought.provider", "<>", "none"), x("bought.method", "=", "terminal")])))])]))
      .where((w) => w.or([w("payment.person_id", "=", personId), w("payment.paid_by", "=", personId), w.exists(w.selectFrom("person as pj").select("pj.id").whereRef("pj.id", "=", "payment.person_id").where("pj.junior", "=", true))])).execute();
    let cardRefunds = 0;
    for (const r of refunds) if (await creditee(db, r) === personId) cardRefunds += r.amount_cents;
    // Credit brought from Playtomic's wallets (brought_in.ts): money members may have topped up there by card.
    const b = await db.selectFrom("brought_credit").select(sql<string>`coalesce(sum(cents), 0)`.as("c")).where("person_id", "=", personId).executeTakeFirstOrThrow();
    const broughtIn = Number(b.c);
    // What they spent or had paid out is taken from what wasn't card money first, so what's left is card money as far
    // as it can be: the warning is never spent away. Gift cards bought by card are said first, then card refunds,
    // then what came from Playtomic.
    const cardLeft = Math.min(have, Number(g.card) + cardRefunds + broughtIn);
    const byCard = Math.min(cardLeft, Number(g.card)), refundByCard = Math.min(cardLeft - byCard, cardRefunds);
    const fromPlaytomic = Math.min(cardLeft - byCard - refundByCard, broughtIn);
    const fromCards = Math.max(byCard, Math.min(have, Number(g.all)));
  return { have, fromCards, byCard, refundByCard, fromPlaytomic };
}

/** What a Playtomic take-back can reach (brought_in.ts): the credit from Playtomic they still hold, with everything
 *  they spent, had paid out or had taken back counted against Playtomic's first. Anything else they were given here (a
 *  refund as credit, a gift card, a pass use back, money paid from credit coming back) is their own, and a take-back
 *  never reaches it. Their credit is walked in the order the books took it, so their own money spent before
 *  Playtomic's came over stays spent and Playtomic's stays reachable.
 *  creditSources counts the other way round, card money spent last, because the pay-out warning asks another
 *  question: how much of what's paid out may be card money (a stolen card cashed out), where the worse case is the one
 *  to say. */
export async function playtomicLeft(db: Db | Trx, personId: string): Promise<number> {
  const rows = await db.selectFrom("ledger_entry").innerJoin("ledger_account", "ledger_account.id", "ledger_entry.account_id").innerJoin("ledger_txn", "ledger_txn.id", "ledger_entry.txn_id")
    .select(["ledger_txn.kind", "ledger_entry.amount_cents"]).where("ledger_account.kind", "=", "member_credit").where("ledger_account.person_id", "=", personId)
    .orderBy("ledger_entry.id").execute();
  let left = 0, have = 0;
  for (const r of rows) {
    // A liability: credit given is a negative entry, credit used (or taken back) a positive one.
    const given = -Number(r.amount_cents);
    have += given;
    if (given > 0 && r.kind === "brought_in") left += given;
    else if (given < 0) left = Math.max(0, left + given);
  }
  return Math.max(0, Math.min(left, have));
}

/** The owner or a manager pays a member's club credit out at the desk (in cash, or another way): it leaves their
 *  credit and the drawer (or clearing) in the books, and shows on the desk's day as money handed back. Never more
 *  than they hold. Money going back, so it works while the club is read-only. */
export const creditPayOut = defineAction({
  name: "credit.pay_out", version: 1, clubWide: true,
  input: z.object({ person_id: z.uuid(), cents: z.number().check(z.int(), z.minimum(1)), method: z.enum(["cash", "other"]), note: z.optional(z.string().check(z.maxLength(200))) }),
  async plan(ctx, i) {
    const { row: p, read } = await readRow(ctx.db, "person", i.person_id, "thing.person");
    const have = await creditBalance(ctx.db, i.person_id);
    if (i.cents > have) throw new KumiError("error.credit_more_than_held", { name: p.display_name, amount: usd(have) });
    const { fromCards, byCard, refundByCard, fromPlaytomic } = await creditSources(ctx.db, i.person_id, have);
    const base = both("plan.credit.pay_out", { name: p.display_name, amount: usd(i.cents), how: both(`paid_by.${i.method}`), left: usd(have - i.cents) });
    const notes = [fromCards > 0 ? both("plan.credit.pay_out_gift", { amount: usd(fromCards) }) : null, byCard > 0 ? both("plan.credit.pay_out_card_warn", { amount: usd(byCard) }) : null,
      refundByCard > 0 ? both("plan.credit.pay_out_refund_warn", { amount: usd(refundByCard) }) : null,
      fromPlaytomic > 0 ? both("plan.credit.pay_out_brought_warn", { amount: usd(fromPlaytomic) }) : null].filter((x): x is Text => Boolean(x));
    const summary = { en: [base.en, ...notes.map((x) => x.en)].join(" "), es: [base.es, ...notes.map((x) => x.es)].join(" ") };
    return { title: both("action.credit.pay_out"), reads: [read], ownerIds: [i.person_id], moneyCents: i.cents, undo: { kind: "none", note: both("reason.refund_sent") },
      summary, details: { from_gift_cards: fromCards, gift_cards_by_card: byCard, card_refunds: refundByCard, from_playtomic: fromPlaytomic } };
  },
  async apply(ctx, i) {
    await lockCredit(ctx.trx, i.person_id);
    if (i.cents > await creditBalance(ctx.trx, i.person_id)) throw new KumiError("error.changed");
    await ctx.insert("credit_payout", { id: uuidv7(), person_id: i.person_id, amount_cents: i.cents, method: i.method, note: i.note ?? null, action_run_id: ctx.runId, at: ctx.now });
    await post(ctx.trx, ctx.runId, "credit_payout", `club credit paid out at the desk (${i.method})${i.note ? `: ${i.note}` : ""}`, [
      { account: await account(ctx.trx, "member_credit", { personId: i.person_id }), cents: i.cents },
      { account: await account(ctx.trx, i.method === "cash" ? "cash_drawer" : "provider_clearing"), cents: -i.cents }], { at: ctx.now });
    return null;
  },
});
