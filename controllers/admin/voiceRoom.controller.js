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
