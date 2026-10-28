//Party-room extras: themes, stickers, contribution ranking, user management lists, friend invites,
//lucky bags (coins split at random), quick games (dice / rock-paper-scissors / lucky number) and mic PK.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const mongoose = require("mongoose");

const VoiceRoom = require("../models/voiceRoom.model");
const VoiceRoomMember = require("../models/voiceRoomMember.model");
const LuckyBag = require("../models/luckyBag.model");
const History = require("../models/history.model");
const User = require("../models/user.model");
const UserFollow = require("../models/userFollow.model");
const coin = require("./coin.service");
const svc = require("./voiceRoom.service");
const { notify } = require("./push.service");
const { getConfig, updateConfig } = require("./royalConfig");
const { HISTORY_TYPE } = require("../types/constant");

class RoomError extends Error {}

const ROOT = path.join(__dirname, "..");
const USER_FIELDS = "_id name image uniqueId specialId gender displayRoles";

// ───────── themes ─────────
const THEME_SOURCE = path.join(ROOT, "scripts", "seed-assets", "themes");
const STICKER_SOURCE = path.join(ROOT, "scripts", "seed-assets", "stickers");

const copyDir = (from, to) => {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from)) {
    const target = path.join(to, f);
    if (!fs.existsSync(target) || fs.statSync(target).size !== fs.statSync(path.join(from, f)).size) fs.copyFileSync(path.join(from, f), target);
  }
};

/** Start-up: publish the bundled theme and sticker art and create the default theme list once. */
const ensureDefaults = async () => {
  copyDir(THEME_SOURCE, path.join(ROOT, "storage", "themes"));
  copyDir(STICKER_SOURCE, path.join(ROOT, "storage", "stickers"));
  const config = await getConfig();
  if ((config.roomThemes || []).length) return;
  const manifestFile = path.join(THEME_SOURCE, "manifest.json");
  if (!fs.existsSync(manifestFile)) return;
  const themes = JSON.parse(fs.readFileSync(manifestFile, "utf8")).map((t) => ({ key: t.key, name: t.name, image: `storage/themes/${t.file}`, isActive: true }));
  await updateConfig({ roomThemes: themes });
  console.log(`Default room themes created: ${themes.length}`);
};

const themes = async () => {
  const cfg = await getConfig();
  const def = require("./roomTheme.service").defaultOf(cfg);
  return (cfg.roomThemes || []).filter((t) => t.isActive !== false).map(({ key, name, image }) => ({ key, name, image, isDefault: key === def?.key }));
};

let stickerCache = null;
const stickers = () => {
  if (!stickerCache) {
    const file = path.join(STICKER_SOURCE, "manifest.json");
    const m = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { ordinary: [], cp: [] };
    const map = (list) => (list || []).map((s) => ({ id: s.id, url: `storage/stickers/${s.file}` }));
    stickerCache = { ordinary: map(m.ordinary), cp: map(m.cp) };
  }
  return stickerCache;
};
const stickerById = (id) => [...stickers().ordinary, ...stickers().cp].find((s) => s.id === id) || null;

// ───────── contribution ─────────
const contribution = async ({ roomObjectId, period = "today" }) => {
  const since = period === "week" ? new Date(Date.now() - 7 * 24 * 3600 * 1000) : new Date(new Date().setHours(0, 0, 0, 0));
  const rows = await History.aggregate([
    { $match: { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, voiceRoomId: new mongoose.Types.ObjectId(String(roomObjectId)), createdAt: { $gte: since } } },
    { $group: { _id: "$userId", coins: { $sum: "$userCoin" } } },
    { $sort: { coins: -1 } },
    { $limit: 50 },
  ]);
  const users = await User.find({ _id: { $in: rows.map((r) => r._id) } }).select(USER_FIELDS).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  const list = rows.filter((r) => byId.get(String(r._id))).map((r, i) => ({ rank: i + 1, user: byId.get(String(r._id)), coins: r.coins }));
  return { period, total: list.reduce((s, r) => s + r.coins, 0), list };
};

