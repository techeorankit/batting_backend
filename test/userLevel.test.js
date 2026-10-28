//Wealth & Charm levels: the curve (same as the app's old one by default), the admin's settings, and one user's level.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_USER_LEVEL || "mongodb://127.0.0.1:27017/dreamlive_userlevel_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const svc = require("../util/userLevel.service");
const { clearCache } = require("../util/royalConfig");

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await User.init();
  clearCache();
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("default curve: level n needs 500·n², up to 122 (as the app had)", async () => {
  const s = await svc.settings();
  for (const exp of [0, 499, 500, 1999, 2000, 4500, 1e6, 1e13]) {
    assert.equal(svc.levelOf(s.send, exp), exp <= 0 ? 0 : Math.min(122, Math.floor(Math.sqrt(exp / 500))), `exp ${exp}`);
  }
  assert.equal(s.send.bands.length, 13);
  assert.deepEqual([s.send.bands[0].from, s.send.bands[12].to], [1, 122]);
  assert.equal(s.receive.title, "Charm");
});

test("admin settings: curve, bands without gaps, reset", async () => {
  const bands = [
    { from: 1, to: 10, colorA: "#111111", colorB: "#222222", name: "Bronze", icon: "storage/b.png" },
    { from: 11, to: 50, colorA: "#333333", colorB: "nope", name: "Gold" },
  ];
  const saved = await svc.save("send", { base: 1000, power: 1.5, maxLevel: 50, bands, description: ["One", ""] });
  assert.deepEqual([saved.base, saved.power, saved.maxLevel, saved.description, saved.bands[1].colorB], [1000, 1.5, 50, ["One"], "#1FAF6A"]);
  const s = await svc.settings();
  assert.equal(svc.levelOf(s.send, svc.thresholdOf(s.send, 7)), 7);
  assert.equal(svc.levelOf(s.send, 1e15), 50);
  assert.equal(s.receive.maxLevel, 122); //the other track is untouched

  await assert.rejects(svc.save("send", { maxLevel: 50, bands: [bands[0]] }), /Levels 11–50 have no band/);
  await assert.rejects(svc.save("send", { maxLevel: 50, bands: [bands[0], { ...bands[1], from: 9 }] }), /overlaps/);
  await assert.rejects(svc.save("send", { maxLevel: 50, bands: [{ ...bands[0], from: 2 }, bands[1]] }), /Levels 1–1 have no band/);
  await assert.rejects(svc.save("send", { power: 9 }), /Power must be from 1 to 4/);
  await assert.rejects(svc.save("vip", {}), /Send or Receive/);

  await svc.reset("send");
  assert.equal((await svc.settings()).send.maxLevel, 122);
});

test("one user's level: set a level, add / take / set EXP; top list", async () => {
  const u = await User.create({ name: "Rich", uniqueId: "59000001", firebaseUid: "ul-1", wealth: 600, charm: 0 });
  await User.create({ name: "Richer", uniqueId: "59000002", firebaseUid: "ul-2", wealth: 900000 });
  const found = await svc.findUser("59000001");
  assert.deepEqual([found.sendLevel, found.receiveLevel], [1, 0]);

  let r = await svc.adjust({ dreamId: "59000001", track: "send", mode: "level", value: 10 });
  assert.deepEqual([r.before, r.after, r.user.sendLevel], [600, 50000, 10]);
  r = await svc.adjust({ dreamId: "59000001", track: "receive", mode: "add", value: 2000 });
  assert.equal(r.user.receiveLevel, 2);
  r = await svc.adjust({ dreamId: "59000001", track: "receive", mode: "subtract", value: 99999 });
  assert.equal(r.after, 0);
  r = await svc.adjust({ dreamId: "59000001", track: "send", mode: "set", value: 0 });
  assert.equal((await User.findById(u._id).lean()).wealth, 0);
  await assert.rejects(svc.adjust({ dreamId: "59000001", track: "send", mode: "level", value: 999 }), /Level must be from 0 to 122/);
  await assert.rejects(svc.adjust({ dreamId: "nobody", track: "send", mode: "add", value: 1 }), /No user/);

  const list = await svc.top("send");
  assert.deepEqual(list.map((x) => [x.name, x.sendLevel]), [["Richer", 42]]);
});
