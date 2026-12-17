const crypto = require("crypto");
const mongoose = require("mongoose");
const { RtcTokenBuilder, RtcRole } = require("agora-access-token");

const VoiceRoom = require("../models/voiceRoom.model");
const VoiceRoomMember = require("../models/voiceRoomMember.model");
const User = require("../models/user.model");
const Host = require("../models/host.model");
const Agency = require("../models/agency.model");
const Gift = require("../models/gift.model");
const History = require("../models/history.model");
const generateHistoryUniqueId = require("./generateHistoryUniqueId");

const { VOICE_ROOM_ROLE, HISTORY_TYPE } = require("../types/constant");

const TOKEN_TTL_SECONDS = 24 * 3600;
const USER_PUBLIC_FIELDS = "_id name image uniqueId specialId gender country countryFlagImage isVip isHost wealth charm displayRoles equipped svipLevel nobilityLevel nobilityName perks verified";

//what other people see of a user in room events (entry effect, vehicle, nameplate, bubble)
const publicLook = (u) => ({
  _id: u._id,
  name: u.name,
  image: u.image,
  uniqueId: u.uniqueId || "",
  specialId: u.specialId || "",
  perks: u.perks || [],
  nobilityName: u.nobilityName || "",
  svipLevel: u.svipLevel || 0,
  displayRoles: u.displayRoles || [],
  entry: u.equipped?.entry?.image ? u.equipped.entry : null,
  vehicle: u.equipped?.vehicle?.image ? u.equipped.vehicle : null,
  bubble: u.equipped?.bubble?.image ? u.equipped.bubble : null,
});

const socketRoom = (roomObjectId) => `voice:${roomObjectId}`;
const moderatorSocketRoom = (roomObjectId) => `voice:${roomObjectId}:mods`;

//Agora RTC token; empty when the project runs without an app certificate (App ID only mode)
const buildRtcToken = (channel, agoraUid, isPublisher) => {
  if (!settingJSON?.agoraAppId || !settingJSON?.agoraAppCertificate) return "";
  const expireAt = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  return RtcTokenBuilder.buildTokenWithUid(
    settingJSON.agoraAppId,
    settingJSON.agoraAppCertificate,
    channel,
    agoraUid,
    isPublisher ? RtcRole.PUBLISHER : RtcRole.SUBSCRIBER,
    expireAt,
  );
};

const randomAgoraUid = () => crypto.randomInt(100000, 2147483647);

const hashPassword = (password) => {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), salt, 32).toString("hex");
  return `${salt}:${hash}`;
};

const verifyPassword = (password, stored) => {
  if (!stored) return true;
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(String(password || ""), salt, 32);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
};

const generateRoomId = async () => {
  for (let attempt = 0; attempt < 20; attempt++) {
    const roomId = String(crypto.randomInt(1000000, 9999999));
    if (!(await VoiceRoom.exists({ roomId }))) return roomId;
  }
  throw new Error("Could not generate a unique room id");
};

//guest seats in a camera live (admin setting, 1–8, default 4); the broadcaster sits on seat 0 on top of these
const liveGuestSeats = () => Math.min(8, Math.max(1, Math.round(Number(global.settingJSON?.liveGuestSeats)) || 4));

const emptySeats = (count) => Array.from({ length: count }, (_, index) => ({ index, userId: null, agoraUid: 0, isLocked: false, isMuted: false, isSelfMuted: false }));

const roleOf = (room, userId) => {
  const id = String(userId);
  if (String(room.ownerId?._id || room.ownerId) === id) return VOICE_ROOM_ROLE.OWNER;
  if ((room.admins || []).some((a) => String(a?._id || a) === id)) return VOICE_ROOM_ROLE.ADMIN;
  return VOICE_ROOM_ROLE.MEMBER;
};

const isModerator = (room, userId) => roleOf(room, userId) !== VOICE_ROOM_ROLE.MEMBER;

const findRoom = (roomIdOrObjectId) => {
  if (mongoose.Types.ObjectId.isValid(roomIdOrObjectId) && String(roomIdOrObjectId).length === 24) return VoiceRoom.findById(roomIdOrObjectId);
  return VoiceRoom.findOne({ roomId: String(roomIdOrObjectId || "") });
};

