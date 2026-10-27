//Admin Guild pages: guild information, members, anchor operation record and the daily reward report.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_GUILD || "mongodb://127.0.0.1:27017/dreamlive_guild_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const Family = require("../models/family.model");
const FamilyMember = require("../models/familyMember.model");
const GuildLog = require("../models/guildLog.model");
const History = require("../models/history.model");
const svc = require("../util/guildAdmin.service");
const { HISTORY_TYPE } = require("../types/constant");

let n = 0;
const user = (name, extra = {}) => User.create({ name, uniqueId: String(40000000 + ++n), firebaseUid: `${name}-${n}`, ...extra });
const actor = { type: "admin", id: new mongoose.Types.ObjectId(), email: "admin@test" };
const settle = () => new Promise((r) => setTimeout(r, 50)); //app-side logs are written without waiting

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Family.init(), FamilyMember.init(), GuildLog.init(), History.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("guild information: create, search, revise, delete (disband) with operation records", async () => {
  const owner = await user("Boss");
  const g = await svc.createGuild({ actor, ownerDream: owner.uniqueId, name: "Stone agency", maxMembers: 5 });
  await assert.rejects(svc.createGuild({ actor, ownerDream: owner.uniqueId, name: "Again" }), /already in a guild/);
  await assert.rejects(svc.createGuild({ actor, ownerDream: "nope", name: "X" }), /No user/);

  const found = await svc.guilds({ ownerDream: owner.uniqueId });
  assert.deepEqual([found.total, found.rows[0].name, found.rows[0].ownerDream, found.rows[0].level], [1, "Stone agency", owner.uniqueId, 0]);
  assert.equal((await svc.guilds({ guildId: g.familyId })).total, 1);
  assert.equal((await svc.guilds({ name: "stone" })).total, 1);

  await svc.reviseGuild({ id: g._id, name: "Stone 2", maxMembers: 10 });
  await assert.rejects(svc.reviseGuild({ id: g._id, maxMembers: 0 }), /Max members/);

  const m = await user("Member");
  await svc.addMember({ actor, guild: g.familyId, dreamId: m.uniqueId });
  const del = await svc.disbandGuild({ actor, id: g._id });
  assert.equal(del.members, 2);
  assert.equal((await User.findById(m._id).lean()).familyId, null);
  assert.equal((await svc.guilds({ guildId: g.familyId })).total, 0);
  const types = (await GuildLog.find({ familyId: g._id }).lean()).map((l) => l.type).sort();
  assert.deepEqual(types, ["add", "create", "disband", "disband", "edit"]);
});

