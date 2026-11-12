const mongoose = require("mongoose");

//Round games (Food Carnival, Fruit Spin, Turbo Race): one settings doc per game, a doc per round, a doc per bet.

const optionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    label: { type: String, default: "" },
    emoji: { type: String, default: "" },
    image: { type: String, default: "" },
    mult: { type: Number, default: 2 }, //a winning bet pays amount × mult (stake included)
    weight: { type: Number, default: 1 }, //chance of this result = weight / sum of weights
  },
  { _id: false },
);

const gameConfigSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true }, //food | fruit | race
    name: { type: String, default: "" },
    isActive: { type: Boolean, default: false },
    betSec: { type: Number, default: 30 }, //betting time of a round
    showSec: { type: Number, default: 10 }, //result animation time
    chips: { type: [Number], default: [] },
    options: { type: [optionSchema], default: [] },
    maxBetPerRound: { type: Number, default: 0 }, //one user's total in a round; 0 = no limit
    epoch: { type: Date, default: () => new Date(0) }, //rounds are counted from here (moved when the timing changes)
  },
  { timestamps: true, versionKey: false },
);

const gameRoundSchema = new mongoose.Schema(
  {
    game: { type: String, required: true },
    startAt: { type: Date, required: true },
    betEndAt: { type: Date, required: true },
    endAt: { type: Date, required: true },
    opts: { type: [optionSchema], default: [] }, //options as they were when the round started (payouts use these)
    result: { type: Number, default: null }, //index into opts
    decidedAt: { type: Date, default: null },
    totals: { type: [Number], default: [] }, //coins bet on each option
    totalBet: { type: Number, default: 0 },
    totalPayout: { type: Number, default: 0 },
    bets: { type: Number, default: 0 },
  },
  { timestamps: false, versionKey: false },
);
gameRoundSchema.index({ game: 1, startAt: 1 }, { unique: true });
gameRoundSchema.index({ game: 1, result: 1, startAt: -1 });

const gameBetSchema = new mongoose.Schema(
  {
    game: { type: String, required: true },
    roundId: { type: mongoose.Schema.Types.ObjectId, ref: "GameRound", required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    option: { type: Number, required: true },
    amount: { type: Number, required: true },
    mult: { type: Number, required: true },
    requestId: { type: String, required: true },
    day: { type: String, required: true }, //YYYY-MM-DD (IST)
    settled: { type: Boolean, default: false },
    won: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);
gameBetSchema.index({ userId: 1, requestId: 1 }, { unique: true });
gameBetSchema.index({ settled: 1, roundId: 1 });
gameBetSchema.index({ roundId: 1, userId: 1 });
gameBetSchema.index({ game: 1, day: 1, userId: 1 });
gameBetSchema.index({ userId: 1, game: 1, createdAt: -1 });

module.exports = {
  GameConfig: mongoose.model("GameConfig", gameConfigSchema),
  GameRound: mongoose.model("GameRound", gameRoundSchema),
  GameBet: mongoose.model("GameBet", gameBetSchema),
};
