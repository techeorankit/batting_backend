const mongoose = require("mongoose");

//Salary User (admin): every coin / diamond / crystal the admin added to or took from a user's wallet
const adminWalletLogSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    currency: { type: String, enum: ["coin", "diamond", "crystal"], required: true },
    mode: { type: String, enum: ["add", "subtract"], required: true },
    amount: { type: Number, required: true },
    before: { type: Number, default: 0 },
    after: { type: Number, default: 0 },
    note: { type: String, default: "" },
    by: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false },
);

adminWalletLogSchema.index({ createdAt: -1 });
adminWalletLogSchema.index({ userId: 1, createdAt: -1 });
adminWalletLogSchema.index({ currency: 1, createdAt: -1 });

module.exports = mongoose.model("AdminWalletLog", adminWalletLogSchema);
