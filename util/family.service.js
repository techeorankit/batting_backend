const crypto = require("crypto");
const mongoose = require("mongoose");

const Family = require("../models/family.model");
const FamilyMember = require("../models/familyMember.model");
const FamilyApplication = require("../models/familyApplication.model");
const User = require("../models/user.model");
const History = require("../models/history.model");
const VoiceRoom = require("../models/voiceRoom.model");
const GuildLog = require("../models/guildLog.model");
const levelSvc = require("./familyLevel.service");
const coin = require("./coin.service");
const { HISTORY_TYPE } = require("../types/constant");

const { notify } = require("./push.service");
const { guildLog } = require("./guildLog");

class FamilyError extends Error {}
const nameOf = async (userId) => (await User.findById(userId).select("name").lean())?.name || "Someone";


const MEMBER_FIELDS = "_id name image uniqueId displayRoles wealth charm";

const { getConfig } = require("./royalConfig");

const createCost = async () => Math.max(0, Number((await getConfig()).familyCreateCoins || 0));

const newFamilyId = async () => {
  for (let i = 0; i < 20; i++) {
    const id = String(crypto.randomInt(100000, 999999));
    if (!(await Family.exists({ familyId: id }))) return id;
  }
  throw new Error("Could not generate an agency id");
};

const membershipOf = (userId) => FamilyMember.findOne({ userId }).lean();

const create = async ({ userId, name, announcement, image, requestId, familyType }) => {
  const clean = String(name || "").trim().slice(0, 30);
  if (clean.length < 2) throw new FamilyError("Agency name must have at least 2 characters.");
  if (await membershipOf(userId)) throw new FamilyError("Leave your current agency first.");

  const cost = await createCost();
  if (cost > 0) {
    try {
      const paid = await coin.spend({ userId, amount: cost, requestId, type: HISTORY_TYPE.FAMILY_CREATE });
      if (paid.duplicate) throw new FamilyError("This request was already processed.");
    } catch (error) {
      if (error instanceof coin.CoinError) throw new FamilyError(error.message);
      throw error;
    }
  }

  const firstLevel = (await levelSvc.levels())[0];
  const family = await Family.create({
    familyId: await newFamilyId(),
    name: clean,
    announcement: String(announcement || "").trim().slice(0, 300),
    image: image || "",
    ownerId: userId,
    familyType: familyType === "live" ? "live" : "voice",
    exp: 0,
    ...(firstLevel ? { maxMembers: firstLevel.maxMembers } : {}),
  });
  try {
    await FamilyMember.create({ familyId: family._id, userId, role: "owner" });
  } catch (error) {
    await Family.deleteOne({ _id: family._id }); //raced with another join
    throw new FamilyError("Leave your current agency first.");
  }
  await User.updateOne({ _id: userId }, { $set: { familyId: family._id } });
  guildLog({ family, users: userId, type: "create", operator: userId });
  return family;
};

//IST week start (Monday 00:00), for the Family Star ranking
const IST = 5.5 * 3600 * 1000;
const weekStart = (at = new Date()) => {
  const d = new Date(new Date(at).getTime() + IST);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return new Date(d.getTime() - IST);
};

/** a family card for the app: owner, level and the EXP bar */
const withLevel = (f, list) => {
  const { ownerId, ...rest } = f;
  return { ...rest, owner: ownerId, familyType: f.familyType || "voice", exp: f.exp || 0, levelInfo: levelSvc.infoOf(f.exp || 0, list) };
};

//tab=recommend (highest level / EXP first) | new | rank (contribution)
const list = async ({ tab = "recommend", search = "", start = 1, limit = 20 }) => {
  const filter = { isDisbanded: false };
  const q = String(search || "").trim().slice(0, 30);
  if (q) filter.$or = [{ name: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }, { familyId: q }];
  const sort = tab === "new" ? { createdAt: -1 } : tab === "rank" ? { contribution: -1 } : { exp: -1, memberCount: -1, createdAt: 1 };
  const [rows, levels] = await Promise.all([Family.find(filter).sort(sort).skip((start - 1) * limit).limit(limit).populate("ownerId", "_id name image uniqueId specialId").lean(), levelSvc.levels()]);
  return rows.map((f) => withLevel(f, levels));
};

