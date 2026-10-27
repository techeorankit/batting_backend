//Guild Reward: host timing (mic minutes), tasks, claims and the admin side.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_GUILD_REWARD || "mongodb://127.0.0.1:27017/dreamlive_guildreward_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const VoiceRoom = require("../models/voiceRoom.model");
const HostTime = require("../models/hostTime.model");
const GuildRewardTask = require("../models/guildRewardTask.model");
const GuildRewardClaim = require("../models/guildRewardClaim.model");
const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const Medal = require("../models/medal.model");
const UserMedal = require("../models/userMedal.model");
const History = require("../models/history.model");
const svc = require("../util/guildReward.service");
const guilds = require("../util/guildAdmin.service");

let n = 0;
const user = (name, extra = {}) => User.create({ name, uniqueId: String(51000000 + ++n), firebaseUid: `${name}-${n}`, ...extra });
const actor = { type: "admin", id: new mongoose.Types.ObjectId(), email: "admin@test" };
//a fixed moment: Wednesday 2026-10-28 12:00 IST
const AT = new Date("2026-10-28T06:30:00.000Z");
const minuteAfter = (k) => new Date(AT.getTime() + k * 60000);

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), HostTime.init(), GuildRewardClaim.init(), Inventory.init(), UserMedal.init(), History.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("day and week keys follow India time", () => {
  assert.equal(svc.dayKey(new Date("2026-10-27T19:00:00.000Z")), "2026-10-28"); //00:30 IST
  assert.equal(svc.weekKey(AT), "2026-10-26"); //Monday
  assert.equal(svc.weekKey(new Date("2026-11-01T17:00:00.000Z")), "2026-10-26"); //Sunday 22:30 IST
  assert.equal(svc.weekKey(new Date("2026-11-01T19:00:00.000Z")), "2026-11-02"); //Monday 00:30 IST
});

test("host timing: each seated user gets one minute per tick, never twice in a minute; demo rooms do not count", async () => {
  const owner = await user("Room Owner");
  const a = await user("Seat A");
  const b = await user("Seat B");
  const fake = await user("Demo Cast");
  await VoiceRoom.create({ roomId: "9100001", ownerId: owner._id, channel: "gr-1", seats: [{ index: 0, userId: a._id }, { index: 1, userId: b._id }, { index: 2, userId: null }] });
  await VoiceRoom.create({ roomId: "9100002", ownerId: owner._id, channel: "gr-2", isDemo: true, seats: [{ index: 0, userId: fake._id }] });

  assert.equal(await svc.tick(AT), 2);
  await svc.tick(AT); //same minute again
  await svc.tick(minuteAfter(1));
  assert.equal(await svc.minutesFor(a._id, "daily", AT), 2);
  assert.equal(await svc.minutesFor(b._id, "weekly", AT), 2);
  assert.equal(await svc.minutesFor(fake._id, "daily", AT), 0);
  await VoiceRoom.deleteMany({});
});

