//User Salary: the live / audio policy tables, a host's month (target and days on air), the monthly payment in crystals,
//and the crystal wallet (Recharge By Salary, Withdraw With Super Coins Seller / My Host Agent, Official Withdraw).
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_SALARY || "mongodb://127.0.0.1:27017/dreamlive_salary_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const Host = require("../models/host.model");
const Agency = require("../models/agency.model");
const Family = require("../models/family.model");
const History = require("../models/history.model");
const HostTime = require("../models/hostTime.model");
const LiveBroadcastHistory = require("../models/liveBroadcastHistory.model");
const SalaryPolicy = require("../models/salaryPolicy.model");
const SalaryRecord = require("../models/salaryRecord.model");
const CrystalLog = require("../models/crystalLog.model");
const CrystalWithdraw = require("../models/crystalWithdraw.model");
const CoinSeller = require("../models/coinSeller.model");
const PaymentMethod = require("../models/paymentMethod.model");
const salary = require("../util/salary.service");
const crystal = require("../util/crystal.service");
const { clearCache, updateConfig } = require("../util/royalConfig");
const { HISTORY_TYPE } = require("../types/constant");

let n = 0;
const user = (name, extra = {}) => User.create({ name, uniqueId: String(56000000 + ++n), firebaseUid: `${name}-${n}`, ...extra });
const MONTH = "2026-09";
let h = 0;

//an agency (owner + BD) with one host; type voice → audio policy, live → live policy
const agencyWithHost = async (type) => {
  const [owner, bd, hostUser] = await Promise.all([user(`owner-${type}`), user(`bd-${type}`), user(`host-${type}`)]);
  const agency = await Agency.create({ name: `Agency ${type}`, agencyCode: `A${++h}${type}`, ownerUserId: owner._id, bdUserId: bd._id });
  await Family.create({ familyId: `F${h}`, name: `Agency ${type}`, ownerId: owner._id, agencyId: agency._id, familyType: type });
  const host = await Host.create({ userId: hostUser._id, agencyId: agency._id, status: 2, uniqueId: `H${h}${type}` });
  await User.updateOne({ _id: hostUser._id }, { $set: { isHost: true, hostId: host._id } });
  return { owner, bd, hostUser, agency, host };
};
const micDays = (userId, count, minutes) =>
  HostTime.insertMany(Array.from({ length: count }, (_, i) => ({ userId, day: `${MONTH}-${String(i + 1).padStart(2, "0")}`, minutes })));
//noon IST on day d of the month
const at = (d) => new Date(`${MONTH}-${String(d).padStart(2, "0")}T06:30:00.000Z`);
let g = 0;
const crystalsOf = async (u) => (await User.findById(u._id).select("crystals").lean()).crystals || 0;
let r = 0;
const rid = () => `req-${++r}`;

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Host.init(), Agency.init(), Family.init(), History.init(), HostTime.init(), SalaryPolicy.init(), SalaryRecord.init(), CrystalLog.init(), CoinSeller.init()]);
  clearCache();
  await salary.ensureDefaults();
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("both policy tables are seeded with the client's 15 levels", async () => {
  await salary.ensureDefaults(); //second run changes nothing
  const list = await salary.policies();
  assert.deepEqual(list.map((p) => [p.type, p.levels.length, p.rules.length]), [["live", 15, 4], ["audio", 15, 4]]);
  const audio = list[1];
  assert.deepEqual(audio.levels[0], { level: 1, days: 25, hours: 2, target: 20000, hostSalary: 1.7, agencySalary: 0.3, bdSalary: 0.15, totalSalary: 2.15 });
  assert.equal(audio.levels[14].target, 278528000);
  assert.equal(audio.levels[14].totalSalary, 35225.6);
});

test("level: the target and the days with enough hours must both be met", () => {
  const policy = { levels: salary.DEFAULT_LEVELS };
  const days = (count, minutes) => Array(count).fill(minutes);
  assert.equal(salary.levelOf(policy, 85000, days(25, 120)).level.level, 3);
  assert.equal(salary.levelOf(policy, 85000, days(25, 119)).level, null); //under 2 hours a day
  assert.equal(salary.levelOf(policy, 85000, days(24, 300)).level, null); //only 24 days
  //level 5 needs 20 days, level 4 needs 25: 21 days with 400,000 coins is level 5
  assert.equal(salary.levelOf(policy, 400000, days(21, 150)).level.level, 5);
  //level 10 needs only 15 days
  assert.equal(salary.levelOf(policy, 11000000, days(16, 150)).level.level, 10);
});

