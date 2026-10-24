const mongoose = require("mongoose");

const CpRelation = require("../models/cpRelation.model");
const User = require("../models/user.model");
const coin = require("./coin.service");
const { HISTORY_TYPE } = require("../types/constant");

const { notify } = require("./push.service");

class CpError extends Error {}
const nameOf = async (userId) => (await User.findById(userId).select("name").lean())?.name || "Someone";


const USER_FIELDS = "_id name image uniqueId specialId gender displayRoles";
const { getConfig } = require("./royalConfig");

const inviteCost = async () => Math.max(0, Number((await getConfig()).cpInviteCoins || 0));

const activeOf = (userId) => CpRelation.findOne({ status: "active", $or: [{ inviterId: userId }, { inviteeId: userId }] }).lean();

const invite = async ({ userId, targetId, requestId }) => {
  if (!mongoose.Types.ObjectId.isValid(targetId)) throw new CpError("Invalid user.");
  if (String(userId) === String(targetId)) throw new CpError("You cannot invite yourself.");
  if (!(await User.exists({ _id: targetId, isBlock: false }))) throw new CpError("User not found.");
  if (await activeOf(userId)) throw new CpError("You already have a CP. End it first.");
  if (await activeOf(targetId)) throw new CpError("This user already has a CP.");
  if (await CpRelation.exists({ inviterId: userId, inviteeId: targetId, status: "pending" })) throw new CpError("Invitation already sent.");

  const cost = await inviteCost();
  if (cost > 0) {
    try {
      const paid = await coin.spend({ userId, amount: cost, requestId, type: HISTORY_TYPE.CP_INVITE, fields: { receiverUserId: targetId } });
      if (paid.duplicate) throw new CpError("This request was already processed.");
    } catch (error) {
      if (error instanceof coin.CoinError) throw new CpError(error.message);
      throw error;
    }
  }
  const rel = await CpRelation.create({ inviterId: userId, inviteeId: targetId });
  notify(targetId, { title: "💞 CP invitation", body: `${await nameOf(userId)} wants to be your CP`, type: "CP" });
  return rel;
};

const respond = async ({ userId, relationId, accept }) => {
  if (!mongoose.Types.ObjectId.isValid(relationId)) throw new CpError("Invalid invitation.");
  const rel = await CpRelation.findOne({ _id: relationId, inviteeId: userId, status: "pending" }).lean();
  if (!rel) throw new CpError("Invitation not found.");

  if (!accept) {
    await CpRelation.updateOne({ _id: rel._id }, { $set: { status: "rejected" } });
    notify(rel.inviterId, { title: "CP invitation", body: `${await nameOf(userId)} declined your CP invitation.`, type: "CP" });
    return { accepted: false };
  }
  if ((await activeOf(userId)) || (await activeOf(rel.inviterId))) throw new CpError("One of you already has a CP.");

  //conditional on still pending so a double tap cannot create two couples
  const res = await CpRelation.updateOne({ _id: rel._id, status: "pending" }, { $set: { status: "active", startedAt: new Date() } });
  if (res.modifiedCount !== 1) throw new CpError("Invitation not found.");
  await Promise.all([
    User.updateOne({ _id: rel.inviterId }, { $set: { cpPartnerId: rel.inviteeId } }),
    User.updateOne({ _id: rel.inviteeId }, { $set: { cpPartnerId: rel.inviterId } }),
    CpRelation.updateMany({ status: "pending", $or: [{ inviterId: { $in: [rel.inviterId, rel.inviteeId] } }, { inviteeId: { $in: [rel.inviterId, rel.inviteeId] } }] }, { $set: { status: "cancelled" } }),
  ]);
  notify(rel.inviterId, { title: "💞 You have a CP!", body: `${await nameOf(userId)} accepted your CP invitation.`, type: "CP" });
  return { accepted: true };
};

const end = async ({ userId }) => {
  const rel = await activeOf(userId);
  if (!rel) throw new CpError("You do not have a CP.");
  await Promise.all([
    CpRelation.updateOne({ _id: rel._id }, { $set: { status: "ended", endedAt: new Date() } }),
    User.updateMany({ _id: { $in: [rel.inviterId, rel.inviteeId] } }, { $set: { cpPartnerId: null } }),
  ]);
};

const mine = async (userId) => {
  const [active, incoming, outgoing] = await Promise.all([
    CpRelation.findOne({ status: "active", $or: [{ inviterId: userId }, { inviteeId: userId }] }).populate("inviterId", USER_FIELDS).populate("inviteeId", USER_FIELDS).lean(),
    CpRelation.find({ inviteeId: userId, status: "pending" }).sort({ createdAt: -1 }).populate("inviterId", USER_FIELDS).lean(),
    CpRelation.find({ inviterId: userId, status: "pending" }).sort({ createdAt: -1 }).populate("inviteeId", USER_FIELDS).lean(),
  ]);
  return {
    active: active ? { _id: active._id, points: active.points, startedAt: active.startedAt, partner: String(active.inviterId._id) === String(userId) ? active.inviteeId : active.inviterId } : null,
    incoming: incoming.map((r) => ({ _id: r._id, from: r.inviterId, createdAt: r.createdAt })),
    outgoing: outgoing.map((r) => ({ _id: r._id, to: r.inviteeId, createdAt: r.createdAt })),
  };
};

const ranking = async (limit = 20) => {
  const rows = await CpRelation.find({ status: "active" }).sort({ points: -1 }).limit(limit).populate("inviterId", USER_FIELDS).populate("inviteeId", USER_FIELDS).lean();
  return rows.filter((r) => r.inviterId && r.inviteeId).map((r) => ({ _id: r._id, points: r.points, startedAt: r.startedAt, users: [r.inviterId, r.inviteeId] }));
};

//voice-room gifts between the two partners raise their CP points
const addPoints = async (senderId, receiverId, coins) => {
  if (coins <= 0) return;
  await CpRelation.updateOne(
    { status: "active", $or: [{ inviterId: senderId, inviteeId: receiverId }, { inviterId: receiverId, inviteeId: senderId }] },
    { $inc: { points: coins } },
  );
};

module.exports = { CpError, invite, respond, end, mine, ranking, addPoints, activeOf };
