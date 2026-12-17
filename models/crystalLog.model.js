const mongoose = require("mongoose");

//Every change of a user's crystals (the salary wallet, "My Crystals Coin"). requestId makes each change happen once.
const CRYSTAL_LOG_TYPES = ["gift", "salary", "recharge", "transfer_out", "transfer_in", "withdraw", "withdraw_refund", "admin"];

const crystalLogSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    type: { type: String, enum: CRYSTAL_LOG_TYPES, required: true },
    crystals: { type: Number, required: true }, //+ in, - out
    balance: { type: Number, default: 0 }, //crystals after the change
    coins: { type: Number, default: 0 }, //recharge: coins received
    otherUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null }, //transfer: the other side
    channel: { type: String, default: "" }, //transfer: seller | agent; salary: host | agency | bd; gift: room
    note: { type: String, default: "" },
    requestId: { type: String, required: true },
  },
  { timestamps: true, versionKey: false },
);

crystalLogSchema.index({ requestId: 1 }, { unique: true });
crystalLogSchema.index({ userId: 1, createdAt: -1 });
crystalLogSchema.index({ type: 1, createdAt: -1 });

module.exports = mongoose.model("CrystalLog", crystalLogSchema);
module.exports.CRYSTAL_LOG_TYPES = CRYSTAL_LOG_TYPES;
