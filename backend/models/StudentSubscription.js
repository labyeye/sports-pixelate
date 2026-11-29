const mongoose = require("mongoose");

// One entry per payment attempt (full or partial/installment) toward a
// subscription's `amount`. Every submission — first payment or a later
// top-up of the remaining balance — pushes a new entry here instead of
// overwriting a single scalar, so the parent's payment history is preserved.
const paymentAttemptSchema = new mongoose.Schema(
  {
    amount: { type: Number, required: true },
    method: {
      type: String,
      enum: ["qr", "razorpay", "cashfree", "phonepe", "paytm", "cash"],
      default: "qr",
    },
    utrNumber: { type: String },
    autoVerified: { type: Boolean, default: false }, // UPI booked from the parent's UTR, not checked by staff
    transactionNumber: { type: String },
    screenshot: { type: String },
    razorpayOrderId: { type: String },
    razorpayPaymentId: { type: String },
    status: {
      type: String,
      enum: ["pending", "verified", "rejected"],
      default: "pending",
    },
    submittedAt: { type: Date, default: Date.now },
    verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    verifiedAt: { type: Date },
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    rejectionReason: { type: String },
  },
  { timestamps: true },
);

const studentSubscriptionSchema = new mongoose.Schema(
  {
    company: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Company",
      required: true,
    },
    student: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Student",
      required: true,
    },
    plan: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SportsPlan",
      required: true,
    },
    planName: { type: String, required: true }, // snapshot, in case the plan is edited/removed later
    billingCycle: {
      type: String,
      enum: ["monthly", "yearly"],
      default: "monthly",
    },
    amount: { type: Number, required: true }, // snapshot of the price paid
    startDate: { type: Date, required: true },
    renewalDate: { type: Date, required: true },
    status: {
      type: String,
      enum: ["active", "inactive", "cancelled", "pending_renewal", "paused"],
      default: "active",
    },
    // Freeze: while "paused" the plan is excluded from fee reminders, overdue
    // and auto-absent; on resume the renewal date shifts by the days paused.
    pausedAt: { type: Date },
    pauseUntil: { type: Date },
    pauseReason: { type: String, maxlength: 200 },
    // Sibling/family discount applied to `amount` (percent off plan price).
    discountPercent: { type: Number, default: 0, min: 0, max: 100 },
    autoRenew: { type: Boolean, default: true },
    // "<renewalDate>:<stage>" keys of reminders already sent for the current
    // period, so each reminder goes out exactly once (a renewal changes the date).
    remindersSent: { type: [String], default: [] },
    paymentStatus: {
      type: String,
      enum: ["pending", "partial", "completed", "failed", "rejected"],
      default: "pending",
    },
    // Generic online-order fields — the name predates multi-gateway support
    // but holds whichever gateway's order/payment id (razorpay, cashfree,
    // phonepe or paytm); `paymentGateway` says which.
    razorpayOrderId: { type: String, index: true },
    razorpayPaymentId: { type: String },
    paymentGateway: {
      type: String,
      enum: ["razorpay", "cashfree", "phonepe", "paytm"],
      default: "cashfree",
    },
    // Derived — sum of `payments[].amount` where status === "verified".
    // Stored (not virtual) so existing sort/filter/report queries on it
    // keep working; recomputed by the controller after every verify/reject.
    amountPaid: { type: Number, default: 0 },
    paymentMethod: {
      type: String,
      enum: ["razorpay", "cashfree", "phonepe", "paytm", "qr", "cash"],
      default: "cashfree",
    },
    payments: [paymentAttemptSchema],
    // Legacy single-payment fields — kept for old documents written before
    // the payments[] history existed. New code no longer writes to these.
    qrReferenceNumber: { type: String }, // UTR number the parent submits after paying the owner's QR
    transactionNumber: { type: String }, // separate bank/UPI transaction number the parent submits alongside the UTR
    paymentScreenshot: { type: String }, // proof-of-payment screenshot the parent uploads alongside the reference numbers
    qrSubmittedAt: { type: Date },
    confirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, // owner/staff who verified a QR payment
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, // owner/staff who marked a QR payment not verified
    rejectionReason: { type: String },
  },
  { timestamps: true },
);

// Serves the fee-lock lookup: latest live subscription per student.
studentSubscriptionSchema.index({
  company: 1,
  student: 1,
  status: 1,
  createdAt: -1,
});

// Tenant-first indexes: every query is scoped by company.
paymentAttemptSchema.index({ company: 1, status: 1, renewalDate: 1 });
paymentAttemptSchema.index({ student: 1, status: 1 });

module.exports = mongoose.model(
  "StudentSubscription",
  studentSubscriptionSchema,
);
