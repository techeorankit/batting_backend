//Guild Reward: host timing. Minutes on a party-room mic seat are counted every minute (HostTime); tasks pay
//coins, a gift box (random coins), a frame, an entry effect or a medal once the minutes of the day / week are reached.
const crypto = require("crypto");
const mongoose = require("mongoose");

const HostTime = require("../models/hostTime.model");
const GuildRewardTask = require("../models/guildRewardTask.model");
const GuildRewardClaim = require("../models/guildRewardClaim.model");
const VoiceRoom = require("../models/voiceRoom.model");
const FamilyMember = require("../models/familyMember.model");
const Family = require("../models/family.model");
const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const Medal = require("../models/medal.model");
const UserMedal = require("../models/userMedal.model");
const User = require("../models/user.model");
const coin = require("./coin.service");
const { HISTORY_TYPE } = require("../types/constant");

class GuildRewardError extends Error {}

const DAY = 24 * 3600 * 1000;
const IST = 5.5 * 3600 * 1000;
const { GUILD_REWARD_TYPES } = GuildRewardTask;
const ITEM_TYPES = ["frame", "entry"];

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const oid = (v) => (mongoose.Types.ObjectId.isValid(v) ? new mongoose.Types.ObjectId(String(v)) : null);
const idOf = (u) => u?.specialId || u?.uniqueId || "";

/** IST day "YYYY-MM-DD" */
const dayKey = (at = new Date()) => new Date(new Date(at).getTime() + IST).toISOString().slice(0, 10);
/** IST Monday of the week, "YYYY-MM-DD" */
const weekKey = (at = new Date()) => {
  const d = new Date(new Date(at).getTime() + IST);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};
const periodKey = (period, at) => (period === "weekly" ? weekKey(at) : dayKey(at));
/** end of the current period, for "resets in" */
const periodEnd = (period, at = new Date()) => {
  const start = new Date(`${periodKey(period, at)}T00:00:00.000Z`).getTime() - IST;
  return new Date(start + (period === "weekly" ? 7 : 1) * DAY);
};

// ───────── Host timing (mic minutes) ─────────

/**
 * Every minute: +1 minute for each user on a mic seat of a live party room (demo and suspended rooms excluded).
 * lastMinute stops a second run in the same minute (another process, a slow tick) from counting twice.
 */
const tick = async (at = new Date()) => {
  const rooms = await VoiceRoom.find({ isActive: true, isDemo: { $ne: true }, isSuspended: { $ne: true }, seats: { $elemMatch: { userId: { $ne: null } } } }).select("_id seats.userId").lean();
  const seated = new Map();
  for (const r of rooms) for (const s of r.seats || []) if (s.userId) seated.set(String(s.userId), r._id);
  if (!seated.size) return 0;
  const day = dayKey(at);
  const minute = new Date(at).toISOString().slice(0, 16);
  const ops = [...seated].map(([userId, roomId]) => ({
    updateOne: {
      filter: { userId: new mongoose.Types.ObjectId(userId), day, lastMinute: { $ne: minute } },
      update: { $inc: { minutes: 1 }, $set: { lastMinute: minute, lastRoomId: roomId } },
      upsert: true,
    },
  }));
  try {
    await HostTime.bulkWrite(ops, { ordered: false });
  } catch (error) {
    //an upsert that met "already counted this minute" fails on the unique index: nothing to do
    const errors = [].concat(error?.writeErrors || []);
    if (!(errors.length ? errors.every((e) => e.code === 11000) : error?.code === 11000)) throw error;
  }
  return seated.size;
};

const minutesFor = async (userId, period, at = new Date()) => {
  const match = period === "weekly" ? { userId: oid(userId), day: { $gte: weekKey(at), $lte: dayKey(at) } } : { userId: oid(userId), day: dayKey(at) };
  const r = await HostTime.aggregate([{ $match: match }, { $group: { _id: null, m: { $sum: "$minutes" } } }]);
  return r[0]?.m || 0;
};

