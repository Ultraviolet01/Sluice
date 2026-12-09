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
