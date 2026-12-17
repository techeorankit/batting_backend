//User-to-user chat. You can message someone once you follow them; anyone who wrote to you can be
//answered. Messages are delivered live over socket.io (room "dm:<userId>") and kept for the history.
const mongoose = require("mongoose");

const User = require("../models/user.model");
const UserFollow = require("../models/userFollow.model");
const DirectMessage = require("../models/directMessage.model");
const DmThread = require("../models/dmThread.model");
const VoiceRoom = require("../models/voiceRoom.model");
const { notify } = require("./push.service");
const { cleanChatImage } = require("./chatImage");

class DmError extends Error {}

const MAX_TEXT = 500;
const USER_FIELDS = "_id name image uniqueId specialId gender displayRoles isOnline";

const keyOf = (a, b) => [String(a), String(b)].sort().join(":");
const dmRoom = (userId) => `dm:${userId}`;
const oid = (id) => new mongoose.Types.ObjectId(String(id));

/** Follow state between me and someone, and whether I may write to them. */
const relation = async (me, other) => {
  if (!mongoose.Types.ObjectId.isValid(other)) throw new DmError("Invalid user.");
  const [iFollow, followsMe, wroteToMe, otherUser] = await Promise.all([
    UserFollow.exists({ followerId: me, followingId: other }),
    UserFollow.exists({ followerId: other, followingId: me }),
    DirectMessage.exists({ key: keyOf(me, other), senderId: oid(other) }),
    User.findById(other).select("displayRoles").lean(),
  ]);
  //coin sellers can be messaged without following (buyers contact them to purchase coins)
  const isSeller = (otherUser?.displayRoles || []).some((r) => r === "coin_seller" || r === "super_coin_seller");
  return { isFollowing: Boolean(iFollow), followsMe: Boolean(followsMe), isSeller, canMessage: String(me) !== String(other) && Boolean(iFollow || wroteToMe || isSeller) };
};

const toJson = (m) => ({ _id: m._id, senderId: m.senderId, receiverId: m.receiverId, text: m.text || "", image: m.image || "", clientId: m.clientId || "", readAt: m.readAt, createdAt: m.createdAt });

const PHOTO_LABEL = "📷 Photo";

/** Stores and delivers one message (text, a photo, or both); a resend with the same clientId returns the stored one. */
const send = async ({ senderId, receiverId, text, image = "", clientId = "" }) => {
  const body = String(text || "").replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim().slice(0, MAX_TEXT);
  const photo = cleanChatImage(image);
  if (image && !photo) throw new DmError("This photo cannot be sent.");
  if (!body && !photo) throw new DmError("Write a message.");
  const preview = body || PHOTO_LABEL;
  if (!mongoose.Types.ObjectId.isValid(receiverId)) throw new DmError("Invalid user.");
  if (String(senderId) === String(receiverId)) throw new DmError("You cannot message yourself.");
  const cid = String(clientId || "").slice(0, 64);

  const [sender, receiver] = await Promise.all([
    User.findById(senderId).select("_id name isBlock").lean(),
    User.findById(receiverId).select("_id isBlock").lean(),
  ]);
  if (!sender || sender.isBlock) throw new DmError("You are not allowed to send messages.");
  if (!receiver || receiver.isBlock) throw new DmError("This user is not available.");
  if (!(await relation(senderId, receiverId)).canMessage) throw new DmError("Follow this user to send a message.");

  const key = keyOf(senderId, receiverId);
  let msg;
  try {
    msg = await DirectMessage.create({ key, senderId, receiverId, text: body, image: photo, clientId: cid });
  } catch (error) {
    if (error?.code === 11000 && cid) return { duplicate: true, message: toJson(await DirectMessage.findOne({ senderId, clientId: cid }).lean()) };
    throw error;
  }
  await DmThread.updateOne(
    { key },
    {
      $set: { users: [oid(senderId), oid(receiverId)], lastText: preview, lastSenderId: senderId, lastAt: msg.createdAt },
      $inc: { [`unread.${receiverId}`]: 1 },
    },
    { upsert: true },
  );

  const json = toJson(msg.toObject());
  if (global.io) {
    io.in(dmRoom(receiverId)).emit("dmMessage", { message: json, from: { _id: sender._id, name: sender.name } });
    io.in(dmRoom(senderId)).emit("dmMessage", { message: json }); //the sender's other devices
  }
  notify(receiverId, { title: sender.name || "New message", body: preview.slice(0, 120), type: "DM", extra: { userId: String(senderId) } });
  return { duplicate: false, message: json };
};

/** Newest first; pass `before` (a message date) to load older ones. */
const history = async ({ me, other, before, limit = 30 }) => {
  if (!mongoose.Types.ObjectId.isValid(other)) throw new DmError("Invalid user.");
  const filter = { key: keyOf(me, other) };
  const b = before ? new Date(before) : null;
  if (b && !Number.isNaN(b.getTime())) filter.createdAt = { $lt: b };
  const rows = await DirectMessage.find(filter).sort({ createdAt: -1 }).limit(Math.min(50, Math.max(1, Number(limit) || 30))).lean();
  const [user, rel] = await Promise.all([User.findById(other).select(USER_FIELDS).lean(), relation(me, other)]);
  return { user, ...rel, messages: rows.map(toJson) };
};

/** Marks everything from `other` as read and tells their devices (read receipts). */
const markRead = async ({ me, other }) => {
  if (!mongoose.Types.ObjectId.isValid(other)) throw new DmError("Invalid user.");
  const key = keyOf(me, other);
  const now = new Date();
  const res = await DirectMessage.updateMany({ key, receiverId: me, readAt: null }, { $set: { readAt: now } });
  await DmThread.updateOne({ key }, { $set: { [`unread.${me}`]: 0 } });
  if (res.modifiedCount && global.io) io.in(dmRoom(other)).emit("dmRead", { by: String(me), at: now });
  return { read: res.modifiedCount };
};

const threads = async ({ me, limit = 50 }) => {
  const rows = await DmThread.find({ users: oid(me) }).sort({ lastAt: -1 }).limit(limit).lean();
  const others = rows.map((t) => t.users.find((u) => String(u) !== String(me))).filter(Boolean);
  const demoUsers = await VoiceRoom.distinct("demoCast.userId", { isDemo: true });
  const demoIds = new Set(demoUsers.map(String));
  const users = await User.find({ _id: { $in: others }, isBlock: false }).select(USER_FIELDS).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  const list = rows
    .map((t) => {
      const other = t.users.find((u) => String(u) !== String(me));
      const user = byId.get(String(other));
      return user && !demoIds.has(String(user._id)) ? { user, lastText: t.lastText, lastAt: t.lastAt, lastFromMe: String(t.lastSenderId) === String(me), unread: (t.unread && t.unread[String(me)]) || 0 } : null;
    })
    .filter(Boolean);
  return { threads: list, unread: list.reduce((s, t) => s + t.unread, 0) };
};

module.exports = { DmError, dmRoom, keyOf, relation, send, history, markRead, threads };
