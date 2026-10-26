//Ban management: account, device and IP bans with an end time (or permanent).
//An account ban sets User.isBlock, which every API call already checks; device and IP bans stop logins,
//and IP bans also stop API calls (cached set of banned IPs, refreshed on every change and each minute).
const mongoose = require("mongoose");
const net = require("net");

const Ban = require("../models/ban.model");
const User = require("../models/user.model");

class BanError extends Error {}

const TYPES = ["account", "device", "ip"];
const TYPE_LABEL = { account: "Account ban", device: "Device ban", ip: "IP ban" };
const MAX_DAYS = 36500;

const clean = (v, max) => String(v || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
//"::ffff:1.2.3.4" (IPv4 seen by an IPv6 socket) is the same address as "1.2.3.4"
const normIp = (v) => clean(v, 64).replace(/^::ffff:/i, "").toLowerCase();

const activeFilter = (now = new Date()) => ({ status: "active", startAt: { $lte: now }, $or: [{ endAt: null }, { endAt: { $gt: now } }] });

// ───────── banned IP cache ─────────
let bannedIps = new Set();
let ipsLoadedAt = 0;
const refreshIps = async () => {
  const rows = await Ban.find({ ...activeFilter(), type: "ip" }).select("ip").lean();
  bannedIps = new Set(rows.map((r) => normIp(r.ip)).filter(Boolean));
  ipsLoadedAt = Date.now();
};
/** Synchronous check used by the auth middleware (refreshes in the background once a minute). */
const isIpBanned = (ip) => {
  if (Date.now() - ipsLoadedAt > 60 * 1000) {
    ipsLoadedAt = Date.now();
    refreshIps().catch((e) => console.error("ban ip cache", e?.message));
  }
  const v = normIp(ip);
  return Boolean(v) && bannedIps.has(v);
};

// ───────── account ban ↔ User.isBlock ─────────
const syncAccount = async (userId) => {
  if (!userId) return;
  const banned = await Ban.exists({ ...activeFilter(), type: "account", userId });
  await User.updateOne({ _id: userId }, { $set: { isBlock: Boolean(banned) } });
};

const nextBanId = async () => {
  const last = await Ban.findOne().sort({ banId: -1 }).select("banId").lean();
  return (last?.banId || 41000) + 1;
};

const findUser = async (dreamId) => {
  const id = clean(dreamId, 20);
  if (!id) return null;
  return User.findOne({ $or: [{ uniqueId: id }, { specialId: id }] }).select("_id name image uniqueId specialId identity ipAddress isBlock").lean();
};

/** end time from { days } (0 or empty = permanent) or an explicit endAt */
const endOf = ({ days, endAt }, from = new Date()) => {
  if (endAt) {
    const d = new Date(endAt);
    if (Number.isNaN(d.getTime())) throw new BanError("Invalid end time.");
    if (d <= from) throw new BanError("The end time must be in the future.");
    return d;
  }
  const n = Number(days || 0);
  if (!Number.isFinite(n) || n < 0 || n > MAX_DAYS) throw new BanError("Choose a valid ban duration.");
  return n === 0 ? null : new Date(from.getTime() + n * 24 * 3600 * 1000);
};

const rowOf = (b, user) => ({
  _id: b._id,
  banId: b.banId,
  type: b.type,
  typeLabel: TYPE_LABEL[b.type],
  userId: b.userId,
  uniqueId: b.uniqueId,
  user: user ? { _id: user._id, name: user.name, image: user.image, uniqueId: user.uniqueId, specialId: user.specialId || "" } : null,
  deviceId: b.deviceId,
  ip: b.ip,
  reason: b.reason,
  startAt: b.startAt,
  endAt: b.endAt,
  //"ended" as soon as the end time passed, even before the sweep stored it
  status: b.status === "active" && b.endAt && new Date(b.endAt) <= new Date() ? "ended" : b.status,
  unlockedAt: b.unlockedAt,
  unlockNote: b.unlockNote,
  createdBy: b.createdBy?.email || b.createdBy?.type || "",
  unlockedBy: b.unlockedBy?.email || b.unlockedBy?.type || "",
  createdAt: b.createdAt,
});

/**
 * New ban. Dream ID alone is enough: a device or IP ban then uses that user's last device / IP.
 * One active ban per target: banning the same account, device or IP again extends the existing record.
 */
const create = async ({ actor, type, dreamId, deviceId, ip, reason, days, endAt }) => {
  if (!TYPES.includes(type)) throw new BanError("Choose the ban type.");
  const user = dreamId ? await findUser(dreamId) : null;
  if (dreamId && !user) throw new BanError("No user with this Dream ID.");
  const doc = { type, reason: clean(reason, 300), userId: user?._id || null, uniqueId: user ? user.specialId || user.uniqueId : "" };
  if (type === "account") {
    if (!user) throw new BanError("Enter the Dream ID to ban.");
  } else if (type === "device") {
    doc.deviceId = clean(deviceId, 200) || clean(user?.identity, 200);
    if (!doc.deviceId) throw new BanError(user ? "This user has no device number on record. Enter it." : "Enter the device number or a Dream ID.");
  } else {
    doc.ip = normIp(ip) || normIp(user?.ipAddress);
    if (!doc.ip) throw new BanError(user ? "This user has no IP on record. Enter it." : "Enter the IP address or a Dream ID.");
    if (!net.isIP(doc.ip)) throw new BanError("Enter a valid IP address.");
  }
  const now = new Date();
  doc.endAt = endOf({ days, endAt }, now);

  const target = type === "account" ? { userId: doc.userId } : type === "device" ? { deviceId: doc.deviceId } : { ip: doc.ip };
  let ban = await Ban.findOne({ ...activeFilter(now), type, ...target });
  if (ban) {
    Object.assign(ban, { endAt: doc.endAt, reason: doc.reason || ban.reason, startAt: now });
    await ban.save();
  } else {
    for (let attempt = 0; ; attempt++) {
      try {
        ban = await Ban.create({ ...doc, banId: await nextBanId(), startAt: now, createdBy: actor || {} });
        break;
      } catch (error) {
        if (error?.code === 11000 && error?.keyPattern?.banId && attempt < 5) continue; //two bans at once
        throw error;
      }
    }
  }
  if (type === "account") await syncAccount(doc.userId);
  if (type === "ip") await refreshIps();
  return rowOf(ban.toObject(), user);
};

/** Revise: new reason and / or a new end time (counted from now) of an active ban. */
const revise = async ({ id, reason, days, endAt }) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw new BanError("Invalid ban.");
  const ban = await Ban.findById(id);
  if (!ban) throw new BanError("Ban not found.");
  if (rowOf(ban.toObject()).status !== "active") throw new BanError("This ban is no longer active. Create a new one.");
  if (reason !== undefined) ban.reason = clean(reason, 300);
  if (days !== undefined || endAt !== undefined) ban.endAt = endOf({ days, endAt });
  await ban.save();
  if (ban.type === "account") await syncAccount(ban.userId);
  if (ban.type === "ip") await refreshIps();
  const user = ban.userId ? await User.findById(ban.userId).select("_id name image uniqueId specialId").lean() : null;
  return rowOf(ban.toObject(), user);
};

