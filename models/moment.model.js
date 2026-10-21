const mongoose = require("mongoose");

const momentSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    text: { type: String, trim: true, default: "" },
    images: { type: [String], default: [] },
    likeCount: { type: Number, default: 0 },
    commentCount: { type: Number, default: 0 },
    reportCount: { type: Number, default: 0 },
    isHidden: { type: Boolean, default: false }, //hidden by admin moderation
  },
  { timestamps: true, versionKey: false },
);

momentSchema.index({ isHidden: 1, createdAt: -1 });
momentSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model("Moment", momentSchema);
