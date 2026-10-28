//Medal Center (admin): the medals of the app's three tabs (Mission / Special / Activity) with how many people hold each,
//who holds a medal, one user's medals, and giving / taking a medal by Dream ID.
const mongoose = require("mongoose");

const Medal = require("../models/medal.model");
const UserMedal = require("../models/userMedal.model");
const User = require("../models/user.model");
const medalSvc = require("./medal.service");
const { MEDAL_CATEGORIES } = require("../types/constant");

class MedalAdminError extends Error {}

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const oid = (v) => (mongoose.Types.ObjectId.isValid(v) && String(v).length === 24 ? new mongoose.Types.ObjectId(String(v)) : null);
const userCols = "_id name image uniqueId specialId";
const live = () => ({ $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] });

const findUser = async (dreamId) => {
  const id = clean(dreamId, 30);
  if (!id) throw new MedalAdminError("Enter the user's Dream ID.");
  const user = await User.findOne(oid(id) ? { _id: id } : { $or: [{ uniqueId: id }, { specialId: id }] }).select(userCols).lean();
  if (!user) throw new MedalAdminError("No user with this Dream ID.");
  return user;
};

/** the medals of one tab (or all), with holders counted */
const medals = async (category = "") => {
  const filter = MEDAL_CATEGORIES.includes(category) ? { category } : {};
  const [list, counts, perTab] = await Promise.all([
    Medal.find(filter).sort({ category: 1, sort: 1, createdAt: 1 }).lean(),
    UserMedal.aggregate([{ $match: live() }, { $group: { _id: "$medalId", n: { $sum: 1 }, admin: { $sum: { $cond: [{ $eq: ["$source", "admin"] }, 1, 0] } } } }]),
    Medal.aggregate([{ $group: { _id: "$category", n: { $sum: 1 } } }]),
  ]);
  const byId = new Map(counts.map((c) => [String(c._id), c]));
  return {
    tabs: Object.fromEntries(MEDAL_CATEGORIES.map((c) => [c, perTab.find((t) => t._id === c)?.n || 0])),
    medals: list.map((m) => ({ ...m, holders: byId.get(String(m._id))?.n || 0, givenByAdmin: byId.get(String(m._id))?.admin || 0 })),
  };
};

/** who holds a medal now */
const holders = async ({ medalId, page = 1, limit = 20 }) => {
  if (!oid(medalId)) throw new MedalAdminError("Choose a medal.");
  const filter = { medalId: oid(medalId), ...live() };
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const [total, rows] = await Promise.all([UserMedal.countDocuments(filter), UserMedal.find(filter).sort({ updatedAt: -1 }).skip((p - 1) * l).limit(l).populate("userId", userCols).lean()]);
  return { total, holders: rows.filter((r) => r.userId).map((r) => ({ _id: r._id, user: r.userId, source: r.source, expiresAt: r.expiresAt, isWorn: r.isWorn, since: r.createdAt })) };
};

/** one user's medals (all tabs) */
const userMedals = async (dreamId) => {
  const user = await findUser(dreamId);
  const rows = await UserMedal.find({ userId: user._id }).populate("medalId", "name image category metric").lean();
  const now = Date.now();
  return {
    user,
    medals: rows
      .filter((r) => r.medalId)
      .map((r) => ({ medal: r.medalId, source: r.source, expiresAt: r.expiresAt, isWorn: r.isWorn, expired: Boolean(r.expiresAt && new Date(r.expiresAt).getTime() <= now), since: r.createdAt })),
  };
};

/** gives a medal (days 0 / empty = the medal's own validity; a medal valid 0 days is permanent) */
const give = async ({ dreamId, medalId, days }) => {
  const user = await findUser(dreamId);
  if (!oid(medalId)) throw new MedalAdminError("Choose a medal.");
  const d = days === undefined || days === "" ? undefined : Number(days);
  if (d !== undefined && (!Number.isFinite(d) || d < 0 || d > 36500)) throw new MedalAdminError("Days must be from 0 to 36500.");
  try {
    const r = await medalSvc.award({ userId: user._id, medalId, days: d });
    return { user, medal: r.medal, expiresAt: r.expiresAt };
  } catch (error) {
    if (error instanceof medalSvc.MedalError) throw new MedalAdminError(error.message);
    throw error;
  }
};

const take = async ({ dreamId, medalId }) => {
  const user = await findUser(dreamId);
  if (!oid(medalId)) throw new MedalAdminError("Choose a medal.");
  const r = await medalSvc.revoke({ userId: user._id, medalId });
  if (!r.deletedCount) throw new MedalAdminError(`${user.name} does not have this medal.`);
  return { user };
};

module.exports = { MedalAdminError, findUser, medals, holders, userMedals, give, take };