test("a month is paid once: agency owner and BD get crystals; the host only when salaryPaysHost is on", async () => {
  const audio = await agencyWithHost("voice");
  await micDays(audio.hostUser._id, 25, 130);
  await History.create({ uniqueId: `g${++g}`, type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: audio.owner._id, receiverUserId: audio.hostUser._id, userCoin: 85000, createdAt: at(10) });
  //October gifts do not count for September
  await History.create({ uniqueId: `g${++g}`, type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: audio.owner._id, receiverUserId: audio.hostUser._id, userCoin: 999999, createdAt: new Date("2026-10-02T06:30:00.000Z") });

  const live = await agencyWithHost("live");
  await LiveBroadcastHistory.insertMany(Array.from({ length: 25 }, (_, i) => ({ hostId: live.host._id, duration: "01:10:00", createdAt: at(i + 1) })));
  //a second broadcast on the same day adds up to over 2 hours
  await LiveBroadcastHistory.insertMany(Array.from({ length: 25 }, (_, i) => ({ hostId: live.host._id, duration: "00:55:00", createdAt: new Date(at(i + 1).getTime() + 3 * 3600 * 1000) })));
  await History.create({ uniqueId: `g${++g}`, type: HISTORY_TYPE.GIFT_IN_LIVE, userId: live.owner._id, hostId: live.host._id, userCoin: 25000, createdAt: at(3) });

  const idle = await agencyWithHost("voice");
  await micDays(idle.hostUser._id, 25, 200); //no gifts: no level

  const view = await salary.preview({ month: MONTH });
  assert.equal(view.qualified, 2);
  const row = view.rows.find((x) => String(x.hostId) === String(audio.host._id));
  assert.deepEqual([row.type, row.level, row.income, row.validDays, row.totalUsd], ["audio", 3, 85000, 25, 8.6]);
  assert.equal(view.rows.find((x) => String(x.hostId) === String(live.host._id)).level, 1);

  const paid = await salary.settle(MONTH, "admin@test");
  assert.equal(paid.paid, 2);
  //hosts got their gift crystals 1:1 when the gifts arrived: no second payment (salaryPaysHost is off by default)
  assert.equal(await crystalsOf(audio.hostUser), 0);
  assert.equal(await crystalsOf(audio.owner), Math.round(1.2 * 4800));
  assert.equal(await crystalsOf(audio.bd), Math.round(0.6 * 4800));
  assert.equal(await crystalsOf(live.hostUser), 0);
  assert.equal(await crystalsOf(idle.hostUser), 0);
  const record = await SalaryRecord.findOne({ month: MONTH, hostId: audio.host._id }).lean();
  assert.deepEqual([record.host.usd, record.host.crystals, record.status], [6.8, 0, "paid"]);

  const again = await salary.settle(MONTH, "auto");
  assert.deepEqual([again.paid, again.skipped], [0, 2]);
  assert.equal(await crystalsOf(audio.owner), Math.round(1.2 * 4800));

  //switched on in the admin: the host's share is paid too (a month not paid yet)
  await salary.saveSettings({ salaryPaysHost: true });
  await History.create({ uniqueId: `g${++g}`, type: HISTORY_TYPE.GIFT_IN_LIVE, userId: live.owner._id, hostId: live.host._id, userCoin: 25000, createdAt: new Date("2026-08-10T06:30:00.000Z") });
  await LiveBroadcastHistory.insertMany(Array.from({ length: 25 }, (_, i) => ({ hostId: live.host._id, duration: "02:10:00", createdAt: new Date(Date.UTC(2026, 7, i + 2, 6, 30)) })));
  await salary.settle("2026-08", "admin@test");
  assert.equal(await crystalsOf(live.hostUser), Math.round(1.7 * 4800));
  await salary.saveSettings({ salaryPaysHost: false });

  // The agency report uses received gifts, mic time and paid monthly records.
  const FamilyMember = require("../models/familyMember.model");
  const family = require("../util/family.service");
  const audioFamily = await Family.findOne({ agencyId: audio.agency._id }).lean();
  await FamilyMember.create({ familyId: audioFamily._id, userId: audio.owner._id, role: "owner" });
  await FamilyMember.create({ familyId: audioFamily._id, userId: audio.hostUser._id, role: "member" });
  const report = await family.report({ familyId: audioFamily._id, viewerId: audio.owner._id, from: "2026-09-01", to: "2026-09-30" });
  const hostRow = report.rows.find((x) => String(x.user._id) === String(audio.hostUser._id));
  assert.deepEqual([hostRow.income, hostRow.minutes, hostRow.activeDays, hostRow.hostSalary, hostRow.agentSalary, hostRow.bdSalary], [85000, 3250, 25, 0, 1.2, 0.6]); //host share not paid again (gift crystals came 1:1)
  const partial = await family.report({ familyId: audioFamily._id, viewerId: audio.hostUser._id, from: "2026-09-10", to: "2026-09-10" });
  assert.deepEqual([partial.rows.length, partial.rows[0].income, partial.rows[0].minutes, partial.rows[0].hostSalary], [1, 85000, 130, null]);

  const recs = await salary.records({ month: MONTH });
  assert.equal(recs.total, 2);
  assert.equal(recs.totalUsd, 8.6 + 2.15);
  await assert.rejects(salary.settle(salary.monthKey(), "admin"), /only after it ends/);

  const mine = await salary.mine(audio.hostUser._id);
  assert.equal(mine.isHost, true);
  assert.deepEqual(mine.history.map((x) => [x.month, x.role, x.usd]), [[MONTH, "host", 6.8]]);
  const ownerView = await salary.mine(audio.owner._id);
  assert.deepEqual(ownerView.history.map((x) => [x.role, x.crystals]), [["agency", 5760]]);
});

