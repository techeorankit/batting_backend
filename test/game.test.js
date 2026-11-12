//Round games: rounds by time, bets take coins once, the server picks the result, winners are paid once, admin settings.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_GAME || "mongodb://127.0.0.1:27017/dreamlive_game_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const History = require("../models/history.model");
const { GameConfig, GameRound, GameBet } = require("../models/game.model");
const svc = require("../util/game.service");
const { HISTORY_TYPE } = require("../types/constant");

let n = 0;
const user = (coin = 100000) => User.create({ name: `g${++n}`, uniqueId: String(7100000 + n), firebaseUid: `game-${n}`, coin });
const coins = async (u) => (await User.findById(u._id).lean()).coin;

//switch a game on with rounds starting at T0
const T0 = Date.UTC(2026, 10, 12, 6, 30, 0);
const on = async (key, extra = {}) => {
  await svc.getConfig(key);
  await GameConfig.updateOne({ key }, { $set: { isActive: true, epoch: new Date(T0), ...extra } });
  svc.clearCache();
};
//make the next result a sure thing (all weight on one option)
const rig = (round, index) => GameRound.updateOne({ _id: round._id }, { $set: { opts: round.opts.map((o, i) => ({ ...o, weight: i === index ? 1 : 0 })) } });

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), History.init(), GameConfig.init(), GameRound.init(), GameBet.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("games start switched off with the default boards", async () => {
  const u = await user();
  for (const k of svc.KEYS) {
    const s = await svc.state({ game: k, userId: u._id, now: T0 });
    assert.equal(s.active, false);
    assert.equal(s.game.options.length, svc.DEFAULTS[k].options.length);
  }
  assert.deepEqual(await svc.list(), []);
  await assert.rejects(svc.bet({ game: "fruit", userId: u._id, bets: [{ option: 0, amount: 300 }], requestId: "x1" }), /closed/);
  await assert.rejects(svc.state({ game: "poker", userId: u._id }), /Unknown game/);
});

test("rounds follow the clock: betting, then the result", async () => {
  await on("fruit"); //20 s betting + 8 s result
  const cfg = await svc.getConfig("fruit");
  const c = svc.cycleAt(cfg, T0 + 5000);
  assert.deepEqual([c.startAt, c.betEndAt, c.endAt], [T0, T0 + 20000, T0 + 28000]);
  assert.equal(svc.cycleAt(cfg, T0 + 28000).startAt, T0 + 28000);
  assert.equal(svc.cycleAt(cfg, T0 - 1).waiting, true);
  assert.deepEqual(await svc.list(), [{ key: "fruit", name: "Fruit Spin" }]);
});

test("a bet takes the coins once; the winner is paid amount × multiplier once", async () => {
  const u = await user(10000);
  const other = await user(10000);
  const now = T0 + 28000 * 10 + 1000; //betting time of round 11
  const placed = await svc.bet({ game: "fruit", userId: u._id, bets: [{ option: 1, amount: 1000 }, { option: 0, amount: 500 }], requestId: "r-1", now });
  assert.equal(placed.coin, 8500);
  assert.deepEqual(placed.myBets, [500, 1000, 0]);
  //the same request again (lost reply): nothing more is taken
  const again = await svc.bet({ game: "fruit", userId: u._id, bets: [{ option: 1, amount: 1000 }, { option: 0, amount: 500 }], requestId: "r-1", now: now + 500 });
  assert.equal(again.duplicate, true);
  assert.equal(await coins(u), 8500);
  await svc.bet({ game: "fruit", userId: other._id, bets: [{ option: 2, amount: 300 }], requestId: "r-2", now });

  //wrong chip, wrong option, not enough coins
  await assert.rejects(svc.bet({ game: "fruit", userId: u._id, bets: [{ option: 0, amount: 7 }], requestId: "r-3", now }), /Choose a chip/);
  await assert.rejects(svc.bet({ game: "fruit", userId: u._id, bets: [{ option: 9, amount: 300 }], requestId: "r-4", now }), /Choose where/);
  const poor = await user(100);
  await assert.rejects(svc.bet({ game: "fruit", userId: poor._id, bets: [{ option: 0, amount: 300 }], requestId: "r-5", now }), /enough coins/);
  assert.equal(await coins(poor), 100);

  const round = await GameRound.findOne({ game: "fruit", startAt: new Date(T0 + 280000) }).lean();
  assert.deepEqual([round.totals, round.totalBet, round.bets], [[500, 1000, 300], 1800, 3]);

  //betting closes at the end of the window
  await assert.rejects(svc.bet({ game: "fruit", userId: u._id, bets: [{ option: 0, amount: 300 }], requestId: "r-6", now: T0 + 280000 + 20000 }), /Betting is closed/);

  //result: Lucky 7 (x8)
  await rig(round, 1);
  const during = await svc.state({ game: "fruit", userId: u._id, now: T0 + 280000 + 20500 });
  assert.equal(during.round.phase, "show");
  assert.equal(during.round.result, null); //picked a moment after betting closes
  const shown = await svc.state({ game: "fruit", userId: u._id, now: T0 + 280000 + 22000 });
  assert.equal(shown.round.result, 1);
  assert.equal(shown.round.myWon, 8000);
  assert.equal(shown.coin, 16500);
  assert.deepEqual(shown.today, { bet: 1500, won: 8000 });

  await svc.sweep(T0 + 280000 + 30000);
  await svc.sweep(T0 + 280000 + 30000);
  assert.equal(await coins(u), 16500); //paid once
  assert.equal(await coins(other), 9700); //lost
  assert.equal(await History.countDocuments({ userId: u._id, type: HISTORY_TYPE.GAME_WIN }), 1);
  assert.equal(await History.countDocuments({ userId: u._id, type: HISTORY_TYPE.GAME_BET }), 1);
  const r = await GameRound.findById(round._id).lean();
  assert.deepEqual([r.result, r.totalPayout], [1, 8000]);

  const h = await svc.history({ game: "fruit", userId: u._id });
  assert.equal(h.length, 1);
  assert.deepEqual([h[0].bet, h[0].won, h[0].result.label, h[0].pending], [1500, 8000, "Lucky 7", false]);
  assert.deepEqual(h[0].picks.map((p) => [p.label, p.amount]).sort(), [["Lucky 7", 1000], ["Watermelon", 500]]);

  const rank = await svc.ranking({ game: "fruit", now: T0 + 300000 });
  assert.deepEqual(rank.map((x) => [x.rank, String(x.user._id), x.won]), [[1, String(u._id), 8000]]);
  assert.deepEqual(await svc.ranking({ game: "fruit", now: T0 + 3 * 86400000 }), []);
});

