//Weekly Star: two "star gifts" per week (picked by the admin, or rotated automatically). The supporter
//list ranks who sent the most of them, the charm list who received the most. The top 3 of each list
//are rewarded once the week is over (Monday 00:00 IST).
const moment = require("moment-timezone");

const StarWeekResult = require("../models/starWeekResult.model");
const History = require("../models/history.model");
const Gift = require("../models/gift.model");
const Host = require("../models/host.model");
const User = require("../models/user.model");
const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const coin = require("./coin.service");
const { notify } = require("./push.service");
const { getConfig, updateConfig } = require("./royalConfig");
const { weekRange } = require("./cpRank.service");
const { HISTORY_TYPE } = require("../types/constant");

class StarError extends Error {}

const TZ = "Asia/Kolkata";
const DAY = 24 * 3600 * 1000;
const GIFT_TYPES = [HISTORY_TYPE.GIFT_IN_LIVE, HISTORY_TYPE.GIFT_IN_VIDEO_CALL, HISTORY_TYPE.GIFT_IN_CHAT, HISTORY_TYPE.GIFT_IN_VOICE_ROOM];
const USER_FIELDS = "_id name image uniqueId specialId gender countryFlagImage displayRoles perks wealth charm";
const GIFT_FIELDS = "_id image svgaImage coin type";
const CACHE_MS = 60 * 1000;

//the week's star gifts: stored with the week so a later admin change does not rewrite history
const weekDoc = async (start) => {
  const existing = await StarWeekResult.findOne({ weekStart: start }).lean();
  if (existing?.giftIds?.length) return existing;
  const config = await getConfig();
  const gifts = await Gift.find({ isDelete: false }).sort({ coin: 1, _id: 1 }).select("_id coin").lean();
  let giftIds = (config.starGiftIds || []).filter((id) => gifts.some((g) => String(g._id) === String(id))).slice(0, 2);
  if (giftIds.length < 2 && gifts.length) {
    //rotate: one affordable and one premium gift, a different pair every week
    const week = Math.floor(start.getTime() / (7 * DAY));
    const cheap = gifts.filter((g) => g.coin < 500);
    const premium = gifts.filter((g) => g.coin >= 500);
    const pick = (list, fallback) => (list.length ? list : fallback)[week % (list.length ? list.length : fallback.length)]._id;
    giftIds = [pick(cheap, gifts), pick(premium, gifts)].filter((v, i, a) => a.findIndex((x) => String(x) === String(v)) === i);
  }
  const end = moment(start).tz(TZ).add(1, "week").toDate();
  try {
    return (await StarWeekResult.findOneAndUpdate({ weekStart: start }, { $set: { giftIds }, $setOnInsert: { weekEnd: end } }, { upsert: true, new: true })).toObject();
  } catch (error) {
    if (error?.code === 11000) return StarWeekResult.findOne({ weekStart: start }).lean();
    throw error;
  }
};

//star gifts sent (giving) and received (receiving) per user between from and to
const lists = async (giftIds, from, to, limit = 50) => {
  const match = { type: { $in: GIFT_TYPES }, giftId: { $in: giftIds }, createdAt: { $gte: from, $lt: to } };
  const [giving, toUsers, toHosts] = await Promise.all([
    History.aggregate([{ $match: match }, { $group: { _id: "$userId", score: { $sum: "$giftCount" } } }, { $sort: { score: -1 } }, { $limit: limit * 2 }]),
    History.aggregate([{ $match: { ...match, receiverUserId: { $ne: null } } }, { $group: { _id: "$receiverUserId", score: { $sum: "$giftCount" } } }]),
    History.aggregate([{ $match: { ...match, receiverUserId: null, hostId: { $ne: null } } }, { $group: { _id: "$hostId", score: { $sum: "$giftCount" } } }]),
  ]);
  const hosts = await Host.find({ _id: { $in: toHosts.map((h) => h._id) }, userId: { $ne: null } }).select("_id userId").lean();
  const hostUser = new Map(hosts.map((h) => [String(h._id), String(h.userId)]));
  const received = new Map();
  for (const r of toUsers) received.set(String(r._id), (received.get(String(r._id)) || 0) + r.score);
  for (const r of toHosts) {
    const u = hostUser.get(String(r._id));
    if (u) received.set(u, (received.get(u) || 0) + r.score);
  }
  const receiving = [...received.entries()].map(([_id, score]) => ({ _id, score })).sort((a, b) => b.score - a.score).slice(0, limit * 2);
  return { giving, receiving };
};

const withUsers = async (rows, limit = 50) => {
  const users = await User.find({ _id: { $in: rows.map((r) => r._id || r.userId) }, isBlock: false }).select(USER_FIELDS).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  const out = [];
  for (const r of rows) {
    const user = byId.get(String(r._id || r.userId));
    if (!user || !r.score) continue;
    out.push({ rank: out.length + 1, user, score: r.score });
    if (out.length >= limit) break;
  }
  return out;
};