test("saving a policy checks the table", async () => {
  const levels = salary.DEFAULT_LEVELS.slice(0, 3).map((l) => ({ ...l }));
  levels[2].target = 100; //lower than level 2
  await assert.rejects(salary.savePolicy("audio", { levels, rules: ["a"] }), /must be higher than level 2/);
  await assert.rejects(salary.savePolicy("audio", { levels: [{ ...levels[0], hostSalary: "x" }] }), /host salary/);
  const saved = await salary.savePolicy("live", { title: "Live", levels: [{ days: 20, hours: 1, target: 5000, hostSalary: 1, agencySalary: 0.5, bdSalary: 0.25 }], rules: ["One", "", "Two"] });
  assert.deepEqual([saved.levels.length, saved.levels[0].level, saved.levels[0].totalSalary, saved.rules], [1, 1, 1.75, ["One", "Two"]]);
  await salary.savePolicy("live", { levels: salary.DEFAULT_LEVELS, rules: [] });
});

test("crystals: recharge, withdraw with seller / agent, official withdraw", async () => {
  const { hostUser: me, owner: agent } = await agencyWithHost("voice");
  await crystal.credit({ userId: me._id, crystals: 100000, type: "admin", requestId: rid() });

  //Recharge By Salary: 1 crystal = 1 coin by default; the same request twice pays once; admin minimum
  await assert.rejects(crystal.recharge({ userId: me._id, crystals: 10000, requestId: rid() }), /Minimum 49,000/);
  await updateConfig({ minCrystalRecharge: 10000 });
  const req = rid();
  const rc = await crystal.recharge({ userId: me._id, crystals: 10000, requestId: req });
  assert.deepEqual([rc.coins, rc.crystals], [10000, 90000]);
  assert.equal((await crystal.recharge({ userId: me._id, crystals: 10000, requestId: req })).duplicate, true);
  assert.equal((await User.findById(me._id).lean()).coin, 10000);
  await assert.rejects(crystal.recharge({ userId: me._id, crystals: 10000000, requestId: rid() }), /enough crystals/);
  assert.equal(await crystalsOf(me), 90000);

  //My Host Agent: the agency owner
  const w = await crystal.wallet(me._id);
  assert.equal(String(w.agent._id), String(agent._id));
  assert.equal(w.usd, 18.75);
  const before = await crystalsOf(agent);
  await crystal.transfer({ userId: me._id, channel: "agent", crystals: 4800, requestId: rid() });
  assert.equal(await crystalsOf(agent), before + 4800);
  await assert.rejects(crystal.transfer({ userId: me._id, channel: "agent", crystals: 100, requestId: rid() }), /Minimum is 4,800/);

  //Super Coins Seller: only an active super seller
  const seller = await user("seller", { displayRoles: ["super_coin_seller"] });
  await CoinSeller.create({ userId: seller._id, name: "Shop", type: "super" });
  const normal = await user("normal-seller", { displayRoles: ["coin_seller"] });
  await assert.rejects(crystal.transfer({ userId: me._id, toUserId: normal._id, channel: "seller", crystals: 5000, requestId: rid() }), /super coins seller/);
  assert.deepEqual((await crystal.superSellers()).map((s) => s.name), ["seller"]);
  //the crystals wait in the seller's Received list; accept turns them into seller Balance coins for the seller
  const sent = await crystal.transfer({ userId: me._id, toUserId: seller._id, channel: "seller", crystals: 5000, requestId: rid() });
  assert.deepEqual([sent.pendingSeller, sent.request.status], [true, "pending"]);
  assert.equal(await crystalsOf(seller), 0);
  assert.equal(await crystalsOf(me), 90000 - 4800 - 5000);
  const inbox = await crystal.sellerRequests({ sellerId: seller._id });
  assert.deepEqual([inbox.pending, inbox.records[0].crystals, inbox.records[0].coins, inbox.records[0].user.name], [1, 5000, 5000, me.name]);
  await assert.rejects(crystal.sellerAccept({ sellerId: agent._id, id: sent.request._id }), /not found/);
  await updateConfig({ sellerCoinsPerCrystal: 2 });
  const acc = await crystal.sellerAccept({ sellerId: seller._id, id: sent.request._id });
  assert.deepEqual([acc.coins, acc.sellerCoins], [10000, 10000]);
  assert.deepEqual([(await User.findById(seller._id).lean()).coin, (await User.findById(seller._id).lean()).sellerCoins], [0, 10000]);
  assert.equal((await History.findOne({ userId: seller._id, type: HISTORY_TYPE.SELLER_CRYSTAL_ACCEPT }).lean()).userCoin, 10000);
  await assert.rejects(crystal.sellerAccept({ sellerId: seller._id, id: sent.request._id }), /Already accepted/);
  await assert.rejects(crystal.sellerCancel({ sellerId: seller._id, id: sent.request._id }), /Already accepted/);
  await updateConfig({ sellerCoinsPerCrystal: 1 });
  //cancel gives the crystals back to the user
  const sent2 = await crystal.transfer({ userId: me._id, toUserId: seller._id, channel: "seller", crystals: 5000, requestId: rid() });
  assert.equal(await crystalsOf(me), 90000 - 4800 - 10000);
  await crystal.sellerCancel({ sellerId: seller._id, id: sent2.request._id });
  assert.equal(await crystalsOf(me), 90000 - 4800 - 5000);
  assert.equal((await crystal.sellerRequests({ sellerId: seller._id })).pending, 0);

  //Official Withdraw: payment details required; one pending at a time; declined gives the crystals back
  const method = await PaymentMethod.create({ name: "UPI", details: ["UPI ID"], isActive: true });
  await assert.rejects(crystal.withdraw({ userId: me._id, crystals: 48000, paymentMethodId: method._id, paymentDetails: {}, requestId: rid() }), /Enter UPI ID/);
  await assert.rejects(crystal.withdraw({ userId: me._id, crystals: 1000, paymentMethodId: method._id, paymentDetails: { "UPI ID": "a@b" }, requestId: rid() }), /Minimum is 48,000/);
  const wd = await crystal.withdraw({ userId: me._id, crystals: 48000, paymentMethodId: method._id, paymentDetails: { "UPI ID": "a@b" }, requestId: rid() });
  assert.equal(wd.request.usd, 10);
  await assert.rejects(crystal.withdraw({ userId: me._id, crystals: 48000, paymentMethodId: method._id, paymentDetails: { "UPI ID": "a@b" }, requestId: rid() }), /under review/);
  const left = await crystalsOf(me);
  await assert.rejects(crystal.handleWithdraw({ id: wd.request._id, action: "decline" }), /reason/);
  await crystal.handleWithdraw({ id: wd.request._id, action: "decline", reason: "Wrong UPI", by: "admin" });
  assert.equal(await crystalsOf(me), left + 48000);
  await assert.rejects(crystal.handleWithdraw({ id: wd.request._id, action: "pay" }), /already handled/);

  const wd2 = await crystal.withdraw({ userId: me._id, crystals: 48000, paymentMethodId: method._id, paymentDetails: { "UPI ID": "a@b" }, requestId: rid() });
  await crystal.handleWithdraw({ id: wd2.request._id, action: "pay", by: "admin" });
  assert.equal((await CrystalWithdraw.findById(wd2.request._id).lean()).status, "paid");
  assert.equal(await crystalsOf(me), left);

  const logs = await crystal.logs(me._id);
  assert.deepEqual(logs.slice(0, 3).map((l) => [l.type, l.crystals]), [["withdraw", -48000], ["withdraw_refund", 48000], ["withdraw", -48000]]);
  const list = await crystal.withdrawList({ status: "paid" });
  assert.equal(list.total, 1);
});

