import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { CheckCircle, Clock, Loader2, XCircle } from "lucide-react";
import { payLinkAPI } from "@/services/api";
import UpiPay from "@/components/UpiPay";
import { payWithCashfree } from "@/lib/cashfree";

type Status = "pending" | "paid" | "expired" | "settled";

interface Details {
  status: Status;
  academyName: string;
  studentName: string;
  planName: string;
  amount: number;
  type: "balance" | "renewal";
  paidAt?: string;
  upiId?: string | null;
  upiUri?: string | null;
  paymentQrUrl?: string | null;
  online?: boolean;
}

const inr = (n: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(n);

// Public page behind the WhatsApp fee link (/pay/:token). No login: the token
// in the URL is the credential. Shows the academy's UPI QR / pay button.
export default function PayLinkPage() {
  const { token = "" } = useParams();
  const [details, setDetails] = useState<Details | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "notfound">(
    "loading",
  );
  const load = useCallback(async () => {
    try {
      const res = await payLinkAPI.get(token);
      setDetails(res.data);
      setState("ready");
    } catch {
      setState("notfound");
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  // Online (Cashfree): checkout modal, then the server checks with Cashfree and books it.
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState("");
  const payOnline = async () => {
    setError("");
    setPaying(true);
    try {
      const o: any = await payLinkAPI.startOnline(token);
      if ((await payWithCashfree(o.data)) === "cancelled") return;
      const v: any = await payLinkAPI.verifyOnline(token);
      if (v.data?.status === "pending")
        setError("Payment is processing. This page updates once your bank confirms it.");
      await load();
    } catch (e: any) {
      setError(e?.message || "Payment failed");
    } finally {
      setPaying(false);
    }
  };

  const shell = (children: React.ReactNode) => (
    <div className="min-h-screen bg-[#F0F6FF] flex items-center justify-center px-5 py-10">
      <div className="w-full max-w-md bg-white border-2 border-black p-7">
        {children}
      </div>
    </div>
  );

  if (state === "loading") {
    return shell(
      <div className="text-center py-6">
        <Loader2 className="w-10 h-10 animate-spin text-[#024BAB] mx-auto mb-3" />
        <p className="font-bold text-black">
          Loading…
        </p>
      </div>,
    );
  }

  if (state === "notfound" || !details) {
    return shell(
      <div className="text-center py-4">
        <XCircle className="w-12 h-12 text-red-500 mx-auto mb-3" />
        <h2 className="font-bold text-xl text-black mb-1">Link not found</h2>
        <p className="text-sm text-gray-500">
          This payment link is invalid. Please contact your academy.
        </p>
      </div>,
    );
  }

  if (details.status !== "pending") {
    const paid = details.status === "paid" || details.status === "settled";
    return shell(
      <div className="text-center py-4">
        {paid ? (
          <CheckCircle className="w-12 h-12 text-green-500 mx-auto mb-3" />
        ) : (
          <Clock className="w-12 h-12 text-orange-500 mx-auto mb-3" />
        )}
        <h2 className="font-bold text-xl text-black mb-1">
          {details.status === "paid"
            ? "Payment received"
            : details.status === "settled"
              ? "Nothing due"
              : "Link expired"}
        </h2>
        <p className="text-sm text-gray-500">
          {details.status === "paid"
            ? `Thank you! ${details.studentName}'s ${details.planName} fee is paid. A receipt has been sent on WhatsApp.`
            : details.status === "settled"
              ? `${details.studentName}'s ${details.planName} fee is already paid.`
              : "This link is no longer valid. Please contact your academy for a new one."}
        </p>
        <p className="text-xs text-gray-400 mt-4">{details.academyName}</p>
      </div>,
    );
  }

  return shell(
    <>
      <p className="text-xs font-bold uppercase tracking-wider text-gray-400">
        {details.academyName}
      </p>
      <h1 className="font-display font-bold text-2xl text-black mt-1">
        Fee payment
      </h1>
      <div className="border-2 border-black mt-5 divide-y-2 divide-black">
        <Row label="Student" value={details.studentName} />
        <Row label="Plan" value={details.planName} />
        <Row
          label={details.type === "renewal" ? "Renewal fee" : "Balance due"}
          value={inr(details.amount)}
          strong
        />
      </div>

      {details.online && (
        <div className="mt-5 space-y-2">
          <button
            onClick={payOnline}
            disabled={paying}
            className="w-full bg-[#024BAB] text-white py-3.5 text-sm font-bold uppercase border-2 border-black flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {paying && <Loader2 className="w-4 h-4 animate-spin" />}
            Pay {inr((details as any).pay?.total ?? details.amount)} online
          </button>
          <p className="text-[11px] text-gray-400 text-center">
            {(details as any).pay?.fee > 0
              ? `Fee ${inr(details.amount)} + convenience fee ₹${(details as any).pay.fee}. `
              : ""}
            UPI · cards · netbanking. Marked paid instantly.
          </p>
          {error && <p className="text-xs font-bold text-red-600 text-center">{error}</p>}
          {(details.upiUri || details.paymentQrUrl) && (
            <p className="text-[10px] font-bold uppercase text-gray-400 text-center pt-2">
              or pay to the academy's UPI
            </p>
          )}
        </div>
      )}
      <div className="mt-5">
        {details.upiUri || details.paymentQrUrl ? (
          <UpiPay
            uri={details.upiUri}
            upiId={details.upiId}
            qrUrl={details.paymentQrUrl}
            name={details.academyName}
            onUtr={async (utr) => {
              await payLinkAPI.claimUtr(token, utr);
              await load();
            }}
          />
        ) : details.online ? null : (
          <p className="text-sm font-semibold text-center">
            Please pay at {details.academyName}.
          </p>
        )}
      </div>
    </>,
  );
}

function Row({
  label,
  value,
  strong,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-center justify-between px-4 py-3">
      <span className="text-xs font-bold uppercase text-gray-500">{label}</span>
      <span
        className={
          strong ? "font-bold text-lg text-black" : "font-semibold text-black"
        }
      >
        {value}
      </span>
    </div>
  );
}
