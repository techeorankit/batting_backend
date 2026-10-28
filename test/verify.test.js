//Official Verify: blue tick for a user ID, a room and a coin seller; lists, counts, and what the app receives.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};
global.io = { in: () => ({ emit: () => {} }) };

const url = process.env.TEST_MONGO_URL_VERIFY || "mongodb://127.0.0.1:27017/dreamlive_verify_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const VoiceRoom = require("../models/voiceRoom.model");
const CoinSeller = require("../models/coinSeller.model");
const svc = require("../util/verify.service");
const social = require("../util/social.service");
const roomSvc = require("../util/voiceRoom.service");

let n = 0;
const user = (name, extra = {}) => User.create({ name, uniqueId: String(60000000 + ++n), firebaseUid: `vf-${n}`, ...extra });

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), VoiceRoom.init(), CoinSeller.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("a user ID: tick with a label, shown on the profile, then taken back", async () => {
  const u = await user("Star");
  const r = await svc.set({ kind: "user", id: u.uniqueId, verified: true, label: "Official host", by: "admin@test" });
  assert.deepEqual([r.verified.isVerified, r.verified.label, r.verified.by], [true, "Official host", "admin@test"]);
  const p = await social.profile({ viewerId: String(u._id), userId: String(u._id) });
  assert.equal(p.user.verified.isVerified, true);
  assert.equal((await svc.list({ kind: "user" })).total, 1); //no search: the ticked ones
  assert.equal((await svc.list({ kind: "user", q: "Sta" })).rows[0].name, "Star");
  await svc.set({ kind: "user", id: String(u._id), verified: false });
  assert.equal((await User.findById(u._id).lean()).verified.isVerified, false);
  assert.equal((await svc.list({ kind: "user", show: "verified" })).total, 0);
  await assert.rejects(svc.set({ kind: "user", id: "nobody", verified: true }), /No user/);
});

test("a room: default label, in the room state", async () => {
  const owner = await user("Owner");
  const room = await VoiceRoom.create({ roomId: "800001", channel: "vf-ch-1", name: "Music", ownerId: owner._id, isActive: false });
  const r = await svc.set({ kind: "room", id: "800001", verified: true });
  assert.equal(r.verified.label, "Official room");
  const state = await roomSvc.getRoomState(room._id);
  assert.deepEqual(state.verified, { isVerified: true, label: "Official room" });
  const list = await svc.list({ kind: "room", q: owner.uniqueId });
  assert.deepEqual([list.total, list.rows[0].owner.name], [1, "Owner"]);
  await assert.rejects(svc.set({ kind: "room", id: "999", verified: true }), /No room/);
});

test("a coin seller: by the seller's Dream ID, shown in the seller list; not a seller is refused", async () => {
  const s = await user("Shop", { displayRoles: ["coin_seller"], tradeCoins: 100 });
  await CoinSeller.create({ userId: s._id, name: "Gold Shop" });
  const r = await svc.set({ kind: "seller", id: s.uniqueId, verified: true });
  assert.deepEqual([r.name, r.verified.label], ["Gold Shop", "Verified coins seller"]);
  const listed = await social.usersWithRole("coin_seller");
  assert.equal(listed.find((x) => x.name === "Shop").sellerVerified, true);
  const plain = await user("Plain");
  await assert.rejects(svc.set({ kind: "seller", id: plain.uniqueId, verified: true }), /not a registered coin seller/);
  assert.deepEqual(await svc.counts(), { user: 0, room: 1, seller: 1 });
  await assert.rejects(svc.list({ kind: "page" }), /users, rooms or coin sellers/);
});