// ───────── Rewards ─────────

/** rewards with their Mall item / medal for display */
const resolveRewards = async (tasks) => {
  const itemIds = tasks.flatMap((t) => (t.rewards || []).map((r) => r.itemId).filter(Boolean));
  const medalIds = tasks.flatMap((t) => (t.rewards || []).map((r) => r.medalId).filter(Boolean));
  const [items, medals] = await Promise.all([
    StoreItem.find({ _id: { $in: itemIds } }).select("name image animation category").lean(),
    Medal.find({ _id: { $in: medalIds } }).select("name image description").lean(),
  ]);
  const im = new Map(items.map((i) => [String(i._id), i]));
  const mm = new Map(medals.map((m) => [String(m._id), m]));
  return (r) => {
    const base = { type: r.type, coins: r.coins || 0, minCoins: r.minCoins || 0, maxCoins: r.maxCoins || 0, days: r.days || 0 };
    if (ITEM_TYPES.includes(r.type)) {
      const i = im.get(String(r.itemId));
      return { ...base, itemId: r.itemId, name: i?.name || "(item removed)", image: i?.image || "", animation: i?.animation || "", missing: !i };
    }
    if (r.type === "medal") {
      const m = mm.get(String(r.medalId));
      return { ...base, medalId: r.medalId, name: m?.name || "(medal removed)", image: m?.image || "", missing: !m };
    }
    if (r.type === "giftbox") return { ...base, name: `Gift box ${base.minCoins}–${base.maxCoins} coins` };
    return { ...base, name: `${base.coins} coins` };
  };
};

const grantItem = async (userId, itemId, days) => {
  const item = await StoreItem.findById(itemId).select("_id name category").lean();
  if (!item) return null;
  const existing = await Inventory.findOne({ userId, itemId: item._id }).select("expiresAt").lean();
  const now = Date.now();
  const base = existing && existing.expiresAt.getTime() > now ? existing.expiresAt.getTime() : now;
  await Inventory.updateOne(
    { userId, itemId: item._id },
    { $set: { expiresAt: new Date(base + Math.max(1, days) * DAY), category: item.category }, $setOnInsert: { isEquipped: false, giftedBy: null } },
    { upsert: true },
  );
  return item;
};

const grantMedal = async (userId, medalId, days) => {
  const medal = await Medal.findById(medalId).select("_id name").lean();
  if (!medal) return null;
  const existing = await UserMedal.findOne({ userId, medalId: medal._id }).select("expiresAt").lean();
  let expiresAt = null;
  if (days > 0) {
    if (existing && !existing.expiresAt) expiresAt = null; //already permanent
    else {
      const now = Date.now();
      const base = existing?.expiresAt && existing.expiresAt.getTime() > now ? existing.expiresAt.getTime() : now;
      expiresAt = new Date(base + days * DAY);
    }
  }
  await UserMedal.updateOne({ userId, medalId: medal._id }, { $set: { expiresAt, source: "admin" }, $setOnInsert: { isWorn: true } }, { upsert: true });
  return medal;
};

// ───────── App ─────────

const membershipOf = (userId) => FamilyMember.findOne({ userId: oid(userId) }).select("familyId role").lean();

