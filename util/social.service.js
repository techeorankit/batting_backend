const mongoose = require("mongoose");

const User = require("../models/user.model");
const UserFollow = require("../models/userFollow.model");
const ProfileVisit = require("../models/profileVisit.model");
const History = require("../models/history.model");
const Family = require("../models/family.model");
const CpRelation = require("../models/cpRelation.model");
const medalSvc = require("./medal.service");
const { HISTORY_TYPE } = require("../types/constant");

class SocialError extends Error {}

const PUBLIC_FIELDS =
  "_id name image uniqueId specialId gender age country countryFlagImage bio selfIntro isVip isHost hostId wealth charm displayRoles equipped svipLevel nobilityLevel nobilityName familyId cpPartnerId honorTitle isOnline createdAt verified";

const oid = (id) => new mongoose.Types.ObjectId(String(id));

const toggleFollow = async ({ userId, targetId }) => {
  if (!mongoose.Types.ObjectId.isValid(targetId)) throw new SocialError("Invalid user.");
  if (String(userId) === String(targetId)) throw new SocialError("You cannot follow yourself.");
  if (!(await User.exists({ _id: targetId, isBlock: false }))) throw new SocialError("User not found.");

  const removed = await UserFollow.deleteOne({ followerId: userId, followingId: targetId });
  if (removed.deletedCount === 1) return { following: false };
  try {
    await UserFollow.create({ followerId: userId, followingId: targetId });
    const follower = await User.findById(userId).select("name").lean();
    require("./push.service").notify(targetId, { title: "New follower", body: `${follower?.name || "Someone"} followed you.`, type: "FOLLOW", extra: { userId: String(userId) } });
  } catch (error) {
    if (error?.code !== 11000) throw error; //double tap: already following
  }
  return { following: true };
};

const counts = async (userId) => {
  const id = oid(userId);
  const [following, followers, visitors, friends] = await Promise.all([
    UserFollow.countDocuments({ followerId: id }),
    UserFollow.countDocuments({ followingId: id }),
    ProfileVisit.countDocuments({ profileUserId: id }),
    //friends = mutual follows
    UserFollow.aggregate([
      { $match: { followerId: id } },
      { $lookup: { from: "userfollows", let: { other: "$followingId" }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ["$followerId", "$$other"] }, { $eq: ["$followingId", id] }] } } }], as: "back" } },
      { $match: { "back.0": { $exists: true } } },
      { $count: "n" },
    ]),
  ]);
  return { following, followers, friends: friends[0]?.n || 0, visitors };
};

//list=following|followers|friends|visitors
const list = async ({ userId, type, start = 1, limit = 30 }) => {
  const id = oid(userId);
  const skip = (start - 1) * limit;
  let ids = [];
  if (type === "following") ids = (await UserFollow.find({ followerId: id }).sort({ createdAt: -1 }).skip(skip).limit(limit).lean()).map((r) => r.followingId);
  else if (type === "followers") ids = (await UserFollow.find({ followingId: id }).sort({ createdAt: -1 }).skip(skip).limit(limit).lean()).map((r) => r.followerId);
  else if (type === "visitors") ids = (await ProfileVisit.find({ profileUserId: id }).sort({ visitedAt: -1 }).skip(skip).limit(limit).lean()).map((r) => r.visitorId);
  else if (type === "friends") {
    const rows = await UserFollow.aggregate([
      { $match: { followerId: id } },
      { $lookup: { from: "userfollows", let: { other: "$followingId" }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ["$followerId", "$$other"] }, { $eq: ["$followingId", id] }] } } }], as: "back" } },
      { $match: { "back.0": { $exists: true } } },
      { $sort: { createdAt: -1 } },
      { $skip: skip },
      { $limit: limit },
    ]);
    ids = rows.map((r) => r.followingId);
  } else throw new SocialError("Unknown list.");

  const users = await User.find({ _id: { $in: ids }, isBlock: false }).select(PUBLIC_FIELDS).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return ids.map((i) => byId.get(String(i))).filter(Boolean);
};

