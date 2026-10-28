//Ranking rewards: the top 3 of a board (Rich, Charm, Room, Lucky, Play, Recharge) for a day / week / month win Mall items,
//coins and a medal set by the admin. When a period ends its top 3 are worked out once and paid; the app shows the rewards,
//the last period's winners (Honorary Titles) and the time left.
const mongoose = require("mongoose");

const { RankReward, RankRewardResult } = require("../models/rankReward.model");
const StoreItem = require("../models/storeItem.model");
const Medal = require("../models/medal.model");
const ranking = require("./ranking.service");
const coin = require("./coin.service");
const medalSvc = require("./medal.service");
const mallGive = require("./mallGive.service");
const { HISTORY_TYPE } = require("../types/constant");

class RankRewardError extends Error {}

const BOARDS = ranking.PERIOD_TYPES;
const PERIODS = ranking.PERIODS;
const oid = (v) => (mongoose.Types.ObjectId.isValid(v) && String(v).length === 24 ? new mongoose.Types.ObjectId(String(v)) : null);
const check = (board, period) => {
  if (!BOARDS.includes(board)) throw new RankRewardError("Choose a ranking.");
  if (!PERIODS.includes(period)) throw new RankRewardError("Choose daily, weekly or monthly.");
};

/** prizes with the item / medal details the app and the admin show */
const describe = async (prizes) => {
  const itemIds = prizes.flatMap((p) => (p.items || []).map((i) => i.itemId)).filter(Boolean);
  const medalIds = prizes.map((p) => p.medalId).filter(Boolean);
  const [items, medals] = await Promise.all([
    StoreItem.find({ _id: { $in: itemIds } }).select("_id name image category").lean(),
    Medal.find({ _id: { $in: medalIds } }).select("_id name image").lean(),
  ]);
  const item = new Map(items.map((i) => [String(i._id), i]));
  const medal = new Map(medals.map((m) => [String(m._id), m]));
  return [1, 2, 3].map((rank) => {
    const p = prizes.find((x) => x.rank === rank) || { rank, items: [], coins: 0, medalId: null, medalDays: 7 };
    return {
      rank,
      coins: p.coins || 0,
      items: (p.items || []).map((i) => ({ itemId: i.itemId, days: i.days, ...(item.get(String(i.itemId)) || { name: "(deleted item)", image: "", category: "" }) })).filter((i) => i.name),
      medal: p.medalId && medal.get(String(p.medalId)) ? { ...medal.get(String(p.medalId)), days: p.medalDays } : null,
    };
  });
};

// ───────── Admin ─────────

const settings = async ({ board, period }) => {
  check(board, period);
  const doc = await RankReward.findOne({ board, period }).lean();
  return { board, period, isActive: Boolean(doc?.isActive), activeSince: doc?.activeSince || null, prizes: await describe(doc?.prizes || []) };
};

/** all boards / periods at a glance */
const overview = async () => {
  const docs = await RankReward.find({}).lean();
  return BOARDS.map((board) => ({
    board,
    periods: PERIODS.map((period) => {
      const d = docs.find((x) => x.board === board && x.period === period);
      return { period, isActive: Boolean(d?.isActive), ranks: (d?.prizes || []).filter((p) => p.coins || (p.items || []).length || p.medalId).length };
    }),
  }));
};

const num = (v, name, min, max, fallback) => {
  if (v === undefined || v === "" || v === null) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new RankRewardError(`${name} must be from ${min} to ${max}.`);
  return Math.round(n);
};

const save = async ({ board, period, prizes = [], isActive }) => {
  check(board, period);
  const clean = [];
  for (const rank of [1, 2, 3]) {
    const p = (Array.isArray(prizes) ? prizes : []).find((x) => Number(x?.rank) === rank) || {};
    const items = [];
    for (const i of Array.isArray(p.items) ? p.items : []) {
      const id = oid(i?.itemId);
      if (!id) continue;
      if (!(await StoreItem.exists({ _id: id }))) throw new RankRewardError(`Top${rank}: a chosen item no longer exists.`);
      if ((await StoreItem.findById(id).select("category").lean())?.category === "special_id") throw new RankRewardError(`Top${rank}: a special ID cannot be a ranking reward (one ID belongs to one person).`);
      items.push({ itemId: id, days: num(i.days, `Top${rank} item days`, 1, 365, 7) });
    }
    if (items.length > 6) throw new RankRewardError(`Top${rank}: at most 6 items.`);
    const medalId = oid(p.medalId);
    if (p.medalId && !medalId) throw new RankRewardError(`Top${rank}: choose a medal.`);
    if (medalId && !(await Medal.exists({ _id: medalId }))) throw new RankRewardError(`Top${rank}: the medal no longer exists.`);
    clean.push({ rank, items, coins: num(p.coins, `Top${rank} coins`, 0, 1e9, 0), medalId, medalDays: num(p.medalDays, `Top${rank} medal days`, 0, 365, 7) });
  }
  const before = await RankReward.findOne({ board, period }).lean();
  const on = isActive === undefined ? Boolean(before?.isActive) : isActive === true || isActive === "true";
  const set = { prizes: clean, isActive: on };
  //turned on now: the period running now is the first one paid
  if (on && !before?.isActive) set.activeSince = new Date();
  await RankReward.updateOne({ board, period }, { $set: set }, { upsert: true });
  clearCache();
  return settings({ board, period });
};

