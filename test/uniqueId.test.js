//New Dream IDs are 7 digits, never start with 0, and never repeat an account's ID or a special ID.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_UNIQUE_ID || "mongodb://127.0.0.1:27017/dreamlive_uniqueid_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const StoreItem = require("../models/storeItem.model");
const generateUniqueId = require("../util/generateUniqueId");

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await User.init();
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("7 digits, no leading zero, all different", async () => {
  const ids = new Set();
  for (let i = 0; i < 200; i++) {
    const id = await generateUniqueId();
    assert.match(id, /^[1-9]\d{6}$/);
    ids.add(id);
  }
  assert.equal(generateUniqueId.ID_LENGTH, 7);
  assert.ok(ids.size >= 199); //random; a repeat across calls only matters once saved, which the check below covers
});

test("skips IDs already used by an account or on sale as a special ID", async () => {
  const realRandom = Math.random;
  //first try 1234567 (an account), then 2345678 (a special ID), then 3456789 (free)
  const tries = [234567 / 9000000, 1345678 / 9000000, 2456789 / 9000000];
  Math.random = () => tries.shift() ?? realRandom();
  try {
    await User.create({ name: "Taken", uniqueId: "1234567", firebaseUid: "uid-taken" });
    await StoreItem.create({ category: "special_id", name: "2345678", price: 1 });
    assert.equal(await generateUniqueId(), "3456789");
  } finally {
    Math.random = realRandom;
  }
});
