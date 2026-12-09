// Sends one invoice file to the stateless reader (/api/read-invoice) and returns its draft bill.
export interface Draft {
  vendor: string;
  address: string;
  amount: string;
  due: string;
  summary: string;
  /** The injection guard fired on this invoice: the owner must confirm, and the bill is marked. */
  flagged?: boolean;
  warning?: string;
  /** How the invoice was checked by plain code: its PDF text, not at all (unscanned PDF), or a photo (model only). */
  scan?: "text" | "text+images" | "unscanned" | "photo";
}

/** Put at the start of a bill's on-chain name when its invoice was flagged. The agent never pays such a bill alone. */
export const FLAG = "[flagged invoice] ";
export const flagLabel = (label: string) => (label.startsWith(FLAG) ? label : FLAG + label).slice(0, 64);

const toBase64 = (file: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1] ?? "");
    r.onerror = () => rej(r.error);
    r.readAsDataURL(file);
  });

export async function readInvoice(file: File): Promise<Draft> {
  const resp = await fetch("/api/read-invoice", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: await toBase64(file), media_type: file.type }),
  });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(body.error || `Invoice reader unavailable (${resp.status})`);
  return body.draft as Draft;
}

/** A draft as one import line: name, payee, amount, due, repeat, critical. Missing fields stay empty for the owner to fill. */
export function draftToLine(d: Draft, fallbackName: string): string {
  const q = (s: string) => (/[,;"\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const name = d.flagged ? flagLabel(d.vendor || fallbackName) : d.vendor || fallbackName;
  return [q(name), d.address, d.amount, d.due, "once", "no"].join(", ");
}
