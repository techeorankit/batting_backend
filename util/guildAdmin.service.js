//Admin "Guild" pages: guilds are the app's agencies (Family + FamilyMember); members are their anchors.
//Guild information · Guild members · Anchor operation record · Guild anchor daily reward record (a report of gift income).
const crypto = require("crypto");
const mongoose = require("mongoose");

const Family = require("../models/family.model");
const FamilyMember = require("../models/familyMember.model");
const FamilyApplication = require("../models/familyApplication.model");
const GuildLog = require("../models/guildLog.model");
const User = require("../models/user.model");
const History = require("../models/history.model");
const { HISTORY_TYPE } = require("../types/constant");
const { guildLog } = require("./guildLog");

class GuildError extends Error {}

const USER_FIELDS = "_id name image uniqueId specialId identity";
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const paging = (q) => {
  const start = Math.max(1, parseInt(q.start, 10) || 1);
  const limit = Math.min(5000, Math.max(1, parseInt(q.limit, 10) || 10)); //export asks for many rows at once
  return { start, limit, skip: (start - 1) * limit };
};
const idOf = (u) => u?.specialId || u?.uniqueId || "";
//guild level from the coins its members gifted (same curve as room levels)
const levelOf = (contribution) => Math.min(99, Math.floor(Math.sqrt(Math.max(0, Number(contribution) || 0) / 1000)));
//day boundaries in India, the app's day
const IST = 5.5 * 3600 * 1000;
const dayStart = (v) => {
  const d = new Date(new Date(v).getTime() + IST);
  d.setUTCHours(0, 0, 0, 0);
  return new Date(d.getTime() - IST);
};
const range = (from, to) => {
  const out = {};
  if (from && !Number.isNaN(new Date(from).getTime())) out.$gte = dayStart(from);
  if (to && !Number.isNaN(new Date(to).getTime())) out.$lt = new Date(dayStart(to).getTime() + 24 * 3600 * 1000);
  return Object.keys(out).length ? out : null;
};
const findUser = async (dreamId) => {
  const id = clean(dreamId, 20);
  return id ? User.findOne({ $or: [{ uniqueId: id }, { specialId: id }] }).select(USER_FIELDS).lean() : null;
};
const findGuild = async (key) => {
  const k = clean(key, 40);
  if (!k) return null;
  const or = [{ familyId: k }];
  if (mongoose.Types.ObjectId.isValid(k)) or.push({ _id: k });
  return Family.findOne({ $or: or, isDisbanded: false }).lean();
};
const newGuildCode = async () => {
  for (let i = 0; i < 20; i++) {
    const id = String(crypto.randomInt(100000, 999999));
    if (!(await Family.exists({ familyId: id }))) return id;
  }
  throw new Error("Could not generate a guild id");
};

// ───────── Guild information ─────────

/** filters: guildId (public id), name, ownerDream */
const guilds = async (q = {}) => {
  const { limit, skip } = paging(q);
  const and = [{ isDisbanded: false }];
  if (clean(q.guildId, 20)) and.push({ familyId: clean(q.guildId, 20) });
  if (clean(q.name, 30)) and.push({ name: { $regex: escape(clean(q.name, 30)), $options: "i" } });
  if (clean(q.ownerDream, 20)) {
    const owner = await findUser(q.ownerDream);
    and.push({ ownerId: owner?._id || null });
  }
  const filter = { $and: and };
  const [rows, total] = await Promise.all([Family.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate("ownerId", USER_FIELDS).lean(), Family.countDocuments(filter)]);
  return {
    total,
    rows: rows.map(({ ownerId, ...f }) => ({ ...f, owner: ownerId, ownerDream: idOf(ownerId), level: levelOf(f.contribution) })),
  };
};

/** New guild for a user who is in no guild yet (no creation fee from the panel). */
const createGuild = async ({ actor, ownerDream, name, announcement, image, maxMembers }) => {
  const owner = await findUser(ownerDream);
  if (!owner) throw new GuildError("No user with this Dream ID.");
  const title = clean(name, 30);
  if (title.length < 2) throw new GuildError("Guild name must have at least 2 characters.");
  if (await FamilyMember.exists({ userId: owner._id })) throw new GuildError("This user is already in a guild.");
  const max = Math.min(500, Math.max(2, parseInt(maxMembers, 10) || 20));
  const family = await Family.create({ familyId: await newGuildCode(), name: title, announcement: clean(announcement, 300), image: image || "", ownerId: owner._id, maxMembers: max });
  try {
    await FamilyMember.create({ familyId: family._id, userId: owner._id, role: "owner" });
  } catch (error) {
    await Family.deleteOne({ _id: family._id });
    throw new GuildError("This user is already in a guild.");
  }
  await User.updateOne({ _id: owner._id }, { $set: { familyId: family._id } });
  await guildLog({ family, users: owner._id, type: "create", operator: actor, detail: "created in the admin panel" });
  return family.toObject();
};

