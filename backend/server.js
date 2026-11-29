require("dotenv").config();
require("./utils/monitoring").init();

const REQUIRED_ENV = ["JWT_SECRET", "MONGO_URI"];
const missing = REQUIRED_ENV.filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`[FATAL] Missing required env vars: ${missing.join(", ")}`);
  process.exit(1);
}
if (process.env.NODE_ENV === "production" && !process.env.ALLOWED_ORIGINS) {
  console.error("[FATAL] ALLOWED_ORIGINS must be set in production");
  process.exit(1);
}

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const rateLimit = require("express-rate-limit");
const connectDB = require("./config/db");
const timeout = require("connect-timeout");
const errorHandler = require("./middleware/errorHandler");
const { uploadGuard } = require("./middleware/uploadGuard");
const { serveEncryptedUpload } = require("./middleware/serveEncryptedUpload");

connectDB();
require("./utils/paymentSaga").startRefundSweep(); // keeps retrying refunds for paid-but-unprovisioned subscriptions

const { startAttendanceAutoMarkJob } = require("./jobs/attendanceAutoMark");
const {
  startSubscriptionLifecycleJob,
} = require("./jobs/subscriptionLifecycle");
const { startStudentAutoAbsentJob } = require("./jobs/studentAutoAbsent");
startAttendanceAutoMarkJob();
startStudentAutoAbsentJob();
require("./jobs/celebrationWishes").startCelebrationWishesJob();
const { startPaymentLinksJob } = require("./jobs/paymentLinks");
startPaymentLinksJob();
startSubscriptionLifecycleJob();
require("./jobs/leadFollowUps").startLeadFollowUpJob();

const app = express();

app.set("trust proxy", 1);
app.use(require("compression")());

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "https://fonts.gstatic.com"],
        imgSrc: ["'self'", "data:", "blob:"],
        connectSrc: ["'self'"],
        frameSrc: ["'none'"],
        objectSrc: ["'none'"],
      },
    },
    hsts: { maxAge: 31536000, includeSubDomains: true },
  }),
);

const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(",").map((o) => o.trim())
  : [
      "http://localhost:5173",
      "http://localhost:5174",
      "https://academy.pixelatenest.com",
    ];

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin))
        return callback(null, true);
      callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
  }),
);
app.use(timeout("30s"));
app.use(require("./utils/sessionCookie").webSessionMiddleware);
// Access log without query strings: they can carry ?token= (payment-proof images) and OTP/reset parameters.
morgan.token("path", (req) => String(req.originalUrl || req.url).split("?")[0]);
app.use(
  morgan(":method :path :status :res[content-length] - :response-time ms"),
);
app.use(
  express.json({
    limit: "5mb",
    // Keep the exact bytes — the WhatsApp webhook signature is computed over them.
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }),
);
// parents' fee payments through Easy Split (services/feeCollect.js)
app.post("/api/webhooks/cashfree-fees", require("./services/feeCollect").webhook);
// Cashfree "payment success" notices (see utils/paymentReconcile.js); signed with CASHFREE_SECRET_KEY
app.post(
  "/api/webhooks/cashfree-billing",
  require("./utils/paymentReconcile").webhook,
);
app.use(require("./middleware/sanitizeInput"));
// Uploaded images (avatars, guardian photos, etc.) are embedded via absolute
// URL from the frontend, which runs on a different origin/port than this API.
// Helmet's default same-origin Cross-Origin-Resource-Policy blocks that
// cross-origin <img> load entirely, so relax it just for static uploads —
// everything else (the JSON API) keeps the stricter default.
app.use(
  "/uploads",
  uploadGuard,
  (req, res, next) => {
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // Active content that may already sit in uploads/ is downloaded, never rendered on the API origin.
    if (/\.(html?|svg|xml|xhtml|js|mjs)$/i.test(req.path))
      res.setHeader("Content-Disposition", "attachment");
    next();
  },
  serveEncryptedUpload,
  express.static(require("./config/paths").UPLOAD_DIR),
);

// Usage/health metrics for the CRM dashboard (page views, active users, crashes, API success).
const tele = require("./utils/telemetry")("CRM_API_SECRET");
app.use(tele.middleware);
app.use("/api/telemetry", tele.ingest);
app.use("/api/crm/metrics", tele.metrics);
app.use(
  "/api/crm/accounts",
  require("./utils/crmAccounts")(
    "CRM_API_SECRET",
    require("./utils/crmAdapter"),
  ),
);

// These mounts sit before the main limiter, so each gets its own ceiling.
// Biometric devices poll constantly (and several share one office IP), hence the high cap.
const deviceRateLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 20000 });
const integrationRateLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 1000 });
app.use("/iclock", deviceRateLimit, require("./routes/admsRoutes"));
app.use(
  "/internal/stats",
  integrationRateLimit,
  require("./routes/statsRoutes"),
);
app.use("/api/crm", integrationRateLimit, require("./routes/crmRoutes"));

const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  message: {
    success: false,
    message: "Too many auth attempts, please try again later.",
  },
});

const apiRateLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 5000 });

