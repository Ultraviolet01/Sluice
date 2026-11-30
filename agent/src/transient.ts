// A slow or briefly unreachable RPC is not a fault in the agent: the next round
// (15 minutes later) retries, and nothing was signed. These errors are warnings;
// anything else still fails the round.

const PATTERNS = [
  /took too long to respond/i,
  /timed out|timeout|aborted/i,
  /fetch failed|network|socket|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT/i,
  /HTTP request failed/i,
  /\b(429|502|503|504)\b|bad gateway|service unavailable|gateway time-?out|too many requests/i,
];

export function isTransient(err: unknown): boolean {
  const e = err as { message?: unknown; shortMessage?: unknown; details?: unknown; cause?: unknown } | null;
  const text = [e?.shortMessage, e?.message, e?.details, (e?.cause as { message?: unknown } | undefined)?.message]
    .filter((x): x is string => typeof x === "string")
    .join(" ");
  return PATTERNS.some((p) => p.test(text));
}
