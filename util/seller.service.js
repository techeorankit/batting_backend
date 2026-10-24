//Coin sellers ("Replace Exchange"): a coin seller sends coins to a customer's account by ID.
//Normal sellers pay from their own balance; super sellers can also pay from their trade account
//(stock the admin loads). Every transfer is idempotent on (seller, requestId) and never overdraws.
const mongoose = require("mongoose");

const User = require("../models/user.model");
const History = require("../models/history.model");
const generateHistoryUniqueId = require("./generateHistoryUniqueId");
const coin = require("./coin.service");
const { notify } = require("./push.service");
const { HISTORY_TYPE } = require("../types/constant");

class SellerError extends Error {}

const MAX_TRANSFER = 10000000;
const FIELDS = "_id name image uniqueId specialId";

const roleOf = (user) => (user?.displayRoles || []).includes("super_coin_seller") ? "super" : (user?.displayRoles || []).includes("coin_seller") ? "normal" : null;

const info = async (userId) => {
  const me = await User.findById(userId).select("_id coin tradeCoins displayRoles").lean();
  if (!me) throw new SellerError("User not found.");
  const role = roleOf(me);
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const today = role
    ? await History.aggregate([
        { $match: { type: HISTORY_TYPE.SELLER_TRANSFER_OUT, userId: me._id, createdAt: { $gte: since } } },
        { $group: { _id: null, coins: { $sum: "$userCoin" }, count: { $sum: 1 } } },
      ])
    : [];
  return { role, isSeller: Boolean(role), isSuper: role === "super", coin: me.coin || 0, tradeCoins: me.tradeCoins || 0, last24h: { coins: today[0]?.coins || 0, transfers: today[0]?.count || 0 } };
};

/** Seller sends `amount` coins to the account with `targetId` (normal or special ID). source: balance | trade */
const transfer = async ({ userId, targetId, amount, source = "balance", requestId, note = "" }) => {
  const coins = Math.floor(Number(amount));
  if (!Number.isFinite(coins) || coins < 1 || coins > MAX_TRANSFER) throw new SellerError("Enter a valid quantity.");
  if (!coin.validRequestId(requestId)) throw new SellerError("requestId is required.");
  const id = String(targetId || "").trim();
  if (!id) throw new SellerError("Enter the account ID.");

  const seller = await User.findById(userId).select("_id name displayRoles isBlock").lean();
  const role = roleOf(seller);
  if (!seller || seller.isBlock || !role) throw new SellerError("Only coin sellers can do this.");
  if (source === "trade" && role !== "super") throw new SellerError("Only super coin sellers have a trade account.");
  const field = source === "trade" ? "tradeCoins" : "coin";

  const target = await User.findOne({ $or: [{ uniqueId: id }, { specialId: id }], isBlock: false }).select("_id name").lean();
  if (!target) throw new SellerError("No account with this ID.");
  if (String(target._id) === String(userId)) throw new SellerError("You cannot send coins to yourself.");

  //1. claim the request (duplicate taps return the first result)
  let out;
  try {
    out = await History.create({
      uniqueId: await generateHistoryUniqueId(),
      type: HISTORY_TYPE.SELLER_TRANSFER_OUT,
      userId,
      receiverUserId: target._id,
      userCoin: coins,
      paymentGateway: source,
      reason: String(note || "").slice(0, 200),
      requestId,
      date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
    });
  } catch (error) {
    if (error?.code === 11000 && error?.keyPattern?.requestId) return { duplicate: true };
    throw error;
  }
  //2. conditional debit: never below zero
  const debit = await User.findOneAndUpdate({ _id: userId, [field]: { $gte: coins } }, { $inc: { [field]: -coins } }, { new: true, projection: { coin: 1, tradeCoins: 1 } }).lean();
  if (!debit) {
    await History.deleteOne({ _id: out._id });
    throw new SellerError(source === "trade" ? "Not enough coins in your trade account." : "Not enough coins in your balance.");
  }
  //3. credit the customer
  await User.updateOne({ _id: target._id }, { $inc: { coin: coins, rechargedCoins: coins } });
  await History.create({
    uniqueId: await generateHistoryUniqueId(),
    type: HISTORY_TYPE.SELLER_TRANSFER_IN,
    userId: target._id,
    receiverUserId: userId,
    userCoin: coins,
    date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
  });
  notify(target._id, { title: "💰 Coins received", body: `${seller.name || "A coin seller"} sent you ${coins} coins.`, type: "COINS" });
  return { duplicate: false, coins, target: { _id: target._id, name: target.name }, coin: debit.coin || 0, tradeCoins: debit.tradeCoins || 0 };
};

//sent (out) or received-from-sellers (in) records of the signed-in user
const records = async ({ userId, type = "out", start = 1, limit = 30 }) => {
  const t = type === "in" ? HISTORY_TYPE.SELLER_TRANSFER_IN : HISTORY_TYPE.SELLER_TRANSFER_OUT;
  const rows = await History.find({ type: t, userId })
    .sort({ createdAt: -1 })
    .skip((start - 1) * limit)
    .limit(limit)
    .select("userCoin receiverUserId paymentGateway reason createdAt")
    .populate("receiverUserId", FIELDS)
    .lean();
  return rows.map((r) => ({ _id: r._id, coins: r.userCoin, user: r.receiverUserId || null, source: r.paymentGateway || "", note: r.reason || "", createdAt: r.createdAt }));
};

/** Admin: add (positive) or remove (negative) trade coins of a super seller. */
const adjustTrade = async ({ userId, amount, note = "" }) => {
  if (!mongoose.Types.ObjectId.isValid(userId)) throw new SellerError("Invalid user.");
  const coins = Math.round(Number(amount));
  if (!Number.isFinite(coins) || coins === 0) throw new SellerError("Enter an amount.");
  const user = await User.findById(userId).select("_id displayRoles").lean();
  if (!user) throw new SellerError("User not found.");
  if (roleOf(user) !== "super") throw new SellerError("Trade accounts are for super coin sellers only.");
  const updated = await User.findOneAndUpdate({ _id: userId, ...(coins < 0 ? { tradeCoins: { $gte: -coins } } : {}) }, { $inc: { tradeCoins: coins } }, { new: true, projection: { tradeCoins: 1 } }).lean();
  if (!updated) throw new SellerError("The trade account does not have that many coins.");
  await History.create({
    uniqueId: await generateHistoryUniqueId(),
    type: HISTORY_TYPE.SELLER_TRADE_ADMIN,
    userId,
    userCoin: coins,
    reason: String(note || "").slice(0, 200),
    date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
  });
  return { tradeCoins: updated.tradeCoins };
};

const sellers = async () =>
  User.find({ displayRoles: { $in: ["coin_seller", "super_coin_seller"] } })
    .sort({ tradeCoins: -1 })
    .limit(200)
    .select("_id name image uniqueId specialId coin tradeCoins displayRoles")
    .lean();

module.exports = { SellerError, roleOf, info, transfer, records, adjustTrade, sellers };
