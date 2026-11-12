//Round games: Food Carnival, Fruit Spin, Turbo Race.
//Every game runs rounds back to back: a betting window, then the result. The server picks the result
//(admin weights), coins are taken when a bet is placed and winners are paid once per bet.
const crypto = require("crypto");
const mongoose = require("mongoose");
const moment = require("moment-timezone");

const User = require("../models/user.model");
const { GameConfig, GameRound, GameBet } = require("../models/game.model");
const coin = require("./coin.service");
const { HISTORY_TYPE } = require("../types/constant");

class GameError extends Error {}

const GRACE_MS = 1500; //a round's result is picked this long after betting closes (bets in flight still count)
const CLOSE_MS = 300; //bets arriving this close to the end of betting are refused
const KEYS = ["food", "fruit", "race"];

const opt = (key, label, emoji, mult, weight) => ({ key, label, emoji, image: "", mult, weight });

//first-time settings (the admin changes everything from the Games page); weights give the house ~3-14%
const DEFAULTS = {
  food: {
    name: "Food Carnival",
    betSec: 30,
    showSec: 10,
    chips: [50, 500, 2000, 10000],
    maxBetPerRound: 0,
    options: [
      opt("carrot", "Carrot", "🥕", 5, 1900),
      opt("corn", "Corn", "🌽", 5, 1900),
      opt("tomato", "Tomato", "🍅", 5, 1900),
      opt("broccoli", "Broccoli", "🥦", 5, 1900),
      opt("pizza", "Pizza", "🍕", 10, 950),
      opt("burger", "Burger", "🍔", 15, 633),
      opt("sushi", "Sushi", "🍣", 25, 380),
      opt("cake", "Cake", "🎂", 45, 211),
    ],
  },
  fruit: {
    name: "Fruit Spin",
    betSec: 20,
    showSec: 8,
    chips: [300, 500, 1000, 5000, 10000],
    maxBetPerRound: 0,
    options: [opt("watermelon", "Watermelon", "🍉", 2, 45), opt("seven", "Lucky 7", "7️⃣", 8, 11), opt("apple", "Apple", "🍎", 2, 45)],
  },
  race: {
    name: "Turbo Race",
    betSec: 25,
    showSec: 12,
    chips: [100, 1000, 10000, 100000],
    maxBetPerRound: 0,
    options: [
      opt("red", "Red Rocket", "🏎️", 4, 2150),
      opt("blue", "Blue Bolt", "🏎️", 4, 2150),
      opt("green", "Green Viper", "🏎️", 4, 2150),
      opt("yellow", "Yellow Flash", "🏎️", 4, 2150),
      opt("orange", "Orange Blaze", "🚗", 10, 860),
      opt("purple", "Purple Storm", "🚙", 30, 290),
      opt("silver", "Silver Arrow", "🚓", 50, 170),
      opt("gold", "Golden King", "🚘", 80, 106),
    ],
  },
};

const today = (d = new Date()) => moment(d).tz("Asia/Kolkata").format("YYYY-MM-DD");
const checkKey = (key) => {
  if (!KEYS.includes(key)) throw new GameError("Unknown game.");
  return key;
};

// ───────── Settings ─────────

const cache = new Map(); //key → { at, cfg }
const CACHE_MS = 3000;
const clearCache = () => cache.clear();

const getConfig = async (key) => {
  checkKey(key);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.cfg;
  let cfg = await GameConfig.findOne({ key }).lean();
  if (!cfg) {
    await GameConfig.updateOne({ key }, { $setOnInsert: { key, ...DEFAULTS[key], isActive: false, epoch: new Date(0) } }, { upsert: true }).catch((e) => {
      if (e?.code !== 11000) throw e;
    });
    cfg = await GameConfig.findOne({ key }).lean();
  }
  cache.set(key, { at: Date.now(), cfg });
  return cfg;
};

/** The round running at `now`: betting from startAt to betEndAt, then the result until endAt. */
const cycleAt = (cfg, now = Date.now()) => {
  const epoch = new Date(cfg.epoch || 0).getTime();
  const cycleMs = (cfg.betSec + cfg.showSec) * 1000;
  if (now < epoch) return { waiting: true, startAt: epoch };
  const startAt = epoch + Math.floor((now - epoch) / cycleMs) * cycleMs;
  return { waiting: false, startAt, betEndAt: startAt + cfg.betSec * 1000, endAt: startAt + cycleMs, cycleMs };
};

