//CP Rank screen: weekly couple ranking (gifts the two partners send each other), all-time points,
//past winners, "bless" ranking (others gifting couples) and the weekly rewards for the top 3 couples.
const fs = require("fs");
const path = require("path");
const moment = require("moment-timezone");
const mongoose = require("mongoose");

const CpRelation = require("../models/cpRelation.model");
const CpWeekResult = require("../models/cpWeekResult.model");
const History = require("../models/history.model");
const User = require("../models/user.model");
const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const coin = require("./coin.service");
const { notify } = require("./push.service");
const { getConfig, updateConfig } = require("./royalConfig");
const { HISTORY_TYPE } = require("../types/constant");

const TZ = "Asia/Kolkata";
const DAY = 24 * 3600 * 1000;
const GIFT_TYPES = [HISTORY_TYPE.GIFT_IN_LIVE, HISTORY_TYPE.GIFT_IN_VIDEO_CALL, HISTORY_TYPE.GIFT_IN_CHAT, HISTORY_TYPE.GIFT_IN_VOICE_ROOM];
const USER_FIELDS = "_id name image uniqueId specialId gender countryFlagImage displayRoles perks wealth charm";
const CACHE_MS = 60 * 1000;

class CpRankError extends Error {}

//Monday 00:00 IST of the week containing `now`, and the next Monday
const weekRange = (now = new Date()) => {
  const start = moment(now).tz(TZ).startOf("isoWeek");
  return { start: start.toDate(), end: start.clone().add(1, "week").toDate() };
};

const pairKey = (a, b) => [String(a), String(b)].sort().join(":");

