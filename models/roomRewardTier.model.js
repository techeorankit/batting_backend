const mongoose = require("mongoose");
const { rewardSchema } = require("./guildRewardTask.model");

//Room Reward tiers: a room owner reaches a tier with the gift coins sent in his rooms, a room host with the gift coins
//he receives in rooms, within the period (month or week, India time). Each tier pays its rewards once per period.
const roomRewardTierSchema = new mongoose.Schema(
  {
    track: { type: String, enum: ["owner", "host"], required: true },
    period: { type: String, enum: ["monthly", "weekly"], default: "monthly" },
    threshold: { type: Number, min: 1, required: true }, //gift coins needed in the period
    title: { type: String, trim: true, default: "" }, //shown instead of "500K" when set
    rewards: { type: [rewardSchema], default: [] },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, versionKey: false },
);

roomRewardTierSchema.index({ track: 1, isActive: 1, threshold: 1 });

module.exports = mongoose.model("RoomRewardTier", roomRewardTierSchema);