//top 3 gift senders to this user in voice rooms
const supporters = async (userId) => {
  const rows = await History.aggregate([
    { $match: { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, receiverUserId: oid(userId) } },
    { $group: { _id: "$userId", coins: { $sum: "$userCoin" } } },
    { $sort: { coins: -1 } },
    { $limit: 3 },
  ]);
  const users = await User.find({ _id: { $in: rows.map((r) => r._id) } }).select("_id name image uniqueId specialId displayRoles").lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return rows.map((r) => byId.get(String(r._id)) && { ...byId.get(String(r._id)), coins: r.coins }).filter(Boolean);
};

//gifts received in voice rooms, grouped by gift (the profile "gift wall")
const giftWall = async (userId, limit = 12) => {
  const rows = await History.aggregate([
    { $match: { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, receiverUserId: oid(userId) } },
    { $group: { _id: "$giftId", count: { $sum: "$giftCount" }, coin: { $first: "$giftCoin" }, image: { $first: "$giftImage" } } },
    { $sort: { coin: -1, count: -1 } },
    { $limit: limit },
  ]);
  return rows.map((r) => ({ giftId: r._id, image: r.image || "", coin: r.coin || 0, count: r.count || 0 }));
};

//unexpired Mall items the user owns, for the profile vehicle / headwear / frame rows
const garage = async (userId) => {
  const Inventory = require("../models/inventory.model");
  const rows = await Inventory.find({ userId, expiresAt: { $gt: new Date() }, category: { $in: ["vehicle", "headwear", "frame"] } })
    .populate("itemId", "name image animation")
    .sort({ isEquipped: -1, createdAt: -1 })
    .lean();
  const out = { vehicle: [], headwear: [], frame: [] };
  for (const r of rows) {
    if (r.itemId) out[r.category].push({ _id: r.itemId._id, name: r.itemId.name, image: r.itemId.image, animation: r.itemId.animation || "", isEquipped: r.isEquipped, expiresAt: r.expiresAt });
  }
  return out;
};

/** Full profile for the royal profile screen. Viewing someone else's profile records a visit. */
const profile = async ({ viewerId, userId }) => {
  if (!mongoose.Types.ObjectId.isValid(userId)) throw new SocialError("Invalid user.");
  const user = await User.findOne({ _id: userId, isBlock: false }).select(PUBLIC_FIELDS).lean();
  if (!user) throw new SocialError("User not found.");

  const isSelf = String(viewerId) === String(userId);
  if (!isSelf) await ProfileVisit.updateOne({ profileUserId: userId, visitorId: viewerId }, { $set: { visitedAt: new Date() } }, { upsert: true });

  const [stats, medals, top, family, cp, iFollow, gifts, items] = await Promise.all([
    counts(userId),
    medalSvc.wornMedals(userId),
    supporters(userId),
    user.familyId ? Family.findOne({ _id: user.familyId, isDisbanded: false }).select("_id familyId name image memberCount").lean() : null,
    CpRelation.findOne({ status: "active", $or: [{ inviterId: userId }, { inviteeId: userId }] }).lean(),
    isSelf ? null : UserFollow.exists({ followerId: viewerId, followingId: userId }),
    giftWall(userId),
    garage(userId),
  ]);

  let cpPartner = null;
  if (cp) {
    const partnerId = String(cp.inviterId) === String(userId) ? cp.inviteeId : cp.inviterId;
    cpPartner = await User.findById(partnerId).select("_id name image uniqueId specialId").lean();
  }

  return {
    user,
    stats,
    medals,
    supporters: top,
    family,
    cp: cp ? { _id: cp._id, points: cp.points, startedAt: cp.startedAt, partner: cpPartner } : null,
    giftWall: gifts,
    garage: items,
    isSelf,
    isFollowing: Boolean(iFollow),
    //withdrawal is offered to hosts that belong to an agency (shown on their own profile only)
    canWithdraw: isSelf ? await canWithdraw(user) : false,
    //profile Withdraw button: only after creating or joining an agency (see crystal.service withdrawAccess)
    showWithdraw: isSelf ? (await require("./crystal.service").withdrawAccess(userId)).allowed : false,
    //own profile: crystal balance (gifts received 1:1 + agency / BD salary)
    crystals: isSelf ? (await User.findById(userId).select("crystals").lean())?.crystals || 0 : 0,
  };
};

