const asyncHandler = require("express-async-handler");
const Booking = require("../models/Booking");
const Facility = require("../models/Facility");
const InventoryItem = require("../models/InventoryItem");
const Student = require("../models/Student");
const Setting = require("../models/Setting");
const { upiOf, upiUri } = require("../services/upi");
const { safePagination, safeSort } = require("../middleware/validate");

const BOOKING_SORT_FIELDS = ["date", "fee", "createdAt"];

function toDateOnly(d) {
  const date = new Date(d);
  date.setHours(0, 0, 0, 0);
  return date;
}

// Simple "HH:MM" overlap check for two time ranges on the same day/facility.
function timesOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

// Restores stock for gear on a booking that hasn't been returned yet.
// `onlyIds` limits it to specific booking-item subdocs; otherwise every
// outstanding item is returned. Mutates the booking but does not save it.
async function returnBookingItems(booking, company, onlyIds) {
  const now = new Date();
  const returned = [];
  for (const line of booking.items || []) {
    if (line.returnedAt) continue;
    if (onlyIds && !onlyIds.includes(String(line._id))) continue;
    const item = await InventoryItem.findOne({ _id: line.item, company });
    if (item) {
      const assignment = item.assignments.id(line.assignmentId);
      if (assignment && !assignment.returnedAt) {
        assignment.returnedAt = now;
        item.availableQuantity += assignment.quantity;
        await item.save();
      }
    }
    line.returnedAt = now;
    returned.push(line);
  }
  return returned;
}

// Takes stock out for every requested gear line. All-or-nothing: if any line
// can't be satisfied, lines already taken are put back and an error is thrown.
async function takeBookingItems(requested, { company, studentId, bookingId }) {
  const taken = [];
  try {
    for (const r of requested) {
      const qty = Math.floor(Number(r.quantity)) || 0;
      if (!r.itemId || qty < 1) throw new Error("Invalid equipment line");
      const item = await InventoryItem.findOneAndUpdate(
        { _id: r.itemId, company, availableQuantity: { $gte: qty } },
        {
          $inc: { availableQuantity: -qty },
          $push: {
            assignments: {
              ...(studentId
                ? { assignedTo: studentId, assignedToModel: "Student" }
                : {}),
              quantity: qty,
              notes: `Facility booking ${bookingId}`,
            },
          },
        },
        { new: true },
      );
      if (!item) {
        const existing = await InventoryItem.findOne({
          _id: r.itemId,
          company,
        });
        throw new Error(
          existing
            ? `Not enough stock for ${existing.name} (only ${existing.availableQuantity} available)`
            : "Equipment item not found",
        );
      }
      const assignment = item.assignments[item.assignments.length - 1];
      taken.push({
        item: item._id,
        quantity: qty,
        assignmentId: assignment._id,
      });
    }
  } catch (err) {
    for (const t of taken) {
      await InventoryItem.updateOne(
        { _id: t.item, company, "assignments._id": t.assignmentId },
        {
          $inc: { availableQuantity: t.quantity },
          $set: { "assignments.$.returnedAt": new Date() },
        },
      );
    }
    throw err;
  }
  return taken;
}

// owner/staff: every booking. parent: only bookings for their children (or made by them).
const getBookings = asyncHandler(async (req, res) => {
  const { facility, date, status } = req.query;
  const { page, limit, skip } = safePagination(req.query);
  const filter = { company: req.user.company };
  if (req.user.role === "parent") {
    filter.$or = [
      { student: { $in: req.user.children || [] } },
      { bookedBy: req.user._id },
    ];
  }
  if (facility) filter.facility = facility;
  if (date) filter.date = toDateOnly(date);
  if (status) filter.status = status;

  const sort = safeSort(req.query, BOOKING_SORT_FIELDS, {
    date: -1,
    startTime: 1,
  });
  const total = await Booking.countDocuments(filter);
  const bookings = await Booking.find(filter)
    .populate("facility", "name type sport hourlyFee")
    .populate("student", "firstName lastName")
    .populate("bookedBy", "name")
    .populate("items.item", "name photo")
    .sort(sort)
    .skip(skip)
    .limit(limit);

  res.json({
    success: true,
    data: bookings,
    total,
    page,
    pages: Math.ceil(total / limit),
  });
});

