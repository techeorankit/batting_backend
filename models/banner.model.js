const mongoose = require("mongoose");

//App banners managed from the admin panel; several live banners of one placement play as a carousel
const BANNER_PLACEMENTS = ["party", "message"]; //"party": top of the Party tab, "message": top of the Messages tab

const bannerSchema = new mongoose.Schema(
  {
    placements: { type: [{ type: String, enum: BANNER_PLACEMENTS }], default: ["party"] }, //one banner can show in both tabs
    title: { type: String, trim: true, default: "" }, //for the admin list and screen readers
    image: { type: String, required: true },
    link: { type: String, trim: true, default: "" }, //optional: opened when the banner is tapped (https URL)
    isActive: { type: Boolean, default: true },
    startAt: { type: Date, default: Date.now }, //shown from …
    endAt: { type: Date, default: null }, //… until (null = no expiry)
    sort: { type: Number, default: 0 }, //lower first
  },
  { timestamps: true, versionKey: false },
);

bannerSchema.index({ placements: 1, isActive: 1, sort: 1, createdAt: -1 });

/** live now: switched on and inside its date window */
bannerSchema.statics.liveFilter = (placement, now = new Date()) => ({
  placements: placement,
  isActive: true,
  $and: [{ $or: [{ startAt: null }, { startAt: { $lte: now } }] }, { $or: [{ endAt: null }, { endAt: { $gt: now } }] }],
});

module.exports = mongoose.model("Banner", bannerSchema);
module.exports.BANNER_PLACEMENTS = BANNER_PLACEMENTS;
