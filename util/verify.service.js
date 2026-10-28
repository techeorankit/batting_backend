//Official Verify: the admin gives (or takes back) the official blue tick of a user ID, a party room or a coin seller.
const mongoose = require("mongoose");

const User = require("../models/user.model");
const VoiceRoom = require("../models/voiceRoom.model");
const CoinSeller = require("../models/coinSeller.model");

class VerifyError extends Error {}

const KINDS = ["user", "room", "seller"];
const DEFAULT_LABEL = { user: "Official verified", room: "Official room", seller: "Verified coins seller" };
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const rx = (t) => ({ $regex: t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" });
const userCols = "_id name image uniqueId specialId displayRoles verified isBlock";

const pageOf = (page, limit) => {
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  return { skip: (p - 1) * l, limit: l };
};

/** users matching a Dream ID or name */
const usersMatching = (term) => User.find({ $or: [{ uniqueId: term }, { specialId: term }, { name: rx(term) }] }).select("_id").limit(300).lean();

/**
 * One list per kind. show: "verified" (only ticked), "" (search everything; without a search the ticked ones first).
 */
const list = async ({ kind = "user", q = "", show = "", page = 1, limit = 20 } = {}) => {
  if (!KINDS.includes(kind)) throw new VerifyError("Choose users, rooms or coin sellers.");
  const term = clean(q, 40);
  const { skip, limit: l } = pageOf(page, limit);
  const onlyVerified = show === "verified";

  if (kind === "user") {
    const filter = {};
    if (term) filter.$or = [{ uniqueId: term }, { specialId: term }, { name: rx(term) }];
    if (onlyVerified || !term) filter["verified.isVerified"] = true;
    const [total, rows] = await Promise.all([User.countDocuments(filter), User.find(filter).sort({ "verified.at": -1, wealth: -1 }).skip(skip).limit(l).select(`${userCols} wealth`).lean()]);
    return { total, rows };
  }

  if (kind === "room") {
    const filter = {};
    if (term) {
      const owners = await usersMatching(term);
      filter.$or = [{ roomId: term }, { name: rx(term) }, { ownerId: { $in: owners.map((u) => u._id) } }];
    }
    if (onlyVerified || !term) filter["verified.isVerified"] = true;
    const [total, rows] = await Promise.all([
      VoiceRoom.countDocuments(filter),
      VoiceRoom.find(filter).sort({ "verified.at": -1, participantCount: -1 }).skip(skip).limit(l).select("roomId name coverImage isActive participantCount verified ownerId mode").populate("ownerId", "name uniqueId specialId").lean(),
    ]);
    return { total, rows: rows.map(({ ownerId, ...r }) => ({ ...r, owner: ownerId })) };
  }

  //coin sellers: every registered licence (the list is short), search by seller or shop name
  const filter = {};
  if (term) {
    const users = await usersMatching(term);
    filter.$or = [{ userId: { $in: users.map((u) => u._id) } }, { name: rx(term) }];
  }
  if (onlyVerified) filter["verified.isVerified"] = true;
  const [total, rows] = await Promise.all([
    CoinSeller.countDocuments(filter),
    CoinSeller.find(filter).sort({ "verified.isVerified": -1, "verified.at": -1, createdAt: -1 }).skip(skip).limit(l).populate("userId", userCols).lean(),
  ]);
  return { total, rows: rows.map(({ userId, ...s }) => ({ ...s, user: userId })) };
};

const counts = async () => {
  const [user, room, seller] = await Promise.all([
    User.countDocuments({ "verified.isVerified": true }),
    VoiceRoom.countDocuments({ "verified.isVerified": true }),
    CoinSeller.countDocuments({ "verified.isVerified": true }),
  ]);
  return { user, room, seller };
};

/** gives or takes the tick: user by Dream ID or _id, room by room ID or _id, seller by licence _id or the seller's Dream ID */
const set = async ({ kind, id, verified, label = "", by = "" }) => {
  if (!KINDS.includes(kind)) throw new VerifyError("Choose users, rooms or coin sellers.");
  const key = clean(id, 40);
  if (!key) throw new VerifyError("Enter the ID.");
  const isObj = mongoose.Types.ObjectId.isValid(key) && key.length === 24;
  const on = verified === true || verified === "true";
  const value = on ? { isVerified: true, label: clean(label, 30) || DEFAULT_LABEL[kind], by, at: new Date() } : { isVerified: false, label: "", by, at: new Date() };

  let doc;
  let name;
  if (kind === "user") {
    doc = await User.findOneAndUpdate(isObj ? { _id: key } : { $or: [{ uniqueId: key }, { specialId: key }] }, { $set: { verified: value } }, { new: true, projection: userCols }).lean();
    if (!doc) throw new VerifyError("No user with this ID.");
    name = doc.name;
  } else if (kind === "room") {
    doc = await VoiceRoom.findOneAndUpdate(isObj ? { _id: key } : { roomId: key }, { $set: { verified: value } }, { new: true, projection: "roomId name isActive verified" }).lean();
    if (!doc) throw new VerifyError("No room with this ID.");
    name = doc.name || doc.roomId;
    if (doc.isActive) await require("./voiceRoom.service").broadcastState(doc._id).catch(() => null);
  } else {
    let filter = isObj ? { _id: key } : null;
    if (!filter) {
      const u = await User.findOne({ $or: [{ uniqueId: key }, { specialId: key }] }).select("_id").lean();
      if (!u) throw new VerifyError("No coin seller with this ID.");
      filter = { userId: u._id };
    }
    doc = await CoinSeller.findOneAndUpdate(filter, { $set: { verified: value } }, { new: true }).populate("userId", "name uniqueId").lean();
    if (!doc) throw new VerifyError("This user is not a registered coin seller (add them in Coin Resellers first).");
    name = doc.name || doc.userId?.name || "";
  }
  return { kind, name, verified: value };
};

module.exports = { VerifyError, KINDS, DEFAULT_LABEL, list, counts, set };
