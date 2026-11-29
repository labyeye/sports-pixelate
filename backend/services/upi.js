const Setting = require("../models/Setting");

// Parents pay straight into the academy's UPI ID (upi:// link / QR); staff verify the payment. No gateway.
async function upiOf(company) {
  const s = await Setting.findOne({ company })
    .select("upiId upiName companyName")
    .lean();
  if (!s?.upiId) return null;
  return { vpa: s.upiId, name: s.upiName || s.companyName || "" };
}

const upiUri = (upi, amount, note) =>
  "upi://pay?" +
  new URLSearchParams({
    pa: upi.vpa,
    pn: upi.name,
    am: Number(amount).toFixed(2),
    cu: "INR",
    tn: String(note || "").slice(0, 50),
  }).toString();

// Old gateway fields (removed from the schema) can still sit in Mongo: never send them out or accept them.
// settlement is written only by services/feeCollect.js (POST /settings/settlement).
const LEGACY = /^(razorpay|cashfree|phonepe|paytm|paymentGateway|settlement)/;
const UPI_RE = /^[\w.-]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;

module.exports = { upiOf, upiUri, LEGACY, UPI_RE };