/** Unlock (lift) one or more active bans. */
const unlock = async ({ actor, ids, note }) => {
  const list = (Array.isArray(ids) ? ids : [ids]).filter((id) => mongoose.Types.ObjectId.isValid(id));
  if (!list.length) throw new BanError("Select the bans to unlock.");
  const bans = await Ban.find({ _id: { $in: list }, status: "active" }).lean();
  if (!bans.length) throw new BanError("These bans are already lifted or ended.");
  await Ban.updateMany(
    { _id: { $in: bans.map((b) => b._id) }, status: "active" },
    { $set: { status: "unlocked", unlockedAt: new Date(), unlockNote: clean(note, 200), unlockedBy: actor || {} } },
  );
  for (const userId of new Set(bans.filter((b) => b.type === "account").map((b) => String(b.userId)))) await syncAccount(userId);
  if (bans.some((b) => b.type === "ip")) await refreshIps();
  return { unlocked: bans.length };
};

/** Lifts every active account ban of a user (the Block switch in the user list). */
const unlockUser = async ({ actor, userId, note }) => {
  const ids = (await Ban.find({ type: "account", userId, status: "active" }).select("_id").lean()).map((b) => b._id);
  if (ids.length) await unlock({ actor, ids, note });
  await syncAccount(userId);
};