//room level grows with the coins gifted in the room: level n needs 1000*n^2 coins (max 99)
const roomLevel = (coins) => Math.min(99, Math.floor(Math.sqrt(Math.max(0, Number(coins) || 0) / 1000)));

//public room state sent to clients (no password hash, users populated)
const getRoomState = async (roomObjectId) => {
  const room = await VoiceRoom.findById(roomObjectId).populate("ownerId", USER_PUBLIC_FIELDS).populate("seats.userId", USER_PUBLIC_FIELDS).lean();
  if (!room) return null;

  const members = await VoiceRoomMember.find({ roomId: room._id }).sort({ joinedAt: 1 }).limit(100).populate("userId", USER_PUBLIC_FIELDS).lean();

  return {
    _id: room._id,
    roomId: room.roomId,
    name: room.name,
    announcement: room.announcement,
    welcomeMessage: room.welcomeMessage,
    coverImage: room.coverImage,
    theme: room.theme,
    themeImage: room.themeImage || "",
    //picture behind the room: the admin's fixed theme, else the owner's picture / theme, else the default (Chatroom Theme)
    ...(await require("./roomTheme.service").backgroundOf(room).then((b) => ({ backgroundImage: b.image, themeLocked: b.locked }))),
    micMode: room.micMode || "free",
    verified: room.verified?.isVerified ? { isVerified: true, label: room.verified.label || "Official room" } : null,
    level: roomLevel(room.giftCoins),
    pk: require("./roomExtras.service").pkState(room),
    mutedUserIds: (room.mutedUserIds || []).map(String),
    category: room.category,
    country: room.country,
    language: room.language,
    isPasswordProtected: room.isPasswordProtected,
    seatCount: room.seatCount,
    channel: room.channel,
    mode: room.mode || "audio",
    liveStartedAt: room.liveStartedAt || null,
    isActive: room.isActive && !room.isSuspended,
    participantCount: room.participantCount,
    giftCoins: room.giftCoins,
    owner: room.ownerId,
    admins: (room.admins || []).map(String),
    seats: room.seats.map((s) => ({
      index: s.index,
      user: s.userId || null,
      agoraUid: s.userId ? s.agoraUid : 0,
      isLocked: s.isLocked,
      isMuted: s.isMuted,
      isSelfMuted: s.isSelfMuted,
    })),
    //"top on the active user list" privilege: those members are listed first
    members: members
      .filter((m) => m.userId)
      .sort((a, b) => Number((b.userId.perks || []).includes("top_list")) - Number((a.userId.perks || []).includes("top_list")))
      .map((m) => ({ user: m.userId, agoraUid: m.agoraUid, role: roleOf(room, m.userId._id) })),
  };
};

const broadcastState = async (roomObjectId) => {
  const state = await getRoomState(roomObjectId);
  if (state) io.in(socketRoom(roomObjectId)).emit("voiceRoomState", state);
  return state;
};

const refreshParticipantCount = async (roomObjectId) => {
  const count = await VoiceRoomMember.countDocuments({ roomId: roomObjectId });
  await VoiceRoom.updateOne({ _id: roomObjectId }, { $set: { participantCount: count, lastActiveAt: new Date() }, $max: { peakViewers: count } });
  return count;
};

const clearUserSeat = (roomObjectId, userId) =>
  VoiceRoom.updateOne(
    { _id: roomObjectId },
    { $set: { "seats.$[s].userId": null, "seats.$[s].agoraUid": 0, "seats.$[s].isMuted": false, "seats.$[s].isSelfMuted": false } },
    { arrayFilters: [{ "s.userId": new mongoose.Types.ObjectId(String(userId)) }] },
  );

//atomic: the seat must be free and unlocked at the moment of writing
const takeSeat = async (roomObjectId, userId, agoraUid, seatIndex) => {
  await clearUserSeat(roomObjectId, userId);
  const result = await VoiceRoom.updateOne(
    { _id: roomObjectId, isActive: true, seats: { $elemMatch: { index: seatIndex, userId: null, isLocked: false } } },
    { $set: { "seats.$.userId": userId, "seats.$.agoraUid": agoraUid, "seats.$.isMuted": false, "seats.$.isSelfMuted": false } },
  );
  return result.modifiedCount === 1;
};