/** Family Star: members by the gift coins they sent in rooms since the week started (IST) */
const starRanking = async (familyId, limit = 50, at = new Date()) => {
  const memberIds = await FamilyMember.find({ familyId }).distinct("userId");
  if (!memberIds.length) return [];
  const rows = await History.aggregate([
    { $match: { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: { $in: memberIds }, createdAt: { $gte: weekStart(at) } } },
    { $group: { _id: "$userId", coins: { $sum: "$userCoin" } } },
    { $sort: { coins: -1 } },
    { $limit: limit },
  ]);
  const users = await User.find({ _id: { $in: rows.map((r) => r._id) } }).select(MEMBER_FIELDS + " specialId").lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return rows.filter((r) => byId.has(String(r._id))).map((r, i) => ({ rank: i + 1, user: byId.get(String(r._id)), coins: r.coins }));
};

const detail = async ({ familyId, viewerId }) => {
  if (!mongoose.Types.ObjectId.isValid(familyId)) throw new FamilyError("Invalid agency.");
  const family = await Family.findOne({ _id: familyId, isDisbanded: false }).populate("ownerId", "_id name image uniqueId specialId").lean();
  if (!family) throw new FamilyError("Agency not found.");
  const [members, me, pending, levels, stars] = await Promise.all([
    FamilyMember.find({ familyId }).sort({ role: 1, createdAt: 1 }).populate("userId", MEMBER_FIELDS + " specialId").lean(),
    FamilyMember.findOne({ familyId, userId: viewerId }).lean(),
    FamilyApplication.exists({ familyId, userId: viewerId, status: "pending" }),
    levelSvc.levels(),
    starRanking(family._id, 3),
  ]);
  //the members' own party rooms that are open now
  const rooms = await VoiceRoom.find({ ownerId: { $in: members.map((m) => m.userId?._id).filter(Boolean) }, isActive: true, isSuspended: { $ne: true }, isHidden: { $ne: true } })
    .sort({ participantCount: -1 })
    .limit(10)
    .select("roomId name coverImage participantCount isPasswordProtected ownerId mode")
    .populate("ownerId", "_id name image uniqueId specialId")
    .lean();
  return {
    family: withLevel(family, levels),
    members: members.filter((m) => m.userId).map((m) => ({ user: m.userId, role: m.role, joinedAt: m.createdAt })),
    myRole: me?.role || null,
    joinedAt: me?.createdAt || null,
    hasPendingApplication: Boolean(pending),
    stars,
    rooms: rooms.map(({ ownerId, ...r }) => ({ ...r, owner: ownerId })),
  };
};

/** My Data: my place in the agency this week and since I joined */
const myData = async ({ familyId, viewerId, at = new Date() }) => {
  const me = await FamilyMember.findOne({ familyId, userId: viewerId }).lean();
  if (!me) throw new FamilyError("Only members have agency data.");
  const since = me.createdAt || new Date(0);
  const [week, total, ranking] = await Promise.all([
    History.aggregate([{ $match: { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: me.userId, createdAt: { $gte: weekStart(at) } } }, { $group: { _id: null, c: { $sum: "$userCoin" } } }]),
    History.aggregate([{ $match: { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: me.userId, createdAt: { $gte: since } } }, { $group: { _id: null, c: { $sum: "$userCoin" } } }]),
    starRanking(familyId, 1000, at),
  ]);
  const rate = Number((await getConfig()).familyExpPerCoin ?? 1);
  const totalCoins = total[0]?.c || 0;
  return {
    role: me.role,
    joinedAt: me.createdAt,
    weekCoins: week[0]?.c || 0,
    totalCoins,
    expGiven: Math.floor(totalCoins * rate),
    weekRank: (ranking.find((r) => String(r.user._id) === String(me.userId)) || {}).rank || null,
  };
};

