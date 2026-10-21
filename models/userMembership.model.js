const mongoose = require("mongoose");

const { MEMBERSHIP_TYPES } = require("../types/constant");

//one active membership per user per type; history is kept in History (MEMBERSHIP_PURCHASE)
const userMembershipSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    type: { type: String, enum: MEMBERSHIP_TYPES, required: true },
    tierId: { type: mongoose.Schema.Types.ObjectId, ref: "MembershipTier", required: true },
    level: { type: Number, required: true },
    name: { type: String, default: "" },
    startedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
    lastDailyClaimDay: { type: String, default: "" }, //YYYY-MM-DD (Asia/Kolkata)
  },
  { timestamps: true, versionKey: false },
);

userMembershipSchema.index({ userId: 1, type: 1 }, { unique: true });
userMembershipSchema.index({ expiresAt: 1 });

module.exports = mongoose.model("UserMembership", userMembershipSchema);