test("admin adds and takes crystals by Dream ID", async () => {
  const u = await user("adjust");
  const added = await crystal.adjust({ dreamId: u.uniqueId, mode: "add", crystals: 500, note: "bonus" });
  assert.equal(added.crystals, 500);
  await assert.rejects(crystal.adjust({ dreamId: u.uniqueId, mode: "subtract", crystals: 600 }), /has only 500/);
  assert.equal((await crystal.adjust({ dreamId: u.uniqueId, mode: "subtract", crystals: 200 })).crystals, 300);
  const logs = await crystal.adminLogs({ q: u.uniqueId, type: "admin" });
  assert.equal(logs.total, 2);
});

test("Seller Withdraw: sellers holding crystals, paying them, history and received crystals", async () => {
  const { hostUser: host, agency } = await agencyWithHost("voice");
  await crystal.credit({ userId: host._id, crystals: 60000, type: "admin", requestId: rid() });
  const seller = await user("pay-seller", { displayRoles: ["super_coin_seller"] });
  await CoinSeller.create({ userId: seller._id, name: "Pay Shop", type: "super" });
  const family = await Family.findOne({ agencyId: agency._id }).lean();
  await User.updateOne({ _id: seller._id }, { $set: { familyId: family._id } });
  const sent = await crystal.transfer({ userId: host._id, toUserId: seller._id, channel: "seller", crystals: 50000, requestId: rid() });
  await crystal.sellerAccept({ sellerId: seller._id, id: sent.request._id });
  await crystal.credit({ userId: seller._id, crystals: 50000, type: "admin", requestId: rid() }); //crystals the seller holds (e.g. salary)

  const view = await crystal.sellerOverview({ q: "pay-seller" });
  assert.equal(view.total, 1);
  const row = view.sellers[0];
  assert.deepEqual([row.sellerName, row.type, row.crystals, row.receivedTotal, row.receivedMonth, row.hosts], ["Pay Shop", "super", 50000, 50000, 50000, 1]);

  //the seller asks in the app: the request is marked as a seller's and shows as pending
  const method = await PaymentMethod.create({ name: "Bank", details: ["Account"], isActive: true });
  const asked = await crystal.withdraw({ userId: seller._id, crystals: 48000, paymentMethodId: method._id, paymentDetails: { Account: "123" }, requestId: rid() });
  assert.equal(asked.request.isSeller, true);
  assert.equal((await crystal.sellerOverview({ q: "pay-seller" })).sellers[0].pending.crystals, 48000);
  await crystal.handleWithdraw({ id: asked.request._id, action: "decline", reason: "Use Seller Withdraw", by: "admin" });

  //the admin pays the seller directly
  await assert.rejects(crystal.sellerPay({ userId: seller._id, crystals: 60000, method: "UPI" }), /has only 50,000/);
  await assert.rejects(crystal.sellerPay({ userId: seller._id, crystals: 100, method: "" }), /how you paid/);
  await assert.rejects(crystal.sellerPay({ userId: host._id, crystals: 100, method: "UPI" }), /coin seller/);
  const paid = await crystal.sellerPay({ userId: seller._id, crystals: 48000, method: "UPI", reference: "UTR123", note: "October", by: "admin@test" });
  assert.deepEqual([paid.usd, paid.status, paid.source, paid.crystalsLeft], [10, "paid", "admin", 2000]);
  assert.equal(await crystalsOf(seller), 2000);

  const after = (await crystal.sellerOverview({ q: "pay-seller" })).sellers[0];
  assert.deepEqual([after.paidCrystals, after.paidUsd, after.pending], [48000, 10, null]);

  const hist = await crystal.sellerHistory({ q: seller.uniqueId });
  assert.deepEqual(hist.records.map((r) => [r.source, r.status]), [["admin", "paid"], ["app", "declined"]]);
  assert.deepEqual([hist.totals.paid.usd, hist.totals.declined.n], [10, 1]);
  assert.equal((await crystal.sellerHistory({ q: seller.uniqueId, source: "admin" })).total, 1);
  assert.equal((await crystal.sellerHistory({ q: seller.uniqueId, from: "2000-01-01", to: "2000-01-02" })).total, 0);

  const got = await crystal.sellerReceived({ q: seller.uniqueId });
  assert.deepEqual([got.total, got.crystals, got.records[0].host.name], [1, 50000, host.name]);
});