const reviseGuild = async ({ id, name, announcement, image, maxMembers }) => {
  const family = await Family.findOne({ _id: mongoose.Types.ObjectId.isValid(id) ? id : null, isDisbanded: false });
  if (!family) throw new GuildError("Guild not found.");
  if (name !== undefined) {
    const title = clean(name, 30);
    if (title.length < 2) throw new GuildError("Guild name must have at least 2 characters.");
    family.name = title;
  }
  if (announcement !== undefined) family.announcement = clean(announcement, 300);
  if (image) family.image = image;
  if (maxMembers !== undefined && String(maxMembers).trim() !== "") {
    const max = parseInt(maxMembers, 10);
    if (!Number.isFinite(max) || max < Math.max(2, family.memberCount) || max > 500) throw new GuildError(`Max members must be ${Math.max(2, family.memberCount)} to 500.`);
    family.maxMembers = max;
  }
  await family.save();
  return family.toObject();
};

/** Delete = disband: every member leaves, pending applications are closed. */
const disbandGuild = async ({ actor, id }) => {
  const family = await Family.findOne({ _id: mongoose.Types.ObjectId.isValid(id) ? id : null, isDisbanded: false }).lean();
  if (!family) throw new GuildError("Guild not found.");
  const memberIds = await FamilyMember.find({ familyId: family._id }).distinct("userId");
  await Promise.all([
    FamilyMember.deleteMany({ familyId: family._id }),
    Family.updateOne({ _id: family._id }, { $set: { isDisbanded: true, memberCount: 0 } }),
    User.updateMany({ _id: { $in: memberIds } }, { $set: { familyId: null } }),
    FamilyApplication.updateMany({ familyId: family._id, status: "pending" }, { $set: { status: "rejected" } }),
  ]);
  await guildLog({ family, users: memberIds, type: "disband", operator: actor, detail: "deleted in the admin panel" });
  return { _id: family._id, members: memberIds.length };
};

// ───────── Guild members ─────────

