//Agency levels and EXP (admin controlled) and the agency screens' data: list, detail, Family Star, rooms, My Data.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_FAMILY_LEVEL || "mongodb://127.0.0.1:27017/dreamlive_familylevel_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const Family = require("../models/family.model");
const FamilyMember = require("../models/familyMember.model");
const FamilyLevel = require("../models/familyLevel.model");
const History = require("../models/history.model");
const VoiceRoom = require("../models/voiceRoom.model");
const GuildLog = require("../models/guildLog.model");
const levels = require("../util/familyLevel.service");
const family = require("../util/family.service");
const guilds = require("../util/guildAdmin.service");
const { updateConfig, clearCache } = require("../util/royalConfig");
const { HISTORY_TYPE } = require("../types/constant");

let n = 0;
const user = (name, extra = {}) => User.create({ name, uniqueId: String(54000000 + ++n), firebaseUid: `${name}-${n}`, ...extra });
const actor = { type: "admin", id: new mongoose.Types.ObjectId(), email: "admin@test" };
let h = 0;
const gift = (from, coins, at = new Date()) => History.create({ uniqueId: `fl${++h}`, type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: from._id, userCoin: coins, createdAt: at });

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Family.init(), FamilyMember.init(), FamilyLevel.init(), History.init()]);
  clearCache();
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("default levels, level from EXP, gift EXP with the admin rate, member cap follows the level", async () => {
  //an agency from before levels: its contribution becomes its EXP
  const oldOwner = await user("Old Boss");
  const old = await Family.collection.insertOne({ familyId: "700001", name: "Old Agency", ownerId: oldOwner._id, memberCount: 1, maxMembers: 20, contribution: 1200000, isDisbanded: false, createdAt: new Date() });
  assert.equal(await levels.ensureDefaults(), true);
  assert.equal(await levels.ensureDefaults(), false);
  const list = await levels.levels();
  assert.deepEqual(list.map((l) => [l.name, l.exp, l.maxMembers]), [["C", 0, 20], ["B", 1000000, 30], ["A", 5000000, 45], ["S", 20000000, 70], ["SS", 50000000, 100]]);
  const migrated = await Family.findById(old.insertedId).lean();
  assert.deepEqual([migrated.exp, migrated.maxMembers], [1200000, 30]);

  const i0 = levels.infoOf(0, list);
  assert.deepEqual([i0.level.name, i0.next.name, i0.target, i0.isMax], ["C", "B", 1000000, false]);
  assert.deepEqual([levels.infoOf(60000000, list).level.name, levels.infoOf(60000000, list).isMax], ["SS", true]);

  const owner = await user("Rocky");
  const f = await family.create({ userId: owner._id, name: "agency nameking", familyType: "live" });
  assert.deepEqual([f.maxMembers, f.exp, f.familyType], [20, 0, "live"]);

  await updateConfig({ familyExpPerCoin: 2 });
  await family.addContribution(owner._id, 400000); //800K EXP
  assert.deepEqual([(await Family.findById(f._id).lean()).exp, (await Family.findById(f._id).lean()).maxMembers], [800000, 20]);
  await family.addContribution(owner._id, 100000); //1M EXP → B
  const up = await Family.findById(f._id).lean();
  assert.deepEqual([up.exp, up.contribution, up.maxMembers], [1000000, 500000, 30]);
  await updateConfig({ familyExpPerCoin: 1 });
});

