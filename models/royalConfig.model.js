const mongoose = require("mongoose");

//Single document with the economy / contact / game settings of the royal features (edited in the admin panel)
//Weekly Star rewards: per list (giving = supporters, receiving = charm) and place 1-3
const starRewardSchema = new mongoose.Schema(
  {
    list: { type: String, enum: ["giving", "receiving"], required: true },
    rank: { type: Number, min: 1, max: 3, required: true },
    items: [{ type: mongoose.Schema.Types.ObjectId, ref: "StoreItem" }],
    days: { type: Number, min: 1, max: 365, default: 7 },
    coins: { type: Number, min: 0, default: 0 },
  },
  { _id: false },
);

//party-room background a room owner can pick
const roomThemeSchema = new mongoose.Schema(
  { key: { type: String, required: true }, name: { type: String, default: "" }, image: { type: String, default: "" }, isActive: { type: Boolean, default: true } },
  { _id: false },
);

//weekly CP rewards: per place (1-3) and role (recipient = invitee, originator = inviter)
const cpRewardSchema = new mongoose.Schema(
  {
    rank: { type: Number, min: 1, max: 3, required: true },
    role: { type: String, enum: ["recipient", "originator"], required: true },
    items: [{ type: mongoose.Schema.Types.ObjectId, ref: "StoreItem" }],
    days: { type: Number, min: 1, max: 365, default: 7 },
    coins: { type: Number, min: 0, default: 0 },
  },
  { _id: false },
);
//country tab of the voice-room list in the app ("key" = the lower-case country name rooms and users store)
const roomCountrySchema = new mongoose.Schema(
  { key: { type: String, required: true }, name: { type: String, default: "" }, code: { type: String, default: "" }, flag: { type: String, default: "" } },
  { _id: false },
);
const prizeSchema = new mongoose.Schema({ label: { type: String, default: "" }, coins: { type: Number, min: 0, default: 0 }, weight: { type: Number, min: 0, default: 1 } }, { _id: false });