/** The trophy panel: today's / this week's mic minutes and every active task with its state. */
const tasksFor = async (userId, at = new Date()) => {
  const [tasks, member, today, week] = await Promise.all([
    GuildRewardTask.find({ isActive: true }).sort({ sort: 1, minutes: 1, createdAt: 1 }).lean(),
    membershipOf(userId),
    minutesFor(userId, "daily", at),
    minutesFor(userId, "weekly", at),
  ]);
  const claims = await GuildRewardClaim.find({ userId: oid(userId), taskId: { $in: tasks.map((t) => t._id) }, periodKey: { $in: [dayKey(at), weekKey(at)] } }).select("taskId periodKey").lean();
  const claimed = new Set(claims.map((c) => `${c.taskId}:${c.periodKey}`));
  const show = await resolveRewards(tasks);
  const family = member ? await Family.findById(member.familyId).select("familyId name").lean() : null;
  return {
    today,
    week,
    inGuild: Boolean(member),
    guild: family ? { guildId: family.familyId, name: family.name } : null,
    resetsAt: { daily: periodEnd("daily", at), weekly: periodEnd("weekly", at) },
    tasks: tasks.map((t) => {
      const progress = t.period === "weekly" ? week : today;
      const done = claimed.has(`${t._id}:${periodKey(t.period, at)}`);
      const locked = t.guildOnly && !member;
      return {
        _id: t._id,
        title: t.title,
        description: t.description,
        period: t.period,
        minutes: t.minutes,
        guildOnly: t.guildOnly,
        progress: Math.min(progress, t.minutes),
        status: done ? "claimed" : locked ? "locked" : progress >= t.minutes ? "claimable" : "progress",
        rewards: (t.rewards || []).map(show),
      };
    }),
  };
};

/** Claim a finished task once per period; items go to the Bag, the medal to the profile, coins to the balance. */
const claim = async ({ userId, taskId, at = new Date() }) => {
  const task = await GuildRewardTask.findOne({ _id: oid(taskId), isActive: true }).lean();
  if (!task) throw new GuildRewardError("This reward is not available.");
  const member = await membershipOf(userId);
  if (task.guildOnly && !member) throw new GuildRewardError("Join a guild (agency) to claim this reward.");
  const minutes = await minutesFor(userId, task.period, at);
  if (minutes < task.minutes) throw new GuildRewardError(`Stay on the mic ${task.minutes - minutes} more minute(s) to claim this reward.`);

  let row;
  try {
    row = await GuildRewardClaim.create({ userId, taskId: task._id, taskTitle: task.title, period: task.period, periodKey: periodKey(task.period, at), minutes, familyId: member?.familyId || null });
  } catch (error) {
    if (error?.code === 11000) throw new GuildRewardError(task.period === "weekly" ? "Already claimed this week." : "Already claimed today.");
    throw error;
  }

  const given = [];
  let coins = 0;
  for (const [i, r] of (task.rewards || []).entries()) {
    if (r.type === "coins" || r.type === "giftbox") {
      const lo = Math.max(1, Math.floor(r.type === "coins" ? r.coins : r.minCoins));
      const hi = Math.max(lo, Math.floor(r.type === "coins" ? r.coins : r.maxCoins));
      const amount = lo === hi ? lo : crypto.randomInt(lo, hi + 1);
      await coin.credit({ userId, amount, requestId: `greward-${row._id}-${i}`, type: HISTORY_TYPE.GUILD_REWARD });
      coins += amount;
      given.push({ type: r.type, coins: amount, name: r.type === "giftbox" ? `Gift box: ${amount} coins` : `${amount} coins` });
    } else if (ITEM_TYPES.includes(r.type)) {
      const item = await grantItem(userId, r.itemId, r.days);
      if (item) given.push({ type: r.type, name: item.name, days: r.days });
    } else if (r.type === "medal") {
      const medal = await grantMedal(userId, r.medalId, r.days);
      if (medal) given.push({ type: "medal", name: medal.name, days: r.days });
    }
  }
  await GuildRewardClaim.updateOne({ _id: row._id }, { $set: { given, coins, status: "done" } });
  const balance = await User.findById(userId).select("coin").lean();
  return { claimId: row._id, given, coins, coin: balance?.coin ?? 0 };
};

// ───────── Admin ─────────

