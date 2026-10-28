const mongoose = require("mongoose");

//official coin reseller ("Agent") registered from the admin panel; the seller role and the stock
//(User.tradeCoins) live on the user, this row holds the licence details
const coinSellerSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    type: { type: String, enum: ["normal", "super"], default: "normal" },
    name: { type: String, trim: true, default: "" }, //seller / exchange name
    parentAgency: { type: String, trim: true, default: "" },
    whatsapp: { type: String, trim: true, default: "" },
    discountRate: { type: Number, min: 0, max: 100, default: 0 }, //% discount the seller gives buyers
    commissionRate: { type: Number, min: 0, max: 100, default: 0 }, //% the seller earns
    isActive: { type: Boolean, default: true },
    listed: { type: Boolean, default: true }, //shown in the app's Coins Seller List (an active but unlisted seller still sells)
    //which seller accounts show in the app (a source also needs coins to show)
    balanceEnabled: { type: Boolean, default: true },
    tradeEnabled: { type: Boolean, default: true },
    createdByType: { type: String, default: "admin" },
    verified: { type: require("./verifiedSchema"), default: () => ({}) }, //Official Verify: verified coins seller tick
  },
  { timestamps: true, versionKey: false },
);

coinSellerSchema.index({ isActive: 1, createdAt: -1 });

module.exports = mongoose.model("CoinSeller", coinSellerSchema);