const firstFreeSeat = (room) => room.seats.find((s) => !s.userId && !s.isLocked)?.index;

const LIVE_RECONNECT_GRACE_MS = 20 * 1000;

//removes the user from the room; when socketId is given only that connection's presence is removed (reconnect safe)
const leaveRoom = async (roomObjectId, userId, socketId) => {
  const filter = { roomId: roomObjectId, userId };
  if (socketId) filter.socketId = socketId;
  const removed = await VoiceRoomMember.deleteOne(filter);
  if (removed.deletedCount === 0) return false;
  await clearUserSeat(roomObjectId, userId);
  await refreshParticipantCount(roomObjectId);

  //a video live ends with its broadcaster; a dropped connection gets a short grace period to come back
  const room = await VoiceRoom.findById(roomObjectId).select("mode ownerId isActive").lean();
  if (room?.mode === "video" && room.isActive && String(room.ownerId) === String(userId)) {
    if (!socketId) {
      await closeRoom(roomObjectId, "The live has ended.");
      return true;
    }
    setTimeout(async () => {
      try {
        if (!(await VoiceRoomMember.exists({ roomId: roomObjectId, userId }))) await closeRoom(roomObjectId, "The live has ended.");
      } catch (error) {
        console.error("live grace close", error?.message);
      }
    }, LIVE_RECONNECT_GRACE_MS).unref?.();
  }
  await broadcastState(roomObjectId);
  return true;
};

//numbers shown when a video live ends
const liveSummary = (room) => ({
  durationSec: room.liveStartedAt ? Math.max(0, Math.round((Date.now() - new Date(room.liveStartedAt).getTime()) / 1000)) : 0,
  peakViewers: room.peakViewers || 0,
  giftCoins: room.giftCoins || 0,
});

const closeRoom = async (roomObjectId, reason) => {
  const room = await VoiceRoom.findById(roomObjectId).select("seatCount mode liveStartedAt peakViewers giftCoins").lean();
  await VoiceRoom.updateOne({ _id: roomObjectId }, { $set: { isActive: false, participantCount: 0, seats: emptySeats(room?.seatCount || 8) } });
  await VoiceRoomMember.deleteMany({ roomId: roomObjectId });
  io.in(socketRoom(roomObjectId)).emit("voiceRoomClosed", {
    roomId: String(roomObjectId),
    reason: reason || "The room was closed.",
    ...(room?.mode === "video" ? { summary: liveSummary(room) } : {}),
  });
  io.in(socketRoom(roomObjectId)).socketsLeave([socketRoom(roomObjectId), moderatorSocketRoom(roomObjectId)]);
};

class VoiceGiftError extends Error {}

