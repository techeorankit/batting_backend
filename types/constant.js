exports.LOGIN_TYPE = {
  APPLE: 1,
  GOOGLE: 2,
  QUICK: 3,
  MOBILENO: 4,
  EMAIL_PASSWORD: 5,
  FACEBOOK: 6,
};

exports.HOST_REQUEST_STATUS = {
  PENDING: 1,
  ACCEPTED: 2,
  DECLINED: 3,
};

exports.GIFTTYPE_TYPE = {
  IMAGE: 1,
  GIF: 2,
  SVGA: 3,
};

exports.HISTORY_TYPE = {
  LOGINBONUS: 1,
  GIFT_IN_LIVE: 2,
  GIFT_IN_VIDEO_CALL: 3,
  WITHDRAW_BY_HOST: 5,
  DAILY_CHECK_IN_REWARD: 6,
  COIN_PLAN_PURCHASE: 7,
  VIP_PLAN_PURCHASE: 8,
  CHAT_WITH_HOST: 9,
  GIFT_IN_CHAT: 10,
  PRIVATE_AUDIO_CALL: 11,
  PRIVATE_VIDEO_CALL: 12,
  RANDOM_VIDEO_CALL: 13,
  ADMIN_ADD_COIN: 14,
  ADMIN_DEDUCT_COIN: 15,
  GIFT_IN_VOICE_ROOM: 16,
  STORE_PURCHASE: 17,
  MEMBERSHIP_PURCHASE: 18,
  SVIP_DAILY_COINS: 19,
  FAMILY_CREATE: 20,
  CP_INVITE: 21,
  DIAMOND_EXCHANGE: 22,
  LUCKY_WHEEL: 23,
  CP_WEEKLY_REWARD: 24,
  REFERRAL_REWARD: 25,
  SELLER_TRANSFER_OUT: 26, //coin seller -> customer
  SELLER_TRANSFER_IN: 27, //customer receives from a coin seller
  SELLER_TRADE_ADMIN: 28, //admin adds / removes a super seller's trade coins
  STAR_WEEKLY_REWARD: 29,
  LUCKY_BAG_SEND: 30,
  LUCKY_BAG_GRAB: 31,
  LUCKY_BAG_REFUND: 32,
  SELLER_BALANCE_ADMIN: 33, //admin added / removed coin seller Balance
  SELLER_RECHARGE: 34, //coin seller bought Balance with Recharge Online
  GUILD_REWARD: 35, //Guild Reward: host timing task coins / gift box
  CRYSTAL_RECHARGE: 36, //Recharge By Salary: crystals swapped for coins
  RANK_REWARD: 37, //ranking reward (top 3 of a day / week / month)
  GAME_BET: 38, //round games: coins bet (Food Carnival, Fruit Spin, Turbo Race)
  GAME_WIN: 39, //round games: coins won
  SELLER_SELF_TRANSFER: 40, //coin seller moved coins from their Balance / Trade Account to their own wallet
  SELLER_CRYSTAL_ACCEPT: 41, //super coins seller accepted a crystal withdraw: the crystals became seller Balance coins
};

exports.MESSAGE_TYPE = {
  MESSAGE: 1,
  IMAGE: 2,
  AUDIO: 3,
  GIFT: 4,
  AUDIO_CALL: 5,
  VIDEO_CALL: 6,
};

exports.CALL_TYPE = {
  RECEIVED: 1,
  DECLINED: 2,
  MISCALLED: 3,
};

exports.WITHDRAWAL_STATUS = {
  DEFAULT: 0,
  PENDING: 1,
  ACCEPTED: 2,
  DECLINED: 3,
};

exports.WITHDRAWAL_PERSON = {
  AGENCY: 1,
  HOST: 2,
};

exports.NOTIFICATION_PERSON_TYPE = {
  CUSTOMER: 1,
  PROVIDER: 2,
  AGENCY: 3,
};

exports.STATUS_OF_REPORT = {
  PENDING: 1,
  SOLVED: 2,
};

//mic layouts: 10 (2+4+4), 12 (4x3), 15 (5x3), 20 (5x4); 8 and 16 kept for older rooms
exports.VOICE_ROOM_SEAT_COUNTS = [4, 8, 10, 12, 15, 16, 20];

exports.VOICE_ROOM_ROLE = {
  OWNER: "owner",
  ADMIN: "admin",
  MEMBER: "member",
};

exports.STORE_CATEGORIES = ["frame", "vehicle", "entry", "bubble", "headwear", "special_id"];
//categories worn on the avatar / in rooms (special_id is shown as the user's ID instead)
exports.WEARABLE_CATEGORIES = ["frame", "vehicle", "entry", "bubble", "headwear"];

exports.MEMBERSHIP_TYPES = ["svip", "nobility"];

exports.MEDAL_CATEGORIES = ["mission", "special", "activity"];

//real counters a medal can track (see util/medal.service.js)
exports.MEDAL_METRICS = ["manual", "checkin_days", "gift_coins_sent", "gift_coins_received", "recharge_coins", "followers", "moments_posted", "voice_room_gifts"];