const checkTask = async (body) => {
  const title = clean(body.title, 60);
  if (title.length < 2) throw new GuildRewardError("Enter a task title.");
  const period = body.period === "weekly" ? "weekly" : "daily";
  const minutes = parseInt(body.minutes, 10);
  const maxMinutes = period === "weekly" ? 7 * 1440 : 1440;
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > maxMinutes) throw new GuildRewardError(`Mic minutes must be 1 to ${maxMinutes} for a ${period} task.`);
  const list = Array.isArray(body.rewards) ? body.rewards : [];
  if (!list.length) throw new GuildRewardError("Add at least one reward.");
  if (list.length > 10) throw new GuildRewardError("At most 10 rewards per task.");
  const rewards = [];
  for (const r of list) {
    if (!GUILD_REWARD_TYPES.includes(r?.type)) throw new GuildRewardError("Unknown reward type.");
    const days = parseInt(r.days, 10);
    if (r.type === "coins") {
      const c = parseInt(r.coins, 10);
      if (!Number.isFinite(c) || c < 1 || c > 100000000) throw new GuildRewardError("Coins reward must be 1 to 100,000,000.");
      rewards.push({ type: "coins", coins: c });
    } else if (r.type === "giftbox") {
      const lo = parseInt(r.minCoins, 10);
      const hi = parseInt(r.maxCoins, 10);
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo < 1 || hi < lo || hi > 100000000) throw new GuildRewardError("Gift box needs min and max coins (min ≥ 1, max ≥ min).");
      rewards.push({ type: "giftbox", minCoins: lo, maxCoins: hi });
    } else if (ITEM_TYPES.includes(r.type)) {
      const item = oid(r.itemId) && (await StoreItem.findById(r.itemId).select("category").lean());
      if (!item || item.category !== r.type) throw new GuildRewardError(`Choose a ${r.type === "frame" ? "frame" : "entry effect"} from the Mall.`);
      if (!Number.isFinite(days) || days < 1 || days > 365) throw new GuildRewardError("Item days must be 1 to 365.");
      rewards.push({ type: r.type, itemId: item._id, days });
    } else {
      const medal = oid(r.medalId) && (await Medal.findById(r.medalId).select("_id").lean());
      if (!medal) throw new GuildRewardError("Choose a medal.");
      if (!Number.isFinite(days) || days < 0 || days > 365) throw new GuildRewardError("Medal days must be 0 (permanent) to 365.");
      rewards.push({ type: "medal", medalId: medal._id, days });
    }
  }
  return {
    title,
    description: clean(body.description, 200),
    period,
    minutes,
    guildOnly: body.guildOnly === undefined ? true : body.guildOnly === true || body.guildOnly === "true",
    isActive: body.isActive === undefined ? true : body.isActive === true || body.isActive === "true",
    sort: Number.isFinite(parseInt(body.sort, 10)) ? parseInt(body.sort, 10) : 0,
    rewards,
  };
};

const adminTasks = async () => {
  const tasks = await GuildRewardTask.find({}).sort({ sort: 1, minutes: 1, createdAt: 1 }).lean();
  const show = await resolveRewards(tasks);
  const today = dayKey();
  const counts = await GuildRewardClaim.aggregate([{ $match: { taskId: { $in: tasks.map((t) => t._id) } } }, { $group: { _id: "$taskId", total: { $sum: 1 }, today: { $sum: { $cond: [{ $eq: ["$periodKey", today] }, 1, 0] } } } }]);
  const cm = new Map(counts.map((c) => [String(c._id), c]));
  return tasks.map((t) => ({ ...t, rewards: (t.rewards || []).map(show), claims: cm.get(String(t._id))?.total || 0, claimsToday: cm.get(String(t._id))?.today || 0 }));
};

const createTask = async (body) => (await GuildRewardTask.create(await checkTask(body))).toObject();

const updateTask = async (id, body) => {
  const task = await GuildRewardTask.findById(oid(id));
  if (!task) throw new GuildRewardError("Task not found.");
  //quick switches (active / sort) without the whole form
  if (body.rewards === undefined && body.title === undefined) {
    if (body.isActive !== undefined) task.isActive = body.isActive === true || body.isActive === "true";
    if (body.guildOnly !== undefined) task.guildOnly = body.guildOnly === true || body.guildOnly === "true";
  } else {
    Object.assign(task, await checkTask(body));
  }
  await task.save();
  return task.toObject();
};