// ───────── user management ─────────
const moderated = async (roomId, userId, { ownerOnly = false } = {}) => {
  const room = await svc.findRoom(roomId);
  if (!room) throw new RoomError("Room not found.");
  const role = svc.roleOf(room, userId);
  if (ownerOnly ? role !== "owner" : role === "member") throw new RoomError(ownerOnly ? "Only the owner can do this." : "Only the owner or admins can do this.");
  return { room, role };
};

const userLists = async ({ roomId, userId }) => {
  const { room } = await moderated(roomId, userId);
  const load = (ids) => User.find({ _id: { $in: ids || [] } }).select(USER_FIELDS).lean();
  const [admins, banned, muted] = await Promise.all([load(room.admins), load(room.bannedUserIds), load(room.mutedUserIds)]);
  return { maxAdmins: 20, admins, banned, muted };
};

/** action: unban | mute | unmute */
const manageUser = async ({ roomId, userId, targetUserId, action }) => {
  if (!mongoose.Types.ObjectId.isValid(targetUserId)) throw new RoomError("Invalid user.");
  const { room } = await moderated(roomId, userId);
  if (String(targetUserId) === String(room.ownerId)) throw new RoomError("The owner cannot be changed.");
  const target = new mongoose.Types.ObjectId(String(targetUserId));
  if (action === "unban") await VoiceRoom.updateOne({ _id: room._id }, { $pull: { bannedUserIds: target } });
  else if (action === "mute") await VoiceRoom.updateOne({ _id: room._id }, { $addToSet: { mutedUserIds: target } });
  else if (action === "unmute") await VoiceRoom.updateOne({ _id: room._id }, { $pull: { mutedUserIds: target } });
  else throw new RoomError("Unknown action.");
  await svc.broadcastState(room._id);
  return userLists({ roomId: room._id, userId });
};

const isMuted = async (roomObjectId, userId) => Boolean(await VoiceRoom.exists({ _id: roomObjectId, mutedUserIds: userId }));

// ───────── invites ─────────
//invite people the user follows (max 30 per call) to the room
const invite = async ({ roomId, userId, userIds }) => {
  const room = await svc.findRoom(roomId);
  if (!room || !room.isActive) throw new RoomError("This room is not available.");
  const wanted = (Array.isArray(userIds) ? userIds : []).filter((id) => mongoose.Types.ObjectId.isValid(id)).slice(0, 30);
  if (!wanted.length) throw new RoomError("Choose who to invite.");
  const allowed = await UserFollow.find({ followerId: userId, followingId: { $in: wanted } }).select("followingId").lean();
  const me = await User.findById(userId).select("name").lean();
  for (const f of allowed) notify(f.followingId, { title: `${me?.name || "A friend"} invites you`, body: `Join "${room.name}" now`, type: "USER_LIVE", extra: { roomId: String(room._id) } });
  return { invited: allowed.length };
};

// ───────── lucky bag ─────────
const BAG_MINUTES = 5;

//random split that adds up to total, every share at least 1 coin
const split = (total, count) => {
  const cuts = new Set();
  while (cuts.size < count - 1) cuts.add(1 + crypto.randomInt(total - 1));
  const points = [0, ...[...cuts].sort((a, b) => a - b), total];
  return points.slice(1).map((p, i) => p - points[i]);
};

