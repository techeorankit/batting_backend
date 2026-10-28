const mongoose = require("mongoose");

//Official Verify: the blue tick the admin gives a user, a room or a coin seller (shown next to the name in the app)
module.exports = new mongoose.Schema(
  {
    isVerified: { type: Boolean, default: false },
    label: { type: String, trim: true, default: "" }, //shown with the tick, e.g. "Official", "Verified seller"
    by: { type: String, default: "" },
    at: { type: Date, default: null },
  },
  { _id: false },
);
