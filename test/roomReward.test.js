//Room Reward tiers: room owner (gifts sent in his rooms) and room host (gifts he receives), per month / week.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_ROOM_REWARD || "mongodb://127.0.0.1:27017/dreamlive_roomreward_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const VoiceRoom = require("../models/voiceRoom.model");
const History = require("../models/history.model");
const RoomRewardTier = require("../models/roomRewardTier.model");
const GuildRewardClaim = require("../models/guildRewardClaim.model");
const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const Medal = require("../models/medal.model");
const UserMedal = require("../models/userMedal.model");
const svc = require("../util/roomReward.service");
const rewards = require("../util/guildReward.service");
const { HISTORY_TYPE } = require("../types/constant");

let n = 0;
const user = (name, extra = {}) => User.create({ name, uniqueId: String(52000000 + ++n), firebaseUid: `${name}-${n}`, coin: 0, ...extra });
//Wednesday 2026-10-28 12:00 IST
const AT = new Date("2026-10-28T06:30:00.000Z");
let g = 0;
const gift = (room, receiver, coins, at = AT) =>
  History.create({ uniqueId: `rr${++g}`, type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: new mongoose.Types.ObjectId(), voiceRoomId: room._id, receiverUserId: receiver._id, userCoin: coins, createdAt: at });

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), History.init(), GuildRewardClaim.init(), Inventory.init(), UserMedal.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("labels and periods", () => {
  assert.deepEqual([svc.label(500000), svc.label(1000000), svc.label(1500000), svc.label(2500000), svc.label(3000000), svc.label(750)], ["500K", "1M", "1.50M", "2.50M", "3M", "750"]);
  const m = svc.periodOf("monthly", AT);
  assert.deepEqual([m.key, m.start.toISOString(), m.end.toISOString()], ["2026-10", "2026-09-30T18:30:00.000Z", "2026-10-31T18:30:00.000Z"]);
  assert.equal(svc.periodOf("monthly", new Date("2026-10-31T19:00:00.000Z")).key, "2026-11"); //Nov 1st 00:30 IST
  assert.equal(svc.periodOf("weekly", AT).key, "2026-10-26");
});

