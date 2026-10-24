//CP Rank against a throwaway local database.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.io = { in: () => ({ emit() {} }), to: () => ({ emit() {} }) };
global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_CPRANK || "mongodb://127.0.0.1:27017/dreamlive_cprank_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const History = require("../models/history.model");
const CpRelation = require("../models/cpRelation.model");
const CpWeekResult = require("../models/cpWeekResult.model");
const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const RoyalConfig = require("../models/royalConfig.model");
const cpRank = require("../util/cpRank.service");
const { clearCache: clearConfig } = require("../util/royalConfig");
const { HISTORY_TYPE } = require("../types/constant");

const DAY = 24 * 3600 * 1000;
let n = 0;
const user = (name) => User.create({ name, uniqueId: `${name}-${++n}`, firebaseUid: `${name}-${n}`, coin: 0 });
const gift = (from, to, coins, createdAt = new Date()) =>
  History.create({ uniqueId: `H-${++n}`, type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: from._id, receiverUserId: to._id, userCoin: coins, date: "", createdAt });

let a, b, c, d, fan;

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), History.init(), CpWeekResult.init(), Inventory.init(), RoyalConfig.init()]);
  [a, b, c, d, fan] = await Promise.all([user("A"), user("B"), user("C"), user("D"), user("Fan")]);
  await CpRelation.create([
    { inviterId: a._id, inviteeId: b._id, status: "active", points: 100, startedAt: new Date() },
    { inviterId: c._id, inviteeId: d._id, status: "active", points: 900, startedAt: new Date() },
  ]);
  const lastWeek = new Date(cpRank.weekRange().start.getTime() - 3 * DAY);
  await Promise.all([
    //this week: A<->B 300 + 200, C->D 400, a fan's gift and a gift across couples do not count
    gift(a, b, 300),
    gift(b, a, 200),
    gift(c, d, 400),
    gift(fan, a, 1000),
    gift(a, c, 5000),
    //last week: C<->D won
    gift(c, d, 700, lastWeek),
    gift(a, b, 100, lastWeek),
  ]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test.beforeEach(() => {
  cpRank.clearCache();
  clearConfig();
});

test("default rewards are created once as items that are not sold in the Mall", async () => {
  await cpRank.ensureDefaults();
  await cpRank.ensureDefaults();
  const items = await StoreItem.find({}).lean();
  assert.equal(items.length, 8);
  assert.ok(items.every((i) => i.isActive === false));
  const table = await cpRank.rewards();
  assert.equal(table.length, 3);
  assert.equal(table[0].recipient.items.length, 4);
  assert.equal(table[0].originator.coins, 25000);
});

test("the week ranks couples by gifts between the partners only", async () => {
  const week = await cpRank.board({ tab: "week" });
  assert.deepEqual(week.couples.map((x) => [x.originator.name, x.recipient.name, x.score]), [["A", "B", 500], ["C", "D", 400]]);
  assert.ok(week.weekEndsAt > new Date());
  assert.equal(week.rewards.length, 3);
  assert.ok(week.rules.length > 0);
});

test("cumulative uses all-time points", async () => {
  const all = await cpRank.board({ tab: "cumulative" });
  assert.deepEqual(all.couples.map((x) => x.originator.name), ["C", "A"]);
});

test("bless ranks people gifting couples, not the partners", async () => {
  const bless = await cpRank.board({ tab: "bless" });
  //Fan -> A 1000, A -> C 5000 (C is not A's partner)
  assert.deepEqual(bless.users.map((u) => [u.user.name, u.score]), [["A", 5000], ["Fan", 1000]]);
});

test("settling last week pays the winners once and records the standings", async () => {
  const first = await cpRank.settleLastWeek();
  assert.equal(first.alreadySettled, false);
  const again = await cpRank.settleLastWeek();
  assert.equal(again.alreadySettled, true);

  const result = await CpWeekResult.findOne().lean();
  assert.equal(String(result.couples[0].inviterId), String(c._id));
  assert.ok(result.rewardedAt);

  const [cUser, dUser] = await Promise.all([User.findById(c._id).lean(), User.findById(d._id).lean()]);
  assert.equal(cUser.coin, 25000, "originator coins");
  assert.equal(dUser.coin, 25000, "recipient coins");
  assert.equal(await Inventory.countDocuments({ userId: d._id }), 4);
  assert.equal((await User.findById(a._id).lean()).coin, 20000, "second place");

  const history = await cpRank.board({ tab: "history" });
  assert.equal(history.weeks[0].couples[0].recipient.name, "D");
  const week = await cpRank.board({ tab: "week" });
  assert.equal(week.champion.originator.name, "C");
});

test("the current week cannot be settled and unknown tabs are refused", async () => {
  await assert.rejects(cpRank.settleWeek(new Date()), cpRank.CpRankError);
  await assert.rejects(cpRank.board({ tab: "nope" }), cpRank.CpRankError);
});
