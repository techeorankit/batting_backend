//Ban management (account / device / IP) and the admin user tools, against a throwaway local database.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_BAN || "mongodb://127.0.0.1:27017/dreamlive_ban_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const History = require("../models/history.model");
const Ban = require("../models/ban.model");
const ban = require("../util/ban.service");
const userAdmin = require("../util/userAdmin.service");

let n = 0;
const user = (name, extra = {}) => User.create({ name, uniqueId: String(20000000 + ++n), firebaseUid: `${name}-${n}`, coin: 0, ...extra });
const actor = { type: "admin", id: new mongoose.Types.ObjectId(), email: "admin@test" };
const blocked = async (u) => (await User.findById(u._id).select("isBlock").lean()).isBlock;

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), History.init(), Ban.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("account ban: blocks the user, re-ban extends the same record, unlock unblocks", async () => {
  const u = await user("Bad");
  await assert.rejects(ban.create({ actor, type: "account", dreamId: "nope" }), /No user/);
  const b = await ban.create({ actor, type: "account", dreamId: u.uniqueId, days: 3, reason: "spam" });
  assert.equal(b.status, "active");
  assert.ok(b.banId > 41000);
  assert.equal(await blocked(u), true);
  const again = await ban.create({ actor, type: "account", dreamId: u.uniqueId, days: 0 });
  assert.equal(String(again._id), String(b._id));
  assert.equal(again.endAt, null); //now permanent
  assert.equal(await Ban.countDocuments({ userId: u._id }), 1);

  await ban.unlock({ actor, ids: [b._id], note: "appeal" });
  assert.equal(await blocked(u), false);
  await assert.rejects(ban.unlock({ actor, ids: [b._id] }), /already lifted/);
  await assert.rejects(ban.revise({ id: b._id, days: 1 }), /no longer active/);
});

test("timed ban ends by itself: the sweep marks it ended and unblocks", async () => {
  const u = await user("Timed");
  const b = await ban.create({ actor, type: "account", dreamId: u.uniqueId, days: 1 });
  await Ban.updateOne({ _id: b._id }, { $set: { endAt: new Date(Date.now() - 1000) } });
  assert.equal((await ban.list({ dreamId: u.uniqueId })).rows[0].status, "ended"); //shown ended before the sweep
  assert.equal(await ban.sweep(), 1);
  assert.equal(await blocked(u), false);
  assert.equal((await Ban.findById(b._id).lean()).status, "ended");
});

test("device and IP bans: taken from the Dream ID, stop logins, IP also stops API calls", async () => {
  const u = await user("Dev", { identity: "device-abc", ipAddress: "::ffff:10.1.2.3" });
  const d = await ban.create({ actor, type: "device", dreamId: u.uniqueId, days: 7 });
  assert.equal(d.deviceId, "device-abc");
  assert.match(await ban.loginBlock({ deviceId: "device-abc", ip: "1.1.1.1" }), /device is banned/);
  assert.equal(await ban.loginBlock({ deviceId: "other", ip: "1.1.1.1" }), null);
  assert.equal(await blocked(u), false); //a device ban is not an account ban

  const i = await ban.create({ actor, type: "ip", dreamId: u.uniqueId, days: 0 });
  assert.equal(i.ip, "10.1.2.3");
  assert.match(await ban.loginBlock({ deviceId: "", ip: "::ffff:10.1.2.3" }), /network is banned/);
  assert.equal(ban.isIpBanned("10.1.2.3"), true);
  await assert.rejects(ban.create({ actor, type: "ip", ip: "not-an-ip" }), /valid IP/);
  await assert.rejects(ban.create({ actor, type: "device" }), /device number or a Dream ID/);

  await ban.unlock({ actor, ids: [i._id] });
  assert.equal(ban.isIpBanned("10.1.2.3"), false);

  //filters
  assert.equal((await ban.list({ deviceId: "device-abc" })).total, 1);
  assert.equal((await ban.list({ dreamId: u.uniqueId, status: "active" })).total, 1);
  assert.equal((await ban.list({ dreamId: u.uniqueId, status: "unlocked" })).total, 1);
  const look = await ban.lookup(u.uniqueId);
  assert.deepEqual([look.deviceId, look.ip, look.activeBans], ["device-abc", "10.1.2.3", ["device"]]);
});

test("revise: new reason and end time of an active ban", async () => {
  const u = await user("Rev");
  const b = await ban.create({ actor, type: "account", dreamId: u.uniqueId, days: 1 });
  const r = await ban.revise({ id: b._id, reason: "fraud", days: 30 });
  assert.equal(r.reason, "fraud");
  assert.ok(new Date(r.endAt) > new Date(Date.now() + 29 * 24 * 3600 * 1000));
  await assert.rejects(ban.revise({ id: b._id, endAt: "2001-01-01" }), /future/);
});

test("admin user tools: edit profile and country, reset chosen data", async () => {
  const u = await user("Edit", { coin: 750, diamonds: 40, wealth: 9000, charm: 50, bio: "hi" });
  const e = await userAdmin.editUser({ userId: u._id, fields: { name: " New Name ", gender: "Female", countryCode: "pk", age: 25 } });
  assert.deepEqual([e.user.name, e.user.gender, e.user.country, e.user.countryCode, e.user.countryFlagImage, e.user.age], ["New Name", "female", "pakistan", "PK", "🇵🇰", 25]);
  await assert.rejects(userAdmin.editUser({ userId: u._id, fields: { countryCode: "XX" } }), /valid country/);
  await assert.rejects(userAdmin.editUser({ userId: u._id, fields: { name: " " } }), /empty/);

  await assert.rejects(userAdmin.resetUserData({ userId: u._id, parts: ["nothing"] }), /Choose what to reset/);
  const r = await userAdmin.resetUserData({ userId: u._id, parts: ["coins", "levels", "profile"], note: "abuse" });
  assert.equal(r.coinsTaken, 750);
  assert.deepEqual([r.user.coin, r.user.wealth, r.user.charm, r.user.diamonds, r.user.bio, r.user.name], [0, 0, 0, 40, "", `Dream${u.uniqueId}`]);
  const h = await History.findOne({ userId: u._id }).lean();
  assert.deepEqual([h.userCoin, h.reason], [750, "abuse"]);
});
