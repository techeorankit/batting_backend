//Ranking rewards: the admin sets prizes for a board's top 3; a finished period is paid once; the app's reward page.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_RANK_REWARD || "mongodb://127.0.0.1:27017/dreamlive_rankreward_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const History = require("../models/history.model");
const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const Medal = require("../models/medal.model");
const UserMedal = require("../models/userMedal.model");
const { RankReward, RankRewardResult } = require("../models/rankReward.model");
const svc = require("../util/rankReward.service");
const ranking = require("../util/ranking.service");
const { HISTORY_TYPE } = require("../types/constant");

let n = 0;
const user = (name) => User.create({ name, uniqueId: String(6400000 + ++n), firebaseUid: `rr-${n}`, coin: 0 });
let h = 0;
const gift = (from, coins, at) => History.create({ uniqueId: `rrg${++h}`, type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: from._id, userCoin: coins, createdAt: at });

//Wednesday 2026-10-28 noon IST; last week = Mon 19 → Mon 26 Oct
const NOW = new Date("2026-10-28T06:30:00.000Z");
const LAST_WEEK = new Date("2026-10-21T06:30:00.000Z");

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), History.init(), Inventory.init(), UserMedal.init(), RankReward.init(), RankRewardResult.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("prizes are set per board / period and checked", async () => {
  const frame = await StoreItem.create({ category: "frame", name: "Top frame", price: 1, durationDays: 7 });
  const medal = await Medal.create({ name: "TOP", category: "special" });
  const sid = await StoreItem.create({ category: "special_id", name: "8888", price: 1 });
  await assert.rejects(svc.save({ board: "rich", period: "weekly", prizes: [{ rank: 1, items: [{ itemId: String(sid._id) }] }] }), /special ID cannot/);
  await assert.rejects(svc.save({ board: "noble", period: "weekly", prizes: [] }), /Choose a ranking/);
  await assert.rejects(svc.save({ board: "rich", period: "weekly", prizes: [{ rank: 1, coins: -5 }] }), /coins must be from 0/);
  const s = await svc.save({
    board: "rich",
    period: "weekly",
    isActive: true,
    prizes: [
      { rank: 1, items: [{ itemId: String(frame._id), days: 7 }], coins: 5000, medalId: String(medal._id), medalDays: 7 },
      { rank: 2, coins: 4000 },
      { rank: 3, coins: 3000 },
    ],
  });
  assert.deepEqual([s.isActive, s.prizes[0].items[0].name, s.prizes[0].medal.name, s.prizes[1].coins], [true, "Top frame", "TOP", 4000]);
  const ov = await svc.overview();
  assert.deepEqual(ov.find((b) => b.board === "rich").periods.find((p) => p.period === "weekly"), { period: "weekly", isActive: true, ranks: 3 });
});

test("a finished week is paid once to its top 3; a week that ended before the reward was on is not", async () => {
  //reward turned on before last week ended
  await RankReward.updateOne({ board: "rich", period: "weekly" }, { $set: { activeSince: new Date("2026-10-20T00:00:00Z") } });
  const [a, b, c, d] = await Promise.all([user("A"), user("B"), user("C"), user("D")]);
  await gift(a, 9000, LAST_WEEK);
  await gift(b, 7000, LAST_WEEK);
  await gift(c, 5000, LAST_WEEK);
  await gift(d, 1000, LAST_WEEK);
  await gift(d, 99999, NOW); //this week: not counted

  assert.equal(await svc.settleDue(NOW), 1);
  assert.equal(await svc.settleDue(NOW), 0); //once only
  const coins = async (u) => (await User.findById(u._id).lean()).coin;
  assert.deepEqual([await coins(a), await coins(b), await coins(c), await coins(d)], [5000, 4000, 3000, 0]);
  assert.equal((await User.findById(a._id).lean()).equipped.frame.name, "Top frame");
  assert.equal(await UserMedal.countDocuments({ userId: a._id }), 1);
  const res = await svc.results({ board: "rich" });
  assert.deepEqual(res.results[0].winners.map((w) => [w.rank, w.userId.name]), [[1, "A"], [2, "B"], [3, "C"]]);
  assert.ok(res.results[0].winners[0].given.some((g) => g.includes("Top frame")));

  //charm weekly turned on only now: last week is not paid
  await svc.save({ board: "charm", period: "weekly", isActive: true, prizes: [{ rank: 1, coins: 100 }] });
  assert.equal(await svc.settleDue(NOW), 0);
});

test("the app's reward page: prizes, last week's winners and the time left", async () => {
  svc.clearCache();
  ranking.clearCache();
  const page = await svc.page({ board: "rich", period: "weekly" });
  assert.equal(page.isActive, true);
  assert.deepEqual(page.prizes.map((p) => p.coins), [5000, 4000, 3000]);
  assert.ok(page.endsAt > new Date());
  await assert.rejects(svc.page({ board: "glamour", period: "weekly" }), /Choose a ranking/);
  //an off reward shows no prizes
  const off = await svc.page({ board: "room", period: "daily" });
  assert.deepEqual([off.isActive, off.prizes], [false, []]);
});
