const mongoose = require("mongoose");

const { STORE_CATEGORIES } = require("../types/constant");

//items a user owns (bag); re-buying extends expiresAt
const inventorySchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    itemId: { type: mongoose.Schema.Types.ObjectId, ref: "StoreItem", required: true },
    category: { type: String, enum: STORE_CATEGORIES, required: true },
    expiresAt: { type: Date, required: true },
    isEquipped: { type: Boolean, default: false },
    giftedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, versionKey: false },
);

inventorySchema.index({ userId: 1, itemId: 1 }, { unique: true });
inventorySchema.index({ userId: 1, category: 1, isEquipped: 1 });

module.exports = mongoose.model("Inventory", inventorySchema);