const canWithdraw = async (user) => {
  if (!user?.isHost || !user.hostId) return false;
  const Host = require("../models/host.model");
  return Boolean(await Host.exists({ _id: user.hostId, agencyId: { $ne: null } }));
};

//exact lookup by public ID (or a Mall special ID) (used to pick a gift / CP receiver)
const findByUniqueId = async (uniqueId) => {
  const id = String(uniqueId || "").trim();
  if (!id) throw new SocialError("Enter a user ID.");
  const user = await User.findOne({ $or: [{ uniqueId: id }, { specialId: id }], isBlock: false }).select(PUBLIC_FIELDS).lean();
  if (!user) throw new SocialError("No user with this ID.");
  return user;
};

//users holding a display role, e.g. the coin seller list
const usersWithRole = async (role, limit = 50) => {
  const key = String(role || "");
  if (!["coin_seller", "super_coin_seller", "bd", "bd_leader", "official", "global_official", "admin", "super_admin", "manager", "agency_owner"].includes(key)) throw new SocialError("Unknown role.");
  if (key !== "coin_seller") return User.find({ displayRoles: key, isBlock: false }).sort({ wealth: -1 }).limit(limit).select(PUBLIC_FIELDS).lean();
  //coin sellers (normal and super) with their licence: WhatsApp, name; paused licences are hidden
  const CoinSeller = require("../models/coinSeller.model");
  const users = await User.find({ displayRoles: { $in: ["coin_seller", "super_coin_seller"] }, isBlock: false }).sort({ wealth: -1 }).limit(limit).select(`${PUBLIC_FIELDS} tradeCoins sellerCoins`).lean();
  const { totalOf } = require("./seller.service");
  const licences = await CoinSeller.find({ userId: { $in: users.map((u) => u._id) } }).select("userId name whatsapp isActive listed type balanceEnabled tradeEnabled verified createdAt").lean();
  const byUser = new Map(licences.map((l) => [String(l.userId), l]));
  // Transfer history records coin quantities; it does not record dollar GMV.
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const activity = await History.aggregate([
    { $match: { userId: { $in: users.map((u) => u._id) }, type: HISTORY_TYPE.SELLER_TRANSFER_OUT, $expr: { $ne: ["$userId", "$receiverUserId"] } } },
    { $group: { _id: "$userId", totalCoins: { $sum: "$userCoin" }, transfers: { $sum: 1 }, weekCoins: { $sum: { $cond: [{ $gte: ["$createdAt", since] }, "$userCoin", 0] } } } },
  ]);
  const activityByUser = new Map(activity.map((row) => [String(row._id), row]));
  return users
    //paused licences and sellers the admin took off the list are hidden
    .filter((u) => byUser.get(String(u._id))?.isActive !== false && byUser.get(String(u._id))?.listed !== false)
    .map(({ tradeCoins, sellerCoins, ...u }) => {
      const l = byUser.get(String(u._id));
      const stats = activityByUser.get(String(u._id));
      const sellerBalance = totalOf({ tradeCoins, sellerCoins, displayRoles: u.displayRoles }, l);
      return { ...u, sellerName: l?.name || "", sellerWhatsapp: l?.whatsapp || "", isSuperSeller: (u.displayRoles || []).includes("super_coin_seller"), sellerVerified: Boolean(l?.verified?.isVerified), hasStock: sellerBalance > 0, sellerBalance, sellerWeekCoins: stats?.weekCoins || 0, sellerTotalCoins: stats?.totalCoins || 0, sellerTransferCount: stats?.transfers || 0, sellerSince: l?.createdAt || u.createdAt };
    });
};

module.exports = { SocialError, PUBLIC_FIELDS, canWithdraw, toggleFollow, counts, list, supporters, profile, findByUniqueId, usersWithRole };
