const crypto = require("crypto");
const moment = require("moment-timezone");

const User = require("../models/user.model");
const GameSpin = require("../models/gameSpin.model");
const History = require("../models/history.model");
const coin = require("./coin.service");
const { getConfig } = require("./royalConfig");
const { HISTORY_TYPE } = require("../types/constant");

class EconomyError extends Error {}

const today = () => moment().tz("Asia/Kolkata").format("YYYY-MM-DD");

// ───────── Exchange: diamonds → coins ─────────

const exchangeInfo = async (userId) => {
  const [cfg, user] = await Promise.all([getConfig(), User.findById(userId).select("diamonds coin crystals").lean()]);
  return {
    crystals: user?.crystals || 0, //gifts received add crystals right away (Withdraw)
    crystalsPerDollar: cfg.crystalsPerDollar || 4800,
    giftCrystalPercent: cfg.giftCrystalPercent ?? 100,
    diamonds: user?.diamonds || 0,
    coin: user?.coin || 0, coinsPerDiamond: cfg.coinsPerDiamond, minExchangeDiamonds: cfg.minExchangeDiamonds, giftDiamondPercent: cfg.giftDiamondPercent };
};

/** Swaps diamonds for coins. The diamond debit is conditional (never negative) and the credit is idempotent per requestId. */
const exchange = async ({ userId, diamonds, requestId }) => {
  const amount = Math.floor(Number(diamonds));
  const cfg = await getConfig();
  if (!Number.isFinite(amount) || amount < cfg.minExchangeDiamonds) throw new EconomyError(`Minimum exchange is ${cfg.minExchangeDiamonds} diamonds.`);
  if (!coin.validRequestId(requestId)) throw new EconomyError("requestId is required.");
  const coins = Math.floor(amount * Number(cfg.coinsPerDiamond || 0));
  if (coins <= 0) throw new EconomyError("Exchange is not available right now.");

  //a retried request that already succeeded must not be refused for lack of diamonds
  if (await History.exists({ userId, requestId })) return { duplicate: true };

  const debit = await User.findOneAndUpdate({ _id: userId, diamonds: { $gte: amount } }, { $inc: { diamonds: -amount } }, { new: true, projection: { diamonds: 1 } }).lean();
  if (!debit) throw new EconomyError("You don't have enough diamonds.");

  const credited = await coin.credit({ userId, amount: coins, requestId, type: HISTORY_TYPE.DIAMOND_EXCHANGE, fields: { price: amount, validityType: "diamonds" } });
  if (credited.duplicate) {
    //retry of an exchange that already went through: give the diamonds back
    await User.updateOne({ _id: userId }, { $inc: { diamonds: amount } });
    return { duplicate: true };
  }
  return { duplicate: false, diamonds: debit.diamonds, coin: credited.coin, coinsReceived: coins };
};

// ───────── Lucky wheel (free spins, nothing is staked) ─────────

const wheelInfo = async (userId) => {
  const [cfg, row] = await Promise.all([getConfig(), GameSpin.findOne({ userId, day: today() }).lean()]);
  return {
    enabled: cfg.wheelEnabled,
    prizes: cfg.wheelPrizes.map((p) => ({ label: p.label, coins: p.coins })),
    spinsLeft: Math.max(0, cfg.wheelDailySpins - (row?.spins || 0)),
    dailySpins: cfg.wheelDailySpins,
  };
};

const pickPrize = (prizes) => {
  const total = prizes.reduce((s, p) => s + Math.max(0, p.weight), 0);
  if (total <= 0) return 0;
  let r = crypto.randomInt(0, 1_000_000) / 1_000_000 * total;
  for (let i = 0; i < prizes.length; i++) {
    r -= Math.max(0, prizes[i].weight);
    if (r < 0) return i;
  }
  return prizes.length - 1;
};

const spin = async ({ userId }) => {
  const cfg = await getConfig();
  if (!cfg.wheelEnabled || !cfg.wheelPrizes?.length) throw new EconomyError("The lucky wheel is closed right now.");
  const day = today();

  //reserve a spin atomically against the daily limit
  await GameSpin.updateOne({ userId, day }, { $setOnInsert: { spins: 0, coinsWon: 0 } }, { upsert: true }).catch((e) => {
    if (e?.code !== 11000) throw e;
  });
  const reserved = await GameSpin.findOneAndUpdate({ userId, day, spins: { $lt: cfg.wheelDailySpins } }, { $inc: { spins: 1 } }, { new: true }).lean();
  if (!reserved) throw new EconomyError("No spins left today. Come back tomorrow!");

  const index = pickPrize(cfg.wheelPrizes);
  const prize = cfg.wheelPrizes[index];
  let balance = null;
  if (prize.coins > 0) {
    const res = await coin.credit({ userId, amount: prize.coins, requestId: `wheel-${day}-${reserved.spins}`, type: HISTORY_TYPE.LUCKY_WHEEL });
    balance = res.coin;
    await GameSpin.updateOne({ _id: reserved._id }, { $inc: { coinsWon: prize.coins } });
  }
  return { index, label: prize.label, coins: prize.coins, coin: balance, spinsLeft: Math.max(0, cfg.wheelDailySpins - reserved.spins) };
};

module.exports = { EconomyError, exchangeInfo, exchange, wheelInfo, spin, pickPrize };
