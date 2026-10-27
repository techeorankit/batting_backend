//Room Reward (code name Guild Reward): host timing in 5 levels. Minutes on a party-room mic seat are counted every minute (HostTime); tasks pay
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
const ITEM_TYPES = ["frame", "entry", "vehicle", "bubble", "headwear", "special_id"];
const ITEM_LABEL = { frame: "frame", entry: "entry effect", vehicle: "vehicle", bubble: "chat bubble", headwear: "headwear", special_id: "special ID" };
const MAX_LEVEL = 5;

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

/** gives a Mall item for some days (extends one the user has); a special ID someone else holds is skipped */
const grantItem = async (userId, itemId, days) => {
  const item = await StoreItem.findById(itemId).select("_id name category").lean();
  if (!item) return null;
  if (item.category === "special_id") {
    const holder = await Inventory.exists({ itemId: item._id, expiresAt: { $gt: new Date() }, userId: { $ne: userId } });
    const used = await User.exists({ _id: { $ne: userId }, $or: [{ uniqueId: item.name }, { specialId: item.name }] });
    if (holder || used) return { ...item, skipped: "special ID already taken" };
  }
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

/** pays a claim's rewards and marks it done: coins / gift box to the balance, items to the Bag, medals to the profile */
const grantRewards = async (userId, rewards, claimId) => {
  const given = [];
  let coins = 0;
  for (const [i, r] of (rewards || []).entries()) {
    if (r.type === "coins" || r.type === "giftbox") {
      const lo = Math.max(1, Math.floor(r.type === "coins" ? r.coins : r.minCoins));
      const hi = Math.max(lo, Math.floor(r.type === "coins" ? r.coins : r.maxCoins));
      const amount = lo === hi ? lo : crypto.randomInt(lo, hi + 1);
      await coin.credit({ userId, amount, requestId: `greward-${claimId}-${i}`, type: HISTORY_TYPE.GUILD_REWARD });
      coins += amount;
      given.push({ type: r.type, coins: amount, name: r.type === "giftbox" ? `Gift box: ${amount} coins` : `${amount} coins` });
    } else if (ITEM_TYPES.includes(r.type)) {
      const item = await grantItem(userId, r.itemId, r.days);
      if (item) given.push({ type: r.type, name: item.skipped ? `${item.name} (${item.skipped})` : item.name, days: item.skipped ? 0 : r.days });
    } else if (r.type === "medal") {
      const medal = await grantMedal(userId, r.medalId, r.days);
      if (medal) given.push({ type: "medal", name: medal.name, days: r.days });
    }
  }
  await GuildRewardClaim.updateOne({ _id: claimId }, { $set: { given, coins, status: "done" } });
  return { given, coins };
};

/** validates a reward list from the panel (1–10 rewards) */
const checkRewards = async (input) => {
  const list = Array.isArray(input) ? input : [];
  if (!list.length) throw new GuildRewardError("Add at least one reward.");
  if (list.length > 10) throw new GuildRewardError("At most 10 rewards.");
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
      if (!item || item.category !== r.type) throw new GuildRewardError(`Choose a ${ITEM_LABEL[r.type]} from the Mall.`);
      if (!Number.isFinite(days) || days < 1 || days > 365) throw new GuildRewardError("Item days must be 1 to 365.");
      rewards.push({ type: r.type, itemId: item._id, days });
    } else {
      const medal = oid(r.medalId) && (await Medal.findById(r.medalId).select("_id").lean());
      if (!medal) throw new GuildRewardError("Choose a medal.");
      if (!Number.isFinite(days) || days < 0 || days > 365) throw new GuildRewardError("Medal days must be 0 (permanent) to 365.");
      rewards.push({ type: "medal", medalId: medal._id, days });
    }
  }
  return rewards;
};

// ───────── App ─────────

const membershipOf = (userId) => FamilyMember.findOne({ userId: oid(userId) }).select("familyId role").lean();