test("guild members: add, full guild, roles and owner transfer, remove, filters and income summary", async () => {
  const owner = await user("Owner");
  const g = await svc.createGuild({ actor, ownerDream: owner.uniqueId, name: "U Love H", maxMembers: 2 });
  const a = await user("Anchor A", { identity: "dev-a" });
  const b = await user("Anchor B");
  const c = await user("Anchor C");
  await svc.addMember({ actor, guild: g.familyId, dreamId: a.uniqueId });
  await svc.addMember({ actor, guild: g.familyId, dreamId: b.uniqueId, role: "admin" });
  assert.equal((await Family.findById(g._id).lean()).maxMembers, 3); //the panel adds past the limit; it grows
  await assert.rejects(svc.addMember({ actor, guild: g.familyId, dreamId: a.uniqueId }), /already in a guild/);

  //income: gifts the anchors received
  await History.create({ uniqueId: "g1", type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: c._id, receiverUserId: a._id, userCoin: 500 });
  await History.create({ uniqueId: "g2", type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: c._id, receiverUserId: b._id, userCoin: 200 });
  const list = await svc.members({ guild: g.familyId });
  assert.equal(list.total, 3);
  assert.equal(list.summary.totalIncome, 700);
  assert.equal(list.summary.newMembers, 2);
  assert.equal(list.rows.find((r) => r.user.dreamId === a.uniqueId).income, 500);
  assert.equal((await svc.members({ deviceId: "dev-a" })).rows[0].user.dreamId, a.uniqueId);
  assert.equal((await svc.members({ ownerDream: owner.uniqueId })).total, 3);
  assert.equal((await svc.members({ memberDream: b.uniqueId })).rows[0].role, "admin");

  //owner transfer: A becomes owner, the old owner admin
  const rowA = list.rows.find((r) => r.user.dreamId === a.uniqueId);
  const rowOwner = list.rows.find((r) => r.role === "owner");
  await assert.rejects(svc.setRole({ actor, id: rowOwner._id, role: "member" }), /another member as owner/);
  await svc.setRole({ actor, id: rowA._id, role: "owner" });
  assert.equal(String((await Family.findById(g._id).lean()).ownerId), String(a._id));
  assert.equal((await FamilyMember.findOne({ userId: owner._id }).lean()).role, "admin");
  await assert.rejects(svc.removeMember({ actor, id: rowA._id }), /owner cannot be removed/);
  await svc.removeMember({ actor, id: rowOwner._id });
  assert.equal((await Family.findById(g._id).lean()).memberCount, 2);

  const ops = await svc.operations({ anchorDream: a.uniqueId });
  assert.deepEqual(ops.rows.map((r) => r.type), ["transfer", "add"]);
  assert.equal(ops.rows[0].operatorName, "admin@test");
  assert.equal((await svc.operations({ type: "remove" })).rows[0].userUniqueId, owner.uniqueId);
});

test("app actions are recorded too", async () => {
  const family = require("../util/family.service");
  const u = await user("App user");
  const f = await family.create({ userId: u._id, name: "App guild", requestId: "fc1" });
  await settle();
  const log = await GuildLog.findOne({ familyId: f._id, type: "create" }).lean();
  assert.deepEqual([log.operatorType, log.userUniqueId, log.guildName], ["user", u.uniqueId, "App guild"]);
  await family.leave({ userId: u._id });
  await settle();
  assert.ok(await GuildLog.exists({ familyId: f._id, type: "disband" }));
});

test("daily reward record: gift coins per member and day, totals and details", async () => {
  const owner = await user("Day owner");
  const g = await svc.createGuild({ actor, ownerDream: owner.uniqueId, name: "Daily", maxMembers: 10 });
  const m = await user("Day member");
  const outsider = await user("Outsider");
  await svc.addMember({ actor, guild: g.familyId, dreamId: m.uniqueId });
  const sender = await user("Sender");
  const yesterday = new Date(Date.now() - 24 * 3600 * 1000);
  await History.create([
    { uniqueId: "d1", type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: sender._id, receiverUserId: m._id, userCoin: 300, giftCount: 1 },
    { uniqueId: "d2", type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: sender._id, receiverUserId: m._id, userCoin: 100, giftCount: 2 },
    { uniqueId: "d3", type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: sender._id, receiverUserId: m._id, userCoin: 50, createdAt: yesterday },
    { uniqueId: "d4", type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: sender._id, receiverUserId: outsider._id, userCoin: 999 },
  ]);
  const r = await svc.dailyRewards({ dreamId: m.uniqueId });
  assert.deepEqual(r.rows.map((x) => x.coins), [400, 50]);
  assert.deepEqual([r.summary.totalIncome, r.summary.people, r.total], [450, 1, 2]);
  assert.equal(r.rows[0].guildId, g.familyId);
  assert.equal(r.rows[0].status, "credited");
  assert.equal((await svc.dailyRewards({ dreamId: outsider.uniqueId })).total, 0); //not in a guild
  const detail = await svc.dailyRewardDetail({ userId: m._id, day: r.rows[0].day });
  assert.deepEqual(detail.map((d) => d.coins).sort((a, b) => a - b), [100, 300]);
});