test("tasks and claims: coins, gift box, frame, entry, medal; once per period; guild only; minutes needed", async () => {
  const frame = await StoreItem.create({ category: "frame", name: "Gold Frame", price: 0, isActive: false });
  const entry = await StoreItem.create({ category: "entry", name: "Fire Entry", price: 0 });
  const medal = await Medal.create({ name: "Host Star", metric: "manual" });
  await assert.rejects(svc.createTask({ title: "Bad", level: 1, minutes: 10, rewards: [{ type: "frame", itemId: entry._id, days: 3 }] }), /Choose a frame/);
  await assert.rejects(svc.createTask({ title: "Bad", level: 1, minutes: 10, rewards: [] }), /at least one reward/);
  await assert.rejects(svc.createTask({ title: "Bad", level: 1, minutes: 10, rewards: [{ type: "giftbox", minCoins: 50, maxCoins: 10 }] }), /Gift box/);
  await assert.rejects(svc.createTask({ title: "Bad", level: 1, minutes: 2000, rewards: [{ type: "coins", coins: 1 }] }), /1 to 1440/);

  const daily = await svc.createTask({
    title: "Mic 10 minutes",
    level: 1,
    minutes: 10,
    rewards: [
      { type: "coins", coins: 100 },
      { type: "giftbox", minCoins: 20, maxCoins: 30 },
      { type: "frame", itemId: frame._id, days: 3 },
      { type: "entry", itemId: entry._id, days: 2 },
      { type: "medal", medalId: medal._id, days: 0 },
    ],
  });
  const weekly = await svc.createTask({ title: "Week 15 minutes", level: 1, period: "weekly", minutes: 15, guildOnly: false, rewards: [{ type: "coins", coins: 50 }] });

  const boss = await user("Guild Boss");
  await guilds.createGuild({ actor, ownerDream: boss.uniqueId, name: "Reward Guild" });
  const host = await user("Guild Host", { coin: 0 });
  const outsider = await user("Outsider", { coin: 0 });
  await guilds.addMember({ actor, guild: (await guilds.guilds({ ownerDream: boss.uniqueId })).rows[0].familyId, dreamId: host.uniqueId });

  //5 minutes yesterday (counts for the week only), 8 today
  await HostTime.create({ userId: host._id, day: "2026-10-27", minutes: 5 });
  await HostTime.create({ userId: host._id, day: svc.dayKey(AT), minutes: 8 });
  await HostTime.create({ userId: outsider._id, day: svc.dayKey(AT), minutes: 30 });

  let view = await svc.tasksFor(host._id, AT);
  assert.deepEqual([view.today, view.week, view.inGuild, view.guild.name], [8, 13, true, "Reward Guild"]);
  const byTitle = (v, t) => v.tasks.find((x) => x.title === t);
  assert.deepEqual([byTitle(view, "Mic 10 minutes").status, byTitle(view, "Mic 10 minutes").progress], ["progress", 8]);
  assert.equal(byTitle(view, "Mic 10 minutes").rewards.find((r) => r.type === "frame").name, "Gold Frame");
  await assert.rejects(svc.claim({ userId: host._id, taskId: daily._id, at: AT }), /2 more minute/);

  await HostTime.updateOne({ userId: host._id, day: svc.dayKey(AT) }, { $set: { minutes: 12 } });
  view = await svc.tasksFor(host._id, AT);
  assert.equal(byTitle(view, "Mic 10 minutes").status, "claimable");
  const r = await svc.claim({ userId: host._id, taskId: daily._id, at: AT });
  assert.ok(r.coins >= 120 && r.coins <= 130, `coins ${r.coins}`);
  assert.equal((await User.findById(host._id).lean()).coin, r.coins);
  assert.deepEqual(r.given.map((g) => g.type), ["coins", "giftbox", "frame", "entry", "medal"]);
  assert.equal((await Inventory.countDocuments({ userId: host._id })), 2);
  assert.equal((await UserMedal.findOne({ userId: host._id, medalId: medal._id }).lean()).expiresAt, null);
  assert.equal(await History.countDocuments({ userId: host._id, type: 35 }), 2);
  await assert.rejects(svc.claim({ userId: host._id, taskId: daily._id, at: AT }), /Already claimed today/);
  assert.equal(byTitle(await svc.tasksFor(host._id, AT), "Mic 10 minutes").status, "claimed");
  //next day it can be claimed again (once minutes are reached)
  const tomorrow = new Date(AT.getTime() + 24 * 3600 * 1000);
  assert.equal(byTitle(await svc.tasksFor(host._id, tomorrow), "Mic 10 minutes").status, "progress");

  //guild only
  const out = await svc.tasksFor(outsider._id, AT);
  assert.deepEqual([out.inGuild, byTitle(out, "Mic 10 minutes").status, byTitle(out, "Week 15 minutes").status], [false, "locked", "claimable"]);
  await assert.rejects(svc.claim({ userId: outsider._id, taskId: daily._id, at: AT }), /Join a guild/);
  await svc.claim({ userId: outsider._id, taskId: weekly._id, at: AT });
  await assert.rejects(svc.claim({ userId: outsider._id, taskId: weekly._id, at: tomorrow }), /Already claimed this week/);

  //admin: records, host timing, counts, switches
  const recs = await svc.claims({ dreamId: host.uniqueId });
  assert.deepEqual([recs.total, recs.rows[0].user.dreamId, recs.rows[0].guild.name, recs.rows[0].status], [1, host.uniqueId, "Reward Guild", "done"]);
  assert.equal((await svc.claims({})).summary.people, 2);
  const times = await svc.hostTimes({ dreamId: host.uniqueId });
  assert.deepEqual([times.total, times.summary.minutes, times.rows[0].guild.name], [2, 17, "Reward Guild"]);
  assert.equal((await svc.hostTimes({ guildOnly: "true", from: svc.dayKey(AT), to: svc.dayKey(AT) })).total, 1);
  const list = await svc.adminTasks();
  assert.equal(list.find((t) => t.title === "Mic 10 minutes").claims, 1);
  await svc.updateTask(daily._id, { isActive: false });
  assert.ok(!(await svc.tasksFor(host._id, AT)).tasks.some((t) => t.title === "Mic 10 minutes"));
  await assert.rejects(svc.claim({ userId: host._id, taskId: daily._id, at: tomorrow }), /not available/);
  await svc.removeTask(weekly._id);
  assert.equal(await GuildRewardTask.countDocuments({}), 1);
  const opts = await svc.options();
  assert.deepEqual([opts.frames.length, opts.entries.length, opts.medals.length >= 1], [1, 1, true]);
});