const ensureRound = async (cfg, cyc) => {
  const startAt = new Date(cyc.startAt);
  const found = await GameRound.findOne({ game: cfg.key, startAt }).lean();
  if (found) return found;
  const opts = cfg.options.map((o) => ({ key: o.key, label: o.label, emoji: o.emoji, image: o.image, mult: o.mult, weight: o.weight }));
  try {
    await GameRound.updateOne(
      { game: cfg.key, startAt },
      { $setOnInsert: { betEndAt: new Date(cyc.betEndAt), endAt: new Date(cyc.endAt), opts, totals: opts.map(() => 0) } },
      { upsert: true },
    );
  } catch (e) {
    if (e?.code !== 11000) throw e;
  }
  return GameRound.findOne({ game: cfg.key, startAt }).lean();
};

const pickResult = (opts) => {
  const total = opts.reduce((s, o) => s + Math.max(0, Number(o.weight) || 0), 0);
  if (total <= 0) return crypto.randomInt(0, opts.length);
  let r = (crypto.randomInt(0, 1_000_000) / 1_000_000) * total;
  for (let i = 0; i < opts.length; i++) {
    r -= Math.max(0, Number(opts[i].weight) || 0);
    if (r < 0) return i;
  }
  return opts.length - 1;
};

/** Picks the result once betting has closed (the first caller wins; later callers read it). */
const decide = async (round, now = Date.now()) => {
  if (!round || (round.result !== null && round.result !== undefined)) return round;
  if (now < new Date(round.betEndAt).getTime() + GRACE_MS) return round;
  const result = pickResult(round.opts);
  const set = await GameRound.findOneAndUpdate({ _id: round._id, result: null }, { $set: { result, decidedAt: new Date(now) } }, { new: true }).lean();
  return set || GameRound.findById(round._id).lean();
};

/** Pays the unsettled bets of decided rounds (each bet once). */
const settleBets = async (filter = {}, limit = 500) => {
  const bets = await GameBet.find({ settled: false, ...filter }).sort({ _id: 1 }).limit(limit).lean();
  if (!bets.length) return 0;
  const rounds = new Map((await GameRound.find({ _id: { $in: [...new Set(bets.map((b) => String(b.roundId)))] } }).lean()).map((r) => [String(r._id), r]));
  let paid = 0;
  for (const b of bets) {
    const r = rounds.get(String(b.roundId));
    if (!r || r.result === null || r.result === undefined) continue;
    const won = b.option === r.result ? Math.floor(b.amount * b.mult) : 0;
    if (won > 0) await coin.credit({ userId: b.userId, amount: won, requestId: `gw:${b._id}`, type: HISTORY_TYPE.GAME_WIN, fields: { price: b.amount, validityType: b.game } });
    const done = await GameBet.updateOne({ _id: b._id, settled: false }, { $set: { settled: true, won } });
    if (done.modifiedCount && won > 0) {
      await GameRound.updateOne({ _id: r._id }, { $inc: { totalPayout: won } });
      paid++;
    }
  }
  return paid;
};

/** Cron: picks the results of finished rounds and pays their bets (rounds nobody was watching too). */
const sweep = async (now = Date.now()) => {
  const due = await GameRound.find({ result: null, betEndAt: { $lt: new Date(now - GRACE_MS) } }).limit(200).lean();
  for (const r of due) await decide(r, now);
  return settleBets({}, 2000);
};

const lastSweep = new Map();
const sweepGame = async (key, now) => {
  if (Date.now() - (lastSweep.get(key) || 0) < 1000) return;
  lastSweep.set(key, Date.now());
  const due = await GameRound.find({ game: key, result: null, betEndAt: { $lt: new Date(now - GRACE_MS) } }).limit(20).lean();
  for (const r of due) await decide(r, now);
  await settleBets({ game: key }, 300);
};

// ───────── App ─────────

const publicGame = (cfg) => ({
  key: cfg.key,
  name: cfg.name,
  chips: cfg.chips,
  betSec: cfg.betSec,
  showSec: cfg.showSec,
  maxBetPerRound: cfg.maxBetPerRound,
  options: cfg.options.map((x) => ({ key: x.key, label: x.label, emoji: x.emoji, image: x.image, mult: x.mult })),
});