/** Agency report; salary figures are settled monthly records, not estimates. */
const report = async ({ familyId, viewerId, from, to }) => {
  const moment = require("moment-timezone");
  if (!mongoose.Types.ObjectId.isValid(familyId)) throw new FamilyError("Invalid agency.");
  const [family, viewer] = await Promise.all([
    Family.findOne({ _id: familyId, isDisbanded: false }).lean(),
    FamilyMember.findOne({ familyId, userId: viewerId }).lean(),
  ]);
  if (!family || !viewer) throw new FamilyError("Only agency members can view this report.");
  const now = moment().tz("Asia/Kolkata");
  const endDay = to ? moment.tz(to, "YYYY-MM-DD", true, "Asia/Kolkata") : now.clone().startOf("day");
  const startDay = from ? moment.tz(from, "YYYY-MM-DD", true, "Asia/Kolkata") : now.clone().startOf("month");
  if (!startDay.isValid() || !endDay.isValid() || endDay.isBefore(startDay) || endDay.diff(startDay, "days") > 365) throw new FamilyError("Choose a valid date range of up to one year.");
  const first = startDay.format("YYYY-MM-DD"), last = endDay.format("YYYY-MM-DD");
  const start = startDay.toDate(), end = endDay.clone().add(1, "day").toDate();
  const all = await FamilyMember.find({ familyId }).populate("userId", MEMBER_FIELDS + " specialId").lean();
  const canManage = ["owner", "admin"].includes(viewer.role);
  const visible = all.filter((m) => m.userId && (canManage || String(m.userId._id) === String(viewerId)));
  const ids = visible.map((m) => m.userId._id);
  const Host = require("../models/host.model"), HostTime = require("../models/hostTime.model"), Live = require("../models/liveBroadcastHistory.model"), Salary = require("../models/salaryRecord.model");
  const hosts = family.agencyId ? await Host.find({ agencyId: family.agencyId, userId: { $in: ids }, status: 2, isFake: { $ne: true } }).select("_id userId createdAt").lean() : [];
  const hostIds = hosts.map((h) => h._id), hostUsers = hosts.map((h) => h.userId);
  const [gifts, times, lives, salaries] = await Promise.all([
    History.find({ createdAt: { $gte: start, $lt: end }, ...(family.familyType === "live" ? { type: HISTORY_TYPE.GIFT_IN_LIVE, hostId: { $in: hostIds } } : { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, receiverUserId: { $in: hostUsers } }) }).select("receiverUserId hostId userCoin createdAt type").lean(),
    family.familyType !== "live" ? HostTime.find({ userId: { $in: hostUsers }, day: { $gte: first, $lte: last } }).select("userId day minutes").lean() : [],
    family.familyType === "live" ? Live.find({ hostId: { $in: hostIds }, createdAt: { $gte: start, $lt: end } }).select("hostId duration createdAt").lean() : [],
    family.agencyId ? Salary.find({ agencyId: family.agencyId, hostUserId: { $in: ids }, status: "paid", month: { $gte: startDay.format("YYYY-MM"), $lte: endDay.format("YYYY-MM") } }).lean() : [],
  ]);
  const hostsById = new Map(hosts.map((h) => [String(h._id), String(h.userId)]));
  const rows = visible.map((m) => ({ user: m.userId, role: m.role, isSelf: String(m.userId._id) === String(viewerId), days: {}, hostSalary: 0, agentSalary: 0, bdSalary: 0 }));
  const byId = new Map(rows.map((r) => [String(r.user._id), r]));
  const day = (r, d) => r.days[d] ||= { day: d, income: 0, minutes: 0 };
  for (const g of gifts) {
    const id = g.type === HISTORY_TYPE.GIFT_IN_LIVE ? hostsById.get(String(g.hostId)) : String(g.receiverUserId);
    const row = byId.get(id); if (row) day(row, moment(g.createdAt).tz("Asia/Kolkata").format("YYYY-MM-DD")).income += g.userCoin || 0;
  }
  for (const t of times) { const row = byId.get(String(t.userId)); if (row) day(row, t.day).minutes += t.minutes || 0; }
  for (const l of lives) {
    const row = byId.get(hostsById.get(String(l.hostId))); if (!row) continue;
    const [h, m, sec] = String(l.duration || "0:0:0").split(":").map((v) => Number(v) || 0);
    day(row, moment(l.createdAt).tz("Asia/Kolkata").format("YYYY-MM-DD")).minutes += h * 60 + m + sec / 60;
  }
  // Monthly settlements cannot be accurately split into arbitrary date ranges.
  const fullMonths = startDay.date() === 1 && endDay.date() === endDay.daysInMonth();
  if (fullMonths) for (const r of salaries) { const row = byId.get(String(r.hostUserId)); if (row) { row.hostSalary += r.host?.paid ? r.host.usd || 0 : 0; row.agentSalary += r.agency?.paid ? r.agency.usd || 0 : 0; row.bdSalary += r.bd?.paid ? r.bd.usd || 0 : 0; } }
  for (const row of rows) {
    row.daily = Object.values(row.days).sort((a,b) => b.day.localeCompare(a.day)); delete row.days;
    row.income = row.daily.reduce((n,d) => n + d.income, 0); row.minutes = row.daily.reduce((n,d) => n + d.minutes, 0); row.activeDays = row.daily.filter((d) => d.minutes > 0).length;
    if (!fullMonths) row.hostSalary = row.agentSalary = row.bdSalary = null;
  }
  return { from: first, to: last, canManage, memberCount: all.length, newHosts: canManage ? hosts.filter((h) => h.createdAt >= start && h.createdAt < end).length : null, rows };
};

