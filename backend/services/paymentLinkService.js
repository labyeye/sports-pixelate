const crypto = require("crypto");
const PaymentLink = require("../models/PaymentLink");
const StudentSubscription = require("../models/StudentSubscription");
const Company = require("../models/Company");
const Setting = require("../models/Setting");
const { upiOf, upiUri } = require("./upi");
const { sendFeePaymentLink } = require("./whatsappService");
const { notifyParentsOfStudent } = require("./inAppNotify");

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const LINK_TTL_DAYS = 30;
const MAX_SEND_ATTEMPTS = 3;

const frontendUrl = () =>
  process.env.FRONTEND_URL || "https://academy.pixelatenest.com";
const linkUrl = (token) => `${frontendUrl()}/pay/${token}`;

const istShift = (d = new Date()) => new Date(d.getTime() + IST_OFFSET_MS);
const monthKey = (d = new Date()) => {
  const ist = istShift(d);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, "0")}`;
};
// Last instant of the current IST month, as a real (UTC) Date.
const endOfIstMonth = (d = new Date()) => {
  const ist = istShift(d);
  return new Date(
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + 1, 1) -
      IST_OFFSET_MS -
      1,
  );
};

// What (if anything) a subscription owes right now.
//  - unpaid amount on the current period  -> "balance"
//  - fully paid but the next period is due this month (or already lapsed)
//    -> "renewal", at the plan's current price
// Returns null when there is nothing to collect.
function computeDue(sub, plan, now = new Date()) {
  if (!["active", "pending_renewal"].includes(sub.status)) return null;

  const unpaid = (sub.amount || 0) - (sub.amountPaid || 0);
  if (sub.paymentStatus !== "completed" && unpaid > 0) {
    return { type: "balance", amount: unpaid };
  }

  const dueThisMonth =
    sub.status === "pending_renewal" ||
    new Date(sub.renewalDate) <= endOfIstMonth(now);
  if (!dueThisMonth) return null;

  const price =
    sub.billingCycle === "yearly" ? plan?.yearlyPrice : plan?.monthlyPrice;
  const amount = price || sub.amount;
  return amount > 0 ? { type: "renewal", amount } : null;
}

// Creates (idempotently) this month's link for every student with a fee due.
async function ensureMonthlyLinks(companyId, now = new Date()) {
  const month = monthKey(now);
  const subs = await StudentSubscription.find({
    company: companyId,
    status: { $in: ["active", "pending_renewal"] },
  })
    .sort({ createdAt: -1 })
    .populate("student", "firstName lastName status guardians")
    .populate("plan", "monthlyPrice yearlyPrice")
    .lean();

  const seen = new Set();
  const stats = { created: 0, existing: 0, nothingDue: 0, noGuardian: 0 };
  for (const sub of subs) {
    const student = sub.student;
    if (!student || (student.status && student.status !== "active")) continue;
    if (seen.has(String(student._id))) continue; // newest subscription only
    seen.add(String(student._id));

    const due = computeDue(sub, sub.plan, now);
    if (!due) {
      stats.nothingDue++;
      continue;
    }
    const guardian = (student.guardians || []).find(
      (g) => g.receivesWhatsapp && g.phone,
    );
    if (!guardian) {
      stats.noGuardian++;
      continue;
    }

    const res = await PaymentLink.updateOne(
      { subscription: sub._id, month },
      {
        $setOnInsert: {
          company: companyId,
          student: student._id,
          subscription: sub._id,
          month,
          token: crypto.randomBytes(24).toString("base64url"),
          type: due.type,
          amount: due.amount,
          planName: sub.planName,
          guardianName: guardian.name,
          guardianPhone: guardian.phone,
          expiresAt: new Date(now.getTime() + LINK_TTL_DAYS * 86400000),
        },
      },
      { upsert: true },
    );
    if (res.upsertedCount) stats.created++;
    else stats.existing++;
  }
  return stats;
}

// Sends every link for this month that has not gone out yet.
async function sendPendingLinks(companyId, now = new Date()) {
  const links = await PaymentLink.find({
    company: companyId,
    month: monthKey(now),
    status: "pending",
    sentAt: null,
    sendAttempts: { $lt: MAX_SEND_ATTEMPTS },
  }).populate("student", "firstName lastName");

  const stats = { sent: 0, skipped: 0, failed: 0 };
  for (const link of links) {
    const result = await sendFeePaymentLink(
      link.guardianPhone,
      {
        guardianName: link.guardianName,
        studentName:
          `${link.student?.firstName || ""} ${link.student?.lastName || ""}`.trim(),
        planName: link.planName,
        amount: link.amount,
        url: linkUrl(link.token),
      },
      companyId,
    );
    if (result.status === "sent") {
      notifyParentsOfStudent(link.student?._id, companyId, {
        type: "fee_reminder",
        title: "Fee payment link",
        message: `₹${link.amount} is due for ${link.student?.firstName || ""} ${link.student?.lastName || ""} (${link.planName}). Check WhatsApp for the payment link.`,
        student: link.student?._id,
      });
      link.sentAt = new Date();
      link.lastError = undefined;
      stats.sent++;
    } else {
      // "skipped" (WhatsApp off) is not a delivery attempt worth burning.
      if (result.status === "failed") link.sendAttempts += 1;
      link.lastError = result.error;
      stats[result.status]++;
    }
    await link.save();
  }
  return stats;
}

// ---------------------------------------------------------------- public pay

async function loadLink(token) {
  if (typeof token !== "string" || token.length < 20 || token.length > 100) {
    return null;
  }
  const link = await PaymentLink.findOne({ token });
  if (!link) return null;
  if (link.status === "pending" && link.expiresAt < new Date()) {
    link.status = "expired";
    await link.save();
  }
  return link;
}

// Re-checks what is owed at the moment of use — the balance may have been
// paid in person since the link was sent. Returns the (possibly updated)
// link, or null when nothing is due any more.
async function refreshDue(link) {
  const sub = await StudentSubscription.findById(link.subscription).populate(
    "plan",
    "monthlyPrice yearlyPrice",
  );
  const due = sub ? computeDue(sub, sub.plan) : null;
  if (!due) return { sub, due: null };
  if (due.type !== link.type || due.amount !== link.amount) {
    link.type = due.type;
    link.amount = due.amount;
    await link.save();
  }
  return { sub, due };
}

async function getPublicDetails(token) {
  const link = await loadLink(token);
  if (!link) return null;
  const [company, setting, student] = await Promise.all([
    Company.findById(link.company).select("name"),
    Setting.findOne({ company: link.company }).select("companyName paymentQrUrl").lean(),
    require("../models/Student")
      .findById(link.student)
      .select("firstName lastName"),
  ]);

  let status = link.status;
  if (status === "pending") {
    const { due } = await refreshDue(link);
    if (!due) status = "settled"; // paid some other way meanwhile
  }
  const upi = status === "pending" ? await upiOf(link.company) : null;
  const online =
    status === "pending" && (await require("./feeCollect").onlineReady(link.company));
  return {
    online,
    ...(online && { pay: require("./feeCollect").withFee(link.amount) }),
    upiId: upi?.vpa || null,
    upiUri: upi ? upiUri(upi, link.amount, `${link.planName || "Fee"}`) : null,
    paymentQrUrl: status === "pending" ? setting?.paymentQrUrl || null : null,
    status, // pending | paid | expired | settled
    academyName: setting?.companyName || company?.name || "Your academy",
    studentName: student ? `${student.firstName} ${student.lastName}` : "",
    planName: link.planName,
    amount: link.amount,
    type: link.type,
    paidAt: link.paidAt,
    expiresAt: link.expiresAt,
  };
}

async function claimUtr(token, rawUtr) {
  const { utrUsed } = require("../controllers/subscriptionController");
  const utr = String(rawUtr || "").replace(/\s/g, "");
  if (!/^\d{12}$/.test(utr))
    return { error: "Enter the 12-digit UTR / UPI reference number from your payment app", code: 400 };
  const link = await loadLink(token);
  if (!link) return { error: "Payment link not found", code: 404 };
  if (link.status === "paid") return { data: { status: "paid" } };
  if (link.status === "expired") return { error: "This payment link has expired", code: 410 };
  if (await utrUsed(link.company, utr))
    return { error: "This UTR was already used for another payment", code: 409 };
  const { due } = await refreshDue(link);
  if (!due) return { error: "Nothing is due on this plan any more", code: 409 };

  return bookLink(link, {
    method: "qr",
    utrNumber: utr,
    autoVerified: true,
  }, "UPI (payment link)");
}

/**
 * Books one payment on the link's subscription, once: the link is claimed atomically (pending -> paid) so a
 * double submit / webhook + verify can't count the money twice; released again if booking fails.
 */
async function bookLink(link, entry, label) {
  const {
    recalcSubscriptionTotals,
    notifyPaymentVerified,
  } = require("../controllers/subscriptionController");
  const claimed = await PaymentLink.findOneAndUpdate(
    { _id: link._id, status: "pending" },
    { $set: { status: "paid", paidAt: new Date() } },
    { new: true },
  );
  if (!claimed) return { data: { status: "paid" } };
  try {
    const sub = await StudentSubscription.findById(link.subscription);
    if (!sub) throw new Error("Subscription not found");
    if (link.type === "renewal") {
      // new period: restart the cycle so earlier payments don't count
      sub.amount = link.amount;
      sub.startDate = new Date();
      sub.amountPaid = 0;
      sub.paymentStatus = "pending";
    }
    sub.payments.push({
      amount: entry.amount ?? link.amount,
      ...entry,
      status: "verified",
      submittedAt: new Date(),
      verifiedAt: new Date(),
    });
    const updated = await recalcSubscriptionTotals(sub);
    await updated.populate("student", "firstName lastName");
    notifyPaymentVerified(updated, updated.payments[updated.payments.length - 1], link.company, label);
  } catch (err) {
    await PaymentLink.updateOne({ _id: link._id }, { $set: { status: "pending" }, $unset: { paidAt: 1 } });
    throw err;
  }
  return { data: { status: "paid" } };
}

/** This month's link for one subscription (made on demand when a parent taps "Pay online" in the app). */
async function ensureLinkFor(sub, payer = {}) {
  const plan = await require("../models/SportsPlan").findById(sub.plan).select("monthlyPrice yearlyPrice");
  const due = computeDue(sub, plan);
  if (!due) return null;
  const month = monthKey();
  await PaymentLink.updateOne(
    { subscription: sub._id, month },
    {
      $setOnInsert: {
        company: sub.company,
        student: sub.student?._id || sub.student,
        subscription: sub._id,
        month,
        token: crypto.randomBytes(24).toString("base64url"),
        type: due.type,
        amount: due.amount,
        planName: sub.planName,
        guardianName: payer.name,
        guardianPhone: payer.phone || "0000000000",
        expiresAt: new Date(Date.now() + LINK_TTL_DAYS * 86400000),
      },
    },
    { upsert: true },
  );
  const link = await PaymentLink.findOne({ subscription: sub._id, month });
  if (link.status === "expired" || link.expiresAt < new Date()) {
    link.status = "pending";
    link.expiresAt = new Date(Date.now() + LINK_TTL_DAYS * 86400000);
    await link.save();
  }
  return link;
}

module.exports = {
  bookLink,
  ensureLinkFor,
  loadLink,
  refreshDue,
  linkUrl,
  claimUtr,
  monthKey,
  istShift,
  computeDue,
  ensureMonthlyLinks,
  sendPendingLinks,
  getPublicDetails,
};