/** The trophy panel: today's / this week's mic minutes and the levels (Lv.1–Lv.5) of each period with their state. */
const tasksFor = async (userId, at = new Date()) => {
  const [tasks, member, today, week] = await Promise.all([
    GuildRewardTask.find({ isActive: true, level: { $gte: 1 } }).sort({ period: 1, level: 1 }).lean(),
    membershipOf(userId),
    minutesFor(userId, "daily", at),
    minutesFor(userId, "weekly", at),
  ]);
  const claims = await GuildRewardClaim.find({ userId: oid(userId), taskId: { $in: tasks.map((t) => t._id) }, periodKey: { $in: [dayKey(at), weekKey(at)] } }).select("taskId periodKey").lean();
  const claimed = new Set(claims.map((c) => `${c.taskId}:${c.periodKey}`));
  const isClaimed = (t) => claimed.has(`${t._id}:${periodKey(t.period, at)}`);
  const show = await resolveRewards(tasks);
  const family = member ? await Family.findById(member.familyId).select("familyId name").lean() : null;
  //current level of a period = the highest level claimed with every level below it claimed too
  const levels = {};
  for (const period of ["daily", "weekly"]) {
    const track = tasks.filter((t) => t.period === period);
    if (!track.length) continue;
    let current = 0;
    for (const t of track) {
      if (!isClaimed(t)) break;
      current = t.level;
    }
    levels[period] = { current, max: track[track.length - 1].level, count: track.length };
  }
  return {
    today,
    week,
    inGuild: Boolean(member),
    guild: family ? { guildId: family.familyId, name: family.name } : null,
    resetsAt: { daily: periodEnd("daily", at), weekly: periodEnd("weekly", at) },
    levels,
    tasks: tasks.map((t) => {
      const progress = t.period === "weekly" ? week : today;
      const previousDone = tasks.filter((x) => x.period === t.period && x.level < t.level).every(isClaimed);
      const status = isClaimed(t) ? "claimed" : t.guildOnly && !member ? "locked" : !previousDone ? "previous" : progress >= t.minutes ? "claimable" : "progress";
      return {
        _id: t._id,
        level: t.level,
        title: t.title,
        description: t.description,
        period: t.period,
        minutes: t.minutes,
        guildOnly: t.guildOnly,
        progress: Math.min(progress, t.minutes),
        status,
        rewards: (t.rewards || []).map(show),
      };
    }),
  };
};

/**
 * Claim a level once per period, in order (Lv.1 before Lv.2 ...); items go to the Bag, the medal to the profile,
 * coins to the balance.
 */
const claim = async ({ userId, taskId, at = new Date() }) => {
  const task = await GuildRewardTask.findOne({ _id: oid(taskId), isActive: true, level: { $gte: 1 } }).lean();
  if (!task) throw new GuildRewardError("This reward is not available.");
  const member = await membershipOf(userId);
  if (task.guildOnly && !member) throw new GuildRewardError("Join a guild (agency) to claim this reward.");
  const lower = await GuildRewardTask.find({ isActive: true, period: task.period, level: { $gte: 1, $lt: task.level } }).select("_id level").sort({ level: 1 }).lean();
  if (lower.length) {
    const done = new Set((await GuildRewardClaim.find({ userId: oid(userId), taskId: { $in: lower.map((t) => t._id) }, periodKey: periodKey(task.period, at) }).select("taskId").lean()).map((c) => String(c.taskId)));
    const missing = lower.find((t) => !done.has(String(t._id)));
    if (missing) throw new GuildRewardError(`Claim Lv.${missing.level} first.`);
  }
  const minutes = await minutesFor(userId, task.period, at);
  if (minutes < task.minutes) throw new GuildRewardError(`Stay on the mic ${task.minutes - minutes} more minute(s) to reach Lv.${task.level}.`);

  let row;
  try {
    row = await GuildRewardClaim.create({ userId, taskId: task._id, taskTitle: `Lv.${task.level} ${task.title}`, period: task.period, periodKey: periodKey(task.period, at), minutes, familyId: member?.familyId || null });
  } catch (error) {
    if (error?.code === 11000) throw new GuildRewardError(task.period === "weekly" ? "Already claimed this week." : "Already claimed today.");
    throw error;
  }

  const { given, coins } = await grantRewards(userId, task.rewards, row._id);
  const balance = await User.findById(userId).select("coin").lean();
  return { claimId: row._id, level: task.level, given, coins, coin: balance?.coin ?? 0 };
};

