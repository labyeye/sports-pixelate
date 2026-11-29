const express = require("express");
const {
  getSubscriptions,
  createQrRenewalRequest,
  assignSubscription,
  recordCashSubscription,
  recordCashTopUp,
  submitInstallmentPayment,
  verifyQrPayment,
  rejectQrPayment,
  getPaymentReceipt,
  cancelSubscription,
  pauseSubscription,
  resumeSubscription,
  bulkImportSubscriptions,
} = require("../controllers/subscriptionController");
const { protect, authorize } = require("../middleware/auth");
const { uploadPaymentScreenshot } = require("../middleware/upload");
const router = express.Router();

router.get("/", protect, getSubscriptions);
router.post(
  "/bulk-import",
  protect,
  authorize("super_admin", "hr_manager"),
  bulkImportSubscriptions,
);
router.post(
  "/qr-renewal",
  protect,
  uploadPaymentScreenshot,
  createQrRenewalRequest,
);
router.post(
  "/assign",
  protect,
  authorize("super_admin", "hr_manager"),
  assignSubscription,
);
router.post(
  "/cash",
  protect,
  authorize("super_admin", "hr_manager"),
  recordCashSubscription,
);
router.post(
  "/:id/cash-payment",
  protect,
  authorize("super_admin", "hr_manager"),
  recordCashTopUp,
);
router.post(
  "/:id/payments",
  protect,
  uploadPaymentScreenshot,
  submitInstallmentPayment,
);
router.post(
  "/:id/payments/:paymentId/verify",
  protect,
  authorize("super_admin", "hr_manager"),
  verifyQrPayment,
);
router.post(
  "/:id/payments/:paymentId/reject",
  protect,
  authorize("super_admin", "hr_manager"),
  rejectQrPayment,
);
router.get("/:id/payments/:paymentId/receipt", protect, getPaymentReceipt);
// "Pay online" in the app: the public pay page for this plan's fee (only when the academy has online pay ready).
router.get(
  "/:id/pay-link",
  protect,
  require("express-async-handler")(async (req, res) => {
    const StudentSubscription = require("../models/StudentSubscription");
    const sub = await StudentSubscription.findOne({ _id: req.params.id, company: req.user.company });
    const own =
      req.user.role !== "parent" ||
      (req.user.children || []).some((c) => String(c) === String(sub?.student));
    if (!sub || !own) {
      res.status(404);
      throw new Error("Subscription not found");
    }
    if (!(await require("../services/feeCollect").onlineReady(req.user.company)))
      return res.json({ success: true, data: { url: null } });
    const svc = require("../services/paymentLinkService");
    const link = await svc.ensureLinkFor(sub, { name: req.user.name, phone: req.user.phone });
    res.json({ success: true, data: { url: link ? svc.linkUrl(link.token) : null } });
  }),
);
router.post(
  "/:id/pause",
  protect,
  authorize("super_admin", "hr_manager"),
  pauseSubscription,
);
router.post(
  "/:id/resume",
  protect,
  authorize("super_admin", "hr_manager"),
  resumeSubscription,
);
// Parents may cancel only their own child's subscription (scoped in the handler).
router.post(
  "/:id/cancel",
  protect,
  authorize("super_admin", "hr_manager", "parent"),
  cancelSubscription,
);

module.exports = router;
