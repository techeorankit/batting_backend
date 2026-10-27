const mongoose = require("mongoose");

//Room Reward (code name Guild Reward): host timing levels Lv.1–Lv.5 ("stay on mic N minutes today / this week")
//and what each level pays out
//coins, a gift box (random coins), a medal, or a Mall item of any category (frame, entry effect, vehicle, chat bubble,
//headwear, special ID)
const GUILD_REWARD_TYPES = ["coins", "giftbox", "medal", "frame", "entry", "vehicle", "bubble", "headwear", "special_id"];

const rewardSchema = new mongoose.Schema(
  {
    type: { type: String, enum: GUILD_REWARD_TYPES, required: true },
    coins: { type: Number, min: 0, default: 0 }, //coins
    minCoins: { type: Number, min: 0, default: 0 }, //gift box: random coins between min and max
    maxCoins: { type: Number, min: 0, default: 0 },
    itemId: { type: mongoose.Schema.Types.ObjectId, ref: "StoreItem", default: null }, //Mall item (frame, entry, vehicle, ...)
    medalId: { type: mongoose.Schema.Types.ObjectId, ref: "Medal", default: null },
    days: { type: Number, min: 0, default: 7 }, //frame / entry / medal validity (0 = medal is permanent)
  },
  { _id: false },
);

const guildRewardTaskSchema = new mongoose.Schema(
  {
    level: { type: Number, min: 1, max: 5, default: null }, //Lv.1–Lv.5; claimed in order within the period
    title: { type: String, trim: true, required: true },
    description: { type: String, trim: true, default: "" },
    period: { type: String, enum: ["daily", "weekly"], default: "daily" },
    minutes: { type: Number, min: 1, required: true }, //mic minutes needed in the period
    guildOnly: { type: Boolean, default: true }, //only guild (agency) members can claim
    rewards: { type: [rewardSchema], default: [] },
    isActive: { type: Boolean, default: true },
    sort: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);

guildRewardTaskSchema.index({ isActive: 1, period: 1, level: 1 });

module.exports = mongoose.model("GuildRewardTask", guildRewardTaskSchema);
module.exports.rewardSchema = rewardSchema;
module.exports.GUILD_REWARD_TYPES = GUILD_REWARD_TYPES;
