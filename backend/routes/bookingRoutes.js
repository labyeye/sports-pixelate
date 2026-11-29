const express = require("express");
const {
  getBookings,
  createBooking,
  markBookingPaid,
  cancelBooking,
  returnBookingItems,
} = require("../controllers/bookingController");
const { protect, authorize } = require("../middleware/auth");
const router = express.Router();

// Anyone logged in (owner/staff/parent) can browse and create bookings —
// visibility/ownership is scoped inside the controller.
router.get("/", protect, getBookings);
router.post("/", protect, createBooking);
router.post(
  "/:id/mark-paid",
  protect,
  authorize("super_admin", "hr_manager", "employee"),
  markBookingPaid,
);
router.post("/:id/cancel", protect, cancelBooking);
router.post(
  "/:id/return-items",
  protect,
  authorize("super_admin", "hr_manager", "employee"),
  returnBookingItems,
);

module.exports = router;
