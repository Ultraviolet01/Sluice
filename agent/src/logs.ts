// Aevum's RPC answers eth_getLogs for at most 1,000 blocks at a time, so a long
// history is read in chunks, a few at once, each retried if the RPC hiccups.
import { decodeEventLog, encodeEventTopics, type AbiEvent, type Hex, type PublicClient } from "viem";

/** The QDay explorer's Etherscan-style API: a whole history in one or two calls instead of ~1,000 RPC calls. */
const EXPLORER_API = "https://explorer-test.qday.info/api";
const PAGE = 1000;

type Raw = { address: string; topics: (Hex | null)[]; data: Hex; blockNumber: Hex; transactionHash: Hex; logIndex: Hex; timeStamp?: Hex };

/** Same logs, from the explorer. Throws if it can't answer, so the caller falls back to the RPC. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fromExplorer<T>(args: Record<string, any>, fromBlock: bigint, chainId: number | undefined): Promise<T[]> {
  if (chainId !== 44005) throw new Error("explorer only for Aevum Testnet");
  const event = args.event as AbiEvent | undefined;
  const topics = event ? encodeEventTopics({ abi: [event], args: args.args } as never) as (Hex | Hex[] | null)[] : [];
  const q = new URLSearchParams({ module: "logs", action: "getLogs", fromBlock: fromBlock.toString(), toBlock: "latest", address: String(args.address) });
  topics.forEach((t, i) => {
    if (typeof t === "string") q.set(`topic${i}`, t);
  });
  for (let i = 0; i < topics.length; i++) for (let j = i + 1; j < topics.length; j++) if (typeof topics[i] === "string" && typeof topics[j] === "string") q.set(`topic${i}_${j}_opr`, "and");
  const rows: Raw[] = [];
  for (let page = 1; ; page++) {
    q.set("page", String(page));
    q.set("offset", String(PAGE));
    const res = await fetch(`${EXPLORER_API}?${q}`, { signal: AbortSignal.timeout(15_000) });
    const body = (await res.json()) as { message?: string; result?: unknown };
    if (!Array.isArray(body.result)) {
      if (/no (records|logs)/i.test(body.message ?? "")) break;
      throw new Error(`explorer: ${body.message ?? res.status}`);
    }
    rows.push(...(body.result as Raw[]));
    if (body.result.length < PAGE) break;
    if (page >= 20) throw new Error("explorer: too many logs");
  }
  const order = (r: Raw) => BigInt(r.blockNumber) * 100_000n + BigInt(r.logIndex === "0x" ? 0 : r.logIndex);
  rows.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
  return rows.map((r) => {
    const log = {
      address: r.address,
      topics: r.topics.filter((t): t is Hex => Boolean(t)),
      data: r.data,
      blockNumber: BigInt(r.blockNumber),
      transactionHash: r.transactionHash,
      logIndex: Number(BigInt(r.logIndex === "0x" ? 0 : r.logIndex)),
      /** Block time in seconds, which the explorer includes: saves a getBlock per log. */
      timestamp: r.timeStamp ? Number(BigInt(r.timeStamp)) : undefined,
    };
    if (!event) return log as T;
    const d = decodeEventLog({ abi: [event], data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    return { ...log, eventName: d.eventName, args: d.args } as T;
  });
}


// The block the Sluice contracts were deployed at on Aevum Testnet: nothing earlier can hold their events.
export const DEPLOY_BLOCK = 3911562n;
const SPAN = 1000n;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function logsFrom<T = any>(pub: PublicClient, args: Record<string, unknown>, fromBlock: bigint, parallel = 6, opts: { rpcOnly?: boolean } = {}): Promise<T[]> {
  // The explorer first (about a second); the RPC scan, which grows with the chain, only if it fails.
  // The explorer is a third party: callers that act on these logs check them against the chain
  // (see verifyPaid in chain.ts) and ask again with rpcOnly when they don't hold up.
  if (!opts.rpcOnly) {
    try {
      return await fromExplorer<T>(args, fromBlock, pub.chain?.id);
    } catch (e) {
      console.warn(`[warn] explorer logs unavailable, reading the RPC instead: ${(e as Error).message}`);
    }
  }
  const latest = await pub.getBlockNumber();
  const ranges: [bigint, bigint][] = [];
  for (let a = fromBlock; a <= latest; a += SPAN) ranges.push([a, a + SPAN - 1n < latest ? a + SPAN - 1n : latest]);
  const out: T[][] = new Array(ranges.length);
  let next = 0;
  const worker = async () => {
    while (next < ranges.length) {
      const i = next++;
      const [from, to] = ranges[i];
      for (let tries = 0; ; tries++) {
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          out[i] = (await pub.getLogs({ ...(args as any), fromBlock: from, toBlock: to })) as T[];
          break;
        } catch (e) {
          if (tries >= 3) throw e;
          await new Promise((r) => setTimeout(r, 500 * (tries + 1)));
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, ranges.length) }, worker));
  return out.flat();
}
