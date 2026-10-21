const mongoose = require("mongoose");

const { STORE_CATEGORIES } = require("../types/constant");

//Mall catalogue item (avatar frame, vehicle, entry effect, chat bubble, headwear); managed in the admin panel
const storeItemSchema = new mongoose.Schema(
  {
    category: { type: String, enum: STORE_CATEGORIES, required: true },
    name: { type: String, trim: true, required: true },
    image: { type: String, default: "" }, //static preview (storage path or URL)
    animation: { type: String, default: "" }, //optional SVGA / Lottie file
    price: { type: Number, min: 0, required: true }, //coins per purchase period
    durationDays: { type: Number, min: 1, default: 7 },
    vipOnly: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    isFeatured: { type: Boolean, default: false },
    sort: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);

storeItemSchema.index({ category: 1, isActive: 1, sort: 1 });

module.exports = mongoose.model("StoreItem", storeItemSchema);
