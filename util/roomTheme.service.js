//Chatroom Theme: the party-room backgrounds. One theme is the default of every room; the room owner can pick another theme or
//upload a picture; the admin can fix a theme (or a picture) on one room, and then the owner cannot change it.
const mongoose = require("mongoose");

const VoiceRoom = require("../models/voiceRoom.model");
const User = require("../models/user.model");
const { getConfig, updateConfig } = require("./royalConfig");
const { deleteFile } = require("./deletefile");

class RoomThemeError extends Error {}

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const ownUpload = (image) => /^storage\/(?!themes\/)/.test(image || ""); //uploaded in the admin panel (bundled art stays)

const activeThemes = (cfg) => (cfg.roomThemes || []).filter((t) => t.isActive !== false);
/** the default theme: the one the admin chose, else the first active one */
const defaultOf = (cfg) => {
  const list = activeThemes(cfg);
  return list.find((t) => t.key === cfg.defaultRoomTheme) || list[0] || null;
};

/**
 * What a room shows: the admin's fixed theme / picture, else the owner's picture or theme, else the default.
 * A theme that was deleted or turned off falls back to the default.
 */
const resolve = (room, cfg) => {
  const list = activeThemes(cfg);
  const art = (key) => list.find((t) => t.key === key)?.image || "";
  const fallback = defaultOf(cfg);
  if (room.adminTheme) {
    const image = room.adminTheme === "custom" ? room.adminThemeImage : art(room.adminTheme);
    if (image) return { image, key: room.adminTheme, source: "admin", locked: true };
  }
  if (room.theme === "custom" && room.themeImage) return { image: room.themeImage, key: "custom", source: "owner", locked: false };
  if (room.theme && art(room.theme)) return { image: art(room.theme), key: room.theme, source: "owner", locked: false };
  return { image: fallback?.image || "", key: fallback?.key || "", source: "default", locked: false };
};

const backgroundOf = async (room) => resolve(room, await getConfig());

// ───────── Admin: theme library ─────────

const library = async () => {
  const cfg = await getConfig();
  const def = defaultOf(cfg);
  const [owner, admin] = await Promise.all([
    VoiceRoom.aggregate([{ $match: { adminTheme: { $in: ["", null] } } }, { $group: { _id: "$theme", n: { $sum: 1 } } }]),
    VoiceRoom.aggregate([{ $match: { adminTheme: { $nin: ["", null] } } }, { $group: { _id: "$adminTheme", n: { $sum: 1 } } }]),
  ]);
  const count = (list, key) => list.find((x) => x._id === key)?.n || 0;
  return {
    defaultKey: def?.key || "",
    themes: (cfg.roomThemes || []).map((t) => ({ ...t, isActive: t.isActive !== false, isDefault: t.key === def?.key, ownerRooms: count(owner, t.key), adminRooms: count(admin, t.key) })),
  };
};

const saveList = (list) => updateConfig({ roomThemes: list });

const addTheme = async ({ name, image }) => {
  const title = clean(name, 30);
  if (!title) throw new RoomThemeError("Enter the theme name.");
  if (!image) throw new RoomThemeError("Choose the background picture.");
  const cfg = await getConfig();
  const key = `t${Date.now().toString(36)}`;
  await saveList([...(cfg.roomThemes || []), { key, name: title, image, isActive: true }]);
  return { key, name: title, image };
};

const updateTheme = async (key, { name, image, isActive }) => {
  const cfg = await getConfig();
  const list = (cfg.roomThemes || []).map((t) => ({ ...t }));
  const t = list.find((x) => x.key === key);
  if (!t) throw new RoomThemeError("Theme not found.");
  if (name !== undefined) {
    t.name = clean(name, 30);
    if (!t.name) throw new RoomThemeError("Enter the theme name.");
  }
  const old = t.image;
  if (image) t.image = image;
  if (isActive !== undefined) {
    const on = isActive === true || isActive === "true";
    if (!on && defaultOf(cfg)?.key === key) throw new RoomThemeError("This is the default theme. Choose another default first.");
    t.isActive = on;
  }
  await saveList(list);
  if (image && old !== image && ownUpload(old)) deleteFile({ path: old });
  return t;
};

/** rooms that used it show the default; rooms the admin fixed on it go back to the owner's / default background */
const removeTheme = async (key) => {
  const cfg = await getConfig();
  const t = (cfg.roomThemes || []).find((x) => x.key === key);
  if (!t) throw new RoomThemeError("Theme not found.");
  if (defaultOf(cfg)?.key === key) throw new RoomThemeError("This is the default theme. Choose another default first.");
  await saveList((cfg.roomThemes || []).filter((x) => x.key !== key));
  const locked = (await VoiceRoom.find({ adminTheme: key }).select("_id").lean()).map((r) => r._id);
  const freed = await VoiceRoom.updateMany({ adminTheme: key }, { $set: { adminTheme: "", adminThemeImage: "" } });
  if (ownUpload(t.image)) deleteFile({ path: t.image });
  await refreshLive({ $or: [{ theme: key }, { _id: { $in: locked } }] });
  return { ...t, unlocked: freed.modifiedCount || 0 };
};