//gift value the partners of each active couple sent each other between `from` and `to`
const coupleScores = async (from, to) => {
  const couples = await CpRelation.find({ status: "active" }).select("_id inviterId inviteeId points startedAt").lean();
  if (!couples.length) return [];
  const members = couples.flatMap((c) => [c.inviterId, c.inviteeId]);
  const sums = await History.aggregate([
    { $match: { type: { $in: GIFT_TYPES }, createdAt: { $gte: from, $lt: to }, userId: { $in: members }, receiverUserId: { $in: members } } },
    { $group: { _id: { s: "$userId", r: "$receiverUserId" }, score: { $sum: "$userCoin" } } },
  ]);
  const byPair = new Map();
  for (const s of sums) byPair.set(pairKey(s._id.s, s._id.r), (byPair.get(pairKey(s._id.s, s._id.r)) || 0) + s.score);
  return couples
    .map((c) => ({ ...c, score: byPair.get(pairKey(c.inviterId, c.inviteeId)) || 0 }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score);
};

const withUsers = async (rows) => {
  const users = await User.find({ _id: { $in: rows.flatMap((r) => [r.inviterId, r.inviteeId]) }, isBlock: false }).select(USER_FIELDS).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  const out = [];
  for (const r of rows) {
    const originator = byId.get(String(r.inviterId));
    const recipient = byId.get(String(r.inviteeId));
    if (!originator || !recipient) continue;
    out.push({ rank: out.length + 1, relationId: r._id || r.relationId, originator, recipient, score: r.score, startedAt: r.startedAt || null });
  }
  return out;
};

//rewards per place and role, with the Mall items resolved for display
const rewards = async () => {
  const config = await getConfig();
  const list = config.cpRewards || [];
  const items = await StoreItem.find({ _id: { $in: list.flatMap((r) => r.items || []) } }).select("_id name image animation category").lean();
  const byId = new Map(items.map((i) => [String(i._id), i]));
  return [1, 2, 3].map((rank) => {
    const forRole = (role) => {
      const r = list.find((x) => x.rank === rank && x.role === role);
      if (!r) return { items: [], coins: 0, days: 7 };
      return { items: (r.items || []).map((id) => byId.get(String(id))).filter(Boolean), coins: r.coins || 0, days: r.days || 7 };
    };
    return { rank, recipient: forRole("recipient"), originator: forRole("originator") };
  });
};

const cache = new Map();
const cached = async (key, fn) => {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
};
const clearCache = () => cache.clear();

const champion = async () => {
  const last = await CpWeekResult.findOne().sort({ weekStart: -1 }).lean();
  if (!last || !last.couples?.length) return null;
  const [top] = await withUsers([last.couples[0]]);
  return top ? { ...top, weekStart: last.weekStart } : null;
};

/** tab: week | cumulative | history | bless */
const board = async ({ tab = "week", limit = 50 }) => {
  const n = Math.min(100, Math.max(5, parseInt(limit) || 50));
  if (tab === "week") {
    return cached(`week:${n}`, async () => {
      const { start, end } = weekRange();
      const rows = await withUsers((await coupleScores(start, end)).slice(0, n));
      return { tab, weekStart: start, weekEndsAt: end, couples: rows, champion: await champion(), rewards: await rewards(), rules: (await getConfig()).cpRules || "" };
    });
  }
  if (tab === "cumulative") {
    return cached(`cumulative:${n}`, async () => {
      const rows = await CpRelation.find({ status: "active", points: { $gt: 0 } }).sort({ points: -1 }).limit(n).select("_id inviterId inviteeId points startedAt").lean();
      return { tab, couples: await withUsers(rows.map((r) => ({ ...r, score: r.points }))) };
    });
  }
  if (tab === "history") {
    return cached(`history`, async () => {
      const weeks = await CpWeekResult.find({ "couples.0": { $exists: true } }).sort({ weekStart: -1 }).limit(12).lean();
      const out = [];
      for (const w of weeks) out.push({ weekStart: w.weekStart, weekEnd: w.weekEnd, couples: await withUsers(w.couples.slice(0, 3)) });
      return { tab, weeks: out };
    });
  }
  if (tab === "bless") {
    //people (not the partner) who gifted members of active couples this week
    return cached(`bless:${n}`, async () => {
      const { start, end } = weekRange();
      const couples = await CpRelation.find({ status: "active" }).select("inviterId inviteeId").lean();
      const partnerOf = new Map();
      for (const c of couples) {
        partnerOf.set(String(c.inviterId), String(c.inviteeId));
        partnerOf.set(String(c.inviteeId), String(c.inviterId));
      }
      const rows = await History.aggregate([
        { $match: { type: { $in: GIFT_TYPES }, createdAt: { $gte: start, $lt: end }, receiverUserId: { $in: [...partnerOf.keys()].map((id) => new mongoose.Types.ObjectId(id)) } } },
        { $group: { _id: { s: "$userId", r: "$receiverUserId" }, score: { $sum: "$userCoin" } } },
      ]);
      const totals = new Map();
      for (const r of rows) if (partnerOf.get(String(r._id.r)) !== String(r._id.s)) totals.set(String(r._id.s), (totals.get(String(r._id.s)) || 0) + r.score);
      const top = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, n * 2);
      const users = await User.find({ _id: { $in: top.map(([id]) => id) }, isBlock: false }).select(USER_FIELDS).lean();
      const byId = new Map(users.map((u) => [String(u._id), u]));
      const ranked = [];
      for (const [id, score] of top) if (byId.get(id) && ranked.length < n) ranked.push({ rank: ranked.length + 1, user: byId.get(id), score });
      return { tab, weekEndsAt: end, users: ranked };
    });
  }
  throw new CpRankError("Unknown tab.");
};

//gives one user the Mall items (for `days`, extending any copy they already own) and coins
const grant = async (userId, reward, weekStart, rank, role) => {
  const now = Date.now();
  for (const item of reward.items) {
    const existing = await Inventory.findOne({ userId, itemId: item._id }).select("expiresAt").lean();
    const base = Math.max(now, existing?.expiresAt ? new Date(existing.expiresAt).getTime() : 0);
    await Inventory.updateOne(
      { userId, itemId: item._id },
      { $set: { expiresAt: new Date(base + reward.days * DAY), category: item.category }, $setOnInsert: { isEquipped: false, giftedBy: null } },
      { upsert: true },
    );
  }
  if (reward.coins > 0) {
    //one payout per week, place and role even if settlement runs twice
    await coin.credit({ userId, amount: reward.coins, requestId: `cpweek-${moment(weekStart).format("YYYYMMDD")}-${rank}-${role}`, type: HISTORY_TYPE.CP_WEEKLY_REWARD });
  }
};

