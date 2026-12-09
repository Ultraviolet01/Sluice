// Confirmation of Payee through the ERC-8004 Identity Registry on Aevum.
// A business registers an identity (an ERC-721 token whose registration file names
// it) and a payment wallet it signed for. Before Sluice pays a bill, it asks: does
// the address on the bill belong to the business the bill names? Only ever stricter.

import { useEffect, useState } from "react";
import { publicClient } from "./chain.ts";
import { parseAbi, parseAbiItem, decodeAbiParameters, decodeEventLog, type Address, type Hex, type PublicClient } from "viem";

/** Sluice's ERC-8004 Identity Registry on QDay Aevum Testnet (chain 44005 has no canonical one). */
export const IDENTITY_REGISTRY: Address = "0x6835B4258025A5c1723Cd236cBa5a37FFa789b2D";

export const IDENTITY_ABI = parseAbi([
  "function agentCount() view returns (uint256)",
  "function tokenURI(uint256 agentId) view returns (string)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
  "function walletNonce(uint256 agentId) view returns (uint256)",
]);

/** The block the registry was deployed at: nothing earlier can hold its events. */
export const IDENTITY_FROM_BLOCK = 3948560n;

/** The QDay explorer's Etherscan-style API: the registry's whole history in one call, instead of ~1,000 RPC calls. */
export const EXPLORER_API = "https://explorer-test.qday.info/api";

export const WALLET_SET = parseAbiItem("event MetadataSet(uint256 indexed agentId, string indexed indexedMetadataKey, string metadataKey, bytes metadataValue)");

export interface Identity {
  agentId: number;
  name: string;
  wallet: Address;
  /** False when its wallet history could not be verified against walletNonce. */
  historyKnown?: boolean;
  /** Wallets this identity used before and has since moved away from, from the registry's own history. */
  former?: Address[];
}

export type Confirmation =
  | { status: "confirmed"; identity: Identity }
  | { status: "mismatch"; identity: Identity } // the address is registered to someone else
  | { status: "impostor"; identity: Identity } // the name is registered, at another address
  | { status: "moved"; identity: Identity } // the address was this business's wallet, and it has moved away
  | { status: "ambiguous"; identity: Identity; others: Identity[] } // more than one identity claims the bill's name
  | { status: "partial"; identity: Identity } // registered at this address under a name that only partly matches the bill's
  | { status: "unregistered" };