/** gift coins each user received in voice rooms in the period (the anchors' income) */
const incomeOf = async (userIds, period) => {
  if (!userIds.length) return new Map();
  const rows = await History.aggregate([
    { $match: { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, receiverUserId: { $in: userIds }, ...(period ? { createdAt: period } : {}) } },
    { $group: { _id: "$receiverUserId", coins: { $sum: "$userCoin" } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.coins]));
};

/** filters: guild (public id or name), ownerDream, memberDream, deviceId, from / to (income period and "new" counts) */
const members = async (q = {}) => {
  const { limit, skip } = paging(q);
  const period = range(q.from, q.to);
  const and = [];
  const g = clean(q.guild, 30);
  if (g) {
    const fams = await Family.find({ isDisbanded: false, $or: [{ familyId: g }, { name: { $regex: escape(g), $options: "i" } }] }).select("_id").lean();
    and.push({ familyId: { $in: fams.map((f) => f._id) } });
  }
  if (clean(q.ownerDream, 20)) {
    const owner = await findUser(q.ownerDream);
    const fams = owner ? await Family.find({ ownerId: owner._id, isDisbanded: false }).select("_id").lean() : [];
    and.push({ familyId: { $in: fams.map((f) => f._id) } });
  }
  if (clean(q.memberDream, 20)) {
    const m = await findUser(q.memberDream);
    and.push({ userId: m?._id || null });
  }
  if (clean(q.deviceId, 200)) {
    const devs = await User.find({ identity: clean(q.deviceId, 200) }).select("_id").lean();
    and.push({ userId: { $in: devs.map((d) => d._id) } });
  }
  const filter = and.length ? { $and: and } : {};
  const [rows, total, allIds] = await Promise.all([
    FamilyMember.find(filter).sort({ familyId: 1, role: 1, createdAt: 1 }).skip(skip).limit(limit).populate("userId", USER_FIELDS).populate({ path: "familyId", select: "_id familyId name ownerId", populate: { path: "ownerId", select: USER_FIELDS } }).lean(),
    FamilyMember.countDocuments(filter),
    FamilyMember.find(filter).distinct("userId"),
  ]);
  const [pageIncome, allIncome, newMembers, newGuilds] = await Promise.all([
    incomeOf(rows.map((r) => r.userId?._id).filter(Boolean), period),
    incomeOf(allIds, period),
    FamilyMember.countDocuments({ ...filter, role: { $ne: "owner" }, ...(period ? { createdAt: period } : {}) }),
    Family.countDocuments({ isDisbanded: false, ...(period ? { createdAt: period } : {}) }),
  ]);
  return {
    total,
    summary: { totalIncome: [...allIncome.values()].reduce((a, b) => a + b, 0), newMembers, newGuilds },
    rows: rows
      .filter((r) => r.userId && r.familyId)
      .map((r) => ({
        _id: r._id,
        guild: { _id: r.familyId._id, guildId: r.familyId.familyId, name: r.familyId.name, ownerDream: idOf(r.familyId.ownerId) },
        role: r.role,
        user: { _id: r.userId._id, name: r.userId.name, image: r.userId.image, dreamId: idOf(r.userId), deviceId: r.userId.identity || "" },
        income: pageIncome.get(String(r.userId._id)) || 0,
        joinedAt: r.createdAt,
      })),
  };
};

/** Add a user (in no guild yet) to a guild as member or admin. */
const addMember = async ({ actor, guild, dreamId, role = "member" }) => {
  const family = await findGuild(guild);
  if (!family) throw new GuildError("Guild not found.");
  const user = await findUser(dreamId);
  if (!user) throw new GuildError("No user with this Dream ID.");
  if (await FamilyMember.exists({ userId: user._id })) throw new GuildError("This user is already in a guild.");
  const r = role === "admin" ? "admin" : "member";
  const fam = await Family.findOneAndUpdate({ _id: family._id, isDisbanded: false, $expr: { $lt: ["$memberCount", "$maxMembers"] } }, { $inc: { memberCount: 1 } }, { new: true }).lean();
  if (!fam) throw new GuildError("This guild is full. Raise its max members first.");
  try {
    await FamilyMember.create({ familyId: family._id, userId: user._id, role: r });
  } catch (error) {
    await Family.updateOne({ _id: family._id }, { $inc: { memberCount: -1 } });
    throw new GuildError("This user is already in a guild.");
  }
  await Promise.all([
    User.updateOne({ _id: user._id }, { $set: { familyId: family._id } }),
    FamilyApplication.updateMany({ userId: user._id, status: "pending" }, { $set: { status: "rejected" } }),
  ]);
  await guildLog({ family, users: user._id, type: "add", operator: actor, detail: `added as ${r}` });
  return { guildId: family.familyId, dreamId: idOf(user), role: r };
};

/** Revise a member's role: member / admin, or owner (the old owner becomes admin). */
const setRole = async ({ actor, id, role }) => {
  if (!["member", "admin", "owner"].includes(role)) throw new GuildError("Choose member, admin or owner.");
  const m = await FamilyMember.findById(mongoose.Types.ObjectId.isValid(id) ? id : null).lean();
  if (!m) throw new GuildError("Member not found.");
  const family = await Family.findOne({ _id: m.familyId, isDisbanded: false }).lean();
  if (!family) throw new GuildError("Guild not found.");
  if (m.role === role) return { role };
  if (m.role === "owner") throw new GuildError("Choose another member as owner; the current owner then becomes admin.");
  if (role === "owner") {
    await FamilyMember.updateOne({ familyId: family._id, role: "owner" }, { $set: { role: "admin" } });
    await FamilyMember.updateOne({ _id: m._id }, { $set: { role: "owner" } });
    await Family.updateOne({ _id: family._id }, { $set: { ownerId: m.userId } });
    await guildLog({ family, users: m.userId, type: "transfer", operator: actor, detail: "made owner" });
  } else {
    await FamilyMember.updateOne({ _id: m._id }, { $set: { role } });
    await guildLog({ family, users: m.userId, type: "role", operator: actor, detail: `${m.role} → ${role}` });
  }
  return { role };
};

const removeMember = async ({ actor, id }) => {
  const m = await FamilyMember.findById(mongoose.Types.ObjectId.isValid(id) ? id : null).lean();
  if (!m) throw new GuildError("Member not found.");
  if (m.role === "owner") throw new GuildError("The owner cannot be removed. Make another member owner, or delete the guild.");
  const family = await Family.findById(m.familyId).lean();
  const removed = await FamilyMember.deleteOne({ _id: m._id });
  if (removed.deletedCount === 1) {
    await Promise.all([Family.updateOne({ _id: m.familyId }, { $inc: { memberCount: -1 } }), User.updateOne({ _id: m.userId }, { $set: { familyId: null } })]);
    if (family) await guildLog({ family, users: m.userId, type: "remove", operator: actor, detail: "removed in the admin panel" });
  }
  return { removed: removed.deletedCount === 1 };
};

// ───────── Anchor operation record ─────────

const operations = async (q = {}) => {
  const { limit, skip } = paging(q);
  const filter = {};
  if (clean(q.anchorDream, 20)) {
    const u = await findUser(q.anchorDream);
    filter.$or = [{ userUniqueId: clean(q.anchorDream, 20) }, ...(u ? [{ userId: u._id }] : [])];
  }
  if (GuildLog.GUILD_LOG_TYPES.includes(q.type)) filter.type = q.type;
  const [rows, total] = await Promise.all([GuildLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), GuildLog.countDocuments(filter)]);
  return { total, types: GuildLog.GUILD_LOG_TYPES, rows };
};