test("rounds nobody watched are settled by the sweep", async () => {
  const u = await user(5000);
  const now = T0 + 28000 * 20 + 2000;
  await svc.bet({ game: "fruit", userId: u._id, bets: [{ option: 0, amount: 1000 }], requestId: "s-1", now });
  const round = await GameRound.findOne({ game: "fruit", startAt: new Date(T0 + 28000 * 20) }).lean();
  await rig(round, 0);
  await svc.sweep(T0 + 28000 * 21);
  assert.equal(await coins(u), 6000); //4000 + 1000 × 2
  assert.equal((await GameBet.findOne({ userId: u._id }).lean()).settled, true);
});

test("max bet per round", async () => {
  await on("food", { maxBetPerRound: 1000 });
  const u = await user();
  const now = T0 + 40000 * 3 + 1000;
  await svc.bet({ game: "food", userId: u._id, bets: [{ option: 0, amount: 500 }], requestId: "m-1", now });
  await assert.rejects(svc.bet({ game: "food", userId: u._id, bets: [{ option: 1, amount: 2000 }], requestId: "m-2", now }), /up to 1000 coins/);
});

test("the result follows the admin's weights", () => {
  const opts = [{ weight: 0 }, { weight: 3 }, { weight: 1 }];
  const seen = [0, 0, 0];
  for (let i = 0; i < 4000; i++) seen[svc.pickResult(opts)]++;
  assert.equal(seen[0], 0);
  assert.ok(seen[1] > seen[2] * 2 && seen[1] < seen[2] * 4, String(seen));
});

test("admin: settings are checked; a timing change waits for the running round", async () => {
  await on("race");
  await assert.rejects(svc.adminSave({ key: "race", betSec: 1 }), /Betting time must be from 5/);
  await assert.rejects(svc.adminSave({ key: "race", chips: [] }), /1 to 6 chips/);
  await assert.rejects(svc.adminSave({ key: "race", chips: [5, 5] }), /different/);
  await assert.rejects(svc.adminSave({ key: "race", options: [{ label: "x", mult: 2, weight: 1 }] }), /has 8 options/);
  const cfg = await svc.getConfig("race");
  const zero = cfg.options.map((o) => ({ ...o, weight: 0 }));
  await assert.rejects(svc.adminSave({ key: "race", options: zero }), /weight above 0/);

  const opts = cfg.options.map((o, i) => ({ ...o, label: i === 0 ? "Red Comet" : o.label, mult: i === 0 ? 5 : o.mult }));
  const before = Date.now();
  const saved = await svc.adminSave({ key: "race", name: "Turbo Race", betSec: 15, showSec: 10, chips: [1000, 100], options: opts, maxBetPerRound: 0 });
  assert.deepEqual([saved.options[0].label, saved.options[0].mult, saved.options[0].key, saved.chips], ["Red Comet", 5, "red", [100, 1000]]);
  assert.ok(new Date(saved.epoch).getTime() >= before);
  assert.equal(saved.odds.length, 8);
  assert.ok(Math.abs(saved.odds.reduce((s, x) => s + x.chance, 0) - 100) < 1e-6);

  const ov = await svc.adminOverview();
  assert.deepEqual(ov.map((g) => g.key), ["food", "fruit", "race"]);
  const rounds = await svc.adminRounds({ key: "fruit" });
  assert.ok(rounds.total >= 2);
  const bets = await svc.adminBets({ key: "fruit", dreamId: "nobody" });
  assert.equal(bets.total, 0);
  const all = await svc.adminBets({ key: "fruit" });
  assert.ok(all.bets.some((b) => b.pick === "Lucky 7" && b.won === 8000));
  const stats = await svc.adminStats({ key: "fruit", days: 3 });
  assert.equal(stats.length, 3);
});
