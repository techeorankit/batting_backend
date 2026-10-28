//Salary User: the admin adds / takes coins, diamonds and crystals; never below zero; every change recorded.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_WALLET_ADMIN || "mongodb://127.0.0.1:27017/dreamlive_walletadmin_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const History = require("../models/history.model");
const CrystalLog = require("../models/crystalLog.model");
const AdminWalletLog = require("../models/adminWalletLog.model");
const svc = require("../util/walletAdmin.service");
const { HISTORY_TYPE } = require("../types/constant");

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), History.init(), CrystalLog.init(), AdminWalletLog.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("coins, diamonds and crystals: add, take, never below zero, recorded", async () => {
  const u = await User.create({ name: "Asha", uniqueId: "61000001", firebaseUid: "wa-1", coin: 100, diamonds: 5 });

  let r = await svc.adjust({ dreamId: "61000001", currency: "coin", mode: "add", amount: 900, note: "Event prize", by: "admin@test" });
  assert.equal(r.user.coin, 1000);
  assert.match(r.message, /Added 900 coins to Asha\. Now 1,000/);
  r = await svc.adjust({ dreamId: "61000001", currency: "coin", mode: "subtract", amount: 400 });
  assert.equal(r.user.coin, 600);
  await assert.rejects(svc.adjust({ dreamId: "61000001", currency: "coin", mode: "subtract", amount: 601 }), /has only 600 coins/);
  const coinHistory = await History.find({ userId: u._id }).sort({ createdAt: 1 }).lean();
  assert.deepEqual(coinHistory.map((h) => [h.type, h.userCoin, h.reason]), [[HISTORY_TYPE.ADMIN_ADD_COIN, 900, "Event prize"], [HISTORY_TYPE.ADMIN_DEDUCT_COIN, 400, "Taken by admin"]]);

  r = await svc.adjust({ dreamId: "61000001", currency: "diamond", mode: "add", amount: 45 });
  assert.equal(r.user.diamonds, 50);
  await assert.rejects(svc.adjust({ dreamId: "61000001", currency: "diamond", mode: "subtract", amount: 51 }), /has only 50 diamonds/);

  r = await svc.adjust({ dreamId: "61000001", currency: "crystal", mode: "add", amount: 4800, note: "Bonus" });
  assert.equal(r.user.crystals, 4800);
  await assert.rejects(svc.adjust({ dreamId: "61000001", currency: "crystal", mode: "subtract", amount: 5000 }), /has only 4,800 crystals/);
  r = await svc.adjust({ dreamId: "61000001", currency: "crystal", mode: "subtract", amount: 800 });
  assert.equal(r.user.crystals, 4000);
  assert.deepEqual((await CrystalLog.find({ userId: u._id }).sort({ createdAt: 1 }).lean()).map((l) => [l.type, l.crystals, l.balance]), [["admin", 4800, 4800], ["admin", -800, 4000]]);

  await assert.rejects(svc.adjust({ dreamId: "61000001", currency: "gold", mode: "add", amount: 1 }), /coins, diamonds or crystals/);
  await assert.rejects(svc.adjust({ dreamId: "61000001", currency: "coin", mode: "add", amount: 0 }), /amount from 1/);
  await assert.rejects(svc.adjust({ dreamId: "nobody", currency: "coin", mode: "add", amount: 1 }), /No user/);

  //the record: only the changes that went through, with before / after and totals
  const all = await svc.logs({ q: "61000001" });
  assert.equal(all.total, 5);
  assert.deepEqual([all.logs[0].currency, all.logs[0].before, all.logs[0].after], ["crystal", 4800, 4000]);
  assert.deepEqual(all.totals.coin, { add: 900, subtract: 400 });
  assert.equal((await svc.logs({ currency: "diamond" })).total, 1);
  assert.equal((await svc.logs({ from: "2000-01-01", to: "2000-01-02" })).total, 0);
});
