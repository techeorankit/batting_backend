//Reset all users: every real user's data at once; the demo rooms' cast untouched; coins taken are logged.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_RESET_ALL || "mongodb://127.0.0.1:27017/dreamlive_resetall_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const History = require("../models/history.model");
const VoiceRoom = require("../models/voiceRoom.model");
const svc = require("../util/userAdmin.service");
const { HISTORY_TYPE } = require("../types/constant");

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), History.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("resets every real user, logs the coins taken, leaves the demo cast alone", async () => {
  const real = [];
  for (let i = 0; i < 30; i++) {
    real.push(await User.create({ name: `Real ${i}`, uniqueId: String(53000000 + i), firebaseUid: `r${i}`, coin: i % 3 ? 100 : 0, diamonds: 5, wealth: 9, charm: 9, bio: "hi", image: "x.png" }));
  }
  const fake = await User.create({ name: "Demo Girl", uniqueId: "53999999", firebaseUid: "f1", coin: 777, bio: "demo" });
  await VoiceRoom.create({ roomId: "9400001", ownerId: fake._id, channel: "demo-1", isDemo: true, demoCast: [{ userId: fake._id, seatIndex: 0 }], seats: [] });

  await assert.rejects(svc.resetAllUsers({ parts: ["nope"] }), /Choose what to reset/);
  const r = await svc.resetAllUsers({ note: "season restart" });
  assert.deepEqual([r.users, r.coinsTaken, r.reset.length], [30, 20 * 100, Object.keys(svc.RESET_PARTS).length]);

  const after = await User.find({ _id: { $ne: fake._id } }).lean();
  assert.ok(after.every((u) => u.coin === 0 && u.diamonds === 0 && u.wealth === 0 && u.charm === 0 && u.bio === "" && u.image === "" && u.name === `Dream${u.uniqueId}`));
  const f = await User.findById(fake._id).lean();
  assert.deepEqual([f.coin, f.bio, f.name], [777, "demo", "Demo Girl"]);

  const logs = await History.find({ type: HISTORY_TYPE.ADMIN_DEDUCT_COIN }).lean();
  assert.equal(logs.length, 20);
  assert.ok(logs.every((l) => l.userCoin === 100 && l.reason === "season restart"));
  assert.equal(new Set(logs.map((l) => l.uniqueId)).size, 20);

  //only some parts
  await User.updateMany({ _id: { $ne: fake._id } }, { $set: { coin: 50, bio: "back" } });
  const coinsOnly = await svc.resetAllUsers({ parts: ["coins"] });
  assert.deepEqual([coinsOnly.coinsTaken, (await User.findById(real[1]._id).lean()).bio], [30 * 50, "back"]);
});
