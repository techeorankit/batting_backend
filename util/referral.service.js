//Invite & earn: a new account enters someone's ID as invite code; the inviter is paid once per account.
const mongoose = require("mongoose");

const User = require("../models/user.model");
const Referral = require("../models/referral.model");
const coin = require("./coin.service");
const { notify } = require("./push.service");
const { getConfig } = require("./royalConfig");
const { HISTORY_TYPE } = require("../types/constant");

class ReferralError extends Error {}

const DAY = 24 * 3600 * 1000;
const FIELDS = "_id name image uniqueId specialId gender countryFlagImage";

//what the Invite screen shows
const summary = async (userId) => {
  const [config, me, rows, total] = await Promise.all([
    getConfig(),
    User.findById(userId).select("_id uniqueId specialId createdAt referredBy").populate("referredBy", FIELDS).lean(),
    Referral.find({ referrerId: userId }).sort({ createdAt: -1 }).limit(100).populate("refereeId", FIELDS).lean(),
    Referral.aggregate([{ $match: { referrerId: new mongoose.Types.ObjectId(String(userId)) } }, { $group: { _id: null, n: { $sum: 1 }, coins: { $sum: "$coins" } } }]),
  ]);
  if (!me) throw new ReferralError("User not found.");
  const windowDays = config.referralWindowDays || 7;
  const canApplyUntil = new Date(new Date(me.createdAt).getTime() + windowDays * DAY);
  return {
    code: me.uniqueId,
    coinsPerInvite: config.referralCoins ?? 1000,
    windowDays,
    invitedCount: total[0]?.n || 0,
    earnedCoins: total[0]?.coins || 0,
    invited: rows.filter((r) => r.refereeId).map((r) => ({ user: r.refereeId, coins: r.coins, createdAt: r.createdAt })),
    referredBy: me.referredBy || null,
    canApply: !me.referredBy && canApplyUntil > new Date(),
    canApplyUntil,
  };
};

/** The signed-in (new) user enters an invite code: their inviter's ID or special ID. */
const apply = async ({ userId, code }) => {
  const value = String(code || "").trim();
  if (!/^\d{4,12}$/.test(value)) throw new ReferralError("Enter a valid invite code.");
  const config = await getConfig();
  const me = await User.findById(userId).select("_id uniqueId specialId createdAt referredBy name isBlock").lean();
  if (!me || me.isBlock) throw new ReferralError("User not allowed.");
  if (me.referredBy) throw new ReferralError("You have already used an invite code.");
  if (Date.now() - new Date(me.createdAt).getTime() > (config.referralWindowDays || 7) * DAY) {
    throw new ReferralError(`Invite codes can only be used within ${config.referralWindowDays || 7} days of joining.`);
  }
  const inviter = await User.findOne({ $or: [{ uniqueId: value }, { specialId: value }], isBlock: false }).select("_id name").lean();
  if (!inviter) throw new ReferralError("No account with this invite code.");
  if (String(inviter._id) === String(userId)) throw new ReferralError("You cannot use your own code.");

  //claim the referral first: the unique refereeId stops a double submit
  const set = await User.updateOne({ _id: userId, referredBy: null }, { $set: { referredBy: inviter._id } });
  if (set.modifiedCount !== 1) throw new ReferralError("You have already used an invite code.");
  const coins = Math.max(0, Math.round(Number(config.referralCoins ?? 1000)));
  try {
    await Referral.create({ referrerId: inviter._id, refereeId: userId, coins });
  } catch (error) {
    if (error?.code === 11000) throw new ReferralError("You have already used an invite code.");
    throw error;
  }
  if (coins > 0) {
    await coin.credit({ userId: inviter._id, amount: coins, requestId: `referral-${userId}`, type: HISTORY_TYPE.REFERRAL_REWARD, fields: { receiverUserId: userId } });
  }
  notify(inviter._id, { title: "🎉 Invite reward", body: `${me.name || "Your friend"} joined with your code. +${coins} coins!`, type: "REFERRAL" });
  return { inviter: { _id: inviter._id, name: inviter.name }, coins };
};

module.exports = { ReferralError, summary, apply };
