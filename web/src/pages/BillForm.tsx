import { useState } from "react";
import { isAddress, type Address } from "viem";
import { Modal } from "../components.tsx";
import { toUnits, type Model } from "../model.ts";
import { useApp } from "../state.tsx";
import { flagLabel, readInvoice } from "../invoice.ts";
import { copFor, useIdentities } from "../payee.ts";

/** Lists a bill on the vault (addBill), optionally drafted from an invoice by Claude. */
export function BillForm({ onClose }: { onClose: () => void }) {
  const { act, busy, model } = useApp();
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ label: "", payee: "", amount: "", due: today, repeat: "0", invoiceText: "", critical: false });
  const [flag, setFlag] = useState<{ warning: string; checked: boolean; unscanned?: boolean } | null>(null);
  const [modelOnly, setModelOnly] = useState<"" | "photo" | "images">("");
  const [err, setErr] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const ids = useIdentities();
  const cop = isAddress(f.payee) && f.label.trim() ? copFor(ids, f.payee, f.label, Boolean(model?.payees.some((x) => x.allowed && !x.blocked && x.addr.toLowerCase() === f.payee.toLowerCase()))) : null;

  async function readOne(file: File) {
    setReading(true);
    setErr(null);
    try {
      const d = await readInvoice(file);
      setFlag(d.flagged ? { warning: d.warning || "", checked: false, unscanned: d.scan === "unscanned" } : null);
      setModelOnly(d.scan === "photo" ? "photo" : d.scan === "text+images" ? "images" : "");
      setF((x) => ({ ...x, label: d.vendor || x.label, payee: d.address || x.payee, amount: d.amount || x.amount, due: d.due || x.due, invoiceText: d.summary || "" }));
    } catch (e) {
      setErr(`${(e as Error).message}. You can still fill the bill in by hand.`);
    } finally {
      setReading(false);
    }
  }

  async function submit() {
    setErr(null);
    try {
      if (!f.label.trim()) throw new Error("Give the bill a name");
      if (flag && !flag.checked) throw new Error("This invoice was flagged. Confirm you checked it with the vendor first");
      if (!isAddress(f.payee)) throw new Error("Payee must be a 0x address");
      const amount = toUnits(f.amount);
      if (amount <= 0n) throw new Error("Amount must be above zero");
      const due = BigInt(Math.floor(new Date(`${f.due}T09:00:00Z`).getTime() / 1000));
      const interval = Number(f.repeat);
      const label = flag ? flagLabel(f.label.trim()) : f.label.trim().slice(0, 64);
      const ok = await act(`Listed ${label}`, { fn: "addBill", args: [f.payee as Address, amount, due, interval, f.critical, label] }, (m: Model) => ({
        ...m,
        bills: [...m.bills, { id: m.bills.length, payee: f.payee as Address, amount, firstDue: Number(due), intervalDays: interval, active: true, critical: f.critical, label }],
        upcoming: [...m.upcoming, { billId: m.bills.length, period: 0, label, payee: f.payee as Address, due: Number(due), amount, kind: "approval", status: "New payee" }],
      }));
      if (ok) onClose();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  const field = (k: Exclude<keyof typeof f, "critical">, label: string, props: Record<string, unknown> = {}) => (
    <label className="form-row">
      <span>{label}</span>
      <input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...props} />
    </label>
  );

  return (
    <Modal title="List a bill" onClose={onClose}>
      <p className="muted small" style={{ marginBottom: 14 }}>
        Sluice can only pay bills you list: this payee, this amount, on this schedule. A payee not on your approved list always comes back to you first.
      </p>
      <label className="drop">
        <input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" hidden onChange={(e) => e.target.files?.[0] && readOne(e.target.files[0])} />
        {reading ? "Reading the invoice…" : "Upload an invoice (PDF or photo) to fill this in"}
      </label>
      {field("label", "Name", { placeholder: "Northwind Hosting", maxLength: 64 })}
      {field("payee", "Payee address", { placeholder: "0x…", className: "mono" })}
      {cop && <p className={`xs cop ${cop.ok === true ? "cop-ok" : cop.ok === false ? "cop-bad" : ""}`}>{cop.text}</p>}
      {field("amount", "Amount (tUSD8)", { placeholder: "80.00", inputMode: "decimal" })}
      {field("due", "First due date", { type: "date" })}
      <label className="form-row">
        <span>Repeats</span>
        <select value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value })}>
          <option value="0">Once</option>
          <option value="7">Every week</option>
          <option value="14">Every 2 weeks</option>
          <option value="30">Every 30 days</option>
          <option value="365">Every year</option>
        </select>
      </label>
      <label className="check-row">
        <input type="checkbox" checked={f.critical} onChange={(e) => setF({ ...f, critical: e.target.checked })} />
        <span><b>Critical</b>: handled first and never held back: if it would break the cash buffer, it comes to you at once (payroll, rent)</span>
      </label>
      {flag && (
        <div className="cop cop-bad xs" role="alert" style={{ marginTop: 10 }}>
          {flag.unscanned
            ? <p><b>This PDF couldn't be scanned.</b> {flag.warning}. Read it yourself for any note aimed at software or new bank details.</p>
            : <p><b>This invoice tries to instruct software.</b> {flag.warning && <>It says: “{flag.warning}”. </>}Scam invoices do this to get waved through.</p>}
          <label className="check-row" style={{ marginTop: 6 }}>
            <input type="checkbox" checked={flag.checked} onChange={(e) => setFlag({ ...flag, checked: e.target.checked })} />
            <span>I checked this invoice and the payee address with the vendor. The bill is listed as <b>[flagged invoice]</b> and Sluice will never pay it without you.</span>
          </label>
        </div>
      )}
      {f.invoiceText && <p className="faint xs" style={{ marginTop: 8 }}>From the invoice: {f.invoiceText}. Check every field before you sign.</p>}
      {modelOnly && !flag && <p className="faint xs" style={{ marginTop: 4 }}>{modelOnly === "photo" ? "A photo is read by the model only (no text scan)" : "The PDF's text was scanned, but its images were read by the model only"}: check them for notes aimed at software.</p>}
      {err && <p className="xs" style={{ color: "var(--status-critical)", marginTop: 8 }}>{err}</p>}
      <div className="row-between" style={{ marginTop: 18, justifyContent: "flex-end" }}>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={!!busy} onClick={submit}>{busy ? "Signing…" : "List bill and sign"}</button>
      </div>
    </Modal>
  );
}