test("levels: one per level, more minutes per level, claimed in order", async () => {
  await GuildRewardTask.deleteMany({});
  const coins = (c) => [{ type: "coins", coins: c }];
  const l1 = await svc.createTask({ title: "30 minutes", level: 1, minutes: 30, guildOnly: false, rewards: coins(10) });
  const l3 = await svc.createTask({ title: "2 hours", level: 3, minutes: 120, guildOnly: false, rewards: coins(30) });
  await assert.rejects(svc.createTask({ title: "dup", level: 1, minutes: 20, rewards: coins(1) }), /Lv.1 already exists/);
  await assert.rejects(svc.createTask({ title: "low", level: 2, minutes: 30, rewards: coins(1) }), /more mic minutes than Lv.1/);
  await assert.rejects(svc.createTask({ title: "high", level: 2, minutes: 120, rewards: coins(1) }), /fewer mic minutes than Lv.3/);
  await assert.rejects(svc.createTask({ title: "six", level: 6, minutes: 500, rewards: coins(1) }), /level from 1 to 5/);
  const l2 = await svc.createTask({ title: "1 hour", level: 2, minutes: 60, guildOnly: false, rewards: coins(20) });
  await svc.createTask({ title: "weekly one", level: 1, period: "weekly", minutes: 30, guildOnly: false, rewards: coins(5) }); //own track
  await assert.rejects(svc.updateTask(l3._id, { title: "2 hours", level: 3, minutes: 50, rewards: coins(30) }), /more mic minutes than Lv.2/);

  const u = await user("Level Host", { coin: 0 });
  await HostTime.create({ userId: u._id, day: svc.dayKey(AT), minutes: 130 });
  let view = await svc.tasksFor(u._id, AT);
  assert.deepEqual(view.tasks.filter((t) => t.period === "daily").map((t) => [t.level, t.status]), [[1, "claimable"], [2, "previous"], [3, "previous"]]);
  assert.deepEqual(view.levels.daily, { current: 0, max: 3, count: 3 });
  await assert.rejects(svc.claim({ userId: u._id, taskId: l2._id, at: AT }), /Claim Lv.1 first/);
  assert.equal((await svc.claim({ userId: u._id, taskId: l1._id, at: AT })).level, 1);
  view = await svc.tasksFor(u._id, AT);
  assert.deepEqual(view.tasks.filter((t) => t.period === "daily").map((t) => t.status), ["claimed", "claimable", "previous"]);
  await svc.claim({ userId: u._id, taskId: l2._id, at: AT });
  await svc.claim({ userId: u._id, taskId: l3._id, at: AT });
  view = await svc.tasksFor(u._id, AT);
  assert.deepEqual([view.levels.daily.current, (await User.findById(u._id).lean()).coin], [3, 60]);
  assert.equal(view.levels.weekly.current, 0);
  assert.match((await svc.claims({ dreamId: u.uniqueId })).rows[0].taskTitle, /^Lv.3 /);
  //a level switched off no longer blocks the next one
  const u2 = await user("Skip Host");
  await HostTime.create({ userId: u2._id, day: svc.dayKey(AT), minutes: 70 });
  await svc.updateTask(l1._id, { isActive: false });
  assert.equal((await svc.claim({ userId: u2._id, taskId: l2._id, at: AT })).level, 2);
});

test("default levels: 5 daily levels once; the first unlevelled seed is replaced", async () => {
  await GuildRewardTask.deleteMany({});
  assert.equal(await svc.ensureDefaults(), true);
  assert.equal(await svc.ensureDefaults(), false);
  let tasks = await GuildRewardTask.find({}).sort({ level: 1 }).lean();
  assert.deepEqual(tasks.map((t) => [t.level, t.minutes, t.period]), [[1, 30, "daily"], [2, 60, "daily"], [3, 120, "daily"], [4, 180, "daily"], [5, 300, "daily"]]);
  const types = tasks.flatMap((t) => t.rewards.map((r) => r.type));
  for (const t of ["coins", "giftbox", "frame", "entry", "medal"]) assert.ok(types.includes(t), t);
  assert.ok(await Medal.exists({ name: "Golden Host" }));

  //the first version (no levels, untouched) becomes the level set
  await GuildRewardTask.deleteMany({});
  const old = ["Mic 30 minutes", "Mic 1 hour", "Mic 2 hours", "Mic 3 hours"].map((title, i) => ({ title, minutes: [30, 60, 120, 180][i], rewards: [{ type: "coins", coins: 1 }] }));
  await GuildRewardTask.insertMany([...old, { title: "Weekly host 10 hours", period: "weekly", minutes: 600, rewards: [{ type: "coins", coins: 1 }] }]);
  assert.equal(await svc.ensureDefaults(), true);
  tasks = await GuildRewardTask.find({}).lean();
  assert.deepEqual([tasks.length, tasks.every((t) => t.level >= 1 && t.period === "daily")], [5, true]);

  //edited tasks without levels get levels by their minutes
  await GuildRewardTask.deleteMany({});
  await GuildRewardTask.insertMany([
    { title: "B", minutes: 90, rewards: [{ type: "coins", coins: 1 }] },
    { title: "A", minutes: 20, rewards: [{ type: "coins", coins: 1 }] },
    { title: "W", period: "weekly", minutes: 600, rewards: [{ type: "coins", coins: 1 }] },
  ]);
  await svc.ensureDefaults();
  const by = Object.fromEntries((await GuildRewardTask.find({}).lean()).map((t) => [t.title, t.level]));
  assert.deepEqual(by, { A: 1, B: 2, W: 1 });
});