test("withdraw screens: seller by ID, own agency by ID, billing message, opening day", async () => {
  const { hostUser: me, owner, agency } = await agencyWithHost("voice");
  await crystal.credit({ userId: me._id, crystals: 200000, type: "admin", requestId: rid() });
  const fam = await Family.findOne({ agencyId: agency._id }).lean();

  //super coins seller typed by Dream ID
  const seller = await user("id-seller", { displayRoles: ["super_coin_seller"] });
  await CoinSeller.create({ userId: seller._id, name: "ID Shop", type: "super" });
  await User.updateOne({ _id: seller._id }, { $set: { familyId: fam._id } });
  assert.equal((await crystal.sellerById(seller.uniqueId)).name, "id-seller");
  await assert.rejects(crystal.sellerById(owner.uniqueId), /No super coins seller/);
  const byId = await crystal.transfer({ userId: me._id, toId: seller.uniqueId, channel: "seller", crystals: 5000, requestId: rid() });
  assert.equal(String(byId.request.sellerId), String(seller._id));

  //My host agency typed by agency ID: only the user's own agency
  const w = await crystal.wallet(me._id);
  assert.deepEqual([w.agency.id, w.agency.owner.name, w.minRecharge], [fam.familyId, owner.name, 10000]);
  const other = await agencyWithHost("live");
  const otherFam = await Family.findOne({ agencyId: other.agency._id }).lean();
  const look = await crystal.agencyLookup(me._id, otherFam.familyId);
  assert.equal(look.isMine, false);
  assert.equal((await crystal.agencyLookup(me._id, agency.agencyCode)).isMine, true);
  await assert.rejects(crystal.transfer({ userId: me._id, agencyId: otherFam.familyId, channel: "agent", crystals: 5000, requestId: rid() }), new RegExp(`Your agency ID is ${fam.familyId}`));
  await assert.rejects(crystal.transfer({ userId: me._id, agencyId: "000000", channel: "agent", crystals: 5000, requestId: rid() }), /No agency with this ID/);
  const before = await crystalsOf(owner);
  await crystal.transfer({ userId: me._id, agencyId: fam.familyId, channel: "agent", crystals: 6000, requestId: rid() });
  assert.equal(await crystalsOf(owner), before + 6000);
  await User.updateOne({ _id: owner._id }, { $set: { familyId: fam._id } }); //the owner is in their own agency
  //the owner withdrawing with their own agency: a withdraw request the admin pays, with the payment information
  assert.equal((await crystal.agencyLookup(owner._id, fam.familyId)).isOwner, true);
  await assert.rejects(crystal.transfer({ userId: owner._id, agencyId: fam.familyId, channel: "agent", crystals: 5000, requestId: rid() }), /payment information/);
  const ownerBefore = await crystalsOf(owner);
  const selfReq = rid();
  const self = await crystal.transfer({ userId: owner._id, agencyId: fam.familyId, channel: "agent", crystals: 5000, billing: "UPI: owner@upi", requestId: selfReq });
  assert.deepEqual([self.self, self.request.paymentMethod, self.request.status, self.request.paymentDetails["Billing message"]], [true, "My Host Agency (self)", "pending", "UPI: owner@upi"]);
  assert.equal((await crystal.transfer({ userId: owner._id, agencyId: fam.familyId, channel: "agent", crystals: 5000, billing: "UPI: owner@upi", requestId: selfReq })).duplicate, true);
  assert.equal(await crystalsOf(owner), ownerBefore - 5000);
  await assert.rejects(crystal.transfer({ userId: owner._id, agencyId: fam.familyId, channel: "agent", crystals: 5000, billing: "UPI: owner@upi", requestId: rid() }), /under review/);
  await crystal.handleWithdraw({ id: self.request._id, action: "decline", reason: "test", by: "admin" });
  assert.equal(await crystalsOf(owner), ownerBefore);

  //a super coins seller typing their own seller ID: it waits in their own Received list, accept gives them seller Balance coins
  await crystal.credit({ userId: seller._id, crystals: 5000, type: "admin", requestId: rid() });
  const sellerSelf = await crystal.transfer({ userId: seller._id, toId: seller.uniqueId, channel: "seller", crystals: 5000, requestId: rid() });
  assert.deepEqual([sellerSelf.self, sellerSelf.pendingSeller, await crystalsOf(seller)], [true, true, 0]);
  const mine = (await crystal.sellerRequests({ sellerId: seller._id })).records.find((x) => x.status === "pending");
  assert.equal(mine.isSelf, true);
  assert.equal((await crystal.sellerAccept({ sellerId: seller._id, id: sellerSelf.request._id })).coins, 5000);

  //Official Withdraw with a billing message
  await assert.rejects(crystal.withdraw({ userId: me._id, crystals: 48000, billing: "  ", requestId: rid() }), /payment information/);
  const wd = await crystal.withdraw({ userId: me._id, crystals: 48000, billing: "UPI: me@upi\nName: Me", requestId: rid() });
  assert.deepEqual([wd.request.paymentMethod, wd.request.paymentDetails["Billing message"]], ["Billing message", "UPI: me@upi\nName: Me"]);
  await crystal.handleWithdraw({ id: wd.request._id, action: "pay", by: "admin" });

  //withdraw opens on a day of the month set by the admin
  await updateConfig({ crystalWithdrawFromDay: 28 });
  const today = new Date(Date.now() + 5.5 * 3600 * 1000).getUTCDate();
  if (today < 28) await assert.rejects(crystal.withdraw({ userId: me._id, crystals: 48000, billing: "UPI: me@upi", requestId: rid() }), /from the 28th/);
  assert.equal((await crystal.wallet(me._id)).canWithdrawToday, today >= 28);
  await updateConfig({ crystalWithdrawFromDay: 1 });
});

