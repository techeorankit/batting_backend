//Admin Room list: search rooms, ban / hide / pin / recommend, revise details, mic positions, gift history, clear chat.
const mongoose = require("mongoose");

const VoiceRoom = require("../models/voiceRoom.model");
const User = require("../models/user.model");
const History = require("../models/history.model");
const svc = require("./voiceRoom.service");
const roomCountries = require("./roomCountry.service");
const { HISTORY_TYPE, VOICE_ROOM_SEAT_COUNTS } = require("../types/constant");

class RoomAdminError extends Error {}

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MAX_TEXT = { name: 40, announcement: 300, welcomeMessage: 150, category: 20 };
const OWNER_FIELDS = "_id name image uniqueId specialId";

//midnight in India (the app's day for "charm of the day")
const todayStart = () => {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - 5.5 * 3600 * 1000);
};

const findRoom = async (id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw new RoomAdminError("Invalid room.");
  const room = await VoiceRoom.findById(id);
  if (!room) throw new RoomAdminError("Room not found.");
  return room;
};

const rowOf = (room, charm) => {
  const { ownerId, passwordHash, seats, demoCast, ...rest } = room;
  return {
    ...rest,
    owner: ownerId && typeof ownerId === "object" ? ownerId : null,
    occupiedSeats: (seats || []).filter((s) => s.userId).length,
    lockedSeats: (seats || []).filter((s) => s.isLocked).map((s) => s.index),
    charmToday: charm || 0,
  };
};

/** Filters: name, tag (category), roomId, hide (yes|no), recommended, pinned, ownerDream, status (live|banned). */
const list = async (q = {}) => {
  const start = Math.max(1, parseInt(q.start, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(q.limit, 10) || 10));
  const and = [];
  if (clean(q.name, 40)) and.push({ name: { $regex: escape(clean(q.name, 40)), $options: "i" } });
  if (clean(q.tag, 20)) and.push({ category: clean(q.tag, 20).toLowerCase() });
  if (clean(q.roomId, 20)) and.push({ roomId: clean(q.roomId, 20) });
  if (clean(q.country, 40)) and.push(await roomCountries.filterFor(q.country)); //a country, or "global"
  if (q.hide === "yes") and.push({ isHidden: true });
  if (q.hide === "no") and.push({ isHidden: { $ne: true } });
  if (q.recommended === "true") and.push({ isRecommended: true });
  if (q.pinned === "true") and.push({ isPinned: true });
  if (q.status === "live") and.push({ isActive: true, isSuspended: false, participantCount: { $gt: 0 } });
  if (q.status === "banned") and.push({ isSuspended: true });
  if (clean(q.ownerDream, 20)) {
    const id = clean(q.ownerDream, 20);
    const owners = await User.find({ $or: [{ uniqueId: id }, { specialId: id }] }).select("_id").lean();
    and.push({ ownerId: { $in: owners.map((o) => o._id) } });
  }
  const filter = and.length ? { $and: and } : {};
  const [rooms, total] = await Promise.all([
    VoiceRoom.find(filter).sort({ isPinned: -1, pinnedAt: -1, participantCount: -1, updatedAt: -1 }).skip((start - 1) * limit).limit(limit).populate("ownerId", OWNER_FIELDS).lean(),
    VoiceRoom.countDocuments(filter),
  ]);
  const charm = await History.aggregate([
    { $match: { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, voiceRoomId: { $in: rooms.map((r) => r._id) }, createdAt: { $gte: todayStart() } } },
    { $group: { _id: "$voiceRoomId", coins: { $sum: "$userCoin" } } },
  ]);
  const byRoom = new Map(charm.map((c) => [String(c._id), c.coins]));
  return { total, tags: await VoiceRoom.distinct("category"), countries: await roomCountries.countries(), rows: rooms.map((r) => rowOf(r, byRoom.get(String(r._id)))) };
};

/** Ban (suspend) / hide / pin / recommend switches. */
const setFlag = async ({ id, flag, value }) => {
  const room = await findRoom(id);
  const on = value === true || value === "true";
  if (flag === "isSuspended") {
    room.isSuspended = on;
    await room.save();
    if (on) await svc.closeRoom(room._id, "This room was banned by the admin.");
  } else if (flag === "isHidden" || flag === "isRecommended") {
    room[flag] = on;
    await room.save();
  } else if (flag === "isPinned") {
    room.isPinned = on;
    room.pinnedAt = on ? new Date() : null;
    await room.save();
  } else {
    throw new RoomAdminError("Unknown setting.");
  }
  return { _id: room._id, [flag]: room[flag] };
};