const SUFFIX = new Set(["ltd", "limited", "inc", "llc", "plc", "co", "corp", "gmbh", "sa", "the"]);
const words = (s: string) => s.replace(/^\s*\[flagged invoice\]\s*/i, "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w && !SUFFIX.has(w));

/** Does the bill's name refer to this registered business? All of one side's words appear in the other. */
export function sameBusiness(billName: string, registered: string): boolean {
  const a = words(billName), b = words(registered);
  if (!a.length || !b.length) return false;
  const inA = new Set(a), inB = new Set(b);
  return b.every((w) => inA.has(w)) || a.every((w) => inB.has(w));
}

/** The same business words on both sides (legal suffixes like "Ltd" aside): what a confirmation needs. */
export function exactBusiness(billName: string, registered: string): boolean {
  const a = new Set(words(billName)), b = new Set(words(registered));
  return a.size > 0 && a.size === b.size && [...a].every((w) => b.has(w));
}

/** Pure, so it is tested: what the registry says about this payee and this bill name. */
export function confirmPayee(payee: string, billName: string, ids: Identity[]): Confirmation {
  const owner = ids.find((i) => i.wallet.toLowerCase() === payee.toLowerCase());
  if (owner) {
    if (!sameBusiness(billName, owner.name)) return { status: "mismatch", identity: owner };
    // Registration is open, so a name is a claim, not proof. If another identity at another wallet
    // claims the same business, the registry can't say which is real: fail closed, the owner decides.
    const others = ids.filter((i) => i.agentId !== owner.agentId && i.wallet.toLowerCase() !== payee.toLowerCase() && sameBusiness(billName, i.name));
    if (others.length) return { status: "ambiguous", identity: owner, others };
    // "Northwind" on the bill against "Northwind Hosting Ltd" registered: close, but not the same name.
    return exactBusiness(billName, owner.name) ? { status: "confirmed", identity: owner } : { status: "partial", identity: owner };
  }
  const left = ids.find((i) => i.former?.some((w) => w.toLowerCase() === payee.toLowerCase()));
  if (left) return { status: "moved", identity: left };
  const claimed = ids.find((i) => sameBusiness(billName, i.name));
  return claimed ? { status: "impostor", identity: claimed } : { status: "unregistered" };
}

/** One plain sentence for the owner, or null when nothing needs saying. */
export function describe(c: Confirmation, payee: string): string | null {
  const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
  if (c.status === "mismatch") return `the address ${short(payee)} is registered to ${c.identity.name} (ERC-8004 #${c.identity.agentId}), not the business on the bill`;
  if (c.status === "impostor") return `${c.identity.name} is registered (ERC-8004 #${c.identity.agentId}) at ${short(c.identity.wallet)}, not at ${short(payee)}`;
  if (c.status === "ambiguous") return `${c.others.length + 1} ERC-8004 identities claim this business (${[c.identity, ...c.others].map((i) => `#${i.agentId} at ${short(i.wallet)}`).join(", ")}); the registry can't tell which is real`;
  if (c.status === "partial") return `the address is registered as ${c.identity.name} (ERC-8004 #${c.identity.agentId}), which only partly matches the bill's name`;
  if (c.status === "moved") return `${c.identity.name} (ERC-8004 #${c.identity.agentId}) used to be paid at ${short(payee)}, but moved its payment wallet${/^0x0{40}$/i.test(c.identity.wallet) ? " and has none registered now" : ` to ${short(c.identity.wallet)}`}`;
  return null;
}

/** Above this, the read fails (closed) rather than reading part of the registry. */
export const MAX_IDENTITIES = 2000;

/** Pure, so it is tested: each identity's wallets in order, from its MetadataSet("agentWallet") events. */
export function walletHistory(events: { agentId: number; wallet: Address }[]): Map<number, Address[]> {
  const out = new Map<number, Address[]>();
  for (const e of events) out.set(e.agentId, [...(out.get(e.agentId) ?? []), e.wallet]);
  return out;
}

/** Wallets an identity had and no longer has. The current one and the zero address are left out. */
export function formerWallets(history: Address[], current: Address): Address[] {
  const seen = new Set<string>();
  return history.filter((w) => {
    const k = w.toLowerCase();
    if (/^0x0{40}$/.test(k) || k === current.toLowerCase() || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Each wallet change in the registry, oldest first, read from the explorer. Throws if the explorer can't answer. */
export async function walletEvents(registry: Address, fromBlock: bigint, api = EXPLORER_API, fetcher: typeof fetch = fetch): Promise<{ agentId: number; wallet: Address }[]> {
  const topic0 = "0x2c149ed548c6d2993cd73efe187df6eccabe4538091b33adbd25fafdb8a1468b"; // MetadataSet(uint256,string,string,bytes)
  const url = `${api}?module=logs&action=getLogs&fromBlock=${fromBlock}&toBlock=latest&address=${registry}&topic0=${topic0}`;
  const res = await fetcher(url, { signal: AbortSignal.timeout(15_000) });
  const body = (await res.json()) as { message?: string; result?: { topics: Hex[]; data: Hex; blockNumber: Hex; logIndex: Hex }[] };
  if (!Array.isArray(body.result)) throw new Error(`explorer: ${body.message ?? res.status}`);
  return body.result
    .map((l) => ({ l, at: BigInt(l.blockNumber) * 100_000n + BigInt(l.logIndex === "0x" ? 0 : l.logIndex) }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .flatMap(({ l }) => {
      const e = decodeEventLog({ abi: [WALLET_SET], topics: l.topics as [Hex, ...Hex[]], data: l.data });
      if (e.args.metadataKey !== "agentWallet") return [];
      return [{ agentId: Number(e.args.agentId), wallet: decodeAbiParameters([{ type: "address" }], e.args.metadataValue)[0] }];
    });
}

/** The name in a registration file: a data: URI read here, anything else is skipped. */
export function nameFromURI(uri: string): string {
  try {
    const m = /^data:application\/json(;base64)?,(.*)$/s.exec(uri);
    if (!m) return "";
    const json = m[1] ? new TextDecoder().decode(Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0))) : decodeURIComponent(m[2]);
    const name = (JSON.parse(json) as { name?: unknown }).name;
    return typeof name === "string" ? name.slice(0, 80) : "";
  } catch {
    return "";
  }
}

/** Every identity in the registry. Throws if the registry can't be read in full: the screens then say so. */
export async function loadIdentities(pub: PublicClient, registry: Address = IDENTITY_REGISTRY, fromBlock: bigint = IDENTITY_FROM_BLOCK, api = EXPLORER_API): Promise<Identity[]> {
  {
    // Past wallets. If the history can't be read, the moved-wallet check is skipped (and said); the rest still runs.
    let history = new Map<number, Address[]>();
    let historyRead = true;
    try {
      history = walletHistory(await walletEvents(registry, fromBlock, api));
    } catch (e) {
      historyRead = false;
      console.warn(`[warn] ERC-8004 wallet history unavailable: ${(e as Error).message}`);
    }
    const n = Number(await pub.readContract({ address: registry, abi: IDENTITY_ABI, functionName: "agentCount" }));
    // Every identity is read, or the whole read fails: a partial registry could hide a moved wallet.
    if (n > MAX_IDENTITIES) throw new Error(`the registry has ${n} identities, more than the ${MAX_IDENTITIES} read per round`);
    const ids = await Promise.all(Array.from({ length: n }, async (_, i) => {
      const agentId = BigInt(i + 1);
      const [uri, wallet, nonce] = await Promise.all([
        pub.readContract({ address: registry, abi: IDENTITY_ABI, functionName: "tokenURI", args: [agentId] }),
        pub.readContract({ address: registry, abi: IDENTITY_ABI, functionName: "getAgentWallet", args: [agentId] }),
        pub.readContract({ address: registry, abi: IDENTITY_ABI, functionName: "walletNonce", args: [agentId] }),
      ]);
      const past = history.get(i + 1) ?? [];
      // Same rule as the agent: real-wallet events must be exactly walletNonce + 1.
      const historyKnown = historyRead && past.filter((w) => !/^0x0{40}$/i.test(w)).length === Number(nonce as bigint) + 1;
      return { agentId: i + 1, name: nameFromURI(uri as string), wallet: wallet as Address, former: formerWallets(past, wallet as Address), historyKnown };
    }));
    // An identity with no wallet now is kept when it has former ones: paying its old address is what to catch.
    return ids.filter((x) => x.historyKnown === false || x.former.length > 0 || (x.name && !/^0x0{40}$/i.test(x.wallet)));
  }
}

// ---- browser: one read per page load, shared by every screen.
/** The registry as the screens see it: null while loading, "unavailable" if it couldn't be read. */
export type Registry = Identity[] | null | "unavailable";
let cached: Promise<Identity[] | "unavailable"> | null = null;
export function useIdentities(): Registry {
  const [ids, setIds] = useState<Registry>(null);
  useEffect(() => {
    cached ??= loadIdentities(publicClient as never).catch(() => "unavailable" as const);
    let live = true;
    cached.then((x) => live && setIds(x));
    return () => { live = false; };
  }, []);
  return ids;
}

/** The line for a payee, or null while the registry loads. A failed read says so: it is not "not registered". */
export function copFor(reg: Registry, payee: string, billName: string, approved = false): { ok: boolean | null; text: string } | null {
  // These are the browser's own reads: they say what this screen could check, not what the agent decided.
  if (reg === "unavailable") return { ok: false, text: "This page couldn't read the ERC-8004 registry, so the payee can't be checked here right now. Check the address with the vendor" };
  if (!reg) return null;
  const line = copLine(confirmPayee(payee, billName, reg), payee, approved);
  if (reg.some((i) => i.historyKnown === false)) return { ok: line.ok === false ? false : null, text: `${line.text}. The registry's wallet history couldn't be verified here, so a vendor's move away from this address can't be ruled out` };
  return line;
}

/** A short line for the screens: tone and text. */
export function copLine(c: Confirmation, payee: string, approved = false): { ok: boolean | null; text: string } {
  // A match means this address registered under this name. Registration is open, so it's a claim: say so.
  if (c.status === "confirmed") return { ok: true, text: `Registered on ERC-8004 as ${c.identity.name} (#${c.identity.agentId}). Self-registered: still check a new payee with the vendor` };
  // You approved this address yourself: the registry's different name is a note, not a warning.
  if (c.status === "mismatch" && approved) return { ok: true, text: `Approved payee, registered as ${c.identity.name} (ERC-8004 #${c.identity.agentId})` };
  if (c.status === "unregistered") return { ok: null, text: "Payee not in the ERC-8004 registry: check the address with the vendor. Sluice won't pay it alone until you approve the first payment" };
  return { ok: false, text: `Not confirmed: ${describe(c, payee)}` };
}
