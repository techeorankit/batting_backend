const mongoose = require("mongoose");

const userMedalSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    medalId: { type: mongoose.Schema.Types.ObjectId, ref: "Medal", required: true },
    source: { type: String, enum: ["auto", "admin"], default: "auto" },
    expiresAt: { type: Date, default: null },
    isWorn: { type: Boolean, default: true }, //shown on the profile
  },
  { timestamps: true, versionKey: false },
);

userMedalSchema.index({ userId: 1, medalId: 1 }, { unique: true });

module.exports = mongoose.model("UserMedal", userMedalSchema);
