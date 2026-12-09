// Attacks from the external review (9 Dec 2026), each one run against the real code.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Address } from "viem";
import { DAY, type Bill } from "./brain.ts";
import { verifyPaid, type Paid } from "./chain.ts";
import { confirmPayee } from "./payee.ts";

const REAL = "0x00000000000000000000000000000000000000aa" as Address;
const ATTACKER = "0x00000000000000000000000000000000000000bb" as Address;

test("identity squatting: a second identity claiming the same business makes it ambiguous, not confirmed", () => {
  const ids = [{ agentId: 1, name: "Northwind Hosting Ltd", wallet: REAL }, { agentId: 9, name: "Northwind Hosting", wallet: ATTACKER }];
  assert.equal(confirmPayee(ATTACKER, "Northwind Hosting", ids).status, "ambiguous");
  // The real vendor's own address is ambiguous too: the registry alone can't tell which is real.
  assert.equal(confirmPayee(REAL, "Northwind Hosting", ids).status, "ambiguous");
  // With one claimant only, it is a match (a claim, which the docs and screens say).
  assert.equal(confirmPayee(REAL, "Northwind Hosting", ids.slice(0, 1)).status, "confirmed");
});

const NOW = 1_800_000_000;
const bill = (id: number, payee: Address, amount: bigint, firstDue: number, intervalDays: number): Bill =>
  ({ id, payee, amount, firstDue, intervalDays, active: true, critical: false, label: `b${id}` });
const BILLS = [bill(0, REAL, 80n, NOW - 65 * DAY, 30), bill(1, REAL, 5n, NOW - 2 * DAY, 0)];
const chainPaid = new Set(["0:0", "0:1"]); // what the vault says is Paid
const status = async (id: number, p: number) => (chainPaid.has(`${id}:${p}`) ? 2 : 0);
const rec = (billId: number, period: number, payee = REAL, amount = BILLS[billId]?.amount ?? 1n): Paid => ({ billId, period, payee, amount, ownerApproved: false });

test("payment history that matches the vault passes", async () => {
  assert.equal(await verifyPaid([rec(0, 0), rec(0, 1)], BILLS, NOW, status), null);
});

test("a forged BillPaid (period not paid on chain) is caught", async () => {
  assert.match((await verifyPaid([rec(0, 0), rec(0, 1), rec(1, 0)], BILLS, NOW, status))!, /not paid on chain/);
});

test("a forged BillPaid with another payee or amount, or an unknown bill, is caught", async () => {
  assert.match((await verifyPaid([rec(0, 0, ATTACKER)], BILLS, NOW, status))!, /another payee/);
  assert.match((await verifyPaid([rec(0, 0, REAL, 999n)], BILLS, NOW, status))!, /another payee or amount/);
  assert.match((await verifyPaid([rec(7, 0)], BILLS, NOW, status))!, /unknown bill/);
  assert.match((await verifyPaid([rec(0, 0), rec(0, 0)], BILLS, NOW, status))!, /duplicate/);
});

test("a payment the vault records but the explorer left out is caught (incomplete history)", async () => {
  assert.match((await verifyPaid([rec(0, 0)], BILLS, NOW, status))!, /paid on chain but missing/);
});

// ---- Second review (9 Dec 2026, after 9e8f2ae)

import { encodeAbiParameters, encodeEventTopics, toHex } from "viem";
import { loadIdentities, WALLET_SET } from "./payee.ts";

const NEWW = "0x00000000000000000000000000000000000000cc" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const URI = `data:application/json,${encodeURIComponent(JSON.stringify({ name: "Northwind Hosting Ltd" }))}`;

/** A fake registry (identity #1, walletNonce `nonce`, wallet now `wallet`) and a fake explorer serving `events`. */
function registry(nonce: bigint, wallet: Address, events: Address[]) {
  const pub = {
    readContract: async ({ functionName }: { functionName: string }) =>
      ({ agentCount: 1n, tokenURI: URI, getAgentWallet: wallet, walletNonce: nonce } as Record<string, unknown>)[functionName],
  };
  const result = events.map((w, i) => ({
    topics: encodeEventTopics({ abi: [WALLET_SET], eventName: "MetadataSet", args: { agentId: 1n, indexedMetadataKey: "agentWallet" } }),
    data: encodeAbiParameters([{ type: "string" }, { type: "bytes" }], ["agentWallet", encodeAbiParameters([{ type: "address" }], [w])]),
    blockNumber: toHex(100 + i), logIndex: "0x0",
  }));
  const fetcher = (async () => ({ status: 200, json: async () => ({ message: "OK", result }) })) as unknown as typeof fetch;
  return { pub: pub as never, fetcher };
}

test("wallet history: a full history (register, move, unset, re-set) is complete", async () => {
  const { pub, fetcher } = registry(2n, NEWW, [REAL, ATTACKER, ZERO, NEWW]);
  const [id] = await loadIdentities(pub, REAL, 0n, "x", fetcher);
  assert.equal(id.historyKnown, true);
  assert.deepEqual(id.former?.map((w) => w.toLowerCase()), [REAL, ATTACKER]);
});

test("wallet history: a dropped move is caught even when the event count matches walletNonce", async () => {
  // Registered at REAL, moved to NEWW (nonce 1). The explorer drops the move: one event, nonce one.
  const { pub, fetcher } = registry(1n, NEWW, [REAL]);
  assert.equal((await loadIdentities(pub, REAL, 0n, "x", fetcher))[0].historyKnown, false);
  // Padding the count with zero-wallet (unset) events doesn't hide it either.
  const padded = registry(2n, NEWW, [REAL, ZERO, ZERO, NEWW]);
  assert.equal((await loadIdentities(padded.pub, REAL, 0n, "x", padded.fetcher))[0].historyKnown, false);
  // Nor does an invented extra move.
  const extra = registry(1n, NEWW, [REAL, ATTACKER, NEWW]);
  assert.equal((await loadIdentities(extra.pub, REAL, 0n, "x", extra.fetcher))[0].historyKnown, false);
});