/** the agency's record: joins, leaves, roles, edits (newest first) */
const records = async ({ familyId, start = 1, limit = 30 }) => {
  if (!mongoose.Types.ObjectId.isValid(familyId)) throw new FamilyError("Invalid agency.");
  const rows = await GuildLog.find({ familyId }).sort({ createdAt: -1 }).skip((start - 1) * limit).limit(limit).select("type detail userName userUniqueId operatorType operatorName createdAt").lean();
  return rows;
};

const rules = async () => (await levelSvc.settings()).rules;

const apply = async ({ userId, familyId }) => {
  if (!mongoose.Types.ObjectId.isValid(familyId)) throw new FamilyError("Invalid agency.");
  if (await membershipOf(userId)) throw new FamilyError("Leave your current agency first.");
  const family = await Family.findOne({ _id: familyId, isDisbanded: false }).lean();
  if (!family) throw new FamilyError("Agency not found.");
  if (family.memberCount >= family.maxMembers) throw new FamilyError("This agency is full.");
  const existing = await FamilyApplication.findOne({ familyId, userId, status: "pending" }).lean();
  if (existing) return existing;
  const app = await FamilyApplication.create({ familyId, userId });
  notify(family.ownerId, { title: "👑 New agency application", body: `${await nameOf(userId)} wants to join ${family.name}`, type: "FAMILY", extra: { familyId: String(family._id) } });
  return app;
};

const requireManager = async (userId, familyId) => {
  const m = await FamilyMember.findOne({ userId, familyId }).lean();
  if (!m || m.role === "member") throw new FamilyError("Only the agency owner or admins can do this.");
  return m;
};

const applications = async ({ userId, familyId }) => {
  await requireManager(userId, familyId);
  const rows = await FamilyApplication.find({ familyId, status: "pending" }).sort({ createdAt: -1 }).populate("userId", MEMBER_FIELDS).lean();
  return rows.filter((r) => r.userId).map(({ userId: user, ...a }) => ({ ...a, user }));
};