const sumWon = async (match) => (await GameBet.aggregate([{ $match: match }, { $group: { _id: null, won: { $sum: "$won" }, bet: { $sum: "$amount" } } }]))[0] || { won: 0, bet: 0 };

/** Everything the game screen shows; the app asks every second or two. */
const state = async ({ game, userId, now = Date.now() }) => {
  const cfg = await getConfig(checkKey(game));
  const uid = new mongoose.Types.ObjectId(String(userId));
  const user = await User.findById(uid).select("coin").lean();
  const base = { now, game: publicGame(cfg), active: !!cfg.isActive, coin: user?.coin ?? 0 };
  if (!cfg.isActive) return base;

  const cyc = cycleAt(cfg, now);
  await sweepGame(cfg.key, now);
  if (cyc.waiting) return { ...base, waiting: true, startsAt: cyc.startAt, results: await lastResults(cfg.key), round: null };

  let round = await ensureRound(cfg, cyc);
  round = await decide(round, now);
  const phase = now < new Date(round.betEndAt).getTime() ? "bet" : "show";
  const showResult = phase === "show" && round.result !== null && round.result !== undefined;

  const mine = await GameBet.find({ roundId: round._id, userId: uid }).select("option amount won settled").lean();
  const myBets = round.opts.map(() => 0);
  for (const b of mine) myBets[b.option] = (myBets[b.option] || 0) + b.amount;
  if (showResult && mine.some((b) => !b.settled)) await settleBets({ roundId: round._id, userId: uid });
  const settledMine = showResult ? await GameBet.find({ roundId: round._id, userId: uid }).select("won settled").lean() : [];

  const day = await sumWon({ game: cfg.key, userId: uid, day: today(now) });
  const fresh = showResult ? await User.findById(uid).select("coin").lean() : user;
  return {
    ...base,
    coin: fresh?.coin ?? base.coin,
    waiting: false,
    round: {
      id: String(new Date(round.startAt).getTime()),
      startAt: new Date(round.startAt).getTime(),
      betEndAt: new Date(round.betEndAt).getTime(),
      endAt: new Date(round.endAt).getTime(),
      phase,
      result: showResult ? round.result : null,
      totals: round.totals,
      myBets,
      myWon: showResult ? settledMine.reduce((s, b) => s + (b.won || 0), 0) : 0,
      options: round.opts.map((x) => ({ key: x.key, label: x.label, emoji: x.emoji, image: x.image, mult: x.mult })),
    },
    results: await lastResults(cfg.key, showResult ? null : round._id),
    today: { bet: day.bet, won: day.won },
  };
};

/** Keys of the last decided rounds, newest first (the strip at the top of a game). */
const lastResults = async (key, skipId = null, limit = 20) => {
  const rows = await GameRound.find({ game: key, result: { $ne: null }, ...(skipId ? { _id: { $ne: skipId } } : {}) })
    .sort({ startAt: -1 })
    .limit(limit)
    .select("result opts startAt")
    .lean();
  return rows.map((r) => ({ id: String(new Date(r.startAt).getTime()), index: r.result, key: r.opts[r.result]?.key || "" }));
};

