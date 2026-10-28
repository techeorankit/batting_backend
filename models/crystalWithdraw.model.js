const mongoose = require("mongoose");

//Official Withdraw: crystals to money, paid by the admin. The crystals are taken when the request is made and given back if it is declined.
const crystalWithdrawSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    crystals: { type: Number, required: true },
    usd: { type: Number, default: 0 },
    paymentMethod: { type: String, default: "" },
    paymentDetails: { type: mongoose.Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ["pending", "paid", "declined"], default: "pending" },
    reason: { type: String, default: "" },
    handledBy: { type: String, default: "" },
    handledAt: { type: Date, default: null },
    isSeller: { type: Boolean, default: false }, //made by a coin seller (Seller Withdraw pages)
    source: { type: String, enum: ["app", "admin"], default: "app" }, //app: Official Withdraw request; admin: Seller Withdraw paid from the admin panel
    reference: { type: String, default: "" }, //transaction / UTR number of the payment
  },
  { timestamps: true, versionKey: false },
);

crystalWithdrawSchema.index({ status: 1, createdAt: -1 });
crystalWithdrawSchema.index({ userId: 1, createdAt: -1 });
crystalWithdrawSchema.index({ isSeller: 1, createdAt: -1 });

module.exports = mongoose.model("CrystalWithdraw", crystalWithdrawSchema);