test("admin: level CRUD rules, settings, EXP add / take / set with a record", async () => {
  await assert.rejects(levels.createLevel({ name: "C", exp: 7, maxMembers: 10 }), /already exists/);
  await assert.rejects(levels.createLevel({ name: "X", exp: 1000000, maxMembers: 10 }), /already needs this EXP/);
  await assert.rejects(levels.createLevel({ name: "X", exp: 7, maxMembers: 1 }), /Max members/);
  const d = await levels.createLevel({ name: "SSS", exp: "100,000,000", maxMembers: 200, color: "#123456" }, "storage/sss.png");
  assert.deepEqual([d.exp, d.badge, d.color], [100000000, "storage/sss.png", "#123456"]);
  const first = (await levels.levels())[0];
  await assert.rejects(levels.updateLevel(first._id, { name: "C", exp: 5, maxMembers: 20 }), /0 EXP/);
  await assert.rejects(levels.removeLevel(first._id), /cannot be deleted/);

  //raising C's cap moves every C agency
  await levels.updateLevel(first._id, { name: "C", exp: 0, maxMembers: 25 });
  const owner = await user("Cap Owner");
  const f = await family.create({ userId: owner._id, name: "Cap Agency" });
  assert.equal((await Family.findById(f._id).lean()).maxMembers, 25);

  const rows = await levels.adminLevels();
  assert.ok(rows.find((l) => l.name === "C").agencies >= 1);
  await levels.removeLevel(d._id);

  assert.deepEqual(await levels.saveSettings({ expPerCoin: 3, rules: "Be kind." }), { expPerCoin: 3, rules: "Be kind." });
  await assert.rejects(levels.saveSettings({ expPerCoin: -1 }), /0 to 1000/);
  await levels.saveSettings({ expPerCoin: 1 });

  let r = await levels.adjustExp({ actor, id: f._id, mode: "add", amount: "5,000,000" });
  assert.deepEqual([r.exp, r.level.name, (await Family.findById(f._id).lean()).maxMembers], [5000000, "A", 45]);
  r = await levels.adjustExp({ actor, id: f._id, mode: "subtract", amount: 9000000 });
  assert.deepEqual([r.exp, r.level.name], [0, "C"]);
  r = await levels.adjustExp({ actor, id: f._id, mode: "set", amount: 20000000, note: "event prize" });
  assert.equal(r.level.name, "S");
  await assert.rejects(levels.adjustExp({ actor, id: f._id, mode: "add", amount: 0 }), /more than 0/);
  const log = await GuildLog.findOne({ familyId: f._id, type: "edit" }).sort({ createdAt: -1 }).lean();
  assert.match(log.detail, /EXP 0 → 20,000,000 \(Level C → S\) · event prize/);

  //Guild information shows the level and EXP
  const g = (await guilds.guilds({ guildId: f.familyId })).rows[0];
  assert.deepEqual([g.exp, g.levelName, g.familyType], [20000000, "S", "voice"]);
  await guilds.reviseGuild({ actor, id: f._id, kind: "guild", agencyFields: { familyType: "live" } });
  assert.equal((await Family.findById(f._id).lean()).familyType, "live");
});

test("app data: list with levels, detail with Family Star, rooms and members, My Data, records, rules", async () => {
  const boss = await user("Patriarch Rocky");
  const a = await user("Star A");
  const b = await user("Star B");
  const f = await family.create({ userId: boss._id, name: "Star Agency" });
  for (const u of [a, b]) {
    await FamilyMember.create({ familyId: f._id, userId: u._id, role: "member" });
    await Family.updateOne({ _id: f._id }, { $inc: { memberCount: 1 } });
  }
  await gift(a, 900);
  await gift(b, 300);
  await gift(a, 100);
  await gift(b, 5000, new Date(Date.now() - 10 * 24 * 3600 * 1000)); //an earlier week
  await VoiceRoom.create({ roomId: "9500001", ownerId: a._id, channel: "fs-1", name: "A's room", seats: [] });
  await VoiceRoom.create({ roomId: "9500002", ownerId: b._id, channel: "fs-2", name: "Hidden", isHidden: true, seats: [] });

  const top = await family.list({ tab: "recommend" });
  assert.equal(top[0].name, "Cap Agency"); //highest EXP (Level S) first
  assert.ok(top.every((x) => x.levelInfo?.level?.name && x.owner?.name));

  const d = await family.detail({ familyId: f._id, viewerId: a._id });
  assert.deepEqual([d.family.levelInfo.level.name, d.family.levelInfo.target, d.family.owner.name, d.members.length], ["C", 1000000, "Patriarch Rocky", 3]);
  assert.deepEqual(d.stars.map((s) => [s.user.name, s.coins]), [["Star A", 1000], ["Star B", 300]]);
  assert.deepEqual(d.rooms.map((r) => r.name), ["A's room"]);
  assert.equal(d.myRole, "member");

  const memberReport = await family.report({ familyId: f._id, viewerId: a._id, from: "2026-12-01", to: "2026-12-02" });
  assert.deepEqual([memberReport.memberCount, memberReport.canManage, memberReport.rows.length, memberReport.rows[0].isSelf], [3, false, 1, true]);
  const ownerReport = await family.report({ familyId: f._id, viewerId: boss._id, from: "2026-12-01", to: "2026-12-02" });
  assert.equal(ownerReport.rows.length, 3);
  assert.equal(ownerReport.rows[0].hostSalary, null);
  await assert.rejects(family.report({ familyId: f._id, viewerId: (await user("Report Stranger"))._id }), /Only agency members/);
  await assert.rejects(family.report({ familyId: f._id, viewerId: boss._id, from: "bad", to: "2026-12-02" }), /valid date range/);

  const mine = await family.myData({ familyId: f._id, viewerId: a._id });
  assert.deepEqual([mine.weekCoins, mine.weekRank, mine.role], [1000, 1, "member"]);
  await assert.rejects(family.myData({ familyId: f._id, viewerId: (await user("Stranger"))._id }), /Only members/);

  const rec = await family.records({ familyId: f._id });
  assert.equal(rec[0].type, "create");
  assert.match(await family.rules(), /\S/);
});