/** Places one or more bets in the running round; one requestId takes the coins once. */
const bet = async ({ game, userId, bets, requestId, now = Date.now() }) => {
  const cfg = await getConfig(checkKey(game));
  if (!cfg.isActive) throw new GameError("This game is closed right now.");
  if (!coin.validRequestId(requestId) || requestId.length > 48) throw new GameError("requestId is required.");
  const list = (Array.isArray(bets) ? bets : []).map((b) => ({ option: Number(b?.option), amount: Math.floor(Number(b?.amount)) }));
  if (!list.length || list.length > 50) throw new GameError("Choose where to bet.");
  for (const b of list) {
    if (!Number.isInteger(b.option) || b.option < 0 || b.option >= cfg.options.length) throw new GameError("Choose where to bet.");
    if (!cfg.chips.includes(b.amount)) throw new GameError("Choose a chip.");
  }
  const total = list.reduce((s, b) => s + b.amount, 0);
  const uid = new mongoose.Types.ObjectId(String(userId));

  //a retry of a bet that already went through
  if (await GameBet.exists({ userId: uid, requestId: `${requestId}:0` })) return { duplicate: true, ...(await myRound({ cfg, uid, now })) };

  const cyc = cycleAt(cfg, now);
  if (cyc.waiting || now > cyc.betEndAt - CLOSE_MS) throw new GameError("Betting is closed. Wait for the next round.");
  const round = await ensureRound(cfg, cyc);
  if (round.result !== null && round.result !== undefined) throw new GameError("Betting is closed. Wait for the next round.");

  if (cfg.maxBetPerRound > 0) {
    const already = (await GameBet.aggregate([{ $match: { roundId: round._id, userId: uid } }, { $group: { _id: null, s: { $sum: "$amount" } } }]))[0]?.s || 0;
    if (already + total > cfg.maxBetPerRound) throw new GameError(`You can bet up to ${cfg.maxBetPerRound} coins in a round.`);
  }

  let spent;
  try {
    spent = await coin.spend({ userId: uid, amount: total, requestId: `gb:${requestId}`, type: HISTORY_TYPE.GAME_BET, fields: { price: total, validityType: cfg.key } });
  } catch (e) {
    if (e instanceof coin.CoinError) throw new GameError(e.message);
    throw e;
  }

  //record the bets (also when the coins were taken by an earlier try of this request)
  const day = today(now);
  const inc = { totalBet: 0, bets: 0 };
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    const r = await GameBet.updateOne(
      { userId: uid, requestId: `${requestId}:${i}` },
      { $setOnInsert: { game: cfg.key, roundId: round._id, option: b.option, amount: b.amount, mult: round.opts[b.option].mult, day } },
      { upsert: true },
    );
    if (r.upsertedCount) {
      inc[`totals.${b.option}`] = (inc[`totals.${b.option}`] || 0) + b.amount;
      inc.totalBet += b.amount;
      inc.bets += 1;
    }
  }
  if (inc.bets) await GameRound.updateOne({ _id: round._id }, { $inc: inc });
  const after = await myRound({ cfg, uid, now, roundId: round._id });
  return { duplicate: !!spent.duplicate, ...after, coin: spent.coin ?? after.coin };
};

const myRound = async ({ cfg, uid, now, roundId }) => {
  let id = roundId;
  if (!id) {
    const cyc = cycleAt(cfg, now);
    id = cyc.waiting ? null : (await GameRound.findOne({ game: cfg.key, startAt: new Date(cyc.startAt) }).select("_id").lean())?._id;
  }
  const round = id ? await GameRound.findById(id).select("totals opts").lean() : null;
  const myBets = (round?.opts || cfg.options).map(() => 0);
  if (round) for (const b of await GameBet.find({ roundId: round._id, userId: uid }).select("option amount").lean()) myBets[b.option] += b.amount;
  const user = await User.findById(uid).select("coin").lean();
  return { coin: user?.coin ?? 0, myBets, totals: round?.totals || myBets.map(() => 0) };
};

/** My History: my rounds of a game, newest first. */
const history = async ({ game, userId, start = 1, limit = 20 }) => {
  checkKey(game);
  const page = Math.max(1, Number(start) || 1);
  const size = Math.min(50, Math.max(1, Number(limit) || 20));
  const uid = new mongoose.Types.ObjectId(String(userId));
  const rows = await GameBet.aggregate([
    { $match: { userId: uid, game } },
    { $group: { _id: "$roundId", bet: { $sum: "$amount" }, won: { $sum: "$won" }, settled: { $min: { $cond: ["$settled", 1, 0] } }, picks: { $push: { option: "$option", amount: "$amount" } }, at: { $min: "$createdAt" } } },
    { $sort: { at: -1 } },
    { $skip: (page - 1) * size },
    { $limit: size },
    { $lookup: { from: "gamerounds", localField: "_id", foreignField: "_id", as: "round" } },
    { $unwind: "$round" },
  ]);
  return rows.map((r) => {
    const picks = new Map();
    for (const p of r.picks) picks.set(p.option, (picks.get(p.option) || 0) + p.amount);
    const res = r.round.result;
    return {
      id: String(new Date(r.round.startAt).getTime()),
      at: r.at,
      bet: r.bet,
      won: r.won,
      pending: !r.settled,
      result: res === null || res === undefined ? null : { index: res, key: r.round.opts[res]?.key, label: r.round.opts[res]?.label, emoji: r.round.opts[res]?.emoji, image: r.round.opts[res]?.image },
      picks: [...picks.entries()].map(([i, amount]) => ({ index: i, key: r.round.opts[i]?.key, label: r.round.opts[i]?.label, emoji: r.round.opts[i]?.emoji, image: r.round.opts[i]?.image, amount })),
    };
  });
};