const setDefault = async (key) => {
  const cfg = await getConfig();
  const t = activeThemes(cfg).find((x) => x.key === key);
  if (!t) throw new RoomThemeError("Choose a theme that is turned on.");
  await updateConfig({ defaultRoomTheme: key });
  await refreshLive({ adminTheme: { $in: ["", null] } });
  return t;
};

/** every room without an admin theme goes back to the default (owners' choices are cleared) */
const applyDefaultToAll = async () => {
  const r = await VoiceRoom.updateMany({ adminTheme: { $in: ["", null] }, theme: { $ne: "" } }, { $set: { theme: "" } });
  await refreshLive({ adminTheme: { $in: ["", null] } });
  return { rooms: r.modifiedCount || 0 };
};

// ───────── Admin: one room ─────────

/** open rooms show the new background at once */
const refreshLive = async (match) => {
  const svc = require("./voiceRoom.service");
  const rooms = await VoiceRoom.find({ ...match, isActive: true }).select("_id").limit(500).lean();
  for (const r of rooms) await svc.broadcastState(r._id).catch(() => null);
};

const findRoom = async (id) => {
  const key = clean(id, 40);
  const room = mongoose.Types.ObjectId.isValid(key) ? await VoiceRoom.findById(key) : await VoiceRoom.findOne({ roomId: key });
  if (!room) throw new RoomThemeError("Room not found.");
  return room;
};

const rooms = async ({ q = "", show = "", page = 1, limit = 20 } = {}) => {
  const filter = {};
  const term = clean(q, 40);
  if (term) {
    const owners = await User.find({ $or: [{ uniqueId: term }, { specialId: term }] }).select("_id").lean();
    filter.$or = [{ roomId: term }, { name: { $regex: term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }, { ownerId: { $in: owners.map((o) => o._id) } }];
  }
  if (show === "admin") filter.adminTheme = { $nin: ["", null] };
  if (show === "open") filter.isActive = true;
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const [total, list, cfg] = await Promise.all([
    VoiceRoom.countDocuments(filter),
    VoiceRoom.find(filter)
      .sort({ isActive: -1, participantCount: -1, createdAt: -1 })
      .skip((p - 1) * l)
      .limit(l)
      .select("roomId name coverImage theme themeImage adminTheme adminThemeImage adminThemeBy adminThemeAt ownerId isActive participantCount isDemo")
      .populate("ownerId", "name uniqueId specialId")
      .lean(),
    getConfig(),
  ]);
  return { total, rooms: list.map((r) => ({ ...r, owner: r.ownerId, ownerId: r.ownerId?._id, background: resolve(r, cfg) })) };
};

/** fix a theme (key) or a picture (image) on one room */
const setRoom = async ({ roomId, key, image, by }) => {
  const room = await findRoom(roomId);
  const cfg = await getConfig();
  if (image) {
    if (room.adminTheme === "custom" && ownUpload(room.adminThemeImage)) deleteFile({ path: room.adminThemeImage });
    room.adminTheme = "custom";
    room.adminThemeImage = image;
  } else {
    if (!activeThemes(cfg).some((t) => t.key === key)) throw new RoomThemeError("Choose a theme that is turned on.");
    if (ownUpload(room.adminThemeImage) && !(cfg.roomThemes || []).some((t) => t.image === room.adminThemeImage)) deleteFile({ path: room.adminThemeImage });
    room.adminTheme = key;
    room.adminThemeImage = "";
  }
  room.adminThemeBy = by || "";
  room.adminThemeAt = new Date();
  await room.save();
  if (room.isActive) await require("./voiceRoom.service").broadcastState(room._id);
  return { roomId: room.roomId, name: room.name, background: resolve(room.toObject(), cfg) };
};

/** the room goes back to the owner's choice (or the default) */
const clearRoom = async (roomId) => {
  const room = await findRoom(roomId);
  if (!room.adminTheme) throw new RoomThemeError("This room has no admin theme.");
  if (room.adminTheme === "custom" && ownUpload(room.adminThemeImage)) deleteFile({ path: room.adminThemeImage });
  room.adminTheme = "";
  room.adminThemeImage = "";
  await room.save();
  if (room.isActive) await require("./voiceRoom.service").broadcastState(room._id);
  return { roomId: room.roomId, name: room.name, background: resolve(room.toObject(), await getConfig()) };
};

module.exports = { RoomThemeError, resolve, backgroundOf, defaultOf, library, addTheme, updateTheme, removeTheme, setDefault, applyDefaultToAll, rooms, setRoom, clearRoom };