// ───────── Admin ─────────

const checkTask = async (body) => {
  const title = clean(body.title, 60);
  if (title.length < 2) throw new GuildRewardError("Enter a level title.");
  const period = body.period === "weekly" ? "weekly" : "daily";
  const level = parseInt(body.level, 10);
  if (!Number.isFinite(level) || level < 1 || level > MAX_LEVEL) throw new GuildRewardError(`Choose a level from 1 to ${MAX_LEVEL}.`);
  const minutes = parseInt(body.minutes, 10);
  const maxMinutes = period === "weekly" ? 7 * 1440 : 1440;
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > maxMinutes) throw new GuildRewardError(`Mic minutes must be 1 to ${maxMinutes} for a ${period} task.`);
  const rewards = await checkRewards(body.rewards);
  return {
    level,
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
  const tasks = await GuildRewardTask.find({}).sort({ period: 1, level: 1, minutes: 1 }).lean();
  const show = await resolveRewards(tasks);
  const today = dayKey();
  const counts = await GuildRewardClaim.aggregate([{ $match: { taskId: { $in: tasks.map((t) => t._id) } } }, { $group: { _id: "$taskId", total: { $sum: 1 }, today: { $sum: { $cond: [{ $eq: ["$periodKey", today] }, 1, 0] } } } }]);
  const cm = new Map(counts.map((c) => [String(c._id), c]));
  return tasks.map((t) => ({ ...t, rewards: (t.rewards || []).map(show), claims: cm.get(String(t._id))?.total || 0, claimsToday: cm.get(String(t._id))?.today || 0 }));
};

