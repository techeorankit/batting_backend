//Special ID: the admin adds number / name IDs for the Mall, gives one to a user or takes it back; users buy them with coins.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_SPECIAL_ID || "mongodb://127.0.0.1:27017/dreamlive_specialid_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const History = require("../models/history.model");
const svc = require("../util/specialId.service");
const store = require("../util/store.service");

let n = 0;
const user = (name, extra = {}) => User.create({ name, uniqueId: String(62000000 + ++n), firebaseUid: `sid-${n}`, ...extra });

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), StoreItem.init(), Inventory.init(), History.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("add number and name IDs (with a range); bad and taken ones are skipped", async () => {
  const someone = await user("Someone");
  const r = await svc.create({ ids: `8888, KING 77001-77003 ab ${someone.uniqueId} 8888`, price: 50000, durationDays: 30 });
  assert.deepEqual(r.added, ["8888", "KING", "77001", "77002", "77003"]);
  assert.deepEqual(r.skipped.map((s) => [s.id, s.reason]), [["ab", "3–16 letters or numbers only"], [someone.uniqueId, "an account already uses it"]]);
  assert.deepEqual((await svc.create({ ids: "king", price: 1 })).skipped[0].reason, "already in the list");
  await assert.rejects(svc.create({ ids: "1000-1999", price: 1 }), /Range 1000-1999 has more than 500/);
  await assert.rejects(svc.create({ ids: "5555" }), /price/);
  const list = await svc.list({});
  assert.deepEqual([list.total, list.counts.owned], [5, 0]);
});

test("a user buys one with coins; the admin gives one, takes it back, edits and deletes", async () => {
  const buyer = await user("Buyer", { coin: 60000 });
  const king = await StoreItem.findOne({ name: "KING" }).lean();
  const r = await store.purchase({ userId: buyer._id, itemId: king._id, requestId: "buy-king" });
  assert.equal(r.equipped, true);
  assert.deepEqual([(await User.findById(buyer._id).lean()).specialId, (await User.findById(buyer._id).lean()).coin], ["KING", 10000]);

  //owned: shown with the holder; others cannot get it
  const owned = await svc.list({ status: "owned" });
  assert.deepEqual([owned.total, owned.items[0].holder.user.name], [1, "Buyer"]);
  const other = await user("Other");
  await assert.rejects(svc.give({ dreamId: other.uniqueId, itemId: String(king._id) }), /already belongs/);
  await assert.rejects(svc.remove(String(king._id)), /take it back first/);
  await assert.rejects(svc.update(String(king._id), { name: "QUEEN" }), /take it back before renaming/);

  //admin gives a new name ID (kept out of the Mall), permanent; it replaces the one worn
  const g = await svc.give({ dreamId: buyer.uniqueId, name: "Rocky786", days: 0 });
  assert.equal(g.permanent, true);
  assert.equal((await User.findById(buyer._id).lean()).specialId, "Rocky786");
  assert.equal((await StoreItem.findOne({ name: "Rocky786" }).lean()).isActive, false);
  //the user is found by the new ID
  assert.equal((await svc.list({ q: "Rocky786" })).items[0].name, "Rocky786");

  //take back: the user wears no special ID now (KING stays in the bag to wear again)
  const rocky = await StoreItem.findOne({ name: "Rocky786" }).lean();
  await svc.revoke(String(rocky._id));
  const after = await User.findById(buyer._id).lean();
  assert.equal(after.specialId, "");
  await assert.rejects(svc.revoke(String(rocky._id)), /No one holds/);

  //edit and delete a free one
  const free = await StoreItem.findOne({ name: "77001" }).lean();
  const e = await svc.update(String(free._id), { name: "77009", price: 1234, isActive: false });
  assert.deepEqual([e.name, e.price, e.isActive], ["77009", 1234, false]);
  assert.equal((await svc.list({ status: "hidden" })).items.some((i) => i.name === "77009"), true);
  await svc.remove(String(free._id));
  assert.equal(await StoreItem.exists({ name: "77009" }), null);
  await assert.rejects(svc.give({ dreamId: "nobody", name: "ZZZ1" }), /No user/);
});
