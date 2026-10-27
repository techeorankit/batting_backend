const mongoose = require("mongoose");

//one claim per user, task and period (day or week): the unique index stops double claims
const guildRewardClaimSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    taskId: { type: mongoose.Schema.Types.ObjectId, required: true }, //GuildRewardTask (mic level) or RoomRewardTier
    kind: { type: String, enum: ["mic", "owner", "host"], default: "mic" }, //host timing level, room owner tier, room host tier
    taskTitle: { type: String, default: "" },
    period: { type: String, default: "daily" },
    periodKey: { type: String, required: true }, //day (YYYY-MM-DD) or week start (IST)
    minutes: { type: Number, default: 0 }, //mic minutes when claimed
    familyId: { type: mongoose.Schema.Types.ObjectId, ref: "Family", default: null },
    //what was given, for the records page: [{ type, coins, name, days }]
    given: { type: [mongoose.Schema.Types.Mixed], default: [] },
    coins: { type: Number, default: 0 }, //coins + gift box coins credited
    status: { type: String, enum: ["pending", "done"], default: "pending" },
  },
  { timestamps: true, versionKey: false },
);

guildRewardClaimSchema.index({ userId: 1, taskId: 1, periodKey: 1 }, { unique: true });
guildRewardClaimSchema.index({ createdAt: -1 });

module.exports = mongoose.model("GuildRewardClaim", guildRewardClaimSchema);