test("Withdraw needs an agency: blocked without one, open after joining or creating one; including sellers and regardless of the old admin switch", async () => {
  clearCache();
  await updateConfig({ withdrawNeedsAgency: true, crystalWithdrawFromDay: 1 });
  const loner = await user("no-agency");
  await crystal.credit({ userId: loner._id, crystals: 200000, type: "admin", requestId: rid() });
  const seller = await user("gate-seller", { displayRoles: ["super_coin_seller"] });
  await CoinSeller.create({ userId: seller._id, name: "Gate Shop", type: "super" });

  //no agency: the profile hides Withdraw, the wallet says why, transfers and official withdraws are refused
  assert.deepEqual(await crystal.withdrawAccess(loner._id), { allowed: false, reason: "Join or create an agency to withdraw." });
  const w = await crystal.wallet(loner._id);
  assert.equal(w.withdrawAllowed, false);
  assert.match(w.withdrawBlockedReason, /agency/);
  await assert.rejects(crystal.transfer({ userId: loner._id, toId: seller.uniqueId, channel: "seller", crystals: 5000, requestId: rid() }), /Join or create an agency/);
  await assert.rejects(crystal.withdraw({ userId: loner._id, crystals: 48000, billing: "UPI x@y", requestId: rid() }), /Join or create an agency/);
  const social = require("../util/social.service");
  assert.equal((await social.profile({ viewerId: loner._id, userId: loner._id })).showWithdraw, false);
  assert.equal(await crystalsOf(loner), 200000, "nothing was taken");

  //coin sellers also need an agency
  assert.equal((await crystal.withdrawAccess(seller._id)).allowed, false);

  //joined an agency (guild member): open
  const fam = await Family.create({ familyId: "GATE1", name: "Gate guild", ownerId: seller._id });
  await User.updateOne({ _id: loner._id }, { $set: { familyId: fam._id } });
  assert.equal((await crystal.withdrawAccess(loner._id)).allowed, true);
  assert.equal((await social.profile({ viewerId: loner._id, userId: loner._id })).showWithdraw, true);
  await crystal.transfer({ userId: loner._id, toId: seller.uniqueId, channel: "seller", crystals: 5000, requestId: rid() });

  //created an agency (owner): open
  const founder = await user("founder");
  const own = await Family.create({ familyId: "GATE2", name: "Founder guild", ownerId: founder._id });
  await User.updateOne({ _id: founder._id }, { $set: { familyId: own._id } });
  assert.equal((await crystal.withdrawAccess(founder._id)).allowed, true);

  //a disbanded agency no longer counts
  await Family.updateOne({ _id: own._id }, { $set: { isDisbanded: true } });
  assert.equal((await crystal.withdrawAccess(founder._id)).allowed, false);

  //the old admin switch cannot bypass the agency requirement
  clearCache();
  await salary.saveSettings({ withdrawNeedsAgency: "false" });
  assert.equal((await salary.settings()).withdrawNeedsAgency, true);
  assert.equal((await crystal.withdrawAccess(founder._id)).allowed, false);
  await salary.saveSettings({ withdrawNeedsAgency: true });
  clearCache();
});