test("guild information lists every agency; new guild makes an agency; delete removes the agency and its guild", async () => {
  const Agency = require("../models/agency.model");
  const Host = require("../models/host.model");
  await Agency.init();
  //an agency made on the Agency page (no owner user, no guild page) is listed too
  const plain = await Agency.create({ agencyCode: "AG111111", name: "Panel Agency", image: "storage/a.png" });
  const owner = await user("Agency Boss", { image: "storage/boss.png" });
  const g = await svc.createGuild({ actor, ownerDream: owner.uniqueId, name: "Fresh Agency", image: "storage/photo.png" });
  const agency = await Agency.findOne({ ownerUserId: owner._id }).lean();
  assert.ok(agency && agency.agencyCode === g.agencyCode);
  assert.equal((await Family.findById(g._id).lean()).agencyId.toString(), agency._id.toString());
  await assert.rejects(svc.createGuild({ actor, ownerDream: owner.uniqueId, name: "Twice" }), /already/);

  const list = await svc.guilds({ limit: 100 });
  const row = list.rows.find((r) => String(r._id) === String(agency._id));
  assert.deepEqual([row.kind, row.familyId, row.hasGuild, row.image, row.memberCount, row.ownerDream], ["agency", g.familyId, true, "storage/photo.png", 1, owner.uniqueId]);
  const panelRow = list.rows.find((r) => String(r._id) === String(plain._id));
  assert.deepEqual([panelRow.kind, panelRow.familyId, panelRow.hasGuild], ["agency", "AG111111", false]);
  assert.equal((await svc.guilds({ guildId: "AG111111" })).total, 1);
  assert.equal((await svc.guilds({ guildId: g.agencyCode })).total, 1);
  assert.ok(!list.rows.some((r) => r.kind === "guild" && String(r._id) === String(g._id))); //not listed twice

  //paging over both sources
  const p1 = await svc.guilds({ limit: 1, start: 1 });
  const p2 = await svc.guilds({ limit: 1, start: 2 });
  assert.equal(p1.total, list.total);
  assert.notEqual(String(p1.rows[0]._id), String(p2.rows[0]._id));

  //revise an agency row: name and photo on both
  await svc.reviseGuild({ id: agency._id, kind: "agency", name: "Renamed", image: "storage/new.png" });
  assert.deepEqual([(await Agency.findById(agency._id).lean()).name, (await Family.findById(g._id).lean()).image], ["Renamed", "storage/new.png"]);

  //members follow the agency
  const m = await user("Agency Member");
  await svc.addMember({ actor, guild: g.familyId, dreamId: m.uniqueId });
  assert.deepEqual((await Agency.findById(agency._id).lean()).memberUserIds.map(String), [String(m._id)]);

  const host = await Host.create({ userId: m._id, agencyId: agency._id });
  await svc.removeGuild({ actor, id: agency._id, kind: "agency" });
  assert.equal(await Agency.exists({ _id: agency._id }), null);
  assert.equal((await Family.findById(g._id).lean()).isDisbanded, true);
  assert.equal((await User.findById(m._id).lean()).familyId, null);
  assert.equal((await Host.findById(host._id).lean()).agencyId, null);
  await svc.removeGuild({ actor, id: plain._id, kind: "agency" });
  assert.equal((await svc.guilds({ guildId: "AG111111" })).total, 0);
});