/** Revise: name, tag, announcement, welcome message, cover removal and password set / remove. */
const revise = async ({ id, fields = {} }) => {
  const room = await VoiceRoom.findById(mongoose.Types.ObjectId.isValid(id) ? id : null).select("+passwordHash");
  if (!room) throw new RoomAdminError("Room not found.");
  if (fields.name !== undefined) {
    const name = clean(fields.name, MAX_TEXT.name);
    if (!name) throw new RoomAdminError("Room name cannot be empty.");
    room.name = name;
  }
  if (fields.category !== undefined) room.category = clean(fields.category, MAX_TEXT.category).toLowerCase() || room.category;
  //Global ("" / "global") or a country name; the room then shows under that country tab in the app
  if (fields.country !== undefined) room.country = roomCountries.roomCountryValue(fields.country);
  if (fields.announcement !== undefined) room.announcement = clean(fields.announcement, MAX_TEXT.announcement);
  if (fields.welcomeMessage !== undefined) room.welcomeMessage = clean(fields.welcomeMessage, MAX_TEXT.welcomeMessage);
  if (fields.removeCover === true || fields.removeCover === "true") room.coverImage = "";
  if (fields.removePassword === true || fields.removePassword === "true") {
    room.passwordHash = "";
    room.isPasswordProtected = false;
  } else if (fields.password) {
    const pw = String(fields.password);
    if (!/^\d{4,8}$/.test(pw)) throw new RoomAdminError("The password must be 4 to 8 digits.");
    room.passwordHash = svc.hashPassword(pw);
    room.isPasswordProtected = true;
  }
  await room.save();
  if (room.isActive) await svc.broadcastState(room._id);
  const fresh = await VoiceRoom.findById(room._id).populate("ownerId", OWNER_FIELDS).lean();
  return rowOf(fresh);
};

/** Microphone positions: number of seats, which seats are locked, free / apply-to-speak. */
const micSettings = async ({ id, seatCount, lockedSeats, micMode }) => {
  const room = await findRoom(id);
  if (seatCount !== undefined && Number(seatCount) !== room.seatCount) {
    const n = Number(seatCount);
    if (!VOICE_ROOM_SEAT_COUNTS.includes(n)) throw new RoomAdminError(`Seats must be one of ${VOICE_ROOM_SEAT_COUNTS.join(", ")}.`);
    if (room.mode === "video") throw new RoomAdminError("A video live has a fixed layout.");
    room.seats = svc.resizeSeats(room.seats, n);
    room.seatCount = n;
  }
  if (Array.isArray(lockedSeats)) {
    const locked = new Set(lockedSeats.map(Number));
    if (room.mode === "video") locked.delete(0); //the broadcaster's seat
    for (const seat of room.seats) {
      //a seat with someone on it stays open; the admin can clear it from the app as a moderator
      seat.isLocked = locked.has(seat.index) && !seat.userId;
    }
  }
  if (micMode !== undefined) room.micMode = micMode === "apply" ? "apply" : "free";
  room.markModified("seats");
  await room.save();
  if (room.isActive) await svc.broadcastState(room._id);
  return { seatCount: room.seatCount, micMode: room.micMode, seats: room.seats.map((s) => ({ index: s.index, isLocked: s.isLocked, occupied: Boolean(s.userId) })) };
};

const seatsOf = async (id) => {
  const room = await VoiceRoom.findById(mongoose.Types.ObjectId.isValid(id) ? id : null).select("seatCount micMode mode seats").populate("seats.userId", OWNER_FIELDS).lean();
  if (!room) throw new RoomAdminError("Room not found.");
  return {
    seatCount: room.seatCount,
    micMode: room.micMode,
    mode: room.mode,
    seatCounts: VOICE_ROOM_SEAT_COUNTS,
    seats: room.seats.map((s) => ({ index: s.index, isLocked: s.isLocked, user: s.userId || null })),
  };
};

/** Gifts sent in the room, newest first. */
const giftHistory = async ({ id, start = 1, limit = 20 }) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw new RoomAdminError("Invalid room.");
  const page = Math.max(1, parseInt(start, 10) || 1);
  const size = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const q = { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, voiceRoomId: new mongoose.Types.ObjectId(id) };
  const [rows, total, sum] = await Promise.all([
    History.find(q).sort({ createdAt: -1 }).skip((page - 1) * size).limit(size).populate("userId", OWNER_FIELDS).populate("receiverUserId", OWNER_FIELDS).lean(),
    History.countDocuments(q),
    History.aggregate([{ $match: q }, { $group: { _id: null, coins: { $sum: "$userCoin" } } }]),
  ]);
  return {
    total,
    totalCoins: sum[0]?.coins || 0,
    rows: rows.map((h) => ({
      _id: h._id,
      sender: h.userId,
      receiver: h.receiverUserId,
      giftImage: h.giftImage,
      giftCount: h.giftCount,
      giftCoin: h.giftCoin,
      coins: h.userCoin,
      createdAt: h.createdAt,
    })),
  };
};

/** Clears the public chat on every phone in the room (chat is not stored on the server). */
const clearChat = async ({ id }) => {
  const room = await findRoom(id);
  global.io?.in(svc.socketRoom(room._id)).emit("voiceRoomChatCleared", { by: "admin", at: Date.now() });
  return { _id: room._id, listeners: room.participantCount || 0 };
};

module.exports = { RoomAdminError, list, setFlag, revise, micSettings, seatsOf, giftHistory, clearChat, todayStart };
