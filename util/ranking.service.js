//Leaderboards for the Rankings screen. Every board is computed from real records (gift, wheel and
//recharge history, rooms, memberships, CP couples) for the current day / week / month (Asia/Kolkata).
const moment = require("moment-timezone");

const History = require("../models/history.model");
const User = require("../models/user.model");
const Host = require("../models/host.model");
const VoiceRoom = require("../models/voiceRoom.model");
const GameSpin = require("../models/gameSpin.model");
const CpRelation = require("../models/cpRelation.model");
const { HISTORY_TYPE } = require("../types/constant");
const { USER_PUBLIC_FIELDS } = require("./voiceRoom.service");

class RankingError extends Error {}

const TZ = "Asia/Kolkata";
const TYPES = ["lucky", "rich", "charm", "room", "noble", "play", "glamour", "recharge"];
const PERIODS = ["daily", "weekly", "monthly"];
const GIFT_TYPES = [HISTORY_TYPE.GIFT_IN_LIVE, HISTORY_TYPE.GIFT_IN_VIDEO_CALL, HISTORY_TYPE.GIFT_IN_CHAT, HISTORY_TYPE.GIFT_IN_VOICE_ROOM];
const CACHE_MS = 60 * 1000;
const FIELDS = `${USER_PUBLIC_FIELDS} isBlock`;

//start of the current period; ISO weeks start on Monday
const periodStart = (period, now = new Date()) => {
  const unit = period === "monthly" ? "month" : period === "weekly" ? "isoWeek" : "day";
  return moment(now).tz(TZ).startOf(unit).toDate();
};

//since: the start of the current period (a Date), or a finished period { from, to }
const span = (since) => (since instanceof Date ? { $gte: since } : { $gte: since.from, $lt: since.to });

const usersById = async (ids) => {
  const users = await User.find({ _id: { $in: ids }, isBlock: false }).select(FIELDS).lean();
  return new Map(users.map((u) => [String(u._id), u]));
};

//[{_id: userId, score}] -> ranked rows with the public user, blocked / deleted users skipped
const rowsFor = async (scores, limit, extra = () => ({})) => {
  const byId = await usersById(scores.map((s) => s._id));
  const rows = [];
  for (const s of scores) {
    const user = byId.get(String(s._id));
    if (!user) continue;
    rows.push({ rank: rows.length + 1, user, score: s.score, ...extra(s) });
    if (rows.length >= limit) break;
  }
  return rows;
};

const sumBy = (match, groupField, sumExpr, limit) =>
  History.aggregate([{ $match: match }, { $group: { _id: groupField, score: { $sum: sumExpr } } }, { $match: { _id: { $ne: null } } }, { $sort: { score: -1 } }, { $limit: limit * 2 }]);

//coins spent on gifts anywhere in the app
const rich = async (since, limit) => rowsFor(await sumBy({ type: { $in: GIFT_TYPES }, createdAt: span(since) }, "$userId", "$userCoin", limit), limit);

//gift value received: other users in rooms (receiverUserId) and hosts (their linked user account)
const charm = async (since, limit) => {
  const [toUsers, toHosts] = await Promise.all([
    sumBy({ type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, receiverUserId: { $ne: null }, createdAt: span(since) }, "$receiverUserId", "$userCoin", limit * 3),
    sumBy({ type: { $in: GIFT_TYPES }, hostId: { $ne: null }, receiverUserId: null, createdAt: span(since) }, "$hostId", "$userCoin", limit * 3),
  ]);
  const hosts = await Host.find({ _id: { $in: toHosts.map((h) => h._id) }, userId: { $ne: null } }).select("_id userId").lean();
  const hostUser = new Map(hosts.map((h) => [String(h._id), String(h.userId)]));
  const totals = new Map();
  for (const r of toUsers) totals.set(String(r._id), (totals.get(String(r._id)) || 0) + r.score);
  for (const r of toHosts) {
    const userId = hostUser.get(String(r._id));
    if (userId) totals.set(userId, (totals.get(userId) || 0) + r.score);
  }
  const scores = [...totals.entries()].map(([_id, score]) => ({ _id, score })).sort((a, b) => b.score - a.score);
  return rowsFor(scores, limit);
};

//party rooms and lives by gift value received
const room = async (since, limit) => {
  const scores = await sumBy({ type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, voiceRoomId: { $ne: null }, createdAt: span(since) }, "$voiceRoomId", "$userCoin", limit);
  const rooms = await VoiceRoom.find({ _id: { $in: scores.map((s) => s._id) }, isSuspended: false }).select("_id roomId name coverImage ownerId mode isActive").populate("ownerId", FIELDS).lean();
  const byId = new Map(rooms.map((r) => [String(r._id), r]));
  const rows = [];
  for (const s of scores) {
    const r = byId.get(String(s._id));
    if (!r || !r.ownerId || r.ownerId.isBlock) continue;
    const { ownerId, ...rest } = r;
    rows.push({ rank: rows.length + 1, room: { ...rest, owner: ownerId }, user: ownerId, score: s.score });
    if (rows.length >= limit) break;
  }
  return rows;
};