// Creates a booking. If the facility has an hourlyFee, this returns a Razorpay
// order the client must pay before the booking is treated as confirmed+paid —
// otherwise it's confirmed immediately (free booking).
const createBooking = asyncHandler(async (req, res) => {
  const { facilityId, studentId, date, startTime, endTime, notes, items } =
    req.body;
  if (!facilityId || !date || !startTime || !endTime) {
    res.status(400);
    throw new Error("facilityId, date, startTime and endTime are required");
  }
  if (startTime >= endTime) {
    res.status(400);
    throw new Error("startTime must be before endTime");
  }

  const facility = await Facility.findOne({
    _id: facilityId,
    company: req.user.company,
    active: true,
  });
  if (!facility) {
    res.status(404);
    throw new Error("Facility not found");
  }

  // The booking is "for" a student — make sure that student is in this
  // academy (and, for a parent, is one of their own children).
  if (studentId) {
    const studentFilter = { _id: studentId, company: req.user.company };
    if (req.user.role === "parent") {
      studentFilter._id = { $in: req.user.children || [] };
      if (!(req.user.children || []).map(String).includes(String(studentId))) {
        res.status(403);
        throw new Error("You can only book for your own children");
      }
    }
    const studentDoc = await Student.findOne(studentFilter).select("_id");
    if (!studentDoc) {
      res.status(404);
      throw new Error("Student not found");
    }
  }

  const d = toDateOnly(date);
  const sameDayBookings = await Booking.find({
    facility: facilityId,
    date: d,
    status: "confirmed",
  });
  const clash = sameDayBookings.some((b) =>
    timesOverlap(startTime, endTime, b.startTime, b.endTime),
  );
  if (clash) {
    res.status(409);
    throw new Error("This time slot is already booked");
  }

  const [startH, startM] = startTime.split(":").map(Number);
  const [endH, endM] = endTime.split(":").map(Number);
  const hours = (endH * 60 + endM - (startH * 60 + startM)) / 60;
  const fee = Math.max(0, Math.round(facility.hourlyFee * hours));

  // Gear is staff-only; parents book the slot, the club hands out equipment.
  const requestedItems =
    req.user.role !== "parent" && Array.isArray(items) ? items : [];

  const booking = await Booking.create({
    company: req.user.company,
    facility: facilityId,
    student: studentId || undefined,
    bookedBy: req.user._id,
    date: d,
    startTime,
    endTime,
    fee,
    notes,
    paymentStatus: fee > 0 ? "pending" : "not_required",
  });

  if (requestedItems.length > 0) {
    try {
      booking.items = await takeBookingItems(requestedItems, {
        company: req.user.company,
        studentId: studentId || undefined,
        bookingId: booking._id,
      });
      await booking.save();
    } catch (err) {
      await Booking.deleteOne({ _id: booking._id });
      res.status(400);
      throw err;
    }
  }

  if (fee === 0) {
    return res.status(201).json({ success: true, data: booking });
  }

  // Fee: the parent pays the club by UPI (or at the desk); staff mark it paid.
  const upi = await upiOf(req.user.company);
  res.status(201).json({
    success: true,
    data: booking,
    payment: {
      amount: fee,
      upiId: upi?.vpa || null,
      upiUri: upi ? upiUri(upi, fee, `Booking ${booking._id.toString().slice(-6)}`) : null,
    },
  });
});

// Staff: the parent paid the booking fee (UPI / cash) — mark it done.
const markBookingPaid = asyncHandler(async (req, res) => {
  const booking = await Booking.findOneAndUpdate(
    { _id: req.params.id, company: req.user.company, paymentStatus: "pending" },
    {
      paymentStatus: "completed",
      razorpayPaymentId: String(req.body.reference || "manual").slice(0, 80),
    },
    { new: true },
  );
  if (!booking) {
    res.status(404);
    throw new Error("No unpaid booking found");
  }
  res.json({ success: true, data: booking });
});

const cancelBooking = asyncHandler(async (req, res) => {
  const filter = { _id: req.params.id, company: req.user.company };
  if (req.user.role === "parent") {
    filter.$or = [
      { student: { $in: req.user.children || [] } },
      { bookedBy: req.user._id },
    ];
  }
  const booking = await Booking.findOne(filter);
  if (!booking) {
    res.status(404);
    throw new Error("Booking not found");
  }
  booking.status = "cancelled";
  // A cancelled booking never uses the gear — put it back in stock.
  await returnBookingItems(booking, req.user.company);
  await booking.save();
  res.json({ success: true, data: booking });
});

// Records that gear taken with a booking has come back. Body: { itemIds? } —
// ids of the booking's item lines; omit to return everything outstanding.
const returnBookingItemsHandler = asyncHandler(async (req, res) => {
  const booking = await Booking.findOne({
    _id: req.params.id,
    company: req.user.company,
  });
  if (!booking) {
    res.status(404);
    throw new Error("Booking not found");
  }
  const onlyIds = Array.isArray(req.body.itemIds)
    ? req.body.itemIds.map(String)
    : undefined;
  const returned = await returnBookingItems(booking, req.user.company, onlyIds);
  if (returned.length === 0) {
    res.status(400);
    throw new Error("No outstanding equipment to return");
  }
  // Everything back on a confirmed booking whose slot is over → completed.
  const allBack = booking.items.every((l) => l.returnedAt);
  if (allBack && booking.status === "confirmed") booking.status = "completed";
  await booking.save();
  await booking.populate("items.item", "name photo");
  res.json({ success: true, data: booking });
});

module.exports = {
  getBookings,
  createBooking,
  markBookingPaid,
  cancelBooking,
  returnBookingItems: returnBookingItemsHandler,
};
