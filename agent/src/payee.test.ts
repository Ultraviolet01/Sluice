import { test } from "node:test";
import assert from "node:assert/strict";
import { confirmPayee, describe, nameFromURI, sameBusiness, walletHistory, formerWallets, walletEvents, WALLET_SET, type Identity } from "./payee.ts";

const ids: Identity[] = [
  { agentId: 1, name: "Northwind Hosting Ltd", wallet: "0xf7C00584EaeD46d4F2D7f305469A5c047972D23C" },
  { agentId: 3, name: "Figma", wallet: "0x631c4eca071367870Bd8cf94B68d46AfDF68AcB6" },
];
const scam = "0x1111111111111111111111111111111111111111";

test("names match ignoring case, punctuation, suffixes and extra words", () => {
  assert.ok(sameBusiness("Figma subscription", "Figma"));
  assert.ok(sameBusiness("northwind hosting", "Northwind Hosting Ltd"));
  assert.ok(!sameBusiness("Northwlnd Hosting", "Northwind Hosting Ltd"));
  assert.ok(!sameBusiness("Atlas Freight", "Figma"));
});

test("confirms the registered wallet under its own name", () => {
  assert.equal(confirmPayee("0xf7c00584eaed46d4f2d7f305469a5c047972d23c", "Northwind Hosting", ids).status, "confirmed");
});

test("catches a bill naming a registered business at another address", () => {
  const c = confirmPayee(scam, "Northwind Hosting, new bank details", ids);
  assert.equal(c.status, "impostor");
  assert.match(describe(c, scam)!, /Northwind Hosting Ltd is registered/);
});

test("catches a registered address under someone else's name", () => {
  assert.equal(confirmPayee(ids[1].wallet, "Northwind Hosting", ids).status, "mismatch");
});

test("an unknown name at an unknown address is just unregistered", () => {
  const c = confirmPayee(scam, "Contractor payroll", ids);
  assert.equal(c.status, "unregistered");
  assert.equal(describe(c, scam), null);
});

test("reads the name from a data: registration file, and nothing from junk", () => {
  const uri = "data:application/json;base64," + Buffer.from(JSON.stringify({ name: "Figma" })).toString("base64");
  assert.equal(nameFromURI(uri), "Figma");
  assert.equal(nameFromURI("https://x"), "");
  assert.equal(nameFromURI("data:application/json;base64,!!"), "");
});

test("wallet history: former wallets leave out the current one, zero and repeats", () => {
  const A = "0x00000000000000000000000000000000000000a1" as const, B = "0x00000000000000000000000000000000000000b2" as const, Z = "0x0000000000000000000000000000000000000000" as const;
  const h = walletHistory([{ agentId: 1, wallet: A }, { agentId: 2, wallet: B }, { agentId: 1, wallet: Z }, { agentId: 1, wallet: B }, { agentId: 1, wallet: A }, { agentId: 1, wallet: B }]);
  assert.deepEqual(h.get(1), [A, Z, B, A, B]);
  assert.deepEqual(formerWallets(h.get(1)!, B), [A]);
  assert.deepEqual(formerWallets(h.get(2)!, B), []);
});

test("paying a wallet a registered business moved away from is 'moved', and says where it went", () => {
  const A = "0x00000000000000000000000000000000000000a1", B = "0x00000000000000000000000000000000000000b2";
  const ids = [{ agentId: 1, name: "Northwind Hosting Ltd", wallet: B as `0x${string}`, former: [A as `0x${string}`] }];
  const c = confirmPayee(A, "Monthly hosting", ids);
  assert.equal(c.status, "moved");
  assert.match(describe(c, A)!, /moved its payment wallet to 0x0000…00b2/);
  assert.equal(confirmPayee(B, "Northwind Hosting", ids).status, "confirmed");
});

test("walletEvents decodes the explorer's logs in chain order and keeps only agentWallet", async () => {
  const { encodeEventTopics, encodeAbiParameters, toHex } = await import("viem");
  const A = "0x00000000000000000000000000000000000000a1", B = "0x00000000000000000000000000000000000000b2";
  const log = (id: bigint, key: string, value: `0x${string}`, block: number, index: number) => ({
    topics: encodeEventTopics({ abi: [WALLET_SET], eventName: "MetadataSet", args: { agentId: id, indexedMetadataKey: key } }),
    data: encodeAbiParameters([{ type: "string" }, { type: "bytes" }], [key, value]),
    blockNumber: toHex(block), logIndex: toHex(index),
  });
  const wallet = (w: string) => encodeAbiParameters([{ type: "address" }], [w as `0x${string}`]);
  const result = [log(1n, "agentWallet", wallet(B), 20, 0), log(1n, "website", "0x01", 15, 0), log(1n, "agentWallet", wallet(A), 10, 3)];
  const fake = (async () => ({ status: 200, json: async () => ({ message: "OK", result }) })) as unknown as typeof fetch;
  const events = await walletEvents(A as `0x${string}`, 0n, "x", fake);
  assert.deepEqual(events.map((e) => [e.agentId, e.wallet.toLowerCase()]), [[1, A], [1, B]]);
  const broken = (async () => ({ status: 502, json: async () => ({ message: "NOTOK", result: "down" }) })) as unknown as typeof fetch;
  await assert.rejects(walletEvents(A as `0x${string}`, 0n, "x", broken), /explorer/);
});