//biggest single lucky-wheel win in the period
const lucky = async (since, limit) =>
  rowsFor(
    await History.aggregate([
      { $match: { type: HISTORY_TYPE.LUCKY_WHEEL, createdAt: span(since) } },
      { $group: { _id: "$userId", score: { $max: "$userCoin" } } },
      { $sort: { score: -1 } },
      { $limit: limit * 2 },
    ]),
    limit,
  );

//"Lucky Star": best single wins and most spins in the period
const luckyStars = async (since) => {
  const day = moment(since).tz(TZ).format("YYYY-MM-DD");
  const [bigWins, spins] = await Promise.all([
    lucky(since, 3),
    GameSpin.aggregate([{ $match: { day: { $gte: day } } }, { $group: { _id: "$userId", score: { $sum: "$spins" } } }, { $sort: { score: -1 } }, { $limit: 6 }]),
  ]);
  return { bigWin: bigWins, mostSpins: await rowsFor(spins, 3) };
};

//total coins won in games (roll of honour)
const play = async (since, limit) => rowsFor(await sumBy({ type: HISTORY_TYPE.LUCKY_WHEEL, createdAt: span(since) }, "$userId", "$userCoin", limit), limit);

//coins recharged (amounts are not sent to the app)
const recharge = async (since, limit) =>
  (await rowsFor(await sumBy({ type: HISTORY_TYPE.COIN_PLAN_PURCHASE, createdAt: span(since) }, "$userId", "$userCoin", limit), limit)).map(({ score, ...row }) => row);

//nobles by rank of title, then wealth
const noble = async (limit) => {
  const users = await User.find({ nobilityLevel: { $gt: 0 }, isBlock: false }).sort({ nobilityLevel: -1, wealth: -1 }).limit(limit).select(FIELDS).lean();
  return users.map((user, i) => ({ rank: i + 1, user, score: user.nobilityLevel, label: user.nobilityName }));
};

//CP couples by points (glamour chart)
const glamour = async (limit) => {
  const couples = await CpRelation.find({ status: "active" }).sort({ points: -1 }).limit(limit * 2).lean();
  const byId = await usersById(couples.flatMap((c) => [c.inviterId, c.inviteeId]));
  const rows = [];
  for (const c of couples) {
    const a = byId.get(String(c.inviterId));
    const b = byId.get(String(c.inviteeId));
    if (!a || !b) continue;
    rows.push({ rank: rows.length + 1, user: a, partner: b, score: c.points });
    if (rows.length >= limit) break;
  }
  return rows;
};

const cache = new Map();

/** One board. type: lucky|rich|charm|room|noble|play|glamour|recharge, period: daily|weekly|monthly. */
const board = async ({ type, period = "daily", limit = 50 }) => {
  if (!TYPES.includes(type)) throw new RankingError("Unknown ranking.");
  const p = PERIODS.includes(period) ? period : "daily";
  const n = Math.min(100, Math.max(3, parseInt(limit) || 50));
  const key = `${type}:${p}:${n}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const since = periodStart(p);
  let rows;
  let extra = {};
  if (type === "rich") rows = await rich(since, n);
  else if (type === "charm") rows = await charm(since, n);
  else if (type === "room") rows = await room(since, n);
  else if (type === "lucky") {
    rows = await lucky(since, n);
    extra = { luckyStar: await luckyStars(since) };
  } else if (type === "play") rows = await play(since, n);
  else if (type === "recharge") rows = await recharge(since, n);
  else if (type === "noble") rows = await noble(n);
  else rows = await glamour(n);

  const value = { type, period: p, since, data: rows, ...extra };
  cache.set(key, { at: Date.now(), value });
  return value;
};

/** start and end of the period before the current one */
const previousRange = (period, now = new Date()) => {
  const unit = period === "monthly" ? "month" : period === "weekly" ? "isoWeek" : "day";
  const to = moment(now).tz(TZ).startOf(unit);
  return { from: to.clone().subtract(1, unit === "isoWeek" ? "week" : unit).toDate(), to: to.toDate() };
};
/** when the current period ends */
const periodEnd = (period, now = new Date()) => {
  const unit = period === "monthly" ? "month" : period === "weekly" ? "isoWeek" : "day";
  return moment(now).tz(TZ).startOf(unit).add(1, unit === "isoWeek" ? "week" : unit).toDate();
};
//boards that have periods (and so rewards)
const PERIOD_TYPES = ["lucky", "rich", "charm", "room", "play", "recharge"];

/** the top of a finished period (rewards, Honorary Titles) */
const topOfRange = async ({ type, from, to, limit = 3 }) => {
  if (!PERIOD_TYPES.includes(type)) throw new RankingError("This ranking has no periods.");
  const range = { from, to };
  if (type === "rich") return rich(range, limit);
  if (type === "charm") return charm(range, limit);
  if (type === "room") return room(range, limit);
  if (type === "lucky") return lucky(range, limit);
  if (type === "play") return play(range, limit);
  return recharge(range, limit);
};

const clearCache = () => cache.clear();

module.exports = { RankingError, TYPES, PERIODS, PERIOD_TYPES, periodStart, previousRange, periodEnd, topOfRange, board, clearCache };
