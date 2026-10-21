const mongoose = require("mongoose");

const { MEMBERSHIP_TYPES } = require("../types/constant");

//SVIP levels and nobility ranks (Earl, Marquis, Duke, King, Emperor); prices and privileges are admin-configurable
const membershipTierSchema = new mongoose.Schema(
  {
    type: { type: String, enum: MEMBERSHIP_TYPES, required: true },
    level: { type: Number, min: 1, required: true }, //higher = better
    name: { type: String, trim: true, required: true },
    badgeImage: { type: String, default: "" },
    price: { type: Number, min: 0, required: true }, //coins per period
    durationDays: { type: Number, min: 1, default: 30 },
    dailyCoins: { type: Number, min: 0, default: 0 }, //coins the member can claim once per day
    privileges: { type: [String], default: [] }, //e.g. "Nameplate", "Noble medal", "Exclusive entry"
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, versionKey: false },
);

membershipTierSchema.index({ type: 1, level: 1 }, { unique: true });

module.exports = mongoose.model("MembershipTier", membershipTierSchema);