test("registry: an unreadable registry throws (the caller fails closed), it never looks empty", async () => {
  const pub = { readContract: async () => { throw new Error("rpc down"); } } as never;
  const fetcher = (async () => ({ status: 200, json: async () => ({ message: "OK", result: [] }) })) as unknown as typeof fetch;
  await assert.rejects(loadIdentities(pub, REAL, 0n, "x", fetcher), /rpc down/);
});

test("payment history: an omitted payment older than six periods is caught (the spike check's window)", async () => {
  // A daily bill paid 7, 2 and 1 days ago; the explorer drops the oldest.
  const daily = [bill(0, REAL, 10n, NOW - 9 * DAY, 1)];
  const paidOn = new Set(["0:2", "0:7", "0:8"]);
  const st = async (id: number, p: number) => (paidOn.has(`${id}:${p}`) ? 2 : 0);
  assert.equal(await verifyPaid([rec(0, 2, REAL, 10n), rec(0, 7, REAL, 10n), rec(0, 8, REAL, 10n)], daily, NOW, st), null);
  assert.match((await verifyPaid([rec(0, 7, REAL, 10n), rec(0, 8, REAL, 10n)], daily, NOW, st))!, /bill 0:2 is paid on chain but missing/);
});

// ---- Third review (after d77645b)

test("a partial name match is not a confirmation", () => {
  const ids = [{ agentId: 1, name: "Northwind Hosting Ltd", wallet: REAL }];
  assert.equal(confirmPayee(REAL, "Northwind", ids).status, "partial");
  assert.equal(confirmPayee(REAL, "Northwind Hosting Ltd extra services", ids).status, "partial");
  assert.equal(confirmPayee(REAL, "Northwind Hosting", ids).status, "confirmed"); // legal suffixes aside
});

test("registry: a failed name read or too many identities fails the whole read, never a partial list", async () => {
  const fetcher = (async () => ({ status: 200, json: async () => ({ message: "OK", result: [] }) })) as unknown as typeof fetch;
  const uriDown = { readContract: async ({ functionName }: { functionName: string }) => { if (functionName === "tokenURI") throw new Error("uri down"); return functionName === "agentCount" ? 1n : functionName === "walletNonce" ? 0n : REAL; } } as never;
  await assert.rejects(loadIdentities(uriDown, REAL, 0n, "x", fetcher), /uri down/);
  const huge = { readContract: async () => 10_000n } as never;
  await assert.rejects(loadIdentities(huge, REAL, 0n, "x", fetcher), /more than/);
});

test("registry: a nameless identity's former wallet is still caught as moved", async () => {
  const { pub, fetcher } = registry(1n, NEWW, [REAL, NEWW]);
  const unnamed = { readContract: async (a: { functionName: string }) => (a.functionName === "tokenURI" ? "" : (pub as any).readContract(a)) } as never;
  const ids = await loadIdentities(unnamed, REAL, 0n, "x", fetcher);
  assert.equal(confirmPayee(REAL, "Anything", ids).status, "moved");
});

// ---- Fourth review (after 2c2ea33)

import { runVault } from "./loop.ts";

test("a nameless identity with unverifiable history is kept, and an old payee's payment goes to the owner", async () => {
  // Registered at REAL (no readable name), moved to NEWW; the explorer returns nothing.
  const { pub, fetcher } = registry(1n, NEWW, []);
  const unnamed = { readContract: async (a: { functionName: string }) => (a.functionName === "tokenURI" ? "" : (pub as any).readContract(a)) } as never;
  const ids = await loadIdentities(unnamed, REAL, 0n, "x", fetcher);
  assert.equal(ids.length, 1);
  assert.equal(ids[0].historyKnown, false);
  // A vault bill to REAL, which the owner paid before: it must not run alone.
  const b: Bill = { id: 0, payee: REAL, amount: 10n, firstDue: NOW, intervalDays: 0, active: true, critical: false, label: "Old vendor" };
  const calls: string[] = [];
  const view = { vault: REAL, paused: false, balance: 10n ** 9n, cashBuffer: 0n, approvalThreshold: 10n ** 9n,
    session: { perPaymentCap: 10n ** 9n, dailyCap: 10n ** 9n, expiresAt: NOW + 30 * DAY, active: true }, spent: 0n, bills: [b],
    paid: [{ billId: 9, period: 0, payee: REAL, amount: 10n, ownerApproved: true }] };
  const chain = {
    agent: ATTACKER, discover: async () => [], gas: async () => 10n ** 18n, notifyChat: async () => "", now: async () => NOW,
    read: async () => view, status: async () => 0, check: async () => ({ band: 0, reason: 0 }),
    pay: async (_v: unknown, id: number, p: number) => { calls.push(`pay ${id}/${p}`); return "0x1"; },
    propose: async (_v: unknown, id: number, p: number) => { calls.push(`propose ${id}/${p}`); return "0x2"; },
  };
  await runVault(chain as never, REAL, { dryRun: false, identities: ids, registry: "loaded", reviewer: { review: async () => null } as never });
  assert.ok(!calls.some((c) => c.startsWith("pay")), calls.join("|"));
  assert.ok(calls.some((c) => c.startsWith("propose 0/0")), calls.join("|"));
});
