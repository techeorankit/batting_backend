const mongoose = require("mongoose");

//one row per invited account: who invited whom and the coins the inviter earned
const referralSchema = new mongoose.Schema(
  {
    referrerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    refereeId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    coins: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);

referralSchema.index({ referrerId: 1, createdAt: -1 });

module.exports = mongoose.model("Referral", referralSchema);
