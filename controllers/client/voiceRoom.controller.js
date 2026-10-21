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

    let room = await VoiceRoom.findOne({ ownerId: userId });

    if (room) {
      if (room.isSuspended) return res.status(200).json({ status: false, message: "Your room is suspended by the admin." });
      Object.assign(room, update);
      if (room.seatCount !== seatCount && room.participantCount === 0) {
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
exports.listVoiceRooms = async (req, res) => {
  try {
    const start = Math.max(1, parseInt(req.query.start) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
    const tab = String(req.query.tab || "hot").toLowerCase();
    const country = cleanText(req.query.country, 40).toLowerCase();
    const category = cleanText(req.query.category, 20).toLowerCase();
    const search = cleanText(req.query.search, 40);

    const filter = { isActive: true, isSuspended: false };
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
        .select("roomId name announcement coverImage theme category country language isPasswordProtected seatCount participantCount giftCoins ownerId createdAt")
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
    const room = await VoiceRoom.findOne({ ownerId: req.user.userId }).select("_id").lean();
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

    const onSeat = room.seats.some((s) => String(s.userId) === String(userId));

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

//owner/admin edits; only the owner can change the password
exports.updateVoiceRoom = async (req, res) => {
  try {
    const userId = req.user.userId;
    const room = await svc.findRoom(req.body?.roomId).select("+passwordHash");
    if (!room) return res.status(200).json({ status: false, message: "Room not found." });

    const role = svc.roleOf(room, userId);
    if (role === VOICE_ROOM_ROLE.MEMBER) return res.status(200).json({ status: false, message: "Only the room owner or admins can edit the room." });

    const { name, announcement, welcomeMessage, coverImage, category, theme, password, removePassword } = req.body;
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
