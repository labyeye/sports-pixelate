process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret";
const test = require("node:test");
const assert = require("node:assert");
const { buildRouteTable } = require("./helpers/routeTable");

const table = buildRouteTable();
const OWNER = ["super_admin", "hr_manager"];

const find = (file, method, path) =>
  table.find((r) => r.file === file && r.method === method && r.path === path);

const isOwnerOnly = (r) =>
  r && r.roles && r.roles.every((role) => OWNER.includes(role));

test("every route file loads", () => {
  const broken = table.filter((r) => r.error);
  assert.deepStrictEqual(broken, []);
});

// Write endpoints that any logged-in user may call BY DESIGN (the handler
// scopes to the caller's own data, or the route authenticates another way —
// device token, company token, shared secret, webhook signature). A new
// unguarded write route fails this test: either add authorize(...) or add it
// here with a reason.
const ANY_LOGGED_IN_WRITES = new Set([
  // public / own-credential flows
  "auth POST /register",
  "auth POST /login",
  "auth PUT /profile",
  "auth POST /forgot-password",
  "auth POST /reset-password/:token",
  "auth POST /forgot-password/whatsapp",
  "auth POST /reset-password/otp/whatsapp",
  "auth POST /reset-password/otp/totp",
  "auth POST /phone/send-otp",
  "auth POST /phone/verify-otp",
  "auth POST /otp/send",
  "auth POST /otp/verify",
  "auth POST /otp/select-academy",
  "auth POST /switch-academy",
  "pay POST /:token/utr", // payment-link token
  "pay POST /:token/online", // payment-link token
  "pay POST /:token/online/verify", // payment-link token
  "auth POST /2fa/setup",
  "auth POST /2fa/confirm",
  "auth POST /2fa/disable",
  "auth POST /2fa/verify",
  // passkeys, device sessions, backup codes, email OTP: own-credential flows scoped to the caller
  "auth POST /passkey/register-options",
  "auth POST /passkey/register",
  "auth DELETE /passkey/:id",
  "auth POST /passkey/login",
  "auth POST /reset/passkey",
  "auth DELETE /sessions",
  "auth DELETE /trusted-devices",
  "auth DELETE /trusted-devices/:id",
  "auth DELETE /sessions/:id",
  "auth POST /backup-codes",
  "auth POST /login/backup",
  "auth POST /reset/backup",
  "auth POST /login/email-otp/send",
  "auth POST /login/email-otp/verify",
  "auth POST /contact/email/send-otp",
  "auth POST /contact/email/verify-otp",
  // other auth schemes
  "admin POST /offer-codes",
  "admin PATCH /offer-codes/:id", // platform-admin JWT
  "crm POST /companies",
  "crm PATCH /companies/:companyId/subscription",
  "crm POST /offers",
  "crm PATCH /offers/:id",
  "crm DELETE /offers/:id", // CRM secret
  "adms POST /cdata,/cdata.aspx",
  "adms POST /devicecmd,/devicecmd.aspx", // device serial
  "biometric POST /register",
  "biometric POST /record",
  "biometric POST /device-face-enroll",
  "biometric POST /face-attendance", // device token
  "whatsappWebhook POST /", // HMAC signature
  // self-service: handler scopes to the caller / their children
  "attendance POST /self-mark",
  "attendanceCorrection POST /",
  "leave POST /",
  "loan POST /request",
  "employee POST /me/face-enroll",
  "employee DELETE /me/face",
  "notification POST /:id/read",
  "notification POST /read-all",
  "push POST /subscribe",
  "push DELETE /unsubscribe",
  "push POST /fcm-register",
  "support POST /",
  "support POST /:id/reply",
  "support POST /:id/close",
  "support PATCH /:id/status",
  "booking POST /",
  "booking POST /verify-payment",
  "booking POST /:id/cancel",
  "event POST /:id/registrations",
  "event DELETE /:id/registrations/:studentId",
  "subscription POST /create-order",
  "subscription POST /verify-payment",
  "subscription POST /qr-renewal",
  "subscription POST /:id/payments",
  // WhatsApp OTP gate for confidential documents: any signed-in user, own phone only.
  "document POST /otp/send",
  "document POST /otp/verify",
  // Accepting the terms of service: any signed-in user, only affects their own record.
  "legal POST /accept",
  // Deleting your own account: any signed-in user, password-confirmed, own record only.
  "privacy POST /delete-account",
  // Marking an announcement you can see as read / acknowledged: own record only.
  "announcement POST /:id/read",
  "announcement POST /:id/acknowledge",
  // Tasks: handler limits status changes / comments to the assignee or a manager.
  "task PATCH /:id/status",
  "task POST /:id/comments",
  // Swaps a legacy localStorage token for the httpOnly cookie: any signed-in web user.
  "auth POST /web-session",
  // Employees return their own assigned asset; handler checks it is assigned to them.
  "asset POST /:id/return",
  // Staff expense claims: handlers scope to the caller's own employee record; approvals/pay/policy are role-guarded.
  "expenseClaim POST /",
  "expenseClaim PUT /:id",
  "expenseClaim POST /:id/resubmit",
  "expenseClaim DELETE /:id",
]);

