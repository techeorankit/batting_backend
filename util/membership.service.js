const mongoose = require("mongoose");
const moment = require("moment-timezone");

const MembershipTier = require("../models/membershipTier.model");
const UserMembership = require("../models/userMembership.model");
const User = require("../models/user.model");
const coin = require("./coin.service");
const { perksFromPrivileges } = require("./perks");
const { HISTORY_TYPE, MEMBERSHIP_TYPES } = require("../types/constant");

class MembershipError extends Error {}

const DAY = 24 * 3600 * 1000;
const today = () => moment().tz("Asia/Kolkata").format("YYYY-MM-DD");

//copies the active membership into User fields used for badges (svipLevel, nobilityLevel/Name)
const syncUser = async (userId) => {
  const now = new Date();
  const rows = await UserMembership.find({ userId, expiresAt: { $gt: now } }).populate("tierId", "privileges").lean();
  const perks = perksFromPrivileges(rows.flatMap((r) => r.tierId?.privileges || []));
  const svip = rows.find((r) => r.type === "svip");
  const noble = rows.find((r) => r.type === "nobility");
  await User.updateOne(
    { _id: userId },
    {
      $set: {
        svipLevel: svip?.level || 0,
        svipExpiresAt: svip?.expiresAt || null,
        nobilityLevel: noble?.level || 0,
        nobilityName: noble?.name || "",
        nobilityExpiresAt: noble?.expiresAt || null,
        perks,
      },
    },
  );
};

const tiers = (type) => MembershipTier.find({ type, isActive: true }).sort({ level: 1 }).lean();

const myMemberships = async (userId) => {
  const rows = await UserMembership.find({ userId, expiresAt: { $gt: new Date() } }).lean();
  return Object.fromEntries(MEMBERSHIP_TYPES.map((t) => [t, rows.find((r) => r.type === t) || null]));
};

/**
 * Activates or renews a tier. Same level: extends from the current expiry. Higher level: upgrades and
 * starts a new period now. Lower level while a higher one is active: refused (no silent downgrade).
 */
const purchase = async ({ userId, tierId, requestId }) => {
  if (!mongoose.Types.ObjectId.isValid(tierId)) throw new MembershipError("Invalid plan.");
  const tier = await MembershipTier.findOne({ _id: tierId, isActive: true }).lean();
  if (!tier) throw new MembershipError("This plan is not available.");

  const current = await UserMembership.findOne({ userId, type: tier.type, expiresAt: { $gt: new Date() } }).lean();
  if (current && current.level > tier.level) throw new MembershipError(`You already have a higher ${tier.type === "svip" ? "SVIP" : "nobility"} level until ${current.expiresAt.toDateString()}.`);

  let paid;
  try {
    paid = await coin.spend({
      userId,
      amount: tier.price,
      requestId,
      type: HISTORY_TYPE.MEMBERSHIP_PURCHASE,
      fields: { validity: tier.durationDays, validityType: `${tier.type}:${tier.name}`, price: tier.price },
    });
  } catch (error) {
    if (error instanceof coin.CoinError) throw new MembershipError(error.message);
    throw error;
  }
  if (paid.duplicate) return { duplicate: true };

  const now = Date.now();
  const sameLevel = current && current.level === tier.level;
  const expiresAt = new Date((sameLevel ? current.expiresAt.getTime() : now) + tier.durationDays * DAY);

  await UserMembership.updateOne(
    { userId, type: tier.type },
    { $set: { tierId: tier._id, level: tier.level, name: tier.name, expiresAt, ...(sameLevel ? {} : { startedAt: new Date(now) }) } },
    { upsert: true },
  );
  await syncUser(userId);
  return { duplicate: false, coin: paid.coin, expiresAt, level: tier.level, name: tier.name };
};

//daily coin reward for active members whose tier has dailyCoins; once per calendar day (IST)
const claimDaily = async ({ userId, type }) => {
  const row = await UserMembership.findOne({ userId, type, expiresAt: { $gt: new Date() } }).populate("tierId", "dailyCoins name").lean();
  if (!row) throw new MembershipError("You are not an active member.");
  const reward = row.tierId?.dailyCoins || 0;
  if (reward <= 0) throw new MembershipError("This plan has no daily coins.");

  const day = today();
  const claim = await UserMembership.updateOne({ _id: row._id, lastDailyClaimDay: { $ne: day } }, { $set: { lastDailyClaimDay: day } });
  if (claim.modifiedCount !== 1) throw new MembershipError("Already claimed today.");

  const res = await coin.credit({ userId, amount: reward, requestId: `daily-${type}-${day}`, type: HISTORY_TYPE.SVIP_DAILY_COINS, fields: { validityType: type } });
  return { reward, coin: res.coin };
};

const expireAll = async () => {
  const userIds = await UserMembership.distinct("userId", { expiresAt: { $lte: new Date() } });
  for (const id of userIds) await syncUser(id);
  return userIds.length;
};

module.exports = { MembershipError, tiers, myMemberships, purchase, claimDaily, syncUser, expireAll };