const rewards = async () => {
  const config = await getConfig();
  const list = config.starRewards || [];
  const items = await StoreItem.find({ _id: { $in: list.flatMap((r) => r.items || []) } }).select("_id name image animation category").lean();
  const byId = new Map(items.map((i) => [String(i._id), i]));
  const table = (which) =>
    [1, 2, 3].map((rank) => {
      const r = list.find((x) => x.list === which && x.rank === rank);
      return { rank, items: r ? (r.items || []).map((id) => byId.get(String(id))).filter(Boolean) : [], coins: r?.coins || 0, days: r?.days || 7 };
    });
  return { giving: table("giving"), receiving: table("receiving") };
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

/** tab: this | last | reward */
const board = async ({ tab = "this" }) => {
  if (!["this", "last", "reward"].includes(tab)) throw new StarError("Unknown tab.");
  return cached(tab, async () => {
    const { start, end } = weekRange();
    const config = await getConfig();
    const current = await weekDoc(start);
    const gifts = await Gift.find({ _id: { $in: current.giftIds } }).select(GIFT_FIELDS).lean();
    const base = { tab, weekStart: start, weekEndsAt: end, gifts, rules: config.starRules || "" };
    if (tab === "reward") return { ...base, rewards: await rewards() };
    if (tab === "this") {
      const l = await lists(current.giftIds, start, end);
      return { ...base, supporters: await withUsers(l.giving), charm: await withUsers(l.receiving) };
    }
    //last week: stored standings once settled, computed otherwise
    const lastStart = new Date(start.getTime() - 7 * DAY);
    const last = await StarWeekResult.findOne({ weekStart: lastStart }).lean();
    if (!last?.giftIds?.length) return { ...base, weekStart: lastStart, weekEndsAt: start, gifts: [], supporters: [], charm: [] };
    const lastGifts = await Gift.find({ _id: { $in: last.giftIds } }).select(GIFT_FIELDS).lean();
    const l = last.settledAt ? { giving: last.giving, receiving: last.receiving } : await lists(last.giftIds, lastStart, start);
    return { ...base, weekStart: lastStart, weekEndsAt: start, gifts: lastGifts, supporters: await withUsers(l.giving), charm: await withUsers(l.receiving) };
  });
};

const grant = async (userId, reward, weekStart, list, rank) => {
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
    await coin.credit({ userId, amount: reward.coins, requestId: `star-${moment(weekStart).format("YYYYMMDD")}-${list}-${rank}`, type: HISTORY_TYPE.STAR_WEEKLY_REWARD });
  }
};

/** Closes a finished week once: stores both lists and rewards their top 3. */
const settleWeek = async (weekStart) => {
  const start = moment(weekStart).tz(TZ).startOf("isoWeek").toDate();
  const end = moment(start).tz(TZ).add(1, "week").toDate();
  if (end > new Date()) throw new StarError("This week is not over yet.");
  const doc = await weekDoc(start);
  const claimed = await StarWeekResult.findOneAndUpdate({ _id: doc._id, settledAt: null }, { $set: { settledAt: new Date() } }, { new: true }).lean();
  if (!claimed) return { alreadySettled: true };
  const l = await lists(doc.giftIds, start, end, 10);
  const giving = (await withUsers(l.giving, 10)).map((r) => ({ rank: r.rank, userId: r.user._id, score: r.score }));
  const receiving = (await withUsers(l.receiving, 10)).map((r) => ({ rank: r.rank, userId: r.user._id, score: r.score }));
  await StarWeekResult.updateOne({ _id: doc._id }, { $set: { giving, receiving } });
  const table = await rewards();
  for (const [name, rows] of [["giving", giving], ["receiving", receiving]]) {
    for (const r of rows.slice(0, 3)) {
      await grant(r.userId, table[name][r.rank - 1], start, name, r.rank);
      notify(r.userId, { title: `⭐ Weekly Star TOP${r.rank}`, body: "Your Weekly Star rewards are in your Bag.", type: "STAR" });
    }
  }
  clearCache();
  return { alreadySettled: false, giving: giving.length, receiving: receiving.length };
};

//only weeks that were shown in the app (their star gifts were fixed then) pay rewards; this skips the
//week before the feature went live
const settleLastWeek = async () => {
  const lastStart = new Date(weekRange().start.getTime() - 7 * DAY);
  await weekDoc(weekRange().start); //fix this week's star gifts now
  if (!(await StarWeekResult.exists({ weekStart: lastStart }))) return { alreadySettled: true, skipped: true };
  return settleWeek(lastStart);
};

/** First start: a reward table built from the Mall's own items (editable in Royal Settings). */
const ensureDefaults = async () => {
  const config = await getConfig();
  if ((config.starRewards || []).length) return;
  const byCat = async (category) => StoreItem.find({ category, isActive: true }).sort({ price: -1 }).limit(3).select("_id").lean();
  const [frames, vehicles, headwear, entries] = await Promise.all([byCat("frame"), byCat("vehicle"), byCat("headwear"), byCat("entry")]);
  const at = (list, i) => (list[i] ? [list[i]._id] : []);
  const coins = { 1: 30000, 2: 20000, 3: 10000 };
  const table = [];
  for (const rank of [1, 2, 3]) {
    const i = rank - 1;
    table.push({ list: "giving", rank, days: 7, coins: coins[rank], items: [...at(vehicles, i), ...at(frames, i), ...at(headwear, i)] });
    table.push({ list: "receiving", rank, days: 7, coins: coins[rank], items: [...at(frames, i), ...at(headwear, i), ...at(entries, i)] });
  }
  await updateConfig({
    starRewards: table,
    starRules:
      config.starRules ||
      "1. Only the two star gifts of the week count.\n2. The supporter list ranks gifts sent, the charm list gifts received.\n3. The top 3 of each list are rewarded automatically every Monday (IST).",
  });
  console.log("Default Weekly Star rewards created.");
};

module.exports = { StarError, board, rewards, settleWeek, settleLastWeek, ensureDefaults, clearCache, weekDoc };
