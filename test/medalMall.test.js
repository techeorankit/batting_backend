//Medal Center (give / take medals by Dream ID, holders, one user's medals) and sending a Mall item to a user.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_MEDAL_MALL || "mongodb://127.0.0.1:27017/dreamlive_medalmall_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const Medal = require("../models/medal.model");
const UserMedal = require("../models/userMedal.model");
const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const medals = require("../util/medalAdmin.service");
const mallGive = require("../util/mallGive.service");

let n = 0;
const user = (name) => User.create({ name, uniqueId: String(63000000 + ++n), firebaseUid: `mm-${n}` });

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), UserMedal.init(), Inventory.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("medals: per tab with holders; give (with days / permanent), one user's medals, take", async () => {
  const king = await Medal.create({ name: "King", category: "special", validDays: 0 });
  const helper = await Medal.create({ name: "Helper", category: "activity", validDays: 30 });
  await Medal.create({ name: "Starter", category: "mission", metric: "checkin_days", threshold: 7 });
  const a = await user("Asha");
  const b = await user("Ravi");

  const given = await medals.give({ dreamId: a.uniqueId, medalId: String(king._id) });
  assert.equal(given.expiresAt, null); //permanent medal
  const timed = await medals.give({ dreamId: a.uniqueId, medalId: String(helper._id), days: 3 });
  assert.ok(timed.expiresAt > new Date() && timed.expiresAt < new Date(Date.now() + 4 * 86400000));
  await medals.give({ dreamId: b.uniqueId, medalId: String(king._id), days: "" }); //the medal's own validity
  await assert.rejects(medals.give({ dreamId: "nobody", medalId: String(king._id) }), /No user/);
  await assert.rejects(medals.give({ dreamId: a.uniqueId, medalId: "bad" }), /Choose a medal/);
  await assert.rejects(medals.give({ dreamId: a.uniqueId, medalId: String(new mongoose.Types.ObjectId()) }), /Medal not found/);

  const special = await medals.medals("special");
  assert.deepEqual(special.tabs, { mission: 1, special: 1, activity: 1 });
  assert.deepEqual(special.medals.map((m) => [m.name, m.holders, m.givenByAdmin]), [["King", 2, 2]]);
  const h = await medals.holders({ medalId: String(king._id) });
  assert.deepEqual(h.holders.map((x) => x.user.name).sort(), ["Asha", "Ravi"]);

  const mine = await medals.userMedals(a.uniqueId);
  assert.deepEqual(mine.medals.map((m) => m.medal.name).sort(), ["Helper", "King"]);
  await medals.take({ dreamId: a.uniqueId, medalId: String(helper._id) });
  await assert.rejects(medals.take({ dreamId: a.uniqueId, medalId: String(helper._id) }), /does not have this medal/);
  assert.equal((await medals.userMedals(a.uniqueId)).medals.length, 1);
});

test("a Mall item sent to a user: in the bag, worn when nothing of the kind is worn, extended when sent again", async () => {
  const frame = await StoreItem.create({ category: "frame", name: "Gold frame", price: 100, durationDays: 7 });
  const u = await user("Frame fan");
  const r = await mallGive.give({ itemId: frame._id, dreamId: u.uniqueId });
  assert.equal(r.equipped, true);
  assert.equal((await User.findById(u._id).lean()).equipped.frame.name, "Gold frame");
  const again = await mallGive.give({ itemId: frame._id, dreamId: u.uniqueId, days: 3 });
  assert.equal(again.equipped, false); //already worn
  assert.ok(again.expiresAt.getTime() - r.expiresAt.getTime() >= 3 * 86400000 - 1000);
  await assert.rejects(mallGive.give({ itemId: frame._id, dreamId: u.uniqueId, days: 0 }), /Days must be from 1/);
  await assert.rejects(mallGive.give({ itemId: frame._id, dreamId: "nobody" }), /No user/);

  //a special ID goes to one person only
  const sid = await StoreItem.create({ category: "special_id", name: "7777", price: 1, durationDays: 30 });
  await mallGive.give({ itemId: sid._id, dreamId: u.uniqueId });
  const other = await user("Other");
  await assert.rejects(mallGive.give({ itemId: sid._id, dreamId: other.uniqueId }), /already belongs/);
});