test("owner and host tiers: income, achievers, claim once per period, admin CRUD", async () => {
  const frame = await StoreItem.create({ category: "frame", name: "Lion Frame", price: 0 });
  const car = await StoreItem.create({ category: "vehicle", name: "Desert Car", price: 0 });
  const sid = await StoreItem.create({ category: "special_id", name: "777000", price: 0 });
  const medal = await Medal.create({ name: "One Million", metric: "manual" });

  await assert.rejects(svc.createTier({ track: "owner", threshold: "abc", rewards: [{ type: "coins", coins: 1 }] }), /gift coins needed/);
  await assert.rejects(svc.createTier({ track: "boss", threshold: 10, rewards: [{ type: "coins", coins: 1 }] }), /owner or room host/);
  await assert.rejects(svc.createTier({ track: "owner", threshold: 10, rewards: [{ type: "vehicle", itemId: frame._id, days: 3 }] }), /Choose a vehicle/);

  const o500 = await svc.createTier({ track: "owner", threshold: "500,000", rewards: [{ type: "coins", coins: 5000 }, { type: "frame", itemId: frame._id, days: 30 }] });
  const o1m = await svc.createTier({ track: "owner", threshold: 1000000, rewards: [{ type: "vehicle", itemId: car._id, days: 30 }, { type: "medal", medalId: medal._id, days: 30 }, { type: "special_id", itemId: sid._id, days: 5 }] });
  await assert.rejects(svc.createTier({ track: "owner", threshold: 500000, rewards: [{ type: "coins", coins: 1 }] }), /already exists/);
  const h100 = await svc.createTier({ track: "host", threshold: 100000, period: "weekly", rewards: [{ type: "giftbox", minCoins: 10, maxCoins: 20 }] });

  const owner = await user("Room Boss");
  const other = await user("Other Owner");
  const host = await user("Star Host");
  const host2 = await user("Second Host");
  const room = await VoiceRoom.create({ roomId: "9300001", ownerId: owner._id, channel: "rr-1", seats: [] });
  const room2 = await VoiceRoom.create({ roomId: "9300002", ownerId: other._id, channel: "rr-2", seats: [] });
  await gift(room, host, 400000);
  await gift(room, host2, 200000);
  await gift(room2, host, 50000);
  await gift(room, host, 999999, new Date("2026-09-15T06:30:00.000Z")); //last month: not counted
  svc.clearCache();

  //owner: 600K in his rooms this month
  let view = await svc.tiersFor(owner._id, "owner", AT);
  assert.equal(view.income.monthly, 600000);
  assert.deepEqual(view.tiers.map((t) => [t.label, t.status, t.progress]), [["500K", "claimable", 500000], ["1M", "progress", 600000]]);
  assert.deepEqual([view.tiers[0].achievers.count, view.tiers[0].achievers.top[0].name], [1, "Room Boss"]);
  assert.equal(view.tiers[0].rewards[1].name, "Lion Frame");
  await assert.rejects(svc.claim({ userId: owner._id, tierId: o1m._id, at: AT }), /400K more gift coins in your rooms/);
  const r = await svc.claim({ userId: owner._id, tierId: o500._id, at: AT });
  assert.deepEqual([r.coins, (await User.findById(owner._id).lean()).coin, await Inventory.countDocuments({ userId: owner._id })], [5000, 5000, 1]);
  await assert.rejects(svc.claim({ userId: owner._id, tierId: o500._id, at: AT }), /Already claimed this month/);
  assert.equal((await svc.tiersFor(owner._id, "owner", AT)).tiers[0].status, "claimed");
  //next month it starts again
  const nextMonth = new Date("2026-11-10T06:30:00.000Z");
  assert.equal((await svc.tiersFor(owner._id, "owner", nextMonth)).tiers[0].status, "progress");

  //host: 450K received this week (both rooms)
  view = await svc.tiersFor(host._id, "host", AT);
  assert.deepEqual([view.income.weekly, view.tiers[0].status, view.tiers[0].achievers.count], [450000, "claimable", 2]);
  assert.deepEqual(view.tiers[0].achievers.top.map((u) => u.name), ["Star Host", "Second Host"]);
  const hr = await svc.claim({ userId: host._id, tierId: h100._id, at: AT });
  assert.ok(hr.coins >= 10 && hr.coins <= 20);
  const more = await svc.achievers({ tierId: h100._id, at: AT });
  assert.deepEqual([more.total, more.label, more.rows[0].rank, more.rows[0].coins], [2, "100K", 1, 450000]);

  //1M: vehicle + medal; the special ID someone already uses is skipped
  await gift(room, host2, 500000);
  await User.updateOne({ _id: other._id }, { $set: { specialId: "777000" } });
  svc.clearCache();
  const big = await svc.claim({ userId: owner._id, tierId: o1m._id, at: AT });
  assert.deepEqual(big.given.map((x) => x.type), ["vehicle", "medal", "special_id"]);
  assert.match(big.given[2].name, /already taken/);
  assert.ok(await UserMedal.exists({ userId: owner._id, medalId: medal._id }));

  //admin
  let list = await svc.adminTiers("owner", AT);
  assert.deepEqual(list.map((t) => [t.label, t.reachedNow, t.claimsNow, t.claims]), [["500K", 1, 1, 1], ["1M", 1, 1, 1]]);
  await svc.updateTier(o1m._id, { threshold: 1200000, title: "VIP", rewards: [{ type: "coins", coins: 9 }] });
  await assert.rejects(svc.updateTier(o1m._id, { threshold: 500000, rewards: [{ type: "coins", coins: 9 }] }), /already exists/);
  await svc.updateTier(o500._id, { isActive: false });
  view = await svc.tiersFor(owner._id, "owner", AT);
  assert.deepEqual(view.tiers.map((t) => t.label), ["VIP"]);
  await svc.removeTier(o1m._id);
  assert.equal((await svc.adminTiers("owner", AT)).length, 1);
  const recs = await rewards.claims({ kind: "owner" });
  assert.equal(recs.total, 2);
  assert.equal((await rewards.claims({ kind: "host" })).total, 1);
});

test("default tiers: 500K to 3M for owners and hosts, once", async () => {
  await RoomRewardTier.deleteMany({});
  assert.equal(await svc.ensureDefaults(), true);
  assert.equal(await svc.ensureDefaults(), false);
  for (const track of svc.TRACKS) {
    const tiers = await RoomRewardTier.find({ track }).sort({ threshold: 1 }).lean();
    assert.deepEqual(tiers.map((t) => svc.label(t.threshold)), ["500K", "1M", "1.50M", "2M", "2.50M", "3M"]);
    assert.ok(tiers.every((t) => t.rewards.some((r) => r.type === "coins") && t.rewards.some((r) => r.type === "medal")));
    assert.ok(tiers[5].rewards.some((r) => r.type === "vehicle"));
  }
});