/** each period has one task per level, and a higher level always needs more mic minutes */
const checkLevel = async (data, exceptId = null) => {
  const others = await GuildRewardTask.find({ period: data.period, level: { $gte: 1 }, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select("level minutes").lean();
  if (others.some((t) => t.level === data.level)) throw new GuildRewardError(`Lv.${data.level} already exists for ${data.period} rewards. Edit it instead.`);
  const below = others.filter((t) => t.level < data.level).sort((a, b) => b.level - a.level)[0];
  const above = others.filter((t) => t.level > data.level).sort((a, b) => a.level - b.level)[0];
  if (below && data.minutes <= below.minutes) throw new GuildRewardError(`Lv.${data.level} needs more mic minutes than Lv.${below.level} (${below.minutes}).`);
  if (above && data.minutes >= above.minutes) throw new GuildRewardError(`Lv.${data.level} needs fewer mic minutes than Lv.${above.level} (${above.minutes}).`);
};

const createTask = async (body) => {
  const data = await checkTask(body);
  await checkLevel(data);
  return (await GuildRewardTask.create({ ...data, sort: data.level })).toObject();
};

const updateTask = async (id, body) => {
  const task = await GuildRewardTask.findById(oid(id));
  if (!task) throw new GuildRewardError("Level not found.");
  //quick switches (active / sort) without the whole form
  if (body.rewards === undefined && body.title === undefined) {
    if (body.isActive !== undefined) task.isActive = body.isActive === true || body.isActive === "true";
    if (body.guildOnly !== undefined) task.guildOnly = body.guildOnly === true || body.guildOnly === "true";
  } else {
    const data = await checkTask(body);
    await checkLevel(data, task._id);
    Object.assign(task, { ...data, sort: data.level });
  }
  await task.save();
  return task.toObject();
};

const removeTask = async (id) => {
  const task = await GuildRewardTask.findByIdAndDelete(oid(id)).lean();
  if (!task) throw new GuildRewardError("Level not found.");
  return { _id: task._id, title: task.title };
};

/** dropdowns: Mall items of every reward category (reward-only items too) and medals */
const options = async () => {
  const [items, medals] = await Promise.all([
    StoreItem.find({ category: { $in: ITEM_TYPES } }).sort({ category: 1, sort: 1, name: 1 }).select("name category image animation isActive").lean(),
    Medal.find({}).sort({ sort: 1, name: 1 }).select("name image isActive metric").lean(),
  ]);
  const byCategory = Object.fromEntries(ITEM_TYPES.map((c) => [c, items.filter((i) => i.category === c)]));
  return { items: byCategory, frames: byCategory.frame, entries: byCategory.entry, medals };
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
  if (["mic", "owner", "host"].includes(q.kind)) filter.kind = q.kind === "mic" ? { $in: ["mic", null] } : q.kind;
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

//the first version's seed (no levels): replaced by the level set while nobody has claimed from it
const OLD_DEFAULT_TITLES = ["Mic 30 minutes", "Mic 1 hour", "Mic 2 hours", "Mic 3 hours", "Weekly host 10 hours"];

const defaultLevels = async () => {
  const [frame, entry] = await Promise.all([
    StoreItem.findOne({ category: "frame" }).sort({ isActive: -1, sort: 1 }).select("_id").lean(),
    StoreItem.findOne({ category: "entry" }).sort({ isActive: -1, sort: 1 }).select("_id").lean(),
  ]);
  let medal = await Medal.findOne({ name: "Golden Host" }).select("_id").lean();
  if (!medal) medal = await Medal.create({ name: "Golden Host", description: "Room Reward: reached Lv.5", category: "activity", metric: "manual", isActive: true, sort: 50 });
  const lv = (level, minutes, label, rewards) => ({ level, sort: level, title: label, description: `Stay on a mic seat ${label} today`, period: "daily", minutes, rewards, guildOnly: false, isActive: true });
  return [
    lv(1, 30, "30 minutes", [{ type: "coins", coins: 500 }]),
    lv(2, 60, "1 hour", [{ type: "giftbox", minCoins: 300, maxCoins: 1500 }]),
    lv(3, 120, "2 hours", [...(frame ? [{ type: "frame", itemId: frame._id, days: 3 }] : []), { type: "coins", coins: 1000 }]),
    lv(4, 180, "3 hours", [...(entry ? [{ type: "entry", itemId: entry._id, days: 3 }] : []), { type: "giftbox", minCoins: 1000, maxCoins: 3000 }]),
    lv(5, 300, "5 hours", [{ type: "medal", medalId: medal._id, days: 7 }, { type: "coins", coins: 5000 }]),
  ];
};

/**
 * Start-up: 5 daily levels the first time (editable in the panel). Tasks from before levels existed get levels by
 * their minutes (the untouched first seed is swapped for the level set).
 */
const ensureDefaults = async () => {
  const all = await GuildRewardTask.find({}).lean();
  if (!all.length) {
    await GuildRewardTask.insertMany(await defaultLevels());
    console.log("Default Room Reward levels created.");
    return true;
  }
  const unlevelled = all.filter((t) => !(t.level >= 1));
  if (!unlevelled.length) return false;
  const isOldSeed =
    all.length === OLD_DEFAULT_TITLES.length && all.every((t) => OLD_DEFAULT_TITLES.includes(t.title)) && !(await GuildRewardClaim.exists({ taskId: { $in: all.map((t) => t._id) } }));
  if (isOldSeed) {
    await GuildRewardTask.deleteMany({ _id: { $in: all.map((t) => t._id) } });
    await GuildRewardTask.insertMany(await defaultLevels());
    console.log("Room Reward: first task set replaced by 5 levels.");
    return true;
  }
  for (const period of ["daily", "weekly"]) {
    const track = all.filter((t) => t.period === period).sort((a, b) => (a.level || 99) - (b.level || 99) || a.minutes - b.minutes);
    const used = new Set(track.filter((t) => t.level >= 1).map((t) => t.level));
    let next = 1;
    for (const t of track.filter((x) => !(x.level >= 1))) {
      while (used.has(next)) next++;
      if (next > MAX_LEVEL) await GuildRewardTask.updateOne({ _id: t._id }, { $set: { isActive: false } });
      else {
        await GuildRewardTask.updateOne({ _id: t._id }, { $set: { level: next, sort: next } });
        used.add(next);
      }
    }
  }
  console.log("Room Reward: levels given to the earlier tasks.");
  return true;
};

module.exports = {
  GuildRewardError,
  MAX_LEVEL,
  ITEM_TYPES,
  IST,
  DAY,
  resolveRewards,
  grantRewards,
  checkRewards,
  weekStart: (at) => weekKey(at),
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
