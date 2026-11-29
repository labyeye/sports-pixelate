import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { settingsAPI } from "@/services/api";

// "Get paid online": the academy's bank account for Cashfree settlements (backend services/feeCollect.js).
// Parents then pay by UPI / card on the fee link and it is marked paid automatically. Hidden until switched on.
const STATUS: Record<string, [string, string]> = {
  ACTIVE: ["Active: parents can pay online", "bg-green-50"],
  NOT_STARTED: ["Not set up", "bg-gray-50"],
  BANK_VALIDATION_FAILED: ["Bank details failed. Check and save again", "bg-red-50"],
  BENE_CREATION_FAILED: ["Bank details failed. Check and save again", "bg-red-50"],
  ACTION_REQUIRED: ["Cashfree needs more details", "bg-orange-50"],
};

export default function SettlementPanel({ isOwner }: { isOwner: boolean }) {
  const [s, setS] = useState<any>(null);
  const [f, setF] = useState<any>({ accountType: "BUSINESS" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    settingsAPI.getSettlement().then((r: any) => setS(r.data), () => setS(null));
  }, []);
  if (!s?.enabled) return null;

  const save = async () => {
    setErr("");
    setBusy(true);
    try {
      const r: any = await settingsAPI.saveSettlement(f);
      setS(r.data);
      setF({ accountType: f.accountType });
    } catch (e: any) {
      setErr(e?.message || "Could not save");
    } finally {
      setBusy(false);
    }
  };
  const [label, tone] =
    STATUS[s.status] || ["Verifying your bank details (usually within a day)", "bg-blue-50"];
  const field = (k: string, l: string, ph: string) => (
    <label key={k} className="block">
      <span className="block text-xs font-bold uppercase mb-1">{l}</span>
      <input
        className="w-full border-2 border-black px-3 py-2 text-sm"
        placeholder={ph}
        value={f[k] ?? ""}
        onChange={(e) => setF({ ...f, [k]: e.target.value })}
      />
    </label>
  );

  return (
    <div className="pt-4 mt-2 border-t-2 border-black space-y-3">
      <div>
        <h3 className="text-sm font-bold uppercase mb-1">Get paid online (automatic)</h3>
        <p className="text-xs text-muted-foreground">
          Parents pay by UPI, card or netbanking from their fee link. Fees are marked paid
          automatically and the money is sent to your bank account. Fill this once.
        </p>
      </div>
      <div className={`border-2 border-black px-3 py-2 text-sm font-bold ${tone}`}>
        {label}
        {s.bankLast4 && (
          <span className="font-normal">
            {" "}· {s.holder} · A/c ••••{s.bankLast4} · {s.ifsc}
          </span>
        )}
        {s.remarks && <p className="text-xs font-normal">{s.remarks}</p>}
      </div>
      {isOwner ? (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {field("accountHolder", "Account holder name (as in bank)", "Academy or owner name")}
            {field("accountNumber", "Bank account number", "123456789012")}
            {field("ifsc", "IFSC", "SBIN0001234")}
            {field("pan", "PAN (business or owner)", "ABCDE1234F")}
            {field("email", "Email", "owner@academy.com")}
            {field("phone", "Mobile", "9876543210")}
            <label className="block">
              <span className="block text-xs font-bold uppercase mb-1">Account type</span>
              <select
                className="w-full border-2 border-black px-3 py-2 text-sm bg-white"
                value={f.accountType}
                onChange={(e) => setF({ ...f, accountType: e.target.value })}
              >
                <option value="BUSINESS">Business / firm</option>
                <option value="INDIVIDUAL">Individual (proprietor)</option>
              </select>
            </label>
          </div>
          {err && <p className="text-xs font-bold text-red-600">{err}</p>}
          <button
            type="button"
            onClick={save}
            disabled={busy}
            className="bg-[#00A070] text-white border-2 border-black px-4 py-2 text-sm font-bold uppercase flex items-center gap-2 disabled:opacity-60"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            {s.bankLast4 ? "Update bank details" : "Save & verify"}
          </button>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">Only the academy owner can change these.</p>
      )}
    </div>
  );
}
