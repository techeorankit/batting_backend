const mongoose = require("mongoose");

//Ranking rewards (admin): what the top 3 of a board (Rich, Charm, Room, Lucky, Play, Recharge) win for a day / week / month
const prizeSchema = new mongoose.Schema(
  {
    rank: { type: Number, min: 1, max: 3, required: true },
    items: [{ itemId: { type: mongoose.Schema.Types.ObjectId, ref: "StoreItem" }, days: { type: Number, min: 1, max: 365, default: 7 }, _id: false }],
    coins: { type: Number, min: 0, default: 0 },
    medalId: { type: mongoose.Schema.Types.ObjectId, ref: "Medal", default: null },
    medalDays: { type: Number, min: 0, max: 365, default: 7 },
  },
  { _id: false },
);

const rankRewardSchema = new mongoose.Schema(
  {
    board: { type: String, required: true },
    period: { type: String, enum: ["daily", "weekly", "monthly"], required: true },
    prizes: { type: [prizeSchema], default: [] },
    isActive: { type: Boolean, default: false },
    activeSince: { type: Date, default: null }, //only periods that end after this are paid
  },
  { timestamps: true, versionKey: false },
);
rankRewardSchema.index({ board: 1, period: 1 }, { unique: true });

//one finished period of a board: its top 3 and whether they were paid
const rankRewardResultSchema = new mongoose.Schema(
  {
    board: { type: String, required: true },
    period: { type: String, required: true },
    from: { type: Date, required: true },
    to: { type: Date, required: true },
    winners: [
      {
        rank: Number,
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        roomId: { type: mongoose.Schema.Types.ObjectId, ref: "VoiceRoom", default: null },
        score: { type: Number, default: 0 },
        given: { type: [String], default: [] },
        _id: false,
      },
    ],
    paid: { type: Boolean, default: false },
  },
  { timestamps: true, versionKey: false },
);
rankRewardResultSchema.index({ board: 1, period: 1, from: 1 }, { unique: true });
rankRewardResultSchema.index({ createdAt: -1 });

module.exports = { RankReward: mongoose.model("RankReward", rankRewardSchema), RankRewardResult: mongoose.model("RankRewardResult", rankRewardResultSchema) };