test("Withdraw screen: this month's salary for the host, the agency owner and the BD", async () => {
  const a = await agencyWithHost("voice");
  const today = salary.monthKey();
  const days = Array.from({ length: 25 }, (_, i) => ({ userId: a.hostUser._id, day: `${today}-${String(i + 1).padStart(2, "0")}`, minutes: 150 }));
  await HostTime.insertMany(days);
  await History.create({ uniqueId: `g${++g}`, type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: a.owner._id, receiverUserId: a.hostUser._id, userCoin: 45000, createdAt: new Date() });

  const host = await salary.estimate(a.hostUser._id);
  assert.equal(host.month, today);
  assert.deepEqual(host.roles.map((r) => [r.role, r.level, r.income, r.usd, r.crystals, r.paidBySalary]), [["host", 2, 45000, 3.4, Math.round(3.4 * 4800), false]]);
  //the host's chart salary is not paid again (gift crystals came 1:1), so nothing is due at month end
  assert.deepEqual([host.salaryPaysHost, host.totalUsd, host.totalCrystals], [false, 0, 0]);
  assert.deepEqual([host.roles[0].next.level, host.roles[0].next.coinsNeeded, host.roles[0].next.usd], [3, 35000, 6.8]);

  const owner = await salary.estimate(a.owner._id);
  assert.deepEqual(owner.roles.map((r) => [r.role, r.hosts, r.qualified, r.usd]), [["agency", 1, 1, 0.6]]);
  const bd = await salary.estimate(a.bd._id);
  assert.deepEqual(bd.roles.map((r) => [r.role, r.hosts, r.usd, r.crystals]), [["bd", 1, 0.3, Math.round(0.3 * 4800)]]);
  assert.equal(bd.totalCrystals, Math.round(0.3 * 4800));

  const nobody = await salary.estimate((await user("plain"))._id);
  assert.deepEqual([nobody.roles.length, nobody.totalUsd], [0, 0]);
});