const sendLuckyBag = async ({ roomId, userId, total, count, requestId }) => {
  const coins = Math.floor(Number(total));
  const n = Math.floor(Number(count));
  if (!Number.isFinite(coins) || coins < 100 || coins > 1000000) throw new RoomError("A lucky bag holds 100 to 1,000,000 coins.");
  if (!Number.isFinite(n) || n < 1 || n > 50 || n > coins) throw new RoomError("Choose 1 to 50 shares.");
  const room = await svc.findRoom(roomId);
  if (!room || !room.isActive) throw new RoomError("This room is not available.");
  if (!(await VoiceRoomMember.exists({ roomId: room._id, userId }))) throw new RoomError("Join the room first.");
  let paid;
  try {
    paid = await coin.spend({ userId, amount: coins, requestId, type: HISTORY_TYPE.LUCKY_BAG_SEND, fields: { voiceRoomId: room._id } });
  } catch (error) {
    if (error instanceof coin.CoinError) throw new RoomError(error.message);
    throw error;
  }
  if (paid.duplicate) return { duplicate: true };
  const bag = await LuckyBag.create({ roomId: room._id, senderId: userId, total: coins, count: n, amounts: split(coins, n), expiresAt: new Date(Date.now() + BAG_MINUTES * 60000) });
  const sender = await User.findById(userId).select(USER_FIELDS).lean();
  io.in(svc.socketRoom(room._id)).emit("voiceRoomLuckyBag", { bagId: String(bag._id), sender, total: coins, count: n, expiresAt: bag.expiresAt });
  return { duplicate: false, bagId: bag._id, coin: paid.coin };
};

const grabLuckyBag = async ({ bagId, userId }) => {
  if (!mongoose.Types.ObjectId.isValid(bagId)) throw new RoomError("Invalid lucky bag.");
  const me = new mongoose.Types.ObjectId(String(userId));
  const bagRoom = await LuckyBag.findById(bagId).select("roomId").lean();
  if (!bagRoom) throw new RoomError("Lucky bag not found.");
  //only people in the room can grab
  if (!(await VoiceRoomMember.exists({ roomId: bagRoom.roomId, userId }))) throw new RoomError("Join the room first.");
  //atomically take the first share; new:false returns the share that was taken
  const before = await LuckyBag.findOneAndUpdate(
    { _id: bagId, expiresAt: { $gt: new Date() }, grabberIds: { $ne: me }, "amounts.0": { $exists: true } },
    { $pop: { amounts: -1 }, $addToSet: { grabberIds: me } },
    { new: false },
  ).lean();
  if (!before) {
    const bag = await LuckyBag.findById(bagId).select("grabberIds expiresAt amounts").lean();
    if (!bag) throw new RoomError("Lucky bag not found.");
    if (bag.grabberIds.some((g) => String(g) === String(userId))) throw new RoomError("You already opened this lucky bag.");
    throw new RoomError(bag.expiresAt <= new Date() ? "This lucky bag has expired." : "All coins are gone. Better luck next time!");
  }
  const coins = before.amounts[0];
  await LuckyBag.updateOne({ _id: bagId }, { $push: { grabs: { userId: me, coins, at: new Date() } } });
  const res = await coin.credit({ userId, amount: coins, requestId: `bag-${bagId}`, type: HISTORY_TYPE.LUCKY_BAG_GRAB, fields: { voiceRoomId: before.roomId } });
  const user = await User.findById(userId).select(USER_FIELDS).lean();
  io.in(svc.socketRoom(before.roomId)).emit("voiceRoomMessage", { type: "system", text: `${user?.name || "Someone"} grabbed ${coins} coins from the lucky bag 🧧`, at: Date.now() });
  return { coins, coin: res.coin, left: before.amounts.length - 1 };
};

//returns unclaimed coins of expired bags to their senders (cron)
const refundExpiredBags = async () => {
  const bags = await LuckyBag.find({ expiresAt: { $lte: new Date() }, refundedAt: null }).limit(100).lean();
  for (const bag of bags) {
    const claimed = await LuckyBag.findOneAndUpdate({ _id: bag._id, refundedAt: null }, { $set: { refundedAt: new Date(), amounts: [] } }, { new: false }).lean();
    if (!claimed) continue;
    const left = (claimed.amounts || []).reduce((s, a) => s + a, 0);
    if (left > 0) await coin.credit({ userId: bag.senderId, amount: left, requestId: `bag-refund-${bag._id}`, type: HISTORY_TYPE.LUCKY_BAG_REFUND, fields: { voiceRoomId: bag.roomId } });
  }
  return bags.length;
};