// ───────── Guild anchor daily reward record ─────────

/**
 * Per member and day (India time): the gift coins they received in voice rooms. Gift income is paid to the
 * receiver when the gift is sent, so every row is already credited; this page only reports it.
 */
const dailyRewards = async (q = {}) => {
  const { limit, skip } = paging(q);
  const memberRows = await FamilyMember.find({}).select("userId familyId").lean();
  let memberIds = memberRows.map((m) => m.userId);
  if (clean(q.dreamId, 20)) {
    const u = await findUser(q.dreamId);
    memberIds = u ? memberIds.filter((id) => String(id) === String(u._id)) : [];
  }
  const period = range(q.from, q.to);
  const match = { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, receiverUserId: { $in: memberIds }, ...(period ? { createdAt: period } : {}) };
  const day = { $dateToString: { format: "%Y%m%d", date: "$createdAt", timezone: "+05:30" } };
  const [out] = await History.aggregate([
    { $match: match },
    { $group: { _id: { day, user: "$receiverUserId" }, coins: { $sum: "$userCoin" }, gifts: { $sum: 1 }, last: { $max: "$createdAt" } } },
    {
      $facet: {
        rows: [{ $sort: { "_id.day": -1, coins: -1 } }, { $skip: skip }, { $limit: limit }],
        total: [{ $count: "n" }],
        sum: [{ $group: { _id: null, coins: { $sum: "$coins" }, people: { $addToSet: "$_id.user" } } }],
      },
    },
  ]);
  const rows = out?.rows || [];
  const users = await User.find({ _id: { $in: rows.map((r) => r._id.user) } }).select(USER_FIELDS).lean();
  const byUser = new Map(users.map((u) => [String(u._id), u]));
  const familyOf = new Map(memberRows.map((m) => [String(m.userId), m.familyId]));
  const fams = await Family.find({ _id: { $in: [...new Set(rows.map((r) => String(familyOf.get(String(r._id.user)))))].filter(mongoose.Types.ObjectId.isValid) } }).select("_id familyId name").lean();
  const famById = new Map(fams.map((f) => [String(f._id), f]));
  return {
    total: out?.total?.[0]?.n || 0,
    summary: { totalIncome: out?.sum?.[0]?.coins || 0, people: out?.sum?.[0]?.people?.length || 0 },
    rows: rows.map((r) => {
      const u = byUser.get(String(r._id.user));
      const f = famById.get(String(familyOf.get(String(r._id.user))));
      return { day: r._id.day, userId: r._id.user, dreamId: idOf(u), name: u?.name || "", guildId: f?.familyId || "", guildName: f?.name || "", coins: r.coins, gifts: r.gifts, status: "credited", createdAt: r.last };
    }),
  };
};

/** Details of one row: the gifts of that day. */
const dailyRewardDetail = async ({ userId, day }) => {
  if (!mongoose.Types.ObjectId.isValid(userId) || !/^\d{8}$/.test(String(day))) throw new GuildError("Invalid record.");
  const d = String(day);
  const from = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)) - IST);
  const rows = await History.find({ type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, receiverUserId: userId, createdAt: { $gte: from, $lt: new Date(from.getTime() + 24 * 3600 * 1000) } })
    .sort({ createdAt: -1 })
    .limit(500)
    .populate("userId", USER_FIELDS)
    .lean();
  return rows.map((h) => ({ _id: h._id, sender: h.userId ? { name: h.userId.name, dreamId: idOf(h.userId) } : null, giftImage: h.giftImage, giftCount: h.giftCount, coins: h.userCoin, createdAt: h.createdAt }));
};

module.exports = { GuildError, levelOf, guilds, createGuild, reviseGuild, disbandGuild, members, addMember, setRole, removeMember, operations, dailyRewards, dailyRewardDetail };