//coin-safe gift: idempotent on (sender, requestId); deduction is conditional so balances never go negative
const sendGift = async ({ room, senderId, receiverId, giftId, giftCount, requestId }) => {
  const count = Math.floor(Number(giftCount));
  if (!Number.isFinite(count) || count < 1 || count > 999) throw new VoiceGiftError("Invalid gift count.");
  if (!requestId || typeof requestId !== "string" || requestId.length > 64) throw new VoiceGiftError("requestId is required.");
  const selfGift = String(senderId) === String(receiverId);
  if (!mongoose.Types.ObjectId.isValid(giftId) || !mongoose.Types.ObjectId.isValid(receiverId)) throw new VoiceGiftError("Invalid gift or receiver.");

  const [gift, receiver, receiverMember, existing] = await Promise.all([
    Gift.findOne({ _id: giftId, isDelete: false }).select("_id title name coin image type svgaImage giftCategoryId").populate("giftCategoryId", "name").lean(),
    User.findById(receiverId).select("_id name image isHost hostId").lean(),
    VoiceRoomMember.exists({ roomId: room._id, userId: receiverId }),
    History.findOne({ userId: senderId, requestId }).select("_id").lean(),
  ]);

  if (existing) return { duplicate: true };
  if (!gift) throw new VoiceGiftError("Gift not found.");
  if (!receiver || !receiverMember) throw new VoiceGiftError("The receiver is not in this room.");

  const totalCoin = Math.abs(Math.round(gift.coin)) * count;
  const host = !selfGift && receiver.isHost && receiver.hostId ? await Host.findById(receiver.hostId).select("_id agencyId isBlock").lean() : null;

  const adminRate = Number(settingJSON?.adminCommissionRate || 0);
  const adminShare = host ? Math.round((totalCoin * adminRate) / 100) : 0;
  const hostEarnings = host ? totalCoin - adminShare : 0;

  let agencyShare = 0;
  let agency = null;
  if (host?.agencyId) {
    agency = await Agency.findById(host.agencyId).select("_id commissionType commission").lean();
    if (agency?.commissionType === 1) agencyShare = Math.round((hostEarnings * Number(agency.commission || 0)) / 100);
  }

  //1. claim the requestId first; the unique index rejects a retried request
  let history;
  try {
    history = await History.create({
      uniqueId: await generateHistoryUniqueId(),
      type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM,
      userId: senderId,
      hostId: host?._id || null,
      agencyId: host?.agencyId || null,
      receiverUserId: receiver._id,
      voiceRoomId: room._id,
      giftId: gift._id,
      giftCoin: gift.coin,
      giftImage: gift.image || "",
      giftsvgaImage: gift.svgaImage || "",
      giftType: gift.type || 1,
      giftCount: count,
      userCoin: totalCoin,
      hostCoin: hostEarnings,
      adminCoin: host ? adminShare : totalCoin,
      agencyCoin: agencyShare,
      requestId,
      date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
    });
  } catch (error) {
    if (error?.code === 11000 && error?.keyPattern?.requestId) return { duplicate: true };
    throw error;
  }

  //2. conditional deduction: fails instead of going negative
  const debit = await User.findOneAndUpdate(
    { _id: senderId, coin: { $gte: totalCoin } },
    { $inc: { coin: -totalCoin, spentCoins: totalCoin, wealth: totalCoin } },
    { new: true, projection: { coin: 1 } },
  ).lean();

  if (!debit) {
    await History.deleteOne({ _id: history._id });
    throw new VoiceGiftError("You don't have enough coins.");
  }

  //3. credits
  //crystals (the salary wallet) reach the receiver with the gift: giftCrystalPercent of the gift coins, self gifts included
  const crystalPct = Number((await require("./royalConfig").getConfig()).giftCrystalPercent ?? 100);
  const giftCrystals = Math.floor((totalCoin * crystalPct) / 100);
  await Promise.all([
    giftCrystals > 0
      ? require("./crystal.service").credit({
          userId: receiver._id,
          crystals: giftCrystals,
          type: "gift",
          channel: "room",
          requestId: `gift:${history._id}`,
          otherUserId: senderId,
          coins: totalCoin,
          note: `${count} x ${gift.title || gift.name || "gift"} received${selfGift ? " (from myself)" : ""}`,
        })
      : null,
    //non-host receivers earn diamonds (exchangeable for coins); hosts are paid in host coins below
    (async () => {
      const pct = host || selfGift ? 0 : Number((await require("./royalConfig").getConfig()).giftDiamondPercent || 0);
      const diamonds = Math.floor((totalCoin * pct) / 100);
      await User.updateOne({ _id: receiver._id }, { $inc: { charm: totalCoin, ...(diamonds > 0 ? { diamonds } : {}) } });
    })(),
    VoiceRoom.updateOne({ _id: room._id }, { $inc: { giftCoins: totalCoin }, $set: { lastActiveAt: new Date() } }),
    host ? Host.updateOne({ _id: host._id }, { $inc: { coin: hostEarnings, totalGifts: count } }) : null,
    agency
      ? Agency.updateOne(
          { _id: agency._id },
          { $inc: { hostCoins: hostEarnings, totalEarnings: agencyShare, netAvailableEarnings: hostEarnings + agencyShare, totalEarningsWithCommissionAndHostCoin: hostEarnings + agencyShare } },
        )
      : null,
  ]);

  //social side effects; failures must not undo a gift that is already paid for
  await Promise.all([
    selfGift ? null : require("./cp.service").addPoints(senderId, receiver._id, totalCoin),
    require("./family.service").addContribution(senderId, totalCoin),
    selfGift ? null : require("./roomExtras.service").addPkScore(room._id, receiver._id, totalCoin),
  ]).catch((error) => console.error("gift side effects", error?.message));

  return { duplicate: false, gift: { ...gift, title: gift.title || gift.name || gift.giftCategoryId?.name || "Gift" }, receiver, totalCoin, count, senderCoin: debit.coin, receiverCrystals: giftCrystals };
};