app.use(
  "/api/whatsapp-webhook",
  integrationRateLimit,
  require("./routes/whatsappWebhookRoutes"),
);
app.use(
  "/api/hrms/whatsapp-webhook",
  require("./routes/whatsappWebhookRoutes"),
);
{
  console.log("[Startup] WhatsApp OTP config", {
    token: !!process.env.META_WA_TOKEN,
    phoneNumberId: !!process.env.META_WA_PHONE_ID,
  });
  console.log("[Startup] Email OTP config", {
    smtpHost: !!process.env.SMTP_HOST,
    smtpUser: !!process.env.SMTP_USER,
    smtpPass: !!process.env.SMTP_PASS,
  });
}

// Lets iOS trust this domain for passkeys (webcredentials) — see PASSKEY_RP_ID.
// Set PASSKEY_IOS_APP_IDS to "<TeamID>.<bundle id>" (comma separated).
app.get("/.well-known/apple-app-site-association", (req, res) =>
  res.json({
    webcredentials: {
      apps: (process.env.PASSKEY_IOS_APP_IDS || "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean),
    },
  }),
);

app.use("/api/auth", authRateLimit, require("./routes/authRoutes"));
app.use("/api/legal", require("./routes/legalRoutes"));
app.use("/api/app-version", require("./routes/appVersionRoutes"));
app.use("/api/privacy", require("./routes/privacyRoutes"));
app.use(apiRateLimit);
app.use(require("./middleware/auditWrites"));
app.use("/api/company", require("./routes/companyRoutes"));
app.use("/api/dashboard", require("./routes/dashboardRoutes"));
app.use("/api/insights", require("./routes/insightsRoutes"));
app.use("/api/employees", require("./routes/employeeRoutes"));
app.use("/api/attendance", require("./routes/attendanceRoutes"));
app.use("/api/leaves", require("./routes/leaveRoutes"));
app.use("/api/payroll", require("./routes/payrollRoutes"));
app.use("/api/departments", require("./routes/departmentRoutes"));
app.use("/api/settings", require("./routes/settingRoutes"));
app.use("/api/billing", require("./routes/billingRoutes"));
app.use("/api/credits", require("./routes/creditsRoutes"));
app.use("/api/payment-methods", require("./routes/paymentMethodRoutes"));
app.use("/api/holidays", require("./routes/holidayRoutes"));
app.use("/api/payroll-config", require("./routes/payrollConfigRoutes"));
app.use(
  "/api/attendance-settings",
  require("./routes/attendanceSettingsRoutes"),
);
app.use("/api/biometric", require("./routes/biometricRoutes"));
app.use("/api/late-approvals", require("./routes/lateApprovalRoutes"));
app.use("/api/loans", require("./routes/loanRoutes"));
app.use("/api/shifts", require("./routes/shiftRoutes"));
app.use("/api/salary-heads", require("./routes/salaryHeadRoutes"));
app.use("/api/designations", require("./routes/designationRoutes"));
app.use("/api/transactions", require("./routes/transactionRoutes"));
app.use("/api/push", require("./routes/pushRoutes"));
app.use("/api/audit", require("./routes/auditRoutes"));
app.use("/api/admin", require("./routes/adminRoutes"));
app.use("/api/support", require("./routes/supportRoutes"));
app.use("/api/documents", require("./routes/documentRoutes"));
app.use("/api/announcements", require("./routes/announcementRoutes"));
app.use("/api/bulk-messages", require("./routes/bulkMessageRoutes"));
app.use("/api/trash", require("./routes/trashRoutes"));
app.use("/api/assets", require("./routes/assetRoutes"));
app.use("/api/tasks", require("./routes/taskRoutes"));
app.use("/api/leads", require("./routes/leadRoutes"));
app.use("/api/makeup-classes", require("./routes/makeupRoutes"));
app.use("/api/offer-letters", require("./routes/offerLetterRoutes"));
app.use(
  "/api/attendance-corrections",
  require("./routes/attendanceCorrectionRoutes"),
);

// NestAcademy domain routes
app.use("/api/students", require("./routes/studentRoutes"));
app.use("/api/parents", require("./routes/parentRoutes"));
app.use("/api/sports", require("./routes/sportRoutes"));
app.use("/api/coaching", require("./routes/coachingRoutes"));
app.use("/api/student-attendance", require("./routes/studentAttendanceRoutes"));
app.use("/api/plans", require("./routes/sportsPlanRoutes"));
app.use("/api/subscriptions", require("./routes/subscriptionRoutes"));
// Public pay page (token-authenticated) and the owner's "send links now".
app.use("/api/pay", require("./routes/payRoutes"));
app.use("/api/payment-links", require("./routes/paymentLinkRoutes"));
app.use("/api/expenses", require("./routes/expenseRoutes"));
app.use("/api/expense-claims", require("./routes/expenseClaimRoutes"));
app.use("/api/inventory", require("./routes/inventoryRoutes"));
app.use("/api/facilities", require("./routes/facilityRoutes"));
app.use("/api/bookings", require("./routes/bookingRoutes"));
app.use("/api/events", require("./routes/eventRoutes"));
app.use("/api/exits", require("./routes/exitRoutes"));
// Reports (student & billing reports)
app.use("/api/reports", require("./routes/reportsRoutes"));
app.use("/api/notifications", require("./routes/notificationRoutes"));

app.get("/api/health", (req, res) =>
  res.json({ status: "ok", service: "NestAcademy API" }),
);

// Sentry must see the error before our handler turns it into a JSON reply.
require("./utils/monitoring").attachExpress(app);
app.use(errorHandler);

const PORT = process.env.PORT || 5002;
app.listen(PORT, () =>
  console.log(`NestAcademy server running on port ${PORT}`),
);