/** Closes a finished week once: stores the standings and pays the top 3 couples. */
const settleWeek = async (weekStart) => {
  const start = moment(weekStart).tz(TZ).startOf("isoWeek").toDate();
  const end = moment(start).tz(TZ).add(1, "week").toDate();
  if (end > new Date()) throw new CpRankError("This week is not over yet.");
  const scores = await coupleScores(start, end);
  let result;
  try {
    result = await CpWeekResult.create({
      weekStart: start,
      weekEnd: end,
      couples: scores.slice(0, 10).map((c, i) => ({ rank: i + 1, relationId: c._id, inviterId: c.inviterId, inviteeId: c.inviteeId, score: c.score })),
    });
  } catch (error) {
    if (error?.code === 11000) return { alreadySettled: true };
    throw error;
  }
  const table = await rewards();
  for (const c of result.couples.slice(0, 3)) {
    const prize = table.find((t) => t.rank === c.rank);
    await grant(c.inviteeId, prize.recipient, start, c.rank, "recipient");
    await grant(c.inviterId, prize.originator, start, c.rank, "originator");
    for (const id of [c.inviterId, c.inviteeId]) notify(id, { title: `💞 CP TOP${c.rank} this week!`, body: "Your weekly CP rewards are in your Bag.", type: "CP" });
  }
  await CpWeekResult.updateOne({ _id: result._id }, { $set: { rewardedAt: new Date() } });
  clearCache();
  return { alreadySettled: false, couples: result.couples.length };
};

//settles the week that just ended (cron on Monday, and at start-up in case the server was down)
const settleLastWeek = () => settleWeek(new Date(weekRange().start.getTime() - DAY));

const ART_SOURCE = path.join(__dirname, "..", "scripts", "seed-assets", "cp");
const ART_DIR = path.join(__dirname, "..", "storage", "cp");
const DEFAULT_ITEMS = [
  ["vehicle", "CP Pink Roadster", "cp_car_pink"],
  ["headwear", "CP TOP1 Heart Crown", "cp_badge_top1"],
  ["headwear", "CP TOP2 Heart Crown", "cp_badge_top2"],
  ["headwear", "CP TOP3 Heart Crown", "cp_badge_top3"],
  ["frame", "CP TOP1 Love Frame", "cp_frame_top1"],
  ["frame", "CP TOP2 Love Frame", "cp_frame_top2"],
  ["frame", "CP TOP3 Love Frame", "cp_frame_top3"],
  ["bubble", "CP Golden Card Bubble", "cp_card_gold"],
];

/** First start: reward-only Mall items (not for sale) and the default reward table. Never overwrites admin changes. */
const ensureDefaults = async () => {
  if (fs.existsSync(ART_SOURCE)) {
    fs.mkdirSync(ART_DIR, { recursive: true });
    for (const f of fs.readdirSync(ART_SOURCE)) {
      const target = path.join(ART_DIR, f);
      if (!fs.existsSync(target)) fs.copyFileSync(path.join(ART_SOURCE, f), target);
    }
  }
  const config = await getConfig();
  if ((config.cpRewards || []).length) return;
  const items = {};
  for (const [category, name, file] of DEFAULT_ITEMS) {
    const existing = await StoreItem.findOne({ name, category }).select("_id").lean();
    items[file] = existing?._id || (await StoreItem.create({ category, name, image: `storage/cp/${file}.png`, price: 0, durationDays: 7, isActive: false, sort: 900 }))._id;
  }
  const coins = { 1: 25000, 2: 20000, 3: 15000 };
  const table = [];
  for (const rank of [1, 2, 3]) {
    const set = [items.cp_car_pink, items[`cp_badge_top${rank}`], items[`cp_frame_top${rank}`], items.cp_card_gold];
    table.push({ rank, role: "recipient", items: set, days: 7, coins: coins[rank] });
    table.push({ rank, role: "originator", items: set, days: 7, coins: coins[rank] });
  }
  await updateConfig({
    cpRewards: table,
    cpRules:
      config.cpRules ||
      "1. Only gifts the two partners send each other count for the week.\n2. The week runs Monday 00:00 to Sunday 23:59 (IST).\n3. The top 3 couples receive their rewards automatically on Monday; items go to the Bag.\n4. Ending a CP removes the couple from the ranking.",
  });
  console.log("Default CP weekly rewards created.");
};

module.exports = { CpRankError, weekRange, coupleScores, board, rewards, settleWeek, settleLastWeek, ensureDefaults, clearCache };
