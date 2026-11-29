const express = require("express");
const router = express.Router();
const {
  getSettings,
  updateSettings,
  uploadCompanyLogo,
  uploadPaymentQr,
  uploadIdCardImage,
} = require("../controllers/settingController");
const { protect, authorize } = require("../middleware/auth");
const {
  uploadCompanyLogo: logoMulter,
  uploadPaymentQr: paymentQrMulter,
  uploadIdCardImage: idCardImageMulter,
} = require("../middleware/upload");

router.use(protect);

// Runs an async handler; errors carrying statusCode (services/feeCollect.js) keep their HTTP status.
const run = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res)).catch((e) => {
    if (e.statusCode) res.status(e.statusCode);
    next(e);
  });
// Get paid online: the academy's bank account for Cashfree settlements (owner only).
const fee = require("../services/feeCollect");
router.get(
  "/settlement",
  authorize("super_admin", "admin", "hr_manager"),
  run(async (req, res) => res.json({ success: true, data: await fee.getSettlement(req.user.company) })),
);
router.post(
  "/settlement",
  authorize("super_admin"),
  run(async (req, res) =>
    res.json({ success: true, data: await fee.saveSettlement(req.user.company, req.body) }),
  ),
);

router
  .route("/")
  .get(getSettings)
  .put(authorize("super_admin", "admin", "hr_manager"), updateSettings);

router.post(
  "/logo",
  authorize("super_admin", "admin", "hr_manager"),
  (req, res, next) => {
    logoMulter(req, res, (err) => {
      if (err) {
        res.status(400);
        return next(err);
      }
      next();
    });
  },
  uploadCompanyLogo,
);

router.post(
  "/payment-qr",
  authorize("super_admin"),
  (req, res, next) => {
    paymentQrMulter(req, res, (err) => {
      if (err) {
        res.status(400);
        return next(err);
      }
      next();
    });
  },
  uploadPaymentQr,
);

router.post(
  "/id-card-image",
  authorize("super_admin", "admin", "hr_manager"),
  (req, res, next) => {
    idCardImageMulter(req, res, (err) => {
      if (err) {
        res.status(400);
        return next(err);
      }
      next();
    });
  },
  uploadIdCardImage,
);

module.exports = router;