const decide = async ({ userId, applicationId, accept }) => {
  if (!mongoose.Types.ObjectId.isValid(applicationId)) throw new FamilyError("Invalid application.");
  const app = await FamilyApplication.findOne({ _id: applicationId, status: "pending" }).lean();
  if (!app) throw new FamilyError("Application not found.");
  await requireManager(userId, app.familyId);

  if (!accept) {
    await FamilyApplication.updateOne({ _id: app._id }, { $set: { status: "rejected", decidedBy: userId } });
    notify(app.userId, { title: "Agency application", body: "Your agency application was declined.", type: "FAMILY", extra: { familyId: String(app.familyId) } });
    return { accepted: false };
  }

  //seat is reserved atomically so the family never goes over maxMembers
  const fam = await Family.findOneAndUpdate({ _id: app.familyId, isDisbanded: false, $expr: { $lt: ["$memberCount", "$maxMembers"] } }, { $inc: { memberCount: 1 } }, { new: true }).lean();
  if (!fam) throw new FamilyError("This agency is full.");
  try {
    await FamilyMember.create({ familyId: app.familyId, userId: app.userId, role: "member" });
  } catch (error) {
    await Family.updateOne({ _id: app.familyId }, { $inc: { memberCount: -1 } });
    await FamilyApplication.updateOne({ _id: app._id }, { $set: { status: "rejected", decidedBy: userId } });
    throw new FamilyError("This user already joined another agency.");
  }
  await Promise.all([
    FamilyApplication.updateOne({ _id: app._id }, { $set: { status: "accepted", decidedBy: userId } }),
    FamilyApplication.updateMany({ userId: app.userId, status: "pending", _id: { $ne: app._id } }, { $set: { status: "rejected" } }),
    User.updateOne({ _id: app.userId }, { $set: { familyId: app.familyId } }),
  ]);
  notify(app.userId, { title: "🎉 Welcome to the agency!", body: `You joined ${fam.name}.`, type: "FAMILY", extra: { familyId: String(app.familyId) } });
  guildLog({ family: fam, users: app.userId, type: "join", operator: userId, detail: "application accepted" });
  return { accepted: true };
};

const removeMember = async (familyId, memberUserId) => {
  const removed = await FamilyMember.deleteOne({ familyId, userId: memberUserId });
  if (removed.deletedCount === 1) {
    await Promise.all([Family.updateOne({ _id: familyId }, { $inc: { memberCount: -1 } }), User.updateOne({ _id: memberUserId }, { $set: { familyId: null } })]);
  }
  return removed.deletedCount === 1;
};

//owner leaving disbands the family
const leave = async ({ userId }) => {
  const me = await membershipOf(userId);
  if (!me) throw new FamilyError("You are not in an agency.");
  if (me.role === "owner") {
    const memberIds = await FamilyMember.find({ familyId: me.familyId }).distinct("userId");
    await Promise.all([
      FamilyMember.deleteMany({ familyId: me.familyId }),
      Family.updateOne({ _id: me.familyId }, { $set: { isDisbanded: true, memberCount: 0 } }),
      User.updateMany({ _id: { $in: memberIds } }, { $set: { familyId: null } }),
      FamilyApplication.updateMany({ familyId: me.familyId, status: "pending" }, { $set: { status: "rejected" } }),
    ]);
    guildLog({ family: await Family.findById(me.familyId).lean(), users: memberIds, type: "disband", operator: userId, detail: "owner left" });
    return { disbanded: true };
  }
  await removeMember(me.familyId, userId);
  guildLog({ family: await Family.findById(me.familyId).lean(), users: userId, type: "leave", operator: userId });
  return { disbanded: false };
};

const kick = async ({ userId, memberUserId }) => {
  const me = await membershipOf(userId);
  if (!me || me.role === "member") throw new FamilyError("Only the agency owner or admins can do this.");
  const target = await FamilyMember.findOne({ familyId: me.familyId, userId: memberUserId }).lean();
  if (!target) throw new FamilyError("Member not found.");
  if (target.role === "owner" || (me.role === "admin" && target.role === "admin")) throw new FamilyError("You cannot remove this member.");
  await removeMember(me.familyId, memberUserId);
  guildLog({ family: await Family.findById(me.familyId).lean(), users: memberUserId, type: "kick", operator: userId });
};