const royalConfigSchema = new mongoose.Schema(
  {
    key: { type: String, unique: true, default: "main" },

    //Exchange: non-host users receive diamonds for voice-room gifts and can swap them for coins
    giftDiamondPercent: { type: Number, min: 0, max: 100, default: 30 }, //% of the gift value credited as diamonds
    coinsPerDiamond: { type: Number, min: 0, default: 1 },
    minExchangeDiamonds: { type: Number, min: 1, default: 100 },

    familyCreateCoins: { type: Number, min: 0, default: 0 },
    familyExpPerCoin: { type: Number, min: 0, max: 1000, default: 1 }, //agency EXP per gift coin a member sends in rooms
    familyRules: { type: String, trim: true, default: "" }, //Rules shown on the agency list

    //Host salary and crystals (User Salary pages)
    crystalsPerDollar: { type: Number, min: 1, default: 4800 }, //salaries in dollars are paid as crystals at this rate
    giftCrystalPercent: { type: Number, min: 0, max: 1000, default: 100 }, //crystals the receiver gets right away per 100 gift coins (100 = 1 coin, 1 crystal)
    coinsPerCrystal: { type: Number, min: 0, default: 1 }, //Recharge By Salary: coins for one crystal
    sellerCoinsPerCrystal: { type: Number, min: 0, default: 1 }, //Withdraw With Super Coins Seller: seller Balance coins the seller gets for one crystal when they accept
    minCrystalWithdraw: { type: Number, min: 1, default: 48000 }, //Official Withdraw minimum
    minCrystalTransfer: { type: Number, min: 1, default: 4800 }, //withdraw with a super coin seller / my host agent
    minCrystalRecharge: { type: Number, min: 1, default: 49000 }, //Recharge By Salary minimum
    crystalWithdrawFromDay: { type: Number, min: 1, max: 28, default: 1 }, //Official Withdraw opens on this day of the month (India time)
    crystalWithdrawTips: { type: String, trim: true, default: "The staff will complete the withdrawal review within 3 working days.\nTransfer fees are paid by the user.\nTips: The final interpretation of this feature belongs to the official platform." }, //Kind tips on the Official Withdraw screen
    salaryAutoPay: { type: Boolean, default: true },
    //the host's own share of the monthly salary; off by default because hosts already get gift crystals 1:1 right away
    //(agency owners and BDs are always paid their share from the policy chart)
    salaryPaysHost: { type: Boolean, default: false }, //settle last month automatically on the 1st (India time)
    withdrawNeedsAgency: { type: Boolean, default: true }, //Withdraw (profile) only for users who created or joined an agency (coin sellers always)
    cpInviteCoins: { type: Number, min: 0, default: 0 },

    //Owner contact screen
    ownerWhatsapp: { type: String, trim: true, default: "" }, //digits with country code, e.g. 916372495258
    ownerEmail: { type: String, trim: true, default: "" },
    ownerTelegram: { type: String, trim: true, default: "" },
    ownerNote: { type: String, trim: true, default: "" },

    //BD centre
    bdCommissionPercent: { type: Number, min: 0, max: 100, default: 0 }, //shown to BDs; payouts are settled by the admin
    bdAgencyCommission: { type: Number, min: 0, max: 100, default: 10 }, //% commission of agencies a BD opens in the app
    bdAgencyMinMembers: { type: Number, min: 1, max: 50, default: 3 }, //member IDs needed to open an agency
    bdApplyNote: { type: String, trim: true, default: "" },

    //Lucky wheel (free daily spins; no coins are staked)
    cpRewards: { type: [cpRewardSchema], default: [] }, //filled with defaults by util/cpRank.service ensureDefaults
    cpRules: { type: String, trim: true, default: "" },
    starGiftIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Gift" }], //this week's two star gifts (empty: picked automatically)
    starRewards: { type: [starRewardSchema], default: [] },
    starRules: { type: String, trim: true, default: "" },
    userLevels: { type: mongoose.Schema.Types.Mixed, default: null }, //Wealth & Charm level curves and badges (util/userLevel.service)
    referralCoins: { type: Number, min: 0, default: 1000 }, //paid to the inviter per new account
    referralWindowDays: { type: Number, min: 1, max: 90, default: 7 }, //how long after sign-up a code can be entered
    roomThemes: { type: [roomThemeSchema], default: [] },
    defaultRoomTheme: { type: String, default: "" },
    //voice-room list tabs after Hot / New: "Global" (rooms of every other country, or set to Global) then these countries
    roomCountries: {
      type: [roomCountrySchema],
      default: [
        { key: "india", name: "India", code: "IN", flag: "🇮🇳" },
        { key: "pakistan", name: "Pakistan", code: "PK", flag: "🇵🇰" },
        { key: "nepal", name: "Nepal", code: "NP", flag: "🇳🇵" },
        { key: "bangladesh", name: "Bangladesh", code: "BD", flag: "🇧🇩" },
      ],
    }, //key of every room's background unless the owner / admin picks another
    wheelEnabled: { type: Boolean, default: true },
    wheelDailySpins: { type: Number, min: 0, max: 20, default: 1 },
    wheelPrizes: {
      type: [prizeSchema],
      default: [
        { label: "10", coins: 10, weight: 30 },
        { label: "20", coins: 20, weight: 25 },
        { label: "50", coins: 50, weight: 18 },
        { label: "100", coins: 100, weight: 10 },
        { label: "200", coins: 200, weight: 6 },
        { label: "500", coins: 500, weight: 2 },
        { label: "Try again", coins: 0, weight: 8 },
        { label: "1000", coins: 1000, weight: 1 },
      ],
    },
  },
  { timestamps: true, versionKey: false },
);

module.exports = mongoose.model("RoyalConfig", royalConfigSchema);