test("guild information: agency page fields, enable/disable toggle, edit agency fields, host count", async () => {
  const Agency = require("../models/agency.model");
  const Host = require("../models/host.model");
  const owner = await user("Field Boss");
  const g = await svc.createGuild({ actor, ownerDream: owner.uniqueId, name: "Field Agency" });
  const agency = await Agency.findOne({ ownerUserId: owner._id }).lean();
  const h = await user("Field Host");
  await Host.create({ uniqueId: "hf1", userId: h._id, agencyId: agency._id, status: 2, isFake: false });
  await Host.create({ uniqueId: "hf2", userId: (await user("Pending Host"))._id, agencyId: agency._id, status: 1, isFake: false });

  await svc.reviseGuild({ id: agency._id, kind: "agency", agencyFields: { commission: "15", countryCode: "+91", mobileNumber: "98765 43210", whatsapp: "+91 98765 43210", country: "India", description: "Top agency" } });
  await assert.rejects(svc.reviseGuild({ id: agency._id, kind: "agency", agencyFields: { commission: "0" } }), /Commission/);
  await assert.rejects(svc.reviseGuild({ id: agency._id, kind: "agency", agencyFields: { whatsapp: "abc" } }), /WhatsApp/);
  let row = (await svc.guilds({ guildId: g.familyId })).rows[0];
  assert.deepEqual(
    [row.commission, row.countryCode, row.mobileNumber, row.whatsapp, row.country, row.description, row.totalHosts, row.isBlock],
    [15, 91, 9876543210, "+91 98765 43210", "india", "Top agency", 1, false],
  );
  assert.equal(row.password, undefined);

  assert.equal((await svc.setBlock({ id: agency._id })).isBlock, true);
  row = (await svc.guilds({ guildId: g.familyId })).rows[0];
  assert.equal(row.isBlock, true);
  assert.ok((await svc.guilds({ isBlock: "true", limit: 100 })).rows.some((r) => String(r._id) === String(agency._id)));
  assert.ok(!(await svc.guilds({ isBlock: "false", limit: 100 })).rows.some((r) => String(r._id) === String(agency._id)));
  assert.equal((await svc.setBlock({ id: agency._id, isBlock: false })).isBlock, false);
  await assert.rejects(svc.setBlock({ id: g._id }), /Agency not found/);
});

test("add member by picking an agency: its guild page, a new page for its owner, or the user becomes owner", async () => {
  const Agency = require("../models/agency.model");
  //agency with a guild page
  const boss = await user("Pick Boss");
  const g = await svc.createGuild({ actor, ownerDream: boss.uniqueId, name: "Pick Agency" });
  const agency = await Agency.findOne({ ownerUserId: boss._id }).lean();
  const m1 = await user("Pick One");
  const r1 = await svc.addMember({ actor, kind: "agency", id: agency._id, dreamId: m1.uniqueId });
  assert.deepEqual([r1.guildId, r1.role], [g.familyId, "member"]);
  assert.deepEqual((await Agency.findById(agency._id).lean()).memberUserIds.map(String), [String(m1._id)]);

  //agency with an owner but no guild page: the page opens for the owner
  const owner2 = await user("No Page Owner");
  const noPage = await Agency.create({ agencyCode: "AG222222", name: "No Page", ownerUserId: owner2._id });
  const m2 = await user("Pick Two");
  const r2 = await svc.addMember({ actor, kind: "agency", id: noPage._id, dreamId: m2.uniqueId, role: "admin" });
  const fam2 = await Family.findOne({ agencyId: noPage._id }).lean();
  assert.deepEqual([r2.guildId, r2.role, String(fam2.ownerId), fam2.memberCount], [fam2.familyId, "admin", String(owner2._id), 2]);

  //agency without owner: the first user added becomes owner
  const bare = await Agency.create({ agencyCode: "AG333333", name: "Bare" });
  const m3 = await user("Pick Three");
  const r3 = await svc.addMember({ actor, kind: "agency", id: bare._id, dreamId: m3.uniqueId });
  assert.equal(r3.role, "owner");
  assert.equal(String((await Agency.findById(bare._id).lean()).ownerUserId), String(m3._id));

  //typed agency code works too; a member of another agency or a disabled agency is refused
  const m4 = await user("Pick Four");
  assert.equal((await svc.addMember({ actor, guild: "AG333333", dreamId: m4.uniqueId })).guildId, r3.guildId);
  await Agency.updateOne({ _id: agency._id }, { $addToSet: { memberUserIds: (await user("Elsewhere"))._id } });
  const elsewhere = await User.findOne({ name: "Elsewhere" }).lean();
  await assert.rejects(svc.addMember({ actor, kind: "agency", id: bare._id, dreamId: elsewhere.uniqueId }), /already in agency Pick Agency/);
  await svc.setBlock({ id: bare._id, isBlock: true });
  await assert.rejects(svc.addMember({ actor, kind: "agency", id: bare._id, dreamId: (await user("Late"))._id && (await User.findOne({ name: "Late" }).lean()).uniqueId }), /disabled/);
  await assert.rejects(svc.addMember({ actor, kind: "agency", id: new mongoose.Types.ObjectId(), dreamId: m4.uniqueId }), /already in a guild/);
});

