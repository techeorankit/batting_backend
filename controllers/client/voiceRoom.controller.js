const roomCountries = require("../../util/roomCountry.service");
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
    //seat 0 is the broadcaster; the guest seats come from the admin setting (default 4)
    const liveSeatCount = svc.liveGuestSeats() + 1;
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
      seatCount: liveSeatCount,
      seats: svc.emptySeats(liveSeatCount),
    };

    // Re-enter the existing live without resetting its seats or viewers.
    const activeRoom = await VoiceRoom.findOne({ ownerId: userId, mode: "video", isActive: true });
    if (activeRoom) return res.status(200).json({ status: true, message: "Your live is ready.", data: await svc.getRoomState(activeRoom._id) });
    // Claim the existing inactive room atomically; the index prevents duplicate rooms.
    const reopen = { ...session, participantCount: 0 };
    for (const key of ["title", "announcement", "category", "coverImage"]) {
      if (req.body?.[key] === undefined) delete reopen[key === "title" ? "name" : key];
    }
    let room = await VoiceRoom.findOneAndUpdate(
      { ownerId: userId, mode: "video", isActive: false },
      { $set: reopen },
      { new: true },
    );
    if (room) {
      await VoiceRoomMember.deleteMany({ roomId: room._id, updatedAt: { $lt: session.liveStartedAt } });
    } else {
      const roomId = await svc.generateRoomId();
      try {
        room = await VoiceRoom.create({ ...session, roomId, ownerId: userId, mode: "video", seatCount: liveSeatCount, channel: "live_" + roomId });
      } catch (error) {
        if (error?.code !== 11000 || !error?.keyPattern?.ownerId) throw error;
        room = await VoiceRoom.findOne({ ownerId: userId, mode: "video", isActive: true });
        if (!room) throw error;
        return res.status(200).json({ status: true, message: "Your live is ready.", data: await svc.getRoomState(room._id) });
      }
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

    //hidden rooms (admin Room list) stay reachable by link but are not listed
    const filter = { isActive: true, isSuspended: false, isDemo: { $ne: true }, isHidden: { $ne: true }, mode: req.query.mode === "video" ? "video" : { $ne: "video" } };
    //country tabs come from the admin (Royal Settings); "global" = rooms of countries without a tab
    if (tab === "global") Object.assign(filter, await roomCountries.filterFor("global"));
    else if (tab === "country" && country) Object.assign(filter, await roomCountries.filterFor(country));
    if (tab === "recommend") filter.isRecommended = true;
    if (category) filter.category = category;
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const owners = await User.find({ $or: [{ specialId: search }, { uniqueId: search, $or: [{ specialId: "" }, { specialId: null }] }] }).select("_id").lean();
      filter.$or = [{ name: { $regex: escaped, $options: "i" } }, { roomId: search }, { ownerId: { $in: owners.map((owner) => owner._id) } }];
    }

    //pinned rooms first (latest pin on top), then recommended, then the tab order
    const sort = { isPinned: -1, pinnedAt: -1, isRecommended: -1, ...(tab === "new" ? { createdAt: -1 } : { participantCount: -1, giftCoins: -1, lastActiveAt: -1 }) };

    const [rooms, total] = await Promise.all([
      VoiceRoom.find(filter)
        .sort(sort)
        .skip((start - 1) * limit)
        .limit(limit)
        .select("roomId name announcement coverImage theme category country language isPasswordProtected seatCount participantCount giftCoins ownerId mode liveStartedAt createdAt isPinned isRecommended verified")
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

//tabs of the room list after Hot / New: Global, then the countries the admin picked
exports.roomCountries = async (req, res) => {
  try {
    return res.status(200).json({ status: true, message: "Success", data: { global: true, countries: await roomCountries.countries() } });
  } catch (error) {
    console.error("roomCountries", error);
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
    if (!room || !room.isActive || room.isSuspended || room.isDemo) return res.status(200).json({ status: false, message: "This room is not available." });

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
        room.seats = svc.resizeSeats(room.seats, seatCount);
        room.seatCount = seatCount;
      }
    }
    if ((theme !== undefined || themeImage !== undefined) && room.adminTheme) return res.status(200).json({ status: false, message: "The official team has set this room's theme." });
    if (themeImage !== undefined) room.themeImage = cleanText(themeImage, 500);
    if (micMode !== undefined) room.micMode = micMode === "apply" ? "apply" : "free";
    if (name !== undefined) room.name = cleanText(name, MAX_TEXT.name) || room.name;
    if (announcement !== undefined) room.announcement = cleanText(announcement, MAX_TEXT.announcement);
    if (welcomeMessage !== undefined) room.welcomeMessage = cleanText(welcomeMessage, MAX_TEXT.welcomeMessage);
    if (coverImage !== undefined) room.coverImage = cleanText(coverImage, 500);
    if (category !== undefined) room.category = cleanText(category, 20) || room.category;
    if (theme !== undefined) room.theme = cleanText(theme, 20); //"" = back to the default theme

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
    const GiftCategory = require("../../models/giftCategory.model");
    const [gifts, categories] = await Promise.all([
      Gift.find({ isDelete: false }).select("title name type image svgaImage coin giftCategoryId").populate("giftCategoryId", "name isDelete").sort({ coin: 1 }).lean(),
      GiftCategory.find({ isDelete: false }).sort({ createdAt: 1 }).select("_id name").lean(),
    ]);
    //gifts of a deleted category are not shown
    const shown = gifts.filter((gift) => !gift.giftCategoryId?.isDelete);
    const used = new Set(shown.map((gift) => String(gift.giftCategoryId?._id || "")));
    return res.status(200).json({
      status: true,
      message: "Gifts fetched.",
      //the gift panel tabs: the admin's categories (in the order they were made) that have gifts
      categories: categories.filter((c) => used.has(String(c._id))).map((c) => ({ _id: c._id, name: c.name || "Gifts" })),
      data: shown.map((gift) => ({
        ...gift,
        title: gift.title || gift.name || gift.giftCategoryId?.name || "Gift",
        categoryId: gift.giftCategoryId?._id || null,
        categoryName: gift.giftCategoryId?.name || "",
      })),
    });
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

//one search box for the whole app: people (profile ID / pretty ID / name), party rooms and camera lives
//(room ID / name / the owner's ID or name). IDs match from the start as the user types; exact IDs rank first.
//Every person comes with a trace: the room or live they are in right now, the seat they sit on (or
//listening), their role there, and their own party room and live. Every room lists who sits on which seat.
//Paging: type=users|party|live with start (1-based) and limit; type=all returns the first few of each.
const SEARCH_CANDIDATES = 500;
const ROOM_SEARCH_FIELDS = "roomId name announcement coverImage theme category country language isPasswordProtected seatCount participantCount giftCoins ownerId admins mode liveStartedAt createdAt isPinned isRecommended verified seats isHidden";

const shownIdOf = (u) => String(u?.specialId || u?.uniqueId || "");
const brief = (u) => (u ? { _id: u._id, name: u.name || "", image: u.image || "", uniqueId: u.uniqueId || "", specialId: u.specialId || "", shownId: shownIdOf(u) } : null);
const roleIn = (room, userId) => {
  const id = String(userId);
  if (String(room.ownerId?._id || room.ownerId) === id) return "owner";
  if ((room.admins || []).some((a) => String(a?._id || a) === id)) return "admin";
  return "member";
};

//seats with a person on them, populated with each person's public card
const seatedOf = (room, byId) =>
  (room.seats || [])
    .filter((s) => s.userId)
    .map((s) => ({ index: s.index, seatNumber: s.index + 1, isMuted: Boolean(s.isMuted || s.isSelfMuted), role: roleIn(room, s.userId), user: brief(byId.get(String(s.userId))) }))
    .filter((s) => s.user);

exports.searchAll = async (req, res) => {
  try {
    const q = cleanText(req.query.q ?? req.query.search, 40);
    const type = ["users", "party", "live"].includes(String(req.query.type).toLowerCase()) ? String(req.query.type).toLowerCase() : "all";
    const start = Math.max(1, parseInt(req.query.start) || 1);
    const limit = type === "all" ? Math.min(10, Math.max(1, parseInt(req.query.limit) || 5)) : Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = type === "all" ? 0 : (start - 1) * limit;
    const empty = { query: q, users: [], partyRooms: [], liveRooms: [], totals: { users: 0, party: 0, live: 0 }, hasMore: { users: false, party: false, live: false } };
    if (!q) return res.status(200).json({ status: true, message: "Search.", data: empty });

    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const idPrefix = new RegExp(`^${escaped}`, "i");
    const nameMatch = new RegExp(escaped, "i");
    const lower = q.toLowerCase();
    const asObjectId = mongoose.Types.ObjectId.isValid(q) && /^[0-9a-f]{24}$/i.test(q) ? new mongoose.Types.ObjectId(q) : null;
    const wantUsers = type === "all" || type === "users";
    const wantParty = type === "all" || type === "party";
    const wantLive = type === "all" || type === "live";

    //people: their ID, pretty ID, name (or the database id); also used to find the rooms and lives they own
    const userOr = [{ uniqueId: idPrefix }, { specialId: idPrefix }, { name: nameMatch }];
    if (asObjectId) userOr.push({ _id: asObjectId });
    const people = await User.find({ isBlock: { $ne: true }, $or: userOr }).select(`${svc.USER_PUBLIC_FIELDS} isOnline`).limit(SEARCH_CANDIDATES).lean();
    const userRank = (u) => {
      const ids = [String(u.specialId || "").toLowerCase(), String(u.uniqueId || "").toLowerCase(), String(u._id)];
      if (ids.includes(lower)) return 0;
      if (ids.some((id) => id && id.startsWith(lower))) return 1;
      if (String(u.name || "").toLowerCase() === lower) return 2;
      return 3;
    };
    people.sort((a, b) => userRank(a) - userRank(b) || (b.isOnline ? 1 : 0) - (a.isOnline ? 1 : 0) || String(a.name).localeCompare(String(b.name)));

    //rooms and lives: room ID, name, the owner, or a person sitting in it
    let partyAll = [];
    let liveAll = [];
    if (wantParty || wantLive) {
      const peopleIds = people.map((p) => p._id);
      const roomOr = [
        { name: nameMatch, isHidden: { $ne: true } },
        { roomId: idPrefix, isHidden: { $ne: true } },
        { roomId: q }, //a hidden room is still found by its exact ID
        { ownerId: { $in: peopleIds }, isHidden: { $ne: true } },
        { "seats.userId": { $in: peopleIds }, isHidden: { $ne: true } },
      ];
      if (asObjectId) roomOr.push({ _id: asObjectId });
      const filter = { isActive: true, isSuspended: { $ne: true }, isDemo: { $ne: true }, $or: roomOr };
      if (!wantParty) filter.mode = "video";
      if (!wantLive) filter.mode = { $ne: "video" };
      const rooms = await VoiceRoom.find(filter).select(ROOM_SEARCH_FIELDS).populate("ownerId", svc.USER_PUBLIC_FIELDS).limit(SEARCH_CANDIDATES).lean();
      const roomRank = (r) => {
        const rid = String(r.roomId || "").toLowerCase();
        const owner = r.ownerId || {};
        if (rid === lower || String(r._id) === lower) return 0;
        if ([String(owner.specialId || "").toLowerCase(), String(owner.uniqueId || "").toLowerCase()].includes(lower)) return 1;
        if (rid.startsWith(lower)) return 2;
        return 3;
      };
      rooms.sort((a, b) => roomRank(a) - roomRank(b) || (b.participantCount || 0) - (a.participantCount || 0));
      partyAll = rooms.filter((r) => r.mode !== "video");
      liveAll = rooms.filter((r) => r.mode === "video");
    }

    const usersPage = wantUsers ? people.slice(skip, skip + limit) : [];
    const partyPage = wantParty ? partyAll.slice(skip, skip + limit) : [];
    const livePage = wantLive ? liveAll.slice(skip, skip + limit) : [];

    //everyone on a seat in the rooms shown
    const seatedIds = [...partyPage, ...livePage].flatMap((r) => (r.seats || []).filter((s) => s.userId).map((s) => s.userId));
    const seatedPeople = seatedIds.length ? await User.find({ _id: { $in: seatedIds } }).select(svc.USER_PUBLIC_FIELDS).lean() : [];
    const seatedById = new Map(seatedPeople.map((u) => [String(u._id), u]));
    const shapeRoom = (r) => {
      const { ownerId, seats, admins, isHidden, ...room } = r;
      const seated = seatedOf(r, seatedById);
      return { ...room, owner: ownerId, ownerShownId: shownIdOf(ownerId), seated, seatedCount: seated.length, adminCount: (admins || []).length };
    };

    let users = [];
    if (usersPage.length) {
      const ids = usersPage.map((u) => u._id);
      //where each person is right now (presence or a seat) and the rooms they own
      const [presence, owned, seatedIn] = await Promise.all([
        VoiceRoomMember.find({ userId: { $in: ids } }).select("roomId userId joinedAt").lean(),
        VoiceRoom.find({ ownerId: { $in: ids }, isSuspended: { $ne: true }, isDemo: { $ne: true } }).select("_id roomId name mode isActive participantCount liveStartedAt ownerId isHidden").lean(),
        VoiceRoom.find({ "seats.userId": { $in: ids }, isActive: true }).select("_id").lean(),
      ]);
      const roomIds = [...new Set([...presence.map((p) => String(p.roomId)), ...seatedIn.map((r) => String(r._id))])];
      const current = roomIds.length
        ? await VoiceRoom.find({ _id: { $in: roomIds }, isActive: true, isSuspended: { $ne: true }, isHidden: { $ne: true } })
            .select("_id roomId name mode ownerId admins seats participantCount isPasswordProtected")
            .populate("ownerId", "name uniqueId specialId image")
            .lean()
        : [];
      const joinedAt = new Map(presence.map((p) => [`${p.userId}:${p.roomId}`, p.joinedAt]));
      const presentIn = new Map(); //userId -> rooms
      for (const p of presence) presentIn.set(String(p.userId), [...(presentIn.get(String(p.userId)) || []), String(p.roomId)]);

      users = usersPage.map((u) => {
        const id = String(u._id);
        //the room they are in: a seat counts even without a presence row
        const here = current.filter((r) => (presentIn.get(id) || []).includes(String(r._id)) || (r.seats || []).some((s) => String(s.userId) === id));
        const trace = here.map((r) => {
          const seat = (r.seats || []).find((s) => String(s.userId) === id);
          return {
            _id: r._id,
            roomId: r.roomId,
            name: r.name,
            mode: r.mode || "audio",
            isPasswordProtected: Boolean(r.isPasswordProtected),
            participantCount: r.participantCount || 0,
            owner: brief(r.ownerId),
            role: roleIn(r, id),
            seatIndex: seat ? seat.index : -1,
            seatNumber: seat ? seat.index + 1 : 0,
            isMuted: seat ? Boolean(seat.isMuted || seat.isSelfMuted) : false,
            status: seat ? "seated" : "listening",
            joinedAt: joinedAt.get(`${id}:${r._id}`) || null,
          };
        });
        const mine = owned.filter((r) => String(r.ownerId) === id);
        const ownRoom = mine.find((r) => r.mode !== "video");
        const ownLive = mine.find((r) => r.mode === "video" && r.isActive);
        const pick = (r) => (r ? { _id: r._id, roomId: r.roomId, name: r.name, mode: r.mode || "audio", isActive: Boolean(r.isActive), participantCount: r.participantCount || 0, isHidden: Boolean(r.isHidden) } : null);
        const now = trace[0];
        return {
          ...u,
          shownId: shownIdOf(u),
          trace: { current: trace, ownRoom: pick(ownRoom), ownLive: pick(ownLive) },
          //flat fields kept for older app builds
          liveRoomId: ownLive ? String(ownLive._id) : "",
          inRoomId: now ? String(now._id) : "",
          inRoomMode: now?.mode || "",
          inRoomName: now?.name || "",
        };
      });
    }

    const totals = { users: wantUsers ? people.length : 0, party: partyAll.length, live: liveAll.length };
    const hasMore = { users: wantUsers && skip + limit < totals.users, party: wantParty && skip + limit < totals.party, live: wantLive && skip + limit < totals.live };
    return res.status(200).json({
      status: true,
      message: "Search.",
      data: { query: q, type, start, limit, users, partyRooms: partyPage.map(shapeRoom), liveRooms: livePage.map(shapeRoom), totals, hasMore },
    });
  } catch (error) {
    console.error("searchAll", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