/** Ranking: today's (or this week's) biggest winners of a game. */
const ranking = async ({ game, period = "daily", limit = 30, now = Date.now() }) => {
  checkKey(game);
  const days = period === "weekly" ? 7 : 1;
  const from = [];
  for (let i = 0; i < days; i++) from.push(today(now - i * 86400000));
  const rows = await GameBet.aggregate([
    { $match: { game, day: { $in: from }, won: { $gt: 0 } } },
    { $group: { _id: "$userId", won: { $sum: "$won" } } },
    { $sort: { won: -1 } },
    { $limit: Math.min(100, Number(limit) || 30) },
  ]);
  const { USER_PUBLIC_FIELDS } = require("./voiceRoom.service");
  const users = new Map((await User.find({ _id: { $in: rows.map((r) => r._id) } }).select(USER_PUBLIC_FIELDS).lean()).map((u) => [String(u._id), u]));
  return rows.map((r, i) => ({ rank: i + 1, won: r.won, user: users.get(String(r._id)) || null })).filter((r) => r.user);
};

/** The list of games for the app's Games sheet. */
const list = async () => {
  const out = [];
  for (const k of KEYS) {
    const cfg = await getConfig(k);
    if (cfg.isActive) out.push({ key: k, name: cfg.name });
  }
  return out;
};

// ───────── Admin ─────────

const rtpOf = (options) => {
  const total = options.reduce((s, x) => s + Math.max(0, Number(x.weight) || 0), 0);
  return options.map((x) => ({ chance: total > 0 ? (Math.max(0, x.weight) / total) * 100 : 0, rtp: total > 0 ? (Math.max(0, x.weight) / total) * x.mult * 100 : 0 }));
};

const statsOf = async (key, day) => {
  const r = (await GameBet.aggregate([{ $match: { game: key, day } }, { $group: { _id: null, bet: { $sum: "$amount" }, won: { $sum: "$won" }, users: { $addToSet: "$userId" }, bets: { $sum: 1 } } }]))[0];
  return { day, bet: r?.bet || 0, won: r?.won || 0, profit: (r?.bet || 0) - (r?.won || 0), players: r?.users?.length || 0, bets: r?.bets || 0 };
};

const adminOverview = async () => {
  const day = today();
  const out = [];
  for (const k of KEYS) {
    const cfg = await GameConfig.findOne({ key: k }).lean() || (await getConfig(k));
    out.push({ ...cfg, odds: rtpOf(cfg.options), today: await statsOf(k, day) });
  }
  return out;
};

const num = (v, name, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new GameError(`${name} must be from ${min} to ${max}.`);
  return n;
};

const adminSave = async (body) => {
  const key = checkKey(String(body.key || ""));
  const cur = await GameConfig.findOne({ key }).lean() || (await getConfig(key));
  const set = {};
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name || name.length > 40) throw new GameError("Game name: 1 to 40 letters.");
    set.name = name;
  }
  if (body.isActive !== undefined) set.isActive = !!body.isActive;
  const betSec = body.betSec !== undefined ? Math.round(num(body.betSec, "Betting time", 5, 300)) : cur.betSec;
  const showSec = body.showSec !== undefined ? Math.round(num(body.showSec, "Result time", 3, 60)) : cur.showSec;
  if (body.maxBetPerRound !== undefined) set.maxBetPerRound = Math.floor(num(body.maxBetPerRound, "Max bet per round", 0, 1e12));
  if (body.chips !== undefined) {
    const chips = (Array.isArray(body.chips) ? body.chips : []).map((c) => Math.floor(num(c, "Chip", 1, 1e9)));
    if (chips.length < 1 || chips.length > 6) throw new GameError("Add 1 to 6 chips.");
    if (new Set(chips).size !== chips.length) throw new GameError("Chips must be different.");
    set.chips = chips.sort((a, b) => a - b);
  }
  if (body.options !== undefined) {
    const list = Array.isArray(body.options) ? body.options : [];
    if (list.length !== cur.options.length) throw new GameError(`This game has ${cur.options.length} options.`);
    set.options = list.map((x, i) => {
      const label = String(x?.label ?? "").trim();
      if (!label || label.length > 24) throw new GameError(`Option ${i + 1}: name 1 to 24 letters.`);
      return {
        key: cur.options[i].key, //the place on the board stays the same
        label,
        emoji: String(x?.emoji ?? "").slice(0, 16),
        image: String(x?.image ?? "").slice(0, 500),
        mult: num(x?.mult, `Option ${i + 1}: multiplier`, 1.01, 1000),
        weight: num(x?.weight, `Option ${i + 1}: weight`, 0, 1e9),
      };
    });
    if (set.options.every((x) => x.weight <= 0)) throw new GameError("At least one option needs a weight above 0.");
  }

  //a timing change starts after the running round ends, so its bets and result stay as they are
  if (betSec !== cur.betSec || showSec !== cur.showSec) {
    set.betSec = betSec;
    set.showSec = showSec;
    const cyc = cycleAt(cur);
    set.epoch = new Date(cur.isActive && !cyc.waiting ? Math.max(Date.now(), cyc.endAt) : Date.now());
  } else if (set.isActive === true && !cur.isActive) {
    set.epoch = new Date(Date.now()); //switched on: the first round starts now
  }

  await GameConfig.updateOne({ key }, { $set: set });
  clearCache();
  const saved = await GameConfig.findOne({ key }).lean();
  return { ...saved, odds: rtpOf(saved.options) };
};

