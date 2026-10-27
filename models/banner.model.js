const mongoose = require("mongoose");

//App banners managed from the admin panel; several active banners of one placement play as a carousel
const BANNER_PLACEMENTS = ["party"]; //"party": top of the Party tab

const bannerSchema = new mongoose.Schema(
  {
    placement: { type: String, enum: BANNER_PLACEMENTS, default: "party" },
    title: { type: String, trim: true, default: "" }, //for the admin list and screen readers
    image: { type: String, required: true },
    link: { type: String, trim: true, default: "" }, //optional: opened when the banner is tapped (https URL)
    isActive: { type: Boolean, default: true },
    sort: { type: Number, default: 0 }, //lower first
  },
  { timestamps: true, versionKey: false },
);

bannerSchema.index({ placement: 1, isActive: 1, sort: 1, createdAt: -1 });

module.exports = mongoose.model("Banner", bannerSchema);
module.exports.BANNER_PLACEMENTS = BANNER_PLACEMENTS;