const results = async ({ board = "", period = "", page = 1, limit = 20 } = {}) => {
  const filter = {};
  if (BOARDS.includes(board)) filter.board = board;
  if (PERIODS.includes(period)) filter.period = period;
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const [total, list] = await Promise.all([
    RankRewardResult.countDocuments(filter),
    RankRewardResult.find(filter).sort({ to: -1 }).skip((p - 1) * l).limit(l).populate("winners.userId", "name uniqueId specialId image").lean(),
  ]);
  return { total, results: list };
};

// ───────── Paying a finished period ─────────

const giveTo = async (userId, prize, key) => {
  const given = [];
  const u = await require("../models/user.model").findById(userId).select("uniqueId").lean();
  for (const i of prize.items || []) {
    try {
      const r = await mallGive.give({ itemId: i.itemId, dreamId: u?.uniqueId, days: i.days });
      given.push(`${r.item.name} (${i.days} days)`);
    } catch (error) {
      given.push(`item not given: ${error.message}`);
    }
  }
  if (prize.coins > 0) {
    const r = await coin.credit({ userId, amount: prize.coins, requestId: `${key}:coins`, type: HISTORY_TYPE.RANK_REWARD });
    given.push(r.duplicate ? `${prize.coins} coins (already paid)` : `${prize.coins} coins`);
  }
  if (prize.medalId) {
    const r = await medalSvc.award({ userId, medalId: prize.medalId, days: prize.medalDays || undefined }).catch((e) => ({ error: e.message }));
    given.push(r.error ? `medal not given: ${r.error}` : `${r.medal.name} medal`);
  }
  return given;
};

/**
 * For each board / period that pays: if the last period is not settled yet, work out its top 3 and pay them (once).
 * Run every few minutes; a period that ended before the reward was turned on is not paid.
 */
const settleDue = async (now = new Date()) => {
  const configs = await RankReward.find({ isActive: true }).lean();
  let settled = 0;
  for (const c of configs) {
    const { from, to } = ranking.previousRange(c.period, now);
    if (!c.activeSince || to <= new Date(c.activeSince)) continue;
    if (await RankRewardResult.exists({ board: c.board, period: c.period, from })) continue;
    const top = await ranking.topOfRange({ type: c.board, from, to, limit: 3 });
    let result;
    try {
      result = await RankRewardResult.create({
        board: c.board,
        period: c.period,
        from,
        to,
        winners: top.map((r) => ({ rank: r.rank, userId: r.user._id, roomId: r.room?._id || null, score: r.score || 0 })),
      });
    } catch (error) {
      if (error?.code === 11000) continue; //another run settled it
      throw error;
    }
    for (const w of result.winners) {
      const prize = c.prizes.find((p) => p.rank === w.rank);
      if (!prize) continue;
      const given = await giveTo(w.userId, prize, `rank:${c.board}:${c.period}:${from.toISOString().slice(0, 10)}:${w.rank}`);
      await RankRewardResult.updateOne({ _id: result._id, "winners.rank": w.rank }, { $set: { "winners.$.given": given } });
    }
    await RankRewardResult.updateOne({ _id: result._id }, { $set: { paid: true } });
    settled += 1;
  }
  return settled;
};

// ───────── App ─────────

const cache = new Map();
/** the reward page of a board / period: rewards, last period's top 3 (Honorary Titles) and when this period ends */
const page = async ({ board, period }) => {
  check(board, period);
  const key = `${board}:${period}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60 * 1000) return { ...hit.value, endsAt: ranking.periodEnd(period) };
  const doc = await RankReward.findOne({ board, period }).lean();
  const { from, to } = ranking.previousRange(period);
  const settled = await RankRewardResult.findOne({ board, period, from }).populate("winners.userId", require("./voiceRoom.service").USER_PUBLIC_FIELDS).lean();
  const winners = settled
    ? settled.winners.filter((w) => w.userId).map((w) => ({ rank: w.rank, user: w.userId, score: w.score }))
    : (await ranking.topOfRange({ type: board, from, to, limit: 3 })).map((r) => ({ rank: r.rank, user: r.user, room: r.room ? { name: r.room.name, roomId: r.room.roomId } : undefined, score: r.score }));
  const value = { board, period, isActive: Boolean(doc?.isActive), lastPeriod: { from, to }, winners, prizes: doc?.isActive ? await describe(doc.prizes || []) : [] };
  cache.set(key, { at: Date.now(), value });
  return { ...value, endsAt: ranking.periodEnd(period) };
};

const clearCache = () => cache.clear();

module.exports = { RankRewardError, BOARDS, PERIODS, settings, overview, save, results, settleDue, page, clearCache };
