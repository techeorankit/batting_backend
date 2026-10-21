const mongoose = require("mongoose");

//latest visit of one user to another user's profile (one row per pair)
const profileVisitSchema = new mongoose.Schema(
  {
    visitorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    profileUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    visitedAt: { type: Date, default: Date.now },
  },
  { versionKey: false },
);

profileVisitSchema.index({ profileUserId: 1, visitorId: 1 }, { unique: true });
profileVisitSchema.index({ profileUserId: 1, visitedAt: -1 });

module.exports = mongoose.model("ProfileVisit", profileVisitSchema);
