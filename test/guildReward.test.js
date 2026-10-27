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
  await assert.rejects(svc.createTask({ title: "Bad", minutes: 10, rewards: [{ type: "frame", itemId: entry._id, days: 3 }] }), /Choose a frame/);
  await assert.rejects(svc.createTask({ title: "Bad", minutes: 10, rewards: [] }), /at least one reward/);
  await assert.rejects(svc.createTask({ title: "Bad", minutes: 10, rewards: [{ type: "giftbox", minCoins: 50, maxCoins: 10 }] }), /Gift box/);
  await assert.rejects(svc.createTask({ title: "Bad", minutes: 2000, rewards: [{ type: "coins", coins: 1 }] }), /1 to 1440/);

  const daily = await svc.createTask({
    title: "Mic 10 minutes",
    minutes: 10,
    rewards: [
      { type: "coins", coins: 100 },
      { type: "giftbox", minCoins: 20, maxCoins: 30 },
      { type: "frame", itemId: frame._id, days: 3 },
      { type: "entry", itemId: entry._id, days: 2 },
      { type: "medal", medalId: medal._id, days: 0 },
    ],
  });
  const weekly = await svc.createTask({ title: "Week 15 minutes", period: "weekly", minutes: 15, guildOnly: false, rewards: [{ type: "coins", coins: 50 }] });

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

test("default tasks are created once and use Mall items when there are any", async () => {
  await GuildRewardTask.deleteMany({});
  assert.equal(await svc.ensureDefaults(), true);
  assert.equal(await svc.ensureDefaults(), false);
  const tasks = await GuildRewardTask.find({}).sort({ sort: 1 }).lean();
  assert.equal(tasks.length, 5);
  const types = tasks.flatMap((t) => t.rewards.map((r) => r.type));
  for (const t of ["coins", "giftbox", "frame", "entry", "medal"]) assert.ok(types.includes(t), t);
  assert.ok(await Medal.exists({ name: "Golden Host" }));
});
