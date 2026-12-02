const { LOGIN_TYPE } = require("../types/constant");

const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    name: { type: String, default: "" },
    selfIntro: { type: String, default: "" },
    gender: { type: String, default: "" },
    dob: { type: String, default: "" },
    bio: { type: String, default: "" },
    age: { type: Number, default: 18 },
    image: { type: String, default: "" },
    email: { type: String, default: "" },
    countryFlagImage: { type: String, default: "" },
    country: { type: String, trim: true, lowercase: true, default: "" },
    ipAddress: { type: String, default: "" },
    mobileNumber: { type: String, default: "" },
    countryCode: { type: String, default: "" },

    loginType: { type: Number, enum: LOGIN_TYPE }, //1.apple 2.google 3.quick(identity) 4.mobile 5.email 6.facebook

    identity: { type: String, default: "" },
    fcmToken: { type: String, default: null },
    uniqueId: { type: String, unique: true, default: "" },

    firebaseUid: { type: String, unique: true, default: "" }, //firebase uid
    provider: { type: String, default: "" },
    profileComplete: { type: Boolean, default: true }, // legacy accounts remain complete; new Google accounts finish onboarding

    coin: { type: Number, default: 0 },
    spentCoins: { type: Number, default: 0 },
    rechargedCoins: { type: Number, default: 0 }, //totalTopUp (Total coins the user has topped up)
    wealth: { type: Number, default: 0 }, //coins spent on gifts in voice rooms (wealth ranking)
    charm: { type: Number, default: 0 }, //gift value received in voice rooms (charm ranking)
    displayRoles: { type: [String], default: [] }, //active decorative roles, highest priority first (see types/roles.js)

    //equipped Mall items, denormalised so rooms and profiles render without extra queries
    equipped: {
      frame: { itemId: { type: mongoose.Schema.Types.ObjectId, default: null }, name: { type: String, default: "" }, image: { type: String, default: "" }, animation: { type: String, default: "" } },
      vehicle: { itemId: { type: mongoose.Schema.Types.ObjectId, default: null }, name: { type: String, default: "" }, image: { type: String, default: "" }, animation: { type: String, default: "" } },
      entry: { itemId: { type: mongoose.Schema.Types.ObjectId, default: null }, name: { type: String, default: "" }, image: { type: String, default: "" }, animation: { type: String, default: "" } },
      bubble: { itemId: { type: mongoose.Schema.Types.ObjectId, default: null }, name: { type: String, default: "" }, image: { type: String, default: "" }, animation: { type: String, default: "" } },
      headwear: { itemId: { type: mongoose.Schema.Types.ObjectId, default: null }, name: { type: String, default: "" }, image: { type: String, default: "" }, animation: { type: String, default: "" } },
    },

    svipLevel: { type: Number, default: 0 },
    svipExpiresAt: { type: Date, default: null },
    nobilityLevel: { type: Number, default: 0 },
    nobilityName: { type: String, default: "" },
    nobilityExpiresAt: { type: Date, default: null },

    familyId: { type: mongoose.Schema.Types.ObjectId, ref: "Family", default: null },
    cpPartnerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    honorTitle: { type: String, trim: true, default: "" },
    perks: { type: [String], default: [] }, //privilege keys from active SVIP / nobility plans (util/perks.js)
    diamonds: { type: Number, default: 0 }, //gift income of non-host users, exchangeable for coins
    specialId: { type: String, trim: true, default: "" }, //pretty ID bought in the Mall (shown instead of uniqueId)
    tradeCoins: { type: Number, default: 0, min: 0 }, //coin seller "Trade Account" (separate from the personal wallet)
    //Account login (Dream ID + password, set in the app); never returned by default
    passwordHash: { type: String, default: "", select: false },
    passwordSetAt: { type: Date, default: null },
    crystals: { type: Number, default: 0, min: 0 }, //salary wallet ("My Crystals Coin"): host / agency / BD salary, withdrawn or recharged as coins
    sellerCoins: { type: Number, default: 0, min: 0 }, //coin seller "Balance" (admin top-ups and Recharge Online; not the wallet)
    referredBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },

    isVip: { type: Boolean, default: false },
    vipPlanStartDate: { type: String, default: null },
    vipPlanEndDate: { type: String, default: null },
    vipPlanId: { type: mongoose.Schema.Types.ObjectId, ref: "VipPlan", default: null },
    vipPlan: {
      validity: { type: Number, default: 0 },
      validityType: { type: String, default: "" },
      coin: { type: Number, default: 0 },
      price: { type: Number, default: 0 },
    },

    isBlock: { type: Boolean, default: false },
    verified: { type: require("./verifiedSchema"), default: () => ({}) }, //Official Verify: blue tick by the admin
    isOnline: { type: Boolean, default: false },
    isBusy: { type: Boolean, default: false },

    callId: { type: String, default: null }, //for videoCall

    isHost: { type: Boolean, default: false },
    hostId: { type: mongoose.Schema.Types.ObjectId, ref: "Host", default: null },

    lastlogin: { type: String, default: "" },
    date: { type: String, default: "" },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

userSchema.index({ identity: 1, loginType: 1 });
userSchema.index({ isBlock: 1 });
userSchema.index({ createdAt: -1 });
userSchema.index({ displayRoles: 1 });
userSchema.index({ specialId: 1 }, { partialFilterExpression: { specialId: { $gt: "" } } });
userSchema.index({ referredBy: 1 }, { partialFilterExpression: { referredBy: { $type: "objectId" } } });

module.exports = mongoose.model("User", userSchema);
