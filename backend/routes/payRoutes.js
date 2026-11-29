const express = require("express");
const rateLimit = require("express-rate-limit");
const { getLink, claimUtr } = require("../controllers/paymentLinkController");
const router = express.Router();

// Public endpoints (the link token is the credential), so keep them tight.
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: {
    success: false,
    message: "Too many attempts, please try again later.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

router.get("/:token", limiter, getLink);
router.post("/:token/utr", limiter, claimUtr);

// Runs an async handler; errors carrying statusCode (services/feeCollect.js) keep their HTTP status.
const run = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res)).catch((e) => {
    if (e.statusCode) res.status(e.statusCode);
    next(e);
  });
// Online (Cashfree, settles to the academy's bank): start, then confirm when the checkout closes.
const fee = require("../services/feeCollect");
const { loadLink } = require("../services/paymentLinkService");
const openLink = async (token) => {
  const link = await loadLink(token);
  if (!link) throw Object.assign(new Error("Payment link not found"), { statusCode: 404 });
  if (link.status === "expired")
    throw Object.assign(new Error("This payment link has expired"), { statusCode: 410 });
  return link;
};
router.post(
  "/:token/online",
  limiter,
  run(async (req, res) =>
    res.json({ success: true, data: await fee.startLinkPayment(await openLink(req.params.token)) }),
  ),
);
router.post(
  "/:token/online/verify",
  limiter,
  run(async (req, res) => {
    const link = await openLink(req.params.token);
    if (!link.orderId)
      throw Object.assign(new Error("No online payment was started"), { statusCode: 400 });
    res.json({ success: true, data: await fee.settleOrder(link.orderId) });
  }),
);

module.exports = router;
