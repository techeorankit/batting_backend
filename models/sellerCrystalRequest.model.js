const mongoose = require("mongoose");

//Withdraw With Super Coins Seller: the crystals a user sent wait here until the seller accepts (the seller gets seller Balance coins)
//or cancels (the crystals go back to the user). The user's crystals are taken when the request is made.
const sellerCrystalRequestSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true }, //who withdrew
    sellerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true }, //the super coins seller (may be the user)
    crystals: { type: Number, required: true },
    usd: { type: Number, default: 0 },
    coins: { type: Number, default: 0 }, //seller Balance coins the seller got (accepted)
    status: { type: String, enum: ["pending", "accepted", "cancelled"], default: "pending" },
    requestId: { type: String, required: true }, //the user's withdraw request
    handledAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

sellerCrystalRequestSchema.index({ requestId: 1 }, { unique: true });
sellerCrystalRequestSchema.index({ sellerId: 1, status: 1, createdAt: -1 });
sellerCrystalRequestSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model("SellerCrystalRequest", sellerCrystalRequestSchema);