/**
 * "All" in the gift panel: the same gift to every chosen member still in the room, one gift each. The total is checked
 * before the first one goes so a short balance sends nothing; each gift is its own idempotent sendGift
 * (requestId:receiverId), so a retry skips the ones already sent.
 */
const sendGiftToMany = async ({ room, senderId, receiverIds, giftId, giftCount, requestId }) => {
  const ids = [...new Set((Array.isArray(receiverIds) ? receiverIds : []).map(String))].filter((id) => mongoose.Types.ObjectId.isValid(id));
  if (!ids.length) throw new VoiceGiftError("Choose who gets the gift.");
  if (ids.length > 50) throw new VoiceGiftError("Too many receivers.");
  if (!requestId || typeof requestId !== "string" || requestId.length > 36) throw new VoiceGiftError("requestId is required.");
  const count = Math.floor(Number(giftCount));
  if (!Number.isFinite(count) || count < 1 || count > 999) throw new VoiceGiftError("Invalid gift count.");
  const gift = mongoose.Types.ObjectId.isValid(giftId) ? await Gift.findOne({ _id: giftId, isDelete: false }).select("coin").lean() : null;
  if (!gift) throw new VoiceGiftError("Gift not found.");

  const present = new Set((await VoiceRoomMember.find({ roomId: room._id, userId: { $in: ids } }).select("userId").lean()).map((m) => String(m.userId)));
  const targets = ids.filter((id) => present.has(id));
  if (!targets.length) throw new VoiceGiftError("The receivers are not in this room.");

  const keyOf = (to) => `${requestId}:${to}`;
  const sentBefore = await History.countDocuments({ userId: senderId, requestId: { $in: targets.map(keyOf) } });
  const total = Math.abs(Math.round(gift.coin)) * count * (targets.length - sentBefore);
  const me = await User.findById(senderId).select("coin").lean();
  if (total > (me?.coin || 0)) throw new VoiceGiftError(`You need ${total.toLocaleString("en-US")} coins to send this to ${targets.length} people.`);

  const results = [];
  for (const to of targets) {
    try {
      const r = await sendGift({ room, senderId, receiverId: to, giftId, giftCount: count, requestId: keyOf(to) });
      if (!r.duplicate) results.push(r);
    } catch (error) {
      //some gifts already went out (the balance changed meanwhile): report how far it got
      if (!results.length) throw error;
      return { results, senderCoin: results[results.length - 1].senderCoin, error: error instanceof VoiceGiftError ? error.message : "Some gifts failed, please try again." };
    }
  }
  const senderCoin = results.length ? results[results.length - 1].senderCoin : (await User.findById(senderId).select("coin").lean())?.coin || 0;
  return { results, senderCoin, error: null };
};

//new mic layout: people keep their seat when it still exists, others move to a free seat (or the audience)
const resizeSeats = (seats, count) => {
  const plain = seats.map((s) => (typeof s.toObject === "function" ? s.toObject() : { ...s }));
  const next = emptySeats(count).map((empty) => plain.find((s) => s.index === empty.index) || empty);
  for (const seat of plain.filter((s) => s.index >= count && s.userId)) {
    const free = next.find((s) => !s.userId && !s.isLocked);
    if (free) Object.assign(free, { userId: seat.userId, agoraUid: seat.agoraUid, isMuted: seat.isMuted, isSelfMuted: seat.isSelfMuted });
  }
  return next;
};

module.exports = {
  USER_PUBLIC_FIELDS,
  resizeSeats,
  publicLook,
  socketRoom,
  moderatorSocketRoom,
  buildRtcToken,
  randomAgoraUid,
  hashPassword,
  verifyPassword,
  generateRoomId,
  emptySeats,
  liveGuestSeats,
  roomLevel,
  roleOf,
  isModerator,
  findRoom,
  getRoomState,
  broadcastState,
  refreshParticipantCount,
  clearUserSeat,
  takeSeat,
  firstFreeSeat,
  leaveRoom,
  closeRoom,
  sendGift,
  sendGiftToMany,
  VoiceGiftError,
};
