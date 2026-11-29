import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Loader2, Smartphone } from "lucide-react";

// Pay by UPI straight to the academy: QR for another phone, upi:// button for this one. No gateway, so the
// academy marks it paid once the money shows up. Falls back to the uploaded QR image when there is no UPI ID.
export default function UpiPay({
  uri,
  upiId,
  qrUrl,
  name,
  onUtr,
}: {
  uri?: string | null;
  upiId?: string | null;
  qrUrl?: string | null;
  name?: string;
  onUtr?: (utr: string) => Promise<unknown>;
}) {
  const [qr, setQr] = useState("");
  const [utr, setUtr] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async () => {
    if (!onUtr) return;
    setErr("");
    setBusy(true);
    try {
      await onUtr(utr.replace(/\s/g, ""));
    } catch (e: any) {
      setErr(e?.message || "Could not record the payment");
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (uri) QRCode.toDataURL(uri, { margin: 1, width: 220 }).then(setQr, () => setQr(""));
  }, [uri]);
  const img = qr || qrUrl;
  if (!uri && !qrUrl) return null;
  return (
    <div className="space-y-3 text-center">
      {img && (
        <img src={img} alt="UPI QR code" className="mx-auto border-2 border-black w-44 h-44 object-contain" />
      )}
      <p className="text-xs text-gray-500">
        Scan with GPay, PhonePe, Paytm or any UPI app
        {upiId ? (
          <>
            {" "}· UPI ID <span className="font-mono">{upiId}</span>
          </>
        ) : null}
      </p>
      {uri && (
        <a
          href={uri}
          className="w-full bg-[#00A070] text-white py-3 text-sm font-bold uppercase border-2 border-black flex items-center justify-center gap-2"
        >
          <Smartphone className="w-4 h-4" /> Pay with UPI app
        </a>
      )}
      {onUtr ? (
        <div className="text-left space-y-2 pt-2">
          <label className="text-xs font-bold block">
            After paying, enter the 12-digit UTR / UPI reference from your UPI app
            <input
              inputMode="numeric"
              maxLength={14}
              className="border-2 border-black w-full px-3 py-2.5 text-sm font-mono mt-1"
              placeholder="e.g. 412345678901"
              value={utr}
              onChange={(e) => setUtr(e.target.value.replace(/[^\d ]/g, ""))}
            />
          </label>
          {err && <p className="text-xs font-bold text-red-600">{err}</p>}
          <button
            onClick={submit}
            disabled={busy || utr.replace(/\s/g, "").length !== 12}
            className="w-full bg-[#024BAB] text-white py-3 text-sm font-bold uppercase border-2 border-black flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />} I have paid
          </button>
        </div>
      ) : (
        <p className="text-[11px] text-gray-400">
          After paying, enter the UTR below so it is recorded.
        </p>
      )}
    </div>
  );
}