const removeTask = async (id) => {
  const task = await GuildRewardTask.findByIdAndDelete(oid(id)).lean();
  if (!task) throw new GuildRewardError("Task not found.");
  return { _id: task._id, title: task.title };
};

/** dropdowns: Mall frames and entry effects (reward-only items too) and medals */
const options = async () => {
  const [items, medals] = await Promise.all([
    StoreItem.find({ category: { $in: ITEM_TYPES } }).sort({ category: 1, sort: 1, name: 1 }).select("name category image animation isActive").lean(),
    Medal.find({}).sort({ sort: 1, name: 1 }).select("name image isActive metric").lean(),
  ]);
  return { frames: items.filter((i) => i.category === "frame"), entries: items.filter((i) => i.category === "entry"), medals };
};

const paging = (q) => {
  const start = Math.max(1, parseInt(q.start, 10) || 1);
  const limit = Math.min(5000, Math.max(1, parseInt(q.limit, 10) || 10));
  return { limit, skip: (start - 1) * limit };
};
const findUser = async (dreamId) => {
  const id = clean(dreamId, 20);
  return id ? User.findOne({ $or: [{ uniqueId: id }, { specialId: id }] }).select("_id").lean() : null;
};
const dayRange = (from, to) => {
  const out = {};
  if (/^\d{4}-\d{2}-\d{2}$/.test(from || "")) out.$gte = from;
  if (/^\d{4}-\d{2}-\d{2}$/.test(to || "")) out.$lte = to;
  return Object.keys(out).length ? out : null;
};
const withUsers = async (rows, key = "userId") => {
  const users = await User.find({ _id: { $in: rows.map((r) => r[key]) } }).select("name image uniqueId specialId").lean();
  const um = new Map(users.map((u) => [String(u._id), u]));
  return (r) => {
    const u = um.get(String(r[key]));
    return { _id: r[key], name: u?.name || "", image: u?.image || "", dreamId: idOf(u) };
  };
};

/** Claim records: who claimed which task and what they received. */
const claims = async (q = {}) => {
  const { limit, skip } = paging(q);
  const filter = {};
  if (clean(q.dreamId, 20)) filter.userId = (await findUser(q.dreamId))?._id || null;
  if (oid(q.taskId)) filter.taskId = oid(q.taskId);
  const days = dayRange(q.from, q.to);
  if (days) {
    filter.createdAt = {};
    if (days.$gte) filter.createdAt.$gte = new Date(new Date(`${days.$gte}T00:00:00.000Z`).getTime() - IST);
    if (days.$lte) filter.createdAt.$lt = new Date(new Date(`${days.$lte}T00:00:00.000Z`).getTime() - IST + DAY);
  }
  const [rows, total, sum] = await Promise.all([
    GuildRewardClaim.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    GuildRewardClaim.countDocuments(filter),
    GuildRewardClaim.aggregate([{ $match: filter }, { $group: { _id: null, coins: { $sum: "$coins" }, people: { $addToSet: "$userId" } } }]),
  ]);
  const user = await withUsers(rows);
  const fams = await Family.find({ _id: { $in: rows.map((r) => r.familyId).filter(Boolean) } }).select("familyId name").lean();
  const fm = new Map(fams.map((f) => [String(f._id), f]));
  return {
    total,
    summary: { coins: sum[0]?.coins || 0, people: sum[0]?.people?.length || 0 },
    rows: rows.map((r) => ({ ...r, user: user(r), guild: r.familyId ? { guildId: fm.get(String(r.familyId))?.familyId || "", name: fm.get(String(r.familyId))?.name || "" } : null })),
  };
};

