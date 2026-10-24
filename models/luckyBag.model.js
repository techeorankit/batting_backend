const mongoose = require("mongoose");

//coins dropped in a room and split at random between the first people who grab them
const luckyBagSchema = new mongoose.Schema(
  {
    roomId: { type: mongoose.Schema.Types.ObjectId, ref: "VoiceRoom", required: true },
    senderId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    total: { type: Number, required: true },
    count: { type: Number, required: true },
    amounts: { type: [Number], default: [] }, //shares not grabbed yet
    grabs: [{ _id: false, userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, coins: Number, at: Date }],
    grabberIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
    expiresAt: { type: Date, required: true },
    refundedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

luckyBagSchema.index({ roomId: 1, createdAt: -1 });
luckyBagSchema.index({ expiresAt: 1, refundedAt: 1 });

module.exports = mongoose.model("LuckyBag", luckyBagSchema);