// ───────── quick games ─────────
const RPS = ["rock", "paper", "scissors"];
//server-side results so nobody can fake a roll
const playGame = ({ game, pick }) => {
  if (game === "dice") return { game, result: 1 + crypto.randomInt(6) };
  if (game === "number") return { game, result: crypto.randomInt(100) };
  if (game === "rps") {
    const mine = RPS.includes(pick) ? pick : RPS[crypto.randomInt(3)];
    const house = RPS[crypto.randomInt(3)];
    const outcome = mine === house ? "draw" : (RPS.indexOf(mine) - RPS.indexOf(house) + 3) % 3 === 1 ? "win" : "lose";
    return { game, result: mine, house, outcome };
  }
  throw new RoomError("Unknown game.");
};

// ───────── mic PK ─────────
const pkTimers = new Map();

const pkState = (room) =>
  room?.pk?.endsAt && new Date(room.pk.endsAt) > new Date()
    ? { aUserId: String(room.pk.aUserId), bUserId: String(room.pk.bUserId), aScore: room.pk.aScore || 0, bScore: room.pk.bScore || 0, endsAt: room.pk.endsAt }
    : null;

const finishPk = async (roomObjectId) => {
  clearTimeout(pkTimers.get(String(roomObjectId)));
  pkTimers.delete(String(roomObjectId));
  const before = await VoiceRoom.findOneAndUpdate({ _id: roomObjectId, "pk.endsAt": { $ne: null } }, { $set: { "pk.endsAt": null } }, { new: false }).lean();
  if (!before?.pk?.aUserId) return;
  const { aUserId, bUserId, aScore, bScore } = before.pk;
  const winner = aScore === bScore ? null : String(aScore > bScore ? aUserId : bUserId);
  io.in(svc.socketRoom(roomObjectId)).emit("voiceRoomPkEnd", { aUserId: String(aUserId), bUserId: String(bUserId), aScore, bScore, winner });
  await svc.broadcastState(roomObjectId);
};

const startPk = async ({ room, aUserId, bUserId, minutes }) => {
  const mins = Math.min(10, Math.max(1, Math.floor(Number(minutes) || 3)));
  if (pkState(room)) throw new RoomError("A PK is already running.");
  const seated = (id) => room.seats.some((s) => s.userId && String(s.userId) === String(id));
  if (!mongoose.Types.ObjectId.isValid(aUserId) || !mongoose.Types.ObjectId.isValid(bUserId) || String(aUserId) === String(bUserId)) throw new RoomError("Choose two different people.");
  if (!seated(aUserId) || !seated(bUserId)) throw new RoomError("Both must be on a mic.");
  const endsAt = new Date(Date.now() + mins * 60000);
  await VoiceRoom.updateOne({ _id: room._id }, { $set: { pk: { aUserId, bUserId, aScore: 0, bScore: 0, endsAt } } });
  clearTimeout(pkTimers.get(String(room._id)));
  pkTimers.set(String(room._id), setTimeout(() => finishPk(room._id).catch((e) => console.error("pk finish", e?.message)), mins * 60000).unref());
  await svc.broadcastState(room._id);
  return endsAt;
};

//gifts to a PK side raise that side's score (called after a paid voice-room gift)
const addPkScore = async (roomObjectId, receiverId, coins) => {
  const now = new Date();
  await VoiceRoom.updateOne({ _id: roomObjectId, "pk.endsAt": { $gt: now }, "pk.aUserId": receiverId }, { $inc: { "pk.aScore": coins } });
  await VoiceRoom.updateOne({ _id: roomObjectId, "pk.endsAt": { $gt: now }, "pk.bUserId": receiverId }, { $inc: { "pk.bScore": coins } });
};

module.exports = {
  RoomError,
  ensureDefaults,
  themes,
  stickers,
  stickerById,
  contribution,
  userLists,
  manageUser,
  isMuted,
  invite,
  sendLuckyBag,
  grabLuckyBag,
  refundExpiredBags,
  split,
  playGame,
  pkState,
  startPk,
  finishPk,
  addPkScore,
};