test("no new unguarded write endpoints", () => {
  const unexpected = table
    .filter((r) => r.write && !r.roles)
    .map(
      (r) =>
        `${r.file} ${r.method.toUpperCase()} ${[].concat(r.path).join(",")}`,
    )
    .filter((k) => !ANY_LOGGED_IN_WRITES.has(k));
  assert.deepStrictEqual(
    unexpected,
    [],
    "These write routes have no authorize(...) guard:\n" +
      unexpected.join("\n"),
  );
});

test("resetting someone else's face is owner-only", () => {
  assert.ok(
    isOwnerOnly(find("biometric", "delete", "/people/:personType/:id/face")),
    "biometric face reset must be owner-only",
  );
});

test("loan approval/creation/deletion are owner-only (employees can only request)", () => {
  for (const [m, p] of [
    ["post", "/"],
    ["post", "/bulk-import"],
    ["put", "/:id/status"],
    ["put", "/:id"],
    ["delete", "/:id"],
  ]) {
    assert.ok(
      isOwnerOnly(find("loan", m, p)),
      `loan ${m} ${p} must be owner-only`,
    );
  }
  assert.ok(
    !find("loan", "post", "/request").roles,
    "loan request stays open to staff",
  );
});

test("shifts, designations, salary heads, transactions, payment methods: writes are owner-only", () => {
  for (const file of [
    "shift",
    "designation",
    "salaryHead",
    "transaction",
    "paymentMethod",
  ]) {
    const writes = table.filter((r) => r.file === file && r.write);
    assert.ok(writes.length > 0, `${file} has write routes`);
    for (const r of writes)
      assert.ok(
        isOwnerOnly(r),
        `${file} ${r.method} ${r.path} must be owner-only`,
      );
  }
});

test("billing and company-wide dashboard stats are not open to employees/parents", () => {
  for (const r of table.filter(
    // /cashfree-checkout and /cashfree-return are public HTML shells (hosted checkout / return page); no data.
    (x) =>
      x.file === "billing" &&
      x.path !== "/plans" &&
      !String(x.path).startsWith("/cashfree-"),
  )) {
    assert.ok(
      isOwnerOnly(r),
      `billing ${r.method} ${r.path} must be owner-only`,
    );
  }
  const stats = find("dashboard", "get", "/stats");
  assert.ok(
    stats.roles &&
      !stats.roles.includes("employee") &&
      !stats.roles.includes("parent"),
  );
});

test("aggregate student reports are owner-only", () => {
  for (const p of [
    "/student-fees",
    "/student-outstanding",
    "/student-performance",
    "/student-enrollment",
    "/batch-summary",
    "/sport-summary",
  ]) {
    assert.ok(
      isOwnerOnly(find("reports", "get", p)),
      `reports ${p} must be owner-only`,
    );
  }
});

test("exit management is owner-only", () => {
  const rows = table.filter((r) => r.file === "exit");
  assert.ok(rows.length >= 6);
  for (const r of rows) assert.ok(isOwnerOnly(r), `exit ${r.method} ${r.path}`);
});

test("parents are denied employee data and staff-only payment actions", () => {
  const denied = [
    ["employee", "GET", "/"],
    ["employee", "GET", "/:id"],
    ["document", "GET", "/"],
    ["document", "GET", "/:id/download"],
    ["leave", "GET", "/"],
    ["attendance", "GET", "/"],
    ["attendance", "GET", "/summary"],
    ["attendanceCorrection", "GET", "/"],
    ["subscription", "POST", "/:id/payments/:paymentId/verify"],
    ["subscription", "POST", "/:id/payments/:paymentId/reject"],
  ];
  for (const [file, method, path] of denied) {
    const r = find(file, method.toLowerCase(), path);
    assert.ok(r && r.roles, `${file} ${method} ${path} must use authorize()`);
    assert.ok(
      !r.roles.includes("parent"),
      `${file} ${method} ${path} allows parent`,
    );
  }
  const verify = find(
    "subscription",
    "post",
    "/:id/payments/:paymentId/verify",
  );
  assert.ok(isOwnerOnly(verify));
  assert.ok(
    !find(
      "subscription",
      "post",
      "/:id/payments/:paymentId/reject",
    ).roles.includes("employee"),
  );
  assert.deepStrictEqual(
    table
      .filter((r) => r.file === "company")
      .map((r) => `${r.method} ${r.path}`),
    ["get /me"],
  );
});
