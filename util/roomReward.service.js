//Room Reward tiers (500K, 1M, 1.5M ...): room owners by the gift coins sent in their rooms, room hosts by the gift
//coins they receive in rooms, within the month or week (India time). A reached tier is claimed once per period.
const mongoose = require("mongoose");

const RoomRewardTier = require("../models/roomRewardTier.model");
const GuildRewardClaim = require("../models/guildRewardClaim.model");
const History = require("../models/history.model");
const VoiceRoom = require("../models/voiceRoom.model");
const StoreItem = require("../models/storeItem.model");
const Medal = require("../models/medal.model");
const User = require("../models/user.model");
const { HISTORY_TYPE } = require("../types/constant");
const shared = require("./guildReward.service");

const { GuildRewardError, IST, DAY } = shared;
const TRACKS = ["owner", "host"];
const TRACK_LABEL = { owner: "Room owner", host: "Room host" };

const oid = (v) => (mongoose.Types.ObjectId.isValid(v) ? new mongoose.Types.ObjectId(String(v)) : null);
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const idOf = (u) => u?.specialId || u?.uniqueId || "";

/** 500000 → "500K", 1500000 → "1.50M", 2000000 → "2M" (as the app shows them) */
const label = (n) => {
  const v = Number(n) || 0;
  if (v >= 1e6) return v % 1e6 === 0 ? `${v / 1e6}M` : `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return v % 1e3 === 0 ? `${v / 1e3}K` : `${(v / 1e3).toFixed(1)}K`;
  return String(v);
};

/** period key and its [start, end) in UTC: monthly "YYYY-MM", weekly the Monday "YYYY-MM-DD" */
const periodOf = (period, at = new Date()) => {
  if (period === "weekly") {
    const key = shared.weekStart(at);
    const start = new Date(new Date(`${key}T00:00:00.000Z`).getTime() - IST);
    return { key, start, end: new Date(start.getTime() + 7 * DAY) };
  }
  const local = new Date(new Date(at).getTime() + IST);
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth();
  return { key: `${y}-${String(m + 1).padStart(2, "0")}`, start: new Date(Date.UTC(y, m, 1) - IST), end: new Date(Date.UTC(y, m + 1, 1) - IST) };
};

// ───────── Income ─────────

/** every user's gift coins in the period: owner = sent in rooms he owns, host = received in rooms */
const incomeMap = async (track, period, at = new Date()) => {
  const { start, end } = periodOf(period, at);
  const base = { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, createdAt: { $gte: start, $lt: end } };
  if (track === "host") {
    const rows = await History.aggregate([{ $match: { ...base, receiverUserId: { $exists: true, $ne: null } } }, { $group: { _id: "$receiverUserId", coins: { $sum: "$userCoin" } } }]);
    return new Map(rows.map((r) => [String(r._id), r.coins]));
  }
  const rows = await History.aggregate([{ $match: { ...base, voiceRoomId: { $exists: true, $ne: null } } }, { $group: { _id: "$voiceRoomId", coins: { $sum: "$userCoin" } } }]);
  const rooms = await VoiceRoom.find({ _id: { $in: rows.map((r) => r._id) } }).select("ownerId").lean();
  const owner = new Map(rooms.map((r) => [String(r._id), String(r.ownerId)]));
  const out = new Map();
  for (const r of rows) {
    const o = owner.get(String(r._id));
    if (o) out.set(o, (out.get(o) || 0) + r.coins);
  }
  return out;
};

//the period totals are read by everyone who opens the panel: kept for a minute
const cache = new Map();
const cachedIncome = async (track, period, at = new Date()) => {
  const key = `${track}:${period}:${periodOf(period, at).key}`;
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.map;
  const map = await incomeMap(track, period, at);
  cache.set(key, { map, until: Date.now() + 60 * 1000 });
  return map;
};
const clearCache = () => cache.clear();

/** one user's income, read fresh (for claims) */
const incomeOf = async (userId, track, period, at = new Date()) => {
  const { start, end } = periodOf(period, at);
  const base = { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, createdAt: { $gte: start, $lt: end } };
  const match = track === "host" ? { ...base, receiverUserId: oid(userId) } : { ...base, voiceRoomId: { $in: await VoiceRoom.find({ ownerId: oid(userId) }).distinct("_id") } };
  const r = await History.aggregate([{ $match: match }, { $group: { _id: null, coins: { $sum: "$userCoin" } } }]);
  return r[0]?.coins || 0;
};

const usersById = async (ids) => {
  const users = await User.find({ _id: { $in: ids } }).select("name image uniqueId specialId").lean();
  return new Map(users.map((u) => [String(u._id), { _id: u._id, name: u.name || "", image: u.image || "", dreamId: idOf(u) }]));
};

/** who reached a tier this period, highest income first */
const reachedBy = (map, threshold) =>
  [...map]
    .filter(([, coins]) => coins >= threshold)
    .sort((a, b) => b[1] - a[1])
    .map(([userId, coins]) => ({ userId, coins }));

// ───────── App ─────────

/** The Room owner / Room host reward page: my income, every tier with its rewards, achievers and claim state. */
const tiersFor = async (userId, track, at = new Date()) => {
  if (!TRACKS.includes(track)) throw new GuildRewardError("Choose room owner or room host rewards.");
  const tiers = await RoomRewardTier.find({ track, isActive: true }).sort({ period: 1, threshold: 1 }).lean();
  const periods = [...new Set(tiers.map((t) => t.period))];
  const maps = Object.fromEntries(await Promise.all(periods.map(async (p) => [p, await cachedIncome(track, p, at)])));
  const mine = Object.fromEntries(await Promise.all(periods.map(async (p) => [p, await incomeOf(userId, track, p, at)])));
  const claims = await GuildRewardClaim.find({ userId: oid(userId), taskId: { $in: tiers.map((t) => t._id) }, periodKey: { $in: periods.map((p) => periodOf(p, at).key) } }).select("taskId").lean();
  const claimed = new Set(claims.map((c) => String(c.taskId)));
  const show = await shared.resolveRewards(tiers);
  const reached = tiers.map((t) => reachedBy(maps[t.period], t.threshold));
  const people = await usersById(reached.flatMap((r) => r.slice(0, 3).map((x) => x.userId)));
  return {
    track,
    title: `${TRACK_LABEL[track]} reward`,
    income: mine,
    periods: Object.fromEntries(periods.map((p) => [p, { key: periodOf(p, at).key, endsAt: periodOf(p, at).end }])),
    tiers: tiers.map((t, i) => {
      const income = mine[t.period] || 0;
      return {
        _id: t._id,
        label: t.title || label(t.threshold),
        threshold: t.threshold,
        period: t.period,
        progress: Math.min(income, t.threshold),
        status: claimed.has(String(t._id)) ? "claimed" : income >= t.threshold ? "claimable" : "progress",
        achievers: { count: reached[i].length, top: reached[i].slice(0, 3).map((x) => ({ ...people.get(x.userId), coins: x.coins })).filter((x) => x._id) },
        rewards: (t.rewards || []).map(show),
      };
    }),
  };
};

/** "More": everyone who reached the tier this period */
const achievers = async ({ tierId, start = 1, limit = 50, at = new Date() }) => {
  const tier = await RoomRewardTier.findById(oid(tierId)).lean();
  if (!tier) throw new GuildRewardError("Reward not found.");
  const list = reachedBy(await cachedIncome(tier.track, tier.period, at), tier.threshold);
  const s = Math.max(1, parseInt(start, 10) || 1);
  const l = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  const page = list.slice((s - 1) * l, s * l);
  const people = await usersById(page.map((x) => x.userId));
  return { total: list.length, label: tier.title || label(tier.threshold), rows: page.map((x, i) => ({ rank: (s - 1) * l + i + 1, ...people.get(x.userId), coins: x.coins })).filter((x) => x._id) };
};

const claim = async ({ userId, tierId, at = new Date() }) => {
  const tier = await RoomRewardTier.findOne({ _id: oid(tierId), isActive: true }).lean();
  if (!tier) throw new GuildRewardError("This reward is not available.");
  const income = await incomeOf(userId, tier.track, tier.period, at);
  const name = `${TRACK_LABEL[tier.track]} ${tier.title || label(tier.threshold)}`;
  if (income < tier.threshold) throw new GuildRewardError(`${label(tier.threshold - income)} more gift coins ${tier.track === "owner" ? "in your rooms" : "received"} to reach ${tier.title || label(tier.threshold)}.`);
  let row;
  try {
    row = await GuildRewardClaim.create({ userId, taskId: tier._id, kind: tier.track, taskTitle: name, period: tier.period, periodKey: periodOf(tier.period, at).key, minutes: 0 });
  } catch (error) {
    if (error?.code === 11000) throw new GuildRewardError(tier.period === "weekly" ? "Already claimed this week." : "Already claimed this month.");
    throw error;
  }
  const { given, coins } = await shared.grantRewards(userId, tier.rewards, row._id);
  const balance = await User.findById(userId).select("coin").lean();
  return { claimId: row._id, label: name, income, given, coins, coin: balance?.coin ?? 0 };
};

// ───────── Admin ─────────

const checkTier = async (body, exceptId = null) => {
  const track = TRACKS.includes(body.track) ? body.track : null;
  if (!track) throw new GuildRewardError("Choose room owner or room host.");
  const period = body.period === "weekly" ? "weekly" : "monthly";
  const threshold = parseInt(String(body.threshold ?? "").replace(/[^\d]/g, ""), 10);
  if (!Number.isFinite(threshold) || threshold < 1 || threshold > 1e12) throw new GuildRewardError("Enter the gift coins needed (for example 500000).");
  const dup = await RoomRewardTier.exists({ track, period, threshold, ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
  if (dup) throw new GuildRewardError(`A ${period} ${label(threshold)} tier already exists for ${TRACK_LABEL[track].toLowerCase()}s.`);
  return {
    track,
    period,
    threshold,
    title: clean(body.title, 30),
    isActive: body.isActive === undefined ? true : body.isActive === true || body.isActive === "true",
    rewards: await shared.checkRewards(body.rewards),
  };
};

const adminTiers = async (track, at = new Date()) => {
  const filter = TRACKS.includes(track) ? { track } : {};
  const tiers = await RoomRewardTier.find(filter).sort({ track: 1, period: 1, threshold: 1 }).lean();
  const show = await shared.resolveRewards(tiers);
  const keys = [...new Set(tiers.map((t) => `${t.track}:${t.period}`))];
  const maps = Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await cachedIncome(k.split(":")[0], k.split(":")[1], at)])));
  const counts = await GuildRewardClaim.aggregate([{ $match: { taskId: { $in: tiers.map((t) => t._id) } } }, { $group: { _id: "$taskId", total: { $sum: 1 }, keys: { $push: "$periodKey" } } }]);
  const cm = new Map(counts.map((c) => [String(c._id), c]));
  return tiers.map((t) => {
    const c = cm.get(String(t._id));
    const key = periodOf(t.period, at).key;
    return {
      ...t,
      label: t.title || label(t.threshold),
      rewards: (t.rewards || []).map(show),
      reachedNow: reachedBy(maps[`${t.track}:${t.period}`], t.threshold).length,
      claimsNow: (c?.keys || []).filter((k) => k === key).length,
      claims: c?.total || 0,
    };
  });
};

const createTier = async (body) => (await RoomRewardTier.create(await checkTier(body))).toObject();

const updateTier = async (id, body) => {
  const tier = await RoomRewardTier.findById(oid(id));
  if (!tier) throw new GuildRewardError("Tier not found.");
  if (body.rewards === undefined && body.threshold === undefined) {
    if (body.isActive !== undefined) tier.isActive = body.isActive === true || body.isActive === "true";
  } else {
    Object.assign(tier, await checkTier({ track: tier.track, ...body }, tier._id));
  }
  await tier.save();
  return tier.toObject();
};

const removeTier = async (id) => {
  const tier = await RoomRewardTier.findByIdAndDelete(oid(id)).lean();
  if (!tier) throw new GuildRewardError("Tier not found.");
  return { _id: tier._id, label: `${TRACK_LABEL[tier.track]} ${tier.title || label(tier.threshold)}` };
};

/** First start: the 500K … 3M monthly tiers for room owners and room hosts, with Mall items the server has. */
const ensureDefaults = async () => {
  if (await RoomRewardTier.exists({})) return false;
  const pick = async (category, n) => StoreItem.find({ category }).sort({ isActive: -1, sort: 1 }).limit(n).select("_id").lean();
  const [frames, entries, vehicles, bubbles, headwear] = await Promise.all(["frame", "entry", "vehicle", "bubble", "headwear"].map((c) => pick(c, 6)));
  let medal = await Medal.findOne({ name: "Room Star" }).select("_id").lean();
  if (!medal) medal = await Medal.create({ name: "Room Star", description: "Room Reward tier reached", category: "activity", metric: "manual", isActive: true, sort: 51 });
  const at = (list, i) => list[i % Math.max(1, list.length)];
  const STEPS = [
    [500000, 5000],
    [1000000, 5000],
    [1500000, 10000],
    [2000000, 20000],
    [2500000, 30000],
    [3000000, 30000],
  ];
  const tiers = [];
  for (const track of TRACKS) {
    STEPS.forEach(([threshold, coins], i) => {
      const rewards = [{ type: "coins", coins }, { type: "medal", medalId: medal._id, days: 30 }];
      for (const [type, list] of [["frame", frames], ["entry", entries], ["vehicle", vehicles], ["bubble", bubbles], ["headwear", headwear]]) {
        //bigger tiers carry more kinds of items
        if (list.length && (type === "frame" || i >= 1) && (type !== "headwear" || i >= 3)) rewards.push({ type, itemId: at(list, i)._id, days: 30 });
      }
      tiers.push({ track, period: "monthly", threshold, rewards, isActive: true });
    });
  }
  await RoomRewardTier.insertMany(tiers);
  console.log("Default Room owner / Room host reward tiers created.");
  return true;
};

module.exports = { TRACKS, label, periodOf, incomeMap, incomeOf, tiersFor, achievers, claim, adminTiers, createTier, updateTier, removeTier, ensureDefaults, clearCache };
