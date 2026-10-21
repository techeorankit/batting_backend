const mongoose = require("mongoose");

const Medal = require("../models/medal.model");
const UserMedal = require("../models/userMedal.model");
const User = require("../models/user.model");
const CheckIn = require("../models/checkIn.model");
const UserFollow = require("../models/userFollow.model");
const Moment = require("../models/moment.model");
const History = require("../models/history.model");
const { HISTORY_TYPE } = require("../types/constant");

class MedalError extends Error {}

const DAY = 24 * 3600 * 1000;

//current value of every metric for one user, read from real data
const metricsFor = async (userId) => {
  const id = new mongoose.Types.ObjectId(String(userId));
  const [user, checkIn, followers, moments, voiceGifts] = await Promise.all([
    User.findById(id).select("wealth charm rechargedCoins").lean(),
    CheckIn.findOne({ userId: id }).select("rewardsCollected").lean(),
    UserFollow.countDocuments({ followingId: id }),
    Moment.countDocuments({ userId: id, isHidden: false }),
    History.countDocuments({ userId: id, type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM }),
  ]);
  return {
    manual: 0,
    checkin_days: (checkIn?.rewardsCollected || []).filter((r) => r.isCheckIn).length,
    gift_coins_sent: user?.wealth || 0,
    gift_coins_received: user?.charm || 0,
    recharge_coins: user?.rechargedCoins || 0,
    followers,
    moments_posted: moments,
    voice_room_gifts: voiceGifts,
  };
};

/** Awards every automatic medal whose threshold the user has reached; returns the catalogue with progress. */
const evaluate = async (userId) => {
  const [medals, owned, metrics] = await Promise.all([Medal.find({ isActive: true }).sort({ category: 1, sort: 1 }).lean(), UserMedal.find({ userId }).lean(), metricsFor(userId)]);
  const now = Date.now();
  const ownedById = new Map(owned.map((o) => [String(o.medalId), o]));

  for (const m of medals) {
    if (m.metric === "manual" || m.threshold <= 0) continue;
    const have = ownedById.get(String(m._id));
    const valid = have && (!have.expiresAt || have.expiresAt.getTime() > now);
    if (!valid && metrics[m.metric] >= m.threshold) {
      const expiresAt = m.validDays > 0 ? new Date(now + m.validDays * DAY) : null;
      await UserMedal.updateOne({ userId, medalId: m._id }, { $set: { source: "auto", expiresAt }, $setOnInsert: { isWorn: true } }, { upsert: true });
      ownedById.set(String(m._id), { medalId: m._id, expiresAt, isWorn: true, source: "auto" });
    }
  }

  return medals.map((m) => {
    const o = ownedById.get(String(m._id));
    const owns = Boolean(o && (!o.expiresAt || new Date(o.expiresAt).getTime() > now));
    return {
      ...m,
      owned: owns,
      isWorn: owns ? o.isWorn !== false : false,
      expiresAt: owns ? o.expiresAt : null,
      progress: m.metric === "manual" ? null : Math.min(metrics[m.metric] || 0, m.threshold),
    };
  });
};

//medals shown on a profile (owned, worn, not expired)
const wornMedals = async (userId) => {
  const rows = await UserMedal.find({ userId, isWorn: true, $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] }).populate("medalId", "name image category isActive").lean();
  return rows.filter((r) => r.medalId?.isActive).map((r) => ({ _id: r.medalId._id, name: r.medalId.name, image: r.medalId.image, category: r.medalId.category }));
};

const setWorn = async ({ userId, medalId, worn }) => {
  const res = await UserMedal.updateOne({ userId, medalId }, { $set: { isWorn: Boolean(worn) } });
  if (res.matchedCount === 0) throw new MedalError("You do not own this medal.");
};

const award = async ({ userId, medalId, days }) => {
  const medal = await Medal.findById(medalId).lean();
  if (!medal) throw new MedalError("Medal not found.");
  const d = Number(days || medal.validDays || 0);
  const expiresAt = d > 0 ? new Date(Date.now() + d * DAY) : null;
  await UserMedal.updateOne({ userId, medalId }, { $set: { source: "admin", expiresAt }, $setOnInsert: { isWorn: true } }, { upsert: true });
  return { medal, expiresAt };
};

const revoke = ({ userId, medalId }) => UserMedal.deleteOne({ userId, medalId });

module.exports = { MedalError, metricsFor, evaluate, wornMedals, setWorn, award, revoke };