/** Marks bans whose end time passed as ended and unblocks those accounts (runs every minute). */
const sweep = async () => {
  const now = new Date();
  const due = await Ban.find({ status: "active", endAt: { $ne: null, $lte: now } }).select("_id type userId").lean();
  if (!due.length) return 0;
  await Ban.updateMany({ _id: { $in: due.map((b) => b._id) } }, { $set: { status: "ended" } });
  for (const userId of new Set(due.filter((b) => b.type === "account").map((b) => String(b.userId)))) await syncAccount(userId);
  if (due.some((b) => b.type === "ip")) await refreshIps();
  return due.length;
};

/** Login gate: a banned device or IP cannot sign in or sign up. Returns the message, or null. */
const loginBlock = async ({ deviceId, ip }) => {
  const or = [];
  if (clean(deviceId, 200)) or.push({ type: "device", deviceId: clean(deviceId, 200) });
  if (normIp(ip)) or.push({ type: "ip", ip: normIp(ip) });
  if (!or.length) return null;
  const ban = await Ban.findOne({ ...activeFilter(), $and: [{ $or: or }] }).select("type endAt").lean();
  if (!ban) return null;
  const until = ban.endAt ? ` until ${new Date(ban.endAt).toLocaleString("en-US", { timeZone: "Asia/Kolkata" })}` : "";
  return `🚷 This ${ban.type === "ip" ? "network" : "device"} is banned by the admin${until}.`;
};

const list = async ({ dreamId, deviceId, ip, type, status, start = 1, limit = 10 }) => {
  const and = [];
  if (clean(dreamId, 20)) {
    const user = await findUser(dreamId);
    and.push({ $or: [{ uniqueId: clean(dreamId, 20) }, ...(user ? [{ userId: user._id }] : [])] });
  }
  if (clean(deviceId, 200)) and.push({ deviceId: clean(deviceId, 200) });
  if (normIp(ip)) and.push({ ip: normIp(ip) });
  if (TYPES.includes(type)) and.push({ type });
  const now = new Date();
  if (status === "active") and.push(activeFilter(now));
  else if (status === "ended") and.push({ $or: [{ status: "ended" }, { status: "active", endAt: { $ne: null, $lte: now } }] });
  else if (status === "unlocked") and.push({ status: "unlocked" });
  const q = and.length ? { $and: and } : {};
  const page = Math.max(1, parseInt(start, 10) || 1);
  const size = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
  const [rows, total] = await Promise.all([Ban.find(q).sort({ createdAt: -1 }).skip((page - 1) * size).limit(size).lean(), Ban.countDocuments(q)]);
  const users = await User.find({ _id: { $in: rows.map((r) => r.userId).filter(Boolean) } }).select("_id name image uniqueId specialId").lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return { total, rows: rows.map((r) => rowOf(r, byId.get(String(r.userId)))) };
};

/** Panel helper: the device and IP on record for a Dream ID (to fill the New ban form). */
const lookup = async (dreamId) => {
  const user = await findUser(dreamId);
  if (!user) throw new BanError("No user with this Dream ID.");
  const active = await Ban.find({ ...activeFilter(), userId: user._id }).select("type").lean();
  return { _id: user._id, name: user.name, image: user.image, uniqueId: user.specialId || user.uniqueId, deviceId: user.identity || "", ip: normIp(user.ipAddress), isBlock: user.isBlock, activeBans: active.map((b) => b.type) };
};

module.exports = { BanError, TYPES, create, revise, unlock, unlockUser, sweep, loginBlock, isIpBanned, refreshIps, list, lookup, normIp };