test("guild picker search: name, guild id, agency code or owner id", async () => {
  const owner = await user("Searcher Boss");
  const g = await svc.createGuild({ actor, ownerDream: owner.uniqueId, name: "Zebra Search" });
  for (const term of ["zebra", g.familyId, g.agencyCode.slice(0, 5), owner.uniqueId]) {
    assert.ok((await svc.guilds({ q: term, limit: 50 })).rows.some((r) => r.familyId === g.familyId), term);
  }
  assert.equal((await svc.guilds({ q: "no-such-thing" })).total, 0);
});

test("anchor operation record: edits (before → after), enable/disable and agency delete from both guild pages", async () => {
  const Agency = require("../models/agency.model");
  const owner = await user("Record Boss");
  const g = await svc.createGuild({ actor, ownerDream: owner.uniqueId, name: "Record Agency" });
  const agency = await Agency.findOne({ ownerUserId: owner._id }).lean();

  await svc.reviseGuild({ actor, id: agency._id, kind: "agency", name: "Record Two", image: "storage/x.png", agencyFields: { commission: "12" } });
  await svc.reviseGuild({ actor, id: agency._id, kind: "agency", name: "Record Two" }); //no change, no record
  await svc.setBlock({ actor, id: agency._id });
  await svc.setBlock({ actor, id: agency._id, isBlock: true }); //already disabled, no record
  await svc.setBlock({ actor, id: agency._id });

  const byGuild = await svc.operations({ guild: g.familyId, limit: 50 });
  const types = byGuild.rows.map((r) => r.type);
  assert.deepEqual(types, ["enable", "disable", "edit", "create"]);
  const edit = byGuild.rows.find((r) => r.type === "edit");
  assert.match(edit.detail, /name: Record Agency → Record Two/);
  assert.match(edit.detail, /photo changed/);
  assert.match(edit.detail, /commission %: 10 → 12/);
  assert.equal(edit.agencyCode, agency.agencyCode);
  assert.equal(edit.operatorName, "admin@test");
  assert.equal((await svc.operations({ guild: agency.agencyCode.toLowerCase() })).total, 4);
  assert.equal((await svc.operations({ type: "disable", guild: g.familyId })).total, 1);
  assert.equal((await svc.operations({ operatorType: "user", guild: g.familyId })).total, 0);

  //an agency without guild page is recorded too
  const bare = await Agency.create({ agencyCode: "AG444444", name: "Bare Record" });
  await svc.setBlock({ actor, id: bare._id, from: "Agency page" });
  await svc.removeGuild({ actor, id: bare._id, kind: "agency" });
  const bareRows = (await svc.operations({ guild: "AG444444" })).rows;
  assert.deepEqual(bareRows.map((r) => r.type), ["delete", "disable"]);
  assert.match(bareRows[1].detail, /Agency page/);
  assert.equal(bareRows[0].familyId, null);

  //deleting the agency with its guild: members leave, and the agency deletion itself is recorded
  await svc.removeGuild({ actor, id: agency._id, kind: "agency" });
  const last = (await svc.operations({ guild: agency.agencyCode })).rows;
  assert.deepEqual(last.slice(0, 2).map((r) => r.type), ["delete", "disband"]);
  assert.match(last[0].detail, /1 member\(s\) left/);
});
