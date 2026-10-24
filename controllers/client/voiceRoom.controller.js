const mongoose = require("mongoose");

const VoiceRoom = require("../../models/voiceRoom.model");
const VoiceRoomMember = require("../../models/voiceRoomMember.model");
const User = require("../../models/user.model");
const Gift = require("../../models/gift.model");

const { VOICE_ROOM_SEAT_COUNTS, VOICE_ROOM_ROLE } = require("../../types/constant");
const svc = require("../../util/voiceRoom.service");
const History = require("../../models/history.model");
const { HISTORY_TYPE } = require("../../types/constant");
const { roleCatalogue } = require("../../types/roles");

const MAX_TEXT = { name: 40, announcement: 300, welcomeMessage: 150 };

const cleanText = (value, max) => String(value || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);

//create a voice room (one room per owner; an existing room is re-opened instead)
exports.createVoiceRoom = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { name, announcement, welcomeMessage, category, language, password, coverImage } = req.body || {};
    const seatCount = Number(req.body?.seatCount || 8);

    if (!VOICE_ROOM_SEAT_COUNTS.includes(seatCount)) {
      return res.status(200).json({ status: false, message: `seatCount must be one of ${VOICE_ROOM_SEAT_COUNTS.join(", ")}.` });
    }

    const user = await User.findById(userId).select("_id name country isBlock").lean();
    if (!user) return res.status(200).json({ status: false, message: "User not found." });

    const roomName = cleanText(name, MAX_TEXT.name) || `${user.name || "Dream"}'s Room`;
    const update = {
      name: roomName,
      announcement: cleanText(announcement, MAX_TEXT.announcement),
      welcomeMessage: cleanText(welcomeMessage, MAX_TEXT.welcomeMessage),
      category: cleanText(category, 20) || "chat",
      language: cleanText(language, 20),
      coverImage: cleanText(coverImage, 500),
      country: user.country || "",
      isPasswordProtected: Boolean(password),
      passwordHash: password ? svc.hashPassword(password) : "",
      isActive: true,
      lastActiveAt: new Date(),
    };

    let room = await VoiceRoom.findOne({ ownerId: userId, mode: { $ne: "video" } });

    if (room) {
      if (room.isSuspended) return res.status(200).json({ status: false, message: "Your room is suspended by the admin." });
      //re-opening the one room a user owns: only the fields that were sent change (cover, password, theme stay)
      const sent = req.body || {};
      for (const [key, field] of [["announcement", "announcement"], ["welcomeMessage", "welcomeMessage"], ["category", "category"], ["language", "language"], ["coverImage", "coverImage"]]) {
        if (sent[key] === undefined) delete update[field];
      }
      if (sent.name === undefined) delete update.name;
      if (password === undefined) {
        delete update.isPasswordProtected;
        delete update.passwordHash;
      }
      Object.assign(room, update);
      if (req.body?.seatCount !== undefined && room.seatCount !== seatCount && room.participantCount === 0) {
        room.seatCount = seatCount;
        room.seats = svc.emptySeats(seatCount);
      }
      await room.save();
    } else {
      const roomId = await svc.generateRoomId();
      room = await VoiceRoom.create({
        ...update,
        roomId,
        ownerId: userId,
        seatCount,
        seats: svc.emptySeats(seatCount),
        channel: `voice_${roomId}`,
      });
    }

    return res.status(200).json({ status: true, message: "Voice room is ready.", data: await svc.getRoomState(room._id) });
  } catch (error) {
    console.error("createVoiceRoom", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

//discovery list: tab=hot|new|country, optional country, category, search; paginated
const LIVE_PUSH_COOLDOWN_MS = 30 * 60 * 1000;
const LIVE_PUSH_MAX_FOLLOWERS = 300;

//tells followers someone they follow went live (at most once per 30 minutes per broadcaster)
const notifyFollowersLive = async (room, user) => {
  const claimed = await VoiceRoom.updateOne(
    { _id: room._id, $or: [{ liveNotifiedAt: null }, { liveNotifiedAt: { $lt: new Date(Date.now() - LIVE_PUSH_COOLDOWN_MS) } }] },
    { $set: { liveNotifiedAt: new Date() } },
  );
  if (claimed.modifiedCount !== 1) return;
  const UserFollow = require("../../models/userFollow.model");
  const { notify } = require("../../util/push.service");
  const followers = await UserFollow.find({ followingId: user._id }).sort({ createdAt: -1 }).limit(LIVE_PUSH_MAX_FOLLOWERS).select("followerId").lean();
  for (const f of followers) {
    notify(f.followerId, { title: `${user.name || "Someone"} is live now`, body: room.name || "Tap to watch", type: "USER_LIVE", extra: { roomId: String(room._id) } });
  }
};

//any user goes live with their camera: (re)opens their video room for a fresh session
exports.startLive = async (req, res) => {
  try {
    const userId = req.user.userId;
    const user = await User.findById(userId).select("_id name country isBlock").lean();
    if (!user || user.isBlock) return res.status(200).json({ status: false, message: "User not allowed." });
    if (await VoiceRoom.exists({ ownerId: userId, mode: "video", isSuspended: true })) {
      return res.status(200).json({ status: false, message: "Your live is suspended by the admin." });
    }

    const title = cleanText(req.body?.title, MAX_TEXT.name) || `${user.name || "Dream"} is live`;
    const session = {
      name: title,
      announcement: cleanText(req.body?.announcement, MAX_TEXT.announcement),
      category: cleanText(req.body?.category, 20).toLowerCase() || "chat",
      coverImage: cleanText(req.body?.coverImage, 500),
      country: user.country || "",
      isActive: true,
      giftCoins: 0,
      peakViewers: 0,
      liveStartedAt: new Date(),
      lastActiveAt: new Date(),
      seats: svc.emptySeats(8),
    };

    let room = await VoiceRoom.findOne({ ownerId: userId, mode: "video" });
    if (room) {
      //a crashed previous session: clear its presence first
      await VoiceRoomMember.deleteMany({ roomId: room._id });
      Object.assign(room, session, { participantCount: 0 });
      await room.save();
    } else {
      const roomId = await svc.generateRoomId();
      room = await VoiceRoom.create({ ...session, roomId, ownerId: userId, mode: "video", seatCount: 8, channel: `live_${roomId}` });
    }

    notifyFollowersLive(room, user).catch((error) => console.error("live push", error?.message));
    return res.status(200).json({ status: true, message: "You are live.", data: await svc.getRoomState(room._id) });
  } catch (error) {
    console.error("startLive", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

exports.listVoiceRooms = async (req, res) => {
  try {
    const start = Math.max(1, parseInt(req.query.start) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
    const tab = String(req.query.tab || "hot").toLowerCase();
    const country = cleanText(req.query.country, 40).toLowerCase();
    const category = cleanText(req.query.category, 20).toLowerCase();
    const search = cleanText(req.query.search, 40);

    const filter = { isActive: true, isSuspended: false, mode: req.query.mode === "video" ? "video" : { $ne: "video" } };
    if (tab === "country" && country) filter.country = country;
    if (category) filter.category = category;
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.$or = [{ name: { $regex: escaped, $options: "i" } }, { roomId: search }];
    }

    const sort = tab === "new" ? { createdAt: -1 } : { participantCount: -1, giftCoins: -1, lastActiveAt: -1 };

    const [rooms, total] = await Promise.all([
      VoiceRoom.find(filter)
        .sort(sort)
        .skip((start - 1) * limit)
        .limit(limit)
        .select("roomId name announcement coverImage theme category country language isPasswordProtected seatCount participantCount giftCoins ownerId mode liveStartedAt createdAt")
        .populate("ownerId", svc.USER_PUBLIC_FIELDS)
        .lean(),
      VoiceRoom.countDocuments(filter),
    ]);

    return res.status(200).json({
      status: true,
      message: "Voice rooms fetched.",
      total,
      data: rooms.map(({ ownerId, ...room }) => ({ ...room, owner: ownerId })),
    });
  } catch (error) {
    console.error("listVoiceRooms", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

exports.myVoiceRoom = async (req, res) => {
  try {
    const room = await VoiceRoom.findOne({ ownerId: req.user.userId, mode: { $ne: "video" } }).select("_id").lean();
    return res.status(200).json({ status: true, message: room ? "Room found." : "No room yet.", data: room ? await svc.getRoomState(room._id) : null });
  } catch (error) {
    console.error("myVoiceRoom", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

//join: validates password/ban and returns a subscriber token; the publisher token is issued when the user takes a seat
exports.joinVoiceRoom = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { roomId, password } = req.body || {};

    const room = await svc.findRoom(roomId).select("+passwordHash");
    if (!room || !room.isActive || room.isSuspended) return res.status(200).json({ status: false, message: "This room is not available." });

    if (room.bannedUserIds.some((b) => String(b) === String(userId))) {
      return res.status(200).json({ status: false, message: "You are banned from this room." });
    }

    const role = svc.roleOf(room, userId);
    if (room.isPasswordProtected && role === VOICE_ROOM_ROLE.MEMBER && !svc.verifyPassword(password, room.passwordHash)) {
      return res.status(200).json({ status: false, message: "Incorrect room password.", needPassword: true });
    }

    //leave any other room first (a user is in one voice room at a time)
    const otherRooms = await VoiceRoomMember.find({ userId, roomId: { $ne: room._id } }).select("roomId").lean();
    for (const other of otherRooms) await svc.leaveRoom(other.roomId, userId);

    const existing = await VoiceRoomMember.findOne({ roomId: room._id, userId }).lean();
    const agoraUid = existing?.agoraUid || svc.randomAgoraUid();
    await VoiceRoomMember.updateOne({ roomId: room._id, userId }, { $setOnInsert: { agoraUid, joinedAt: new Date() } }, { upsert: true });
    await svc.refreshParticipantCount(room._id);

    let onSeat = room.seats.some((s) => String(s.userId) === String(userId));
    if (room.mode === "video" && role === VOICE_ROOM_ROLE.OWNER && !onSeat) {
      await VoiceRoom.updateOne({ _id: room._id, "seats.index": 0 }, { $set: { "seats.$.isLocked": false } });
      onSeat = await svc.takeSeat(room._id, userId, agoraUid, 0);
    }

    return res.status(200).json({
      status: true,
      message: "Joined the room.",
      data: {
        room: await svc.getRoomState(room._id),
        channel: room.channel,
        agoraUid,
        token: svc.buildRtcToken(room.channel, agoraUid, onSeat),
        role,
      },
    });
  } catch (error) {
    console.error("joinVoiceRoom", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

exports.leaveVoiceRoom = async (req, res) => {
  try {
    const room = await svc.findRoom(req.body?.roomId).select("_id").lean();
    if (room) await svc.leaveRoom(room._id, req.user.userId);
    return res.status(200).json({ status: true, message: "Left the room." });
  } catch (error) {
    console.error("leaveVoiceRoom", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

//new mic layout: people keep their seat when it still exists, others move to a free seat (or the audience)
const resizeSeats = (seats, count) => {
  const plain = seats.map((s) => (typeof s.toObject === "function" ? s.toObject() : { ...s }));
  const next = svc.emptySeats(count).map((empty) => plain.find((s) => s.index === empty.index) || empty);
  for (const seat of plain.filter((s) => s.index >= count && s.userId)) {
    const free = next.find((s) => !s.userId && !s.isLocked);
    if (free) Object.assign(free, { userId: seat.userId, agoraUid: seat.agoraUid, isMuted: seat.isMuted, isSelfMuted: seat.isSelfMuted });
  }
  return next;
};

//owner/admin edits; only the owner can change the password
exports.updateVoiceRoom = async (req, res) => {
  try {
    const userId = req.user.userId;
    const room = await svc.findRoom(req.body?.roomId).select("+passwordHash");
    if (!room) return res.status(200).json({ status: false, message: "Room not found." });

    const role = svc.roleOf(room, userId);
    if (role === VOICE_ROOM_ROLE.MEMBER) return res.status(200).json({ status: false, message: "Only the room owner or admins can edit the room." });

    const { name, announcement, welcomeMessage, coverImage, category, theme, themeImage, micMode, password, removePassword } = req.body;
    if (req.body.seatCount !== undefined) {
      const seatCount = Number(req.body.seatCount);
      if (!VOICE_ROOM_SEAT_COUNTS.includes(seatCount)) return res.status(200).json({ status: false, message: `seatCount must be one of ${VOICE_ROOM_SEAT_COUNTS.join(", ")}.` });
      if (room.mode !== "video" && seatCount !== room.seatCount) {
        room.seats = resizeSeats(room.seats, seatCount);
        room.seatCount = seatCount;
      }
    }
    if (themeImage !== undefined) room.themeImage = cleanText(themeImage, 500);
    if (micMode !== undefined) room.micMode = micMode === "apply" ? "apply" : "free";
    if (name !== undefined) room.name = cleanText(name, MAX_TEXT.name) || room.name;
    if (announcement !== undefined) room.announcement = cleanText(announcement, MAX_TEXT.announcement);
    if (welcomeMessage !== undefined) room.welcomeMessage = cleanText(welcomeMessage, MAX_TEXT.welcomeMessage);
    if (coverImage !== undefined) room.coverImage = cleanText(coverImage, 500);
    if (category !== undefined) room.category = cleanText(category, 20) || room.category;
    if (theme !== undefined) room.theme = cleanText(theme, 20) || room.theme;

    if (role === VOICE_ROOM_ROLE.OWNER) {
      if (removePassword) {
        room.passwordHash = "";
        room.isPasswordProtected = false;
      } else if (password) {
        room.passwordHash = svc.hashPassword(password);
        room.isPasswordProtected = true;
      }
    }

    await room.save();
    const state = await svc.broadcastState(room._id);
    return res.status(200).json({ status: true, message: "Room updated.", data: state });
  } catch (error) {
    console.error("updateVoiceRoom", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

exports.setVoiceRoomAdmin = async (req, res) => {
  try {
    const { roomId, targetUserId, isAdmin } = req.body || {};
    if (!mongoose.Types.ObjectId.isValid(targetUserId)) return res.status(200).json({ status: false, message: "Invalid user." });

    const room = await svc.findRoom(roomId);
    if (!room) return res.status(200).json({ status: false, message: "Room not found." });
    if (svc.roleOf(room, req.user.userId) !== VOICE_ROOM_ROLE.OWNER) return res.status(200).json({ status: false, message: "Only the owner can manage admins." });
    if (String(targetUserId) === String(room.ownerId)) return res.status(200).json({ status: false, message: "The owner is already in charge." });

    if (isAdmin && (room.admins || []).length >= 20 && !room.admins.some((a) => String(a) === String(targetUserId))) {
      return res.status(200).json({ status: false, message: "A room can have up to 20 admins." });
    }
    const update = isAdmin ? { $addToSet: { admins: targetUserId } } : { $pull: { admins: new mongoose.Types.ObjectId(targetUserId) } };
    await VoiceRoom.updateOne({ _id: room._id }, update);
    const state = await svc.broadcastState(room._id);
    return res.status(200).json({ status: true, message: isAdmin ? "Admin added." : "Admin removed.", data: state });
  } catch (error) {
    console.error("setVoiceRoomAdmin", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

exports.closeVoiceRoom = async (req, res) => {
  try {
    const room = await svc.findRoom(req.body?.roomId).select("_id ownerId").lean();
    if (!room) return res.status(200).json({ status: false, message: "Room not found." });
    if (String(room.ownerId) !== String(req.user.userId)) return res.status(200).json({ status: false, message: "Only the owner can close the room." });

    await svc.closeRoom(room._id, "The owner closed the room.");
    return res.status(200).json({ status: true, message: "Room closed." });
  } catch (error) {
    console.error("closeVoiceRoom", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

//flat gift catalogue for the in-room gift panel
exports.voiceRoomGifts = async (req, res) => {
  try {
    const gifts = await Gift.find({ isDelete: false }).select("title type image svgaImage coin giftCategoryId").sort({ coin: 1 }).lean();
    return res.status(200).json({ status: true, message: "Gifts fetched.", data: gifts });
  } catch (error) {
    console.error("voiceRoomGifts", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

//display role catalogue so the app knows labels and frame priority
exports.roleCatalogue = async (req, res) => res.status(200).json({ status: true, message: "Role catalogue.", data: roleCatalogue() });

//wealth / charm leaderboards (server-side scores); type=week ranks coins gifted in voice rooms during the last 7 days
//Rankings screen: lucky | rich | charm | room | noble | play | glamour | recharge, per day / week / month
exports.rankings = async (req, res) => {
  try {
    const ranking = require("../../util/ranking.service");
    const data = await ranking.board({ type: String(req.query.type || "rich"), period: String(req.query.period || "daily"), limit: req.query.limit });
    return res.status(200).json({ status: true, message: "Ranking fetched.", ...data });
  } catch (error) {
    if (error?.name === "RankingError" || error instanceof require("../../util/ranking.service").RankingError) {
      return res.status(200).json({ status: false, message: error.message });
    }
    console.error("rankings", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

exports.voiceRanking = async (req, res) => {
  try {
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
    if (req.query.type === "week") {
      const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
      const rows = await History.aggregate([
        { $match: { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, createdAt: { $gte: since } } },
        { $group: { _id: "$userId", score: { $sum: "$userCoin" } } },
        { $sort: { score: -1 } },
        { $limit: limit },
      ]);
      const users = await User.find({ _id: { $in: rows.map((r) => r._id) }, isBlock: false }).select(svc.USER_PUBLIC_FIELDS).lean();
      const byId = new Map(users.map((u) => [String(u._id), u]));
      const data = rows.map((r) => byId.get(String(r._id)) && { ...byId.get(String(r._id)), weekScore: r.score }).filter(Boolean);
      return res.status(200).json({ status: true, message: "Ranking fetched.", type: "week", data });
    }
    const type = req.query.type === "charm" ? "charm" : "wealth";
    const users = await User.find({ isBlock: false, [type]: { $gt: 0 } })
      .sort({ [type]: -1 })
      .limit(limit)
      .select(svc.USER_PUBLIC_FIELDS)
      .lean();
    return res.status(200).json({ status: true, message: "Ranking fetched.", type, data: users });
  } catch (error) {
    console.error("voiceRanking", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
