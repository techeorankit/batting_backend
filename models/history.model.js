const { HISTORY_TYPE, WITHDRAWAL_STATUS } = require("../types/constant");

const mongoose = require("mongoose");

const historySchema = new mongoose.Schema(
  {
    uniqueId: { type: String, unique: true, trim: true, default: "" },
    type: { type: Number, enum: HISTORY_TYPE },

    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null }, // Sender OR Caller
    agencyId: { type: mongoose.Schema.Types.ObjectId, ref: "Agency", default: null }, // Agency under which host
    hostId: { type: mongoose.Schema.Types.ObjectId, ref: "Host", default: null }, // Receiver

    giftId: { type: mongoose.Schema.Types.ObjectId, ref: "Gift", default: null },
    giftCount: { type: Number, default: 0 },
    giftCoin: { type: Number, default: 0 },
    giftType: { type: Number, default: 0 },
    giftImage: { type: String, default: "" },
    giftsvgaImage: { type: String, default: "" },

    paymentIntentId: { type: String, default: null },

    callType: { type: String, default: "" }, //1.audio 2.video
    isRandom: { type: Boolean, default: false },
    isPrivate: { type: Boolean, default: false },
    callConnect: { type: Boolean, default: false },
    callStartTime: { type: String, default: "" },
    callEndTime: { type: String, default: "" },
    duration: { type: String, default: "00:00:00" },

    userCoin: { type: Number, default: 0 },
    hostCoin: { type: Number, default: 0 },
    adminCoin: { type: Number, default: 0 },
    agencyCoin: { type: Number, default: 0 }, //agency earn commission on host's earning

    bonusCoins: { type: Number, default: 0 },
    validity: { type: Number, default: 0 },
    validityType: { type: String, default: "" },
    price: { type: Number, default: 0 },

    payoutStatus: { type: Number, default: 0, enum: WITHDRAWAL_STATUS },
    reason: { type: String, default: "" },

    paymentGateway: { type: String, default: "" },

    voiceRoomId: { type: mongoose.Schema.Types.ObjectId, ref: "VoiceRoom", default: undefined },
    receiverUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: undefined }, //gift receiver when it is not a host
    requestId: { type: String }, //client idempotency key for coin-spending actions

    date: { type: String, default: "" },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

historySchema.index({ type: 1 });
historySchema.index({ agencyId: 1 });
historySchema.index({ hostId: 1 });
historySchema.index({ userId: 1 });
historySchema.index({ giftId: 1 });
historySchema.index({ createdAt: -1 });
historySchema.index({ type: 1, createdAt: -1 }); //rankings: one type over a period
historySchema.index({ type: 1, receiverUserId: 1, createdAt: -1 }, { partialFilterExpression: { receiverUserId: { $exists: true } } }); //Room Reward: host income
historySchema.index({ type: 1, voiceRoomId: 1, createdAt: -1 }, { partialFilterExpression: { voiceRoomId: { $exists: true } } }); //Room Reward: room income
historySchema.index({ userId: 1, requestId: 1 }, { unique: true, partialFilterExpression: { requestId: { $type: "string" } } });

module.exports = mongoose.model("History", historySchema);
