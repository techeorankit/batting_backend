const mongoose = require("mongoose");

const VoiceRoom = require("../../models/voiceRoom.model");
const svc = require("../../util/voiceRoom.service");
const roleSvc = require("../../util/role.service");

//all voice rooms for monitoring; filter by status and search by name/roomId
exports.retrieveVoiceRooms = async (req, res) => {
  try {
    const start = Math.max(1, parseInt(req.query.start) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const status = String(req.query.status || "all");
    const search = String(req.query.search || "").trim().slice(0, 40);

    const filter = {};
    if (status === "active") Object.assign(filter, { isActive: true, isSuspended: false });
    if (status === "live") Object.assign(filter, { isActive: true, isSuspended: false, participantCount: { $gt: 0 } });
    if (status === "suspended") filter.isSuspended = true;
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.$or = [{ name: { $regex: escaped, $options: "i" } }, { roomId: search }];
    }

    const [rooms, total, liveRooms, onSeat] = await Promise.all([
      VoiceRoom.find(filter).sort({ participantCount: -1, updatedAt: -1 }).skip((start - 1) * limit).limit(limit).populate("ownerId", "name image uniqueId").lean(),
      VoiceRoom.countDocuments(filter),
      VoiceRoom.countDocuments({ isActive: true, isSuspended: false, participantCount: { $gt: 0 } }),
      VoiceRoom.aggregate([{ $unwind: "$seats" }, { $match: { "seats.userId": { $ne: null } } }, { $count: "n" }]),
    ]);

    return res.status(200).json({
      status: true,
      message: "Voice rooms fetched.",
      total,
      stats: { liveRooms, activeSpeakers: onSeat[0]?.n || 0 },
      data: rooms.map(({ ownerId, passwordHash, seats, ...room }) => ({ ...room, owner: ownerId, occupiedSeats: (seats || []).filter((s) => s.userId).length })),
    });
  } catch (error) {
    console.error("admin retrieveVoiceRooms", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

//suspend (closes the room and blocks re-opening) or restore
exports.modifyVoiceRoomSuspension = async (req, res) => {
  try {
    const { voiceRoomId } = req.query;
    if (!mongoose.Types.ObjectId.isValid(voiceRoomId)) return res.status(200).json({ status: false, message: "Invalid voiceRoomId." });

    const room = await VoiceRoom.findById(voiceRoomId).select("_id isSuspended").lean();
    if (!room) return res.status(200).json({ status: false, message: "Room not found." });

    const isSuspended = !room.isSuspended;
    await VoiceRoom.updateOne({ _id: room._id }, { $set: { isSuspended } });
    if (isSuspended) await svc.closeRoom(room._id, "This room was suspended by the admin.");

    await roleSvc.audit(roleSvc.actorOf(req), isSuspended ? "voiceRoom.suspend" : "voiceRoom.restore", "VoiceRoom", room._id, {}, req.ip);
    return res.status(200).json({ status: true, message: isSuspended ? "Room suspended." : "Room restored.", isSuspended });
  } catch (error) {
    console.error("admin modifyVoiceRoomSuspension", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

// ───────── Room list (Sohab layout) ─────────
const roomAdmin = require("../../util/roomAdmin.service");

const roomAction = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    if (error instanceof roomAdmin.RoomAdminError) return res.status(200).json({ status: false, message: error.message });
    console.error(`admin.room.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

const FLAG_LABEL = { isSuspended: ["Room banned.", "Room unbanned."], isHidden: ["Room hidden from the app.", "Room shown in the app."], isPinned: ["Pinned to the top.", "Unpinned."], isRecommended: ["Room recommended.", "Recommendation removed."] };

exports.roomList = roomAction("roomList", (req) => roomAdmin.list(req.query || {}));

exports.roomFlag = roomAction("roomFlag", async (req) => {
  const flag = String(req.body?.flag || "");
  const r = await roomAdmin.setFlag({ id: req.query.voiceRoomId, flag, value: req.body?.value });
  await roleSvc.audit(roleSvc.actorOf(req), `voiceRoom.${flag}`, "VoiceRoom", r._id, { value: r[flag] }, req.ip);
  return { __message: FLAG_LABEL[flag][r[flag] ? 0 : 1], data: r };
});

exports.roomRevise = roomAction("roomRevise", async (req) => {
  const b = req.body || {};
  const row = await roomAdmin.revise({ id: req.query.voiceRoomId, fields: b });
  await roleSvc.audit(roleSvc.actorOf(req), "voiceRoom.revise", "VoiceRoom", row._id, { changed: Object.keys(b).filter((k) => k !== "password") }, req.ip);
  return { __message: "Room updated.", data: row };
});

exports.roomSeats = roomAction("roomSeats", (req) => roomAdmin.seatsOf(req.query.voiceRoomId));

exports.roomMicSettings = roomAction("roomMicSettings", async (req) => {
  const b = req.body || {};
  const r = await roomAdmin.micSettings({ id: req.query.voiceRoomId, seatCount: b.seatCount, lockedSeats: b.lockedSeats, micMode: b.micMode });
  await roleSvc.audit(roleSvc.actorOf(req), "voiceRoom.mic", "VoiceRoom", req.query.voiceRoomId, { seatCount: r.seatCount, micMode: r.micMode }, req.ip);
  return { __message: "Microphone positions saved.", data: r };
});

exports.roomGiftHistory = roomAction("roomGiftHistory", (req) => roomAdmin.giftHistory({ id: req.query.voiceRoomId, start: req.query.start, limit: req.query.limit }));

exports.roomClearChat = roomAction("roomClearChat", async (req) => {
  const r = await roomAdmin.clearChat({ id: req.query.voiceRoomId });
  await roleSvc.audit(roleSvc.actorOf(req), "voiceRoom.clearChat", "VoiceRoom", r._id, {}, req.ip);
  return { __message: "Public chat cleaned up.", data: r };
});
