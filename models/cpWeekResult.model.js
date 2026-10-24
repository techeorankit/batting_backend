const mongoose = require("mongoose");

//final standings of one CP week (Monday 00:00 IST to Sunday 23:59) and whether its rewards were paid
const cpWeekResultSchema = new mongoose.Schema(
  {
    weekStart: { type: Date, required: true, unique: true },
    weekEnd: { type: Date, required: true },
    couples: [
      {
        _id: false,
        rank: { type: Number, required: true },
        relationId: { type: mongoose.Schema.Types.ObjectId, ref: "CpRelation" },
        inviterId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        inviteeId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        score: { type: Number, default: 0 },
      },
    ],
    rewardedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

cpWeekResultSchema.index({ weekStart: -1 });

module.exports = mongoose.model("CpWeekResult", cpWeekResultSchema);