/** Host timing: mic minutes per user and day. */
const hostTimes = async (q = {}) => {
  const { limit, skip } = paging(q);
  const filter = {};
  if (clean(q.dreamId, 20)) filter.userId = (await findUser(q.dreamId))?._id || null;
  const days = dayRange(q.from, q.to);
  if (days) filter.day = days;
  if (q.guildOnly === "true") filter.userId = { $in: await FamilyMember.distinct("userId") };
  const [rows, total, sum] = await Promise.all([
    HostTime.find(filter).sort({ day: -1, minutes: -1 }).skip(skip).limit(limit).lean(),
    HostTime.countDocuments(filter),
    HostTime.aggregate([{ $match: filter }, { $group: { _id: null, minutes: { $sum: "$minutes" }, people: { $addToSet: "$userId" } } }]),
  ]);
  const user = await withUsers(rows);
  const members = await FamilyMember.find({ userId: { $in: rows.map((r) => r.userId) } }).populate("familyId", "familyId name").lean();
  const gm = new Map(members.map((m) => [String(m.userId), m.familyId]));
  return {
    total,
    summary: { minutes: sum[0]?.minutes || 0, people: sum[0]?.people?.length || 0, today: dayKey() },
    rows: rows.map((r) => {
      const g = gm.get(String(r.userId));
      return { _id: r._id, day: r.day, minutes: r.minutes, user: user(r), guild: g ? { guildId: g.familyId, name: g.name } : null, updatedAt: r.updatedAt };
    }),
  };
};

/** First start: a ready-made set of tasks (editable in the panel). Uses Mall frames / entry effects when there are any. */
const ensureDefaults = async () => {
  if (await GuildRewardTask.exists({})) return false;
  const [frame, entry] = await Promise.all([
    StoreItem.findOne({ category: "frame" }).sort({ isActive: -1, sort: 1 }).select("_id").lean(),
    StoreItem.findOne({ category: "entry" }).sort({ isActive: -1, sort: 1 }).select("_id").lean(),
  ]);
  let medal = await Medal.findOne({ name: "Golden Host" }).select("_id").lean();
  if (!medal) medal = await Medal.create({ name: "Golden Host", description: "Guild Reward: 10 hours on the mic in one week", category: "activity", metric: "manual", isActive: true, sort: 50 });
  const tasks = [
    { title: "Mic 30 minutes", description: "Stay on a mic seat 30 minutes today", period: "daily", minutes: 30, rewards: [{ type: "coins", coins: 500 }], sort: 1 },
    { title: "Mic 1 hour", description: "Stay on a mic seat 1 hour today", period: "daily", minutes: 60, rewards: [{ type: "giftbox", minCoins: 300, maxCoins: 1500 }], sort: 2 },
    {
      title: "Mic 2 hours",
      description: "Stay on a mic seat 2 hours today",
      period: "daily",
      minutes: 120,
      rewards: [...(frame ? [{ type: "frame", itemId: frame._id, days: 3 }] : []), { type: "coins", coins: 1000 }],
      sort: 3,
    },
    {
      title: "Mic 3 hours",
      description: "Stay on a mic seat 3 hours today",
      period: "daily",
      minutes: 180,
      rewards: entry ? [{ type: "entry", itemId: entry._id, days: 3 }, { type: "giftbox", minCoins: 1000, maxCoins: 3000 }] : [{ type: "giftbox", minCoins: 1000, maxCoins: 3000 }],
      sort: 4,
    },
    { title: "Weekly host 10 hours", description: "Stay on a mic seat 10 hours this week", period: "weekly", minutes: 600, rewards: [{ type: "medal", medalId: medal._id, days: 7 }, { type: "coins", coins: 5000 }], sort: 5 },
  ];
  await GuildRewardTask.insertMany(tasks.map((t) => ({ ...t, guildOnly: true, isActive: true })));
  console.log("Default Guild Reward tasks created.");
  return true;
};

module.exports = {
  GuildRewardError,
  dayKey,
  weekKey,
  tick,
  minutesFor,
  tasksFor,
  claim,
  adminTasks,
  createTask,
  updateTask,
  removeTask,
  options,
  claims,
  hostTimes,
  ensureDefaults,
};
