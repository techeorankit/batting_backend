const mongoose = require("mongoose");

const User = require("../models/user.model");
const History = require("../models/history.model");
const generateHistoryUniqueId = require("./generateHistoryUniqueId");

class CoinError extends Error {}

const validRequestId = (requestId) => typeof requestId === "string" && requestId.length > 0 && requestId.length <= 64;

/**
 * Spends coins exactly once per (user, requestId):
 * 1. the History row claims the requestId (unique index rejects retries),
 * 2. the balance is debited with a conditional update (never negative),
 * 3. if the debit fails the History row is removed.
 * Returns { duplicate, history, coin } where coin is the new balance.
 */
const spend = async ({ userId, amount, requestId, type, fields = {}, countAsWealth = false }) => {
  const coins = Math.round(Number(amount));
  if (!Number.isFinite(coins) || coins < 0) throw new CoinError("Invalid amount.");
  if (!validRequestId(requestId)) throw new CoinError("requestId is required.");
  if (!mongoose.Types.ObjectId.isValid(userId)) throw new CoinError("Invalid user.");

  let history;
  try {
    history = await History.create({
      uniqueId: await generateHistoryUniqueId(),
      type,
      userId,
      userCoin: coins,
      adminCoin: coins,
      requestId,
      date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
      ...fields,
    });
  } catch (error) {
    if (error?.code === 11000 && error?.keyPattern?.requestId) return { duplicate: true };
    throw error;
  }

  if (coins === 0) {
    const user = await User.findById(userId).select("coin").lean();
    return { duplicate: false, history, coin: user?.coin ?? 0 };
  }

  const inc = { coin: -coins, spentCoins: coins };
  if (countAsWealth) inc.wealth = coins;
  const debit = await User.findOneAndUpdate({ _id: userId, coin: { $gte: coins } }, { $inc: inc }, { new: true, projection: { coin: 1 } }).lean();

  if (!debit) {
    await History.deleteOne({ _id: history._id });
    throw new CoinError("You don't have enough coins.");
  }
  return { duplicate: false, history, coin: debit.coin };
};

//credits coins (rewards); idempotent the same way
const credit = async ({ userId, amount, requestId, type, fields = {}, account = "coin" }) => {
  if (!["coin", "sellerCoins"].includes(account)) throw new CoinError("Invalid account.");
  const coins = Math.round(Number(amount));
  if (!Number.isFinite(coins) || coins <= 0) throw new CoinError("Invalid amount.");
  if (!validRequestId(requestId)) throw new CoinError("requestId is required.");
  try {
    await History.create({
      uniqueId: await generateHistoryUniqueId(),
      type,
      userId,
      userCoin: coins,
      requestId,
      date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
      ...fields,
    });
  } catch (error) {
    if (error?.code === 11000 && error?.keyPattern?.requestId) return { duplicate: true };
    throw error;
  }
  const user = await User.findByIdAndUpdate(userId, { $inc: { [account]: coins } }, { new: true, projection: { [account]: 1 } }).lean();
  return { duplicate: false, [account]: user?.[account] ?? 0 };
};

module.exports = { CoinError, spend, credit, validRequestId };