const adminStats = async ({ key, days = 7 }) => {
  checkKey(key);
  const n = Math.min(31, Math.max(1, Number(days) || 7));
  const out = [];
  for (let i = 0; i < n; i++) out.push(await statsOf(key, today(Date.now() - i * 86400000)));
  return out;
};

const adminRounds = async ({ key, start = 1, limit = 20 }) => {
  checkKey(key);
  const page = Math.max(1, Number(start) || 1);
  const size = Math.min(100, Math.max(1, Number(limit) || 20));
  const filter = { game: key, $or: [{ bets: { $gt: 0 } }, { result: { $ne: null } }] };
  const [total, rows] = await Promise.all([
    GameRound.countDocuments(filter),
    GameRound.find(filter).sort({ startAt: -1 }).skip((page - 1) * size).limit(size).lean(),
  ]);
  return {
    total,
    rounds: rows.map((r) => ({
      id: String(new Date(r.startAt).getTime()),
      startAt: r.startAt,
      result: r.result === null ? null : { label: r.opts[r.result]?.label, emoji: r.opts[r.result]?.emoji, mult: r.opts[r.result]?.mult },
      totalBet: r.totalBet,
      totalPayout: r.totalPayout,
      bets: r.bets,
    })),
  };
};

const adminBets = async ({ key, dreamId, start = 1, limit = 20 }) => {
  checkKey(key);
  const page = Math.max(1, Number(start) || 1);
  const size = Math.min(100, Math.max(1, Number(limit) || 20));
  const filter = { game: key };
  if (dreamId) {
    const u = await User.findOne({ $or: [{ uniqueId: String(dreamId).trim() }, { specialId: String(dreamId).trim() }] }).select("_id").lean();
    if (!u) return { total: 0, bets: [] };
    filter.userId = u._id;
  }
  const [total, rows] = await Promise.all([
    GameBet.countDocuments(filter),
    GameBet.find(filter).sort({ _id: -1 }).skip((page - 1) * size).limit(size).populate("userId", "name uniqueId image").populate("roundId", "opts result startAt").lean(),
  ]);
  return {
    total,
    bets: rows.map((b) => ({
      _id: b._id,
      at: b.createdAt,
      user: b.userId,
      round: b.roundId ? String(new Date(b.roundId.startAt).getTime()) : "",
      pick: b.roundId?.opts?.[b.option]?.label || `#${b.option + 1}`,
      result: b.roundId && b.roundId.result !== null ? b.roundId.opts[b.roundId.result]?.label : null,
      amount: b.amount,
      mult: b.mult,
      won: b.won,
      settled: b.settled,
    })),
  };
};

module.exports = { GameError, KEYS, DEFAULTS, GRACE_MS, getConfig, clearCache, cycleAt, pickResult, decide, settleBets, sweep, state, bet, history, ranking, list, rtpOf, adminOverview, adminSave, adminStats, adminRounds, adminBets };