const setAdmin = async ({ userId, memberUserId, isAdmin }) => {
  const me = await membershipOf(userId);
  if (!me || me.role !== "owner") throw new FamilyError("Only the owner can manage admins.");
  const res = await FamilyMember.updateOne({ familyId: me.familyId, userId: memberUserId, role: { $ne: "owner" } }, { $set: { role: isAdmin ? "admin" : "member" } });
  if (res.matchedCount === 0) throw new FamilyError("Member not found.");
  guildLog({ family: await Family.findById(me.familyId).lean(), users: memberUserId, type: "role", operator: userId, detail: isAdmin ? "member → admin" : "admin → member" });
};

const update = async ({ userId, name, announcement, image, familyType }) => {
  const me = await membershipOf(userId);
  if (!me || me.role === "member") throw new FamilyError("Only the agency owner or admins can do this.");
  const set = {};
  if (name !== undefined && String(name).trim().length >= 2) set.name = String(name).trim().slice(0, 30);
  if (announcement !== undefined) set.announcement = String(announcement).trim().slice(0, 300);
  if (image) set.image = image;
  if (familyType === "voice" || familyType === "live") set.familyType = familyType;
  await Family.updateOne({ _id: me.familyId }, { $set: set });
};

//voice-room gifts sent by members raise the family's ranking and its level EXP
const addContribution = async (userId, coins) => {
  const me = await membershipOf(userId);
  if (!me || !(coins > 0)) return;
  await Family.updateOne({ _id: me.familyId }, { $inc: { contribution: coins } });
  await levelSvc.addGiftExp(me.familyId, coins);
};

/**
 * The app page of an agency a BD opened (BD Center): owner + members join it at once. Members who already
 * belong to another family are left out of it (they stay agency members) and are returned in "skipped".
 */
const createForAgency = async ({ agency, ownerId, memberIds, bdUserId, image = "", familyType = "voice" }) => {
  if (await membershipOf(ownerId)) throw new FamilyError("The Agency Owner is already in an agency. They must leave it first.");
  const busy = new Set((await FamilyMember.find({ userId: { $in: memberIds } }).select("userId").lean()).map((m) => String(m.userId)));
  const joining = memberIds.filter((id) => !busy.has(String(id)) && String(id) !== String(ownerId));
  const family = await Family.create({
    familyId: await newFamilyId(),
    name: String(agency.name || "Agency").trim().slice(0, 30),
    image,
    ownerId,
    agencyId: agency._id,
    bdUserId,
    familyType: familyType === "live" ? "live" : "voice",
    memberCount: 1 + joining.length,
    maxMembers: Math.max(20, 1 + joining.length + 20),
  });
  const rows = [{ familyId: family._id, userId: ownerId, role: "owner" }, ...joining.map((userId) => ({ familyId: family._id, userId, role: "member" }))];
  let added = [];
  try {
    added = await FamilyMember.insertMany(rows, { ordered: false });
  } catch (error) {
    //someone joined another family in the meantime: keep the rows that went in
    added = error?.insertedDocs || [];
    if (!added.some((r) => String(r.userId) === String(ownerId))) {
      await FamilyMember.deleteMany({ familyId: family._id });
      await Family.deleteOne({ _id: family._id });
      throw new FamilyError("The Agency Owner is already in an agency. They must leave it first.");
    }
  }
  const inFamily = added.map((r) => r.userId);
  await Promise.all([
    Family.updateOne({ _id: family._id }, { $set: { memberCount: inFamily.length } }),
    User.updateMany({ _id: { $in: inFamily } }, { $set: { familyId: family._id } }),
  ]);
  guildLog({ family, users: ownerId, type: "create", operator: bdUserId, detail: "opened by BD" });
  const joinedMembers = inFamily.filter((id) => String(id) !== String(ownerId));
  if (joinedMembers.length) guildLog({ family, users: joinedMembers, type: "add", operator: bdUserId, detail: "added by BD" });
  const inSet = new Set(inFamily.map(String));
  return { family, skipped: memberIds.filter((id) => !inSet.has(String(id)) && String(id) !== String(ownerId)) };
};

module.exports = { report, FamilyError, createForAgency, create, list, detail, myData, records, rules, starRanking, weekStart, apply, applications, decide, leave, kick, setAdmin, update, addContribution, membershipOf };
