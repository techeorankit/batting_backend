//Mall, memberships, medals, social, moments, family and CP — against a throwaway local database.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.io = { in: () => ({ emit() {} }), to: () => ({ emit() {} }) };
global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_ROYAL || "mongodb://127.0.0.1:27017/dreamlive_royal_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const History = require("../models/history.model");
const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const MembershipTier = require("../models/membershipTier.model");
const UserMembership = require("../models/userMembership.model");
const Medal = require("../models/medal.model");
const Moment = require("../models/moment.model");
const Family = require("../models/family.model");
const CpRelation = require("../models/cpRelation.model");

const store = require("../util/store.service");
const membership = require("../util/membership.service");
const medal = require("../util/medal.service");
const social = require("../util/social.service");
const moments = require("../util/moment.service");
const family = require("../util/family.service");
const cp = require("../util/cp.service");
const royalDefaults = require("../util/royalDefaults");
const { updateConfig, clearCache } = require("../util/royalConfig");
const economy = require("../util/economy.service");
const bd = require("../util/bd.service");
const complaint = require("../util/complaint.service");
const push = require("../util/push.service");
const Host = require("../models/host.model");
const Agency = require("../models/agency.model");
const GameSpin = require("../models/gameSpin.model");

let a, b, c;
const balance = async (u) => (await User.findById(u._id).lean()).coin;
const mkUser = (name, coin) => User.create({ name, coin, uniqueId: `${name}-${Math.random()}`, firebaseUid: `${name}-${Math.random()}` });

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([History.init(), Inventory.init(), UserMembership.init(), MembershipTier.init()]);
  [a, b, c] = await Promise.all([mkUser("alice", 10_000_000), mkUser("bob", 1000), mkUser("carol", 0)]);
  clearCache();
  await updateConfig({ familyCreateCoins: 100, cpInviteCoins: 50 });
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

// ───────── Mall ─────────
test("mall: purchase debits once, auto-equips the first item, re-buy extends", async () => {
  const frame = await StoreItem.create({ category: "frame", name: "Golden", price: 1000, durationDays: 7 });
  const before = await balance(a);

  const r1 = await store.purchase({ userId: a._id, itemId: frame._id, requestId: "p1" });
  assert.equal(r1.equipped, true);
  assert.equal(await balance(a), before - 1000);
  assert.equal((await User.findById(a._id).lean()).equipped.frame.name, "Golden");

  const dup = await store.purchase({ userId: a._id, itemId: frame._id, requestId: "p1" });
  assert.equal(dup.duplicate, true);
  assert.equal(await balance(a), before - 1000);

  const r2 = await store.purchase({ userId: a._id, itemId: frame._id, requestId: "p2" });
  const days = (r2.expiresAt - Date.now()) / 86400000;
  assert.ok(days > 13.9 && days < 14.1, `expected ~14 days, got ${days}`);
});

test("mall: insufficient coins, inactive and VIP-only items are refused", async () => {
  const pricey = await StoreItem.create({ category: "vehicle", name: "Yacht", price: 5000, durationDays: 7 });
  await assert.rejects(store.purchase({ userId: b._id, itemId: pricey._id, requestId: "b1" }), /enough coins/);
  assert.equal(await balance(b), 1000);

  const off = await StoreItem.create({ category: "vehicle", name: "Old", price: 1, isActive: false });
  await assert.rejects(store.purchase({ userId: b._id, itemId: off._id, requestId: "b2" }), /not available/);

  const vip = await StoreItem.create({ category: "bubble", name: "VIP bubble", price: 1, vipOnly: true });
  await assert.rejects(store.purchase({ userId: b._id, itemId: vip._id, requestId: "b3" }), /VIP/);
});

test("mall: gifting puts the item in the receiver's bag without equipping it", async () => {
  const car = await StoreItem.create({ category: "vehicle", name: "Lambo", price: 2000, durationDays: 1 });
  const r = await store.purchase({ userId: a._id, itemId: car._id, requestId: "g1", receiverId: c._id });
  assert.equal(r.gifted, true);
  const bag = await store.bag(c._id);
  assert.equal(bag.length, 1);
  assert.equal(bag[0].isEquipped, false);
  await store.setEquipped({ userId: c._id, inventoryId: bag[0]._id, equip: true });
  assert.equal((await User.findById(c._id).lean()).equipped.vehicle.name, "Lambo");
});

test("mall: expired equipped items are removed from the profile", async () => {
  await Inventory.updateMany({ userId: c._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  await store.expireEquipped();
  assert.equal((await User.findById(c._id).lean()).equipped.vehicle.name, "");
});

// ───────── SVIP / Nobility ─────────
test("memberships: defaults seeded once with reference prices", async () => {
  await royalDefaults();
  await royalDefaults();
  const nobles = await MembershipTier.find({ type: "nobility" }).sort({ level: 1 }).lean();
  assert.deepEqual(nobles.map((n) => n.name), ["Earl", "Marquis", "Duke", "King", "Emperor"]);
  assert.equal(nobles[4].price, 8960000);
  assert.equal(await Medal.countDocuments(), 7);
});

test("memberships: buy, renew same level, refuse downgrade, upgrade", async () => {
  const [earl, duke] = await Promise.all([MembershipTier.findOne({ type: "nobility", level: 1 }), MembershipTier.findOne({ type: "nobility", level: 3 })]);
  const r1 = await membership.purchase({ userId: a._id, tierId: earl._id, requestId: "m1" });
  assert.equal((await User.findById(a._id).lean()).nobilityName, "Earl");

  const r2 = await membership.purchase({ userId: a._id, tierId: earl._id, requestId: "m2" });
  assert.ok(r2.expiresAt - r1.expiresAt > 29 * 86400000, "renewal extends from the old expiry");

  await membership.purchase({ userId: a._id, tierId: duke._id, requestId: "m3" });
  assert.equal((await User.findById(a._id).lean()).nobilityLevel, 3);
  await assert.rejects(membership.purchase({ userId: a._id, tierId: earl._id, requestId: "m4" }), /higher/);
});

test("memberships: SVIP daily coins once per day; expiry clears the badge", async () => {
  const svip1 = await MembershipTier.findOne({ type: "svip", level: 1 });
  await membership.purchase({ userId: a._id, tierId: svip1._id, requestId: "s1" });
  const before = await balance(a);
  const claim = await membership.claimDaily({ userId: a._id, type: "svip" });
  assert.equal(claim.reward, 5000);
  assert.equal(await balance(a), before + 5000);
  await assert.rejects(membership.claimDaily({ userId: a._id, type: "svip" }), /Already claimed/);

  await UserMembership.updateOne({ userId: a._id, type: "svip" }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  await membership.expireAll();
  assert.equal((await User.findById(a._id).lean()).svipLevel, 0);
});

// ───────── Medals ─────────
test("medals unlock only when the real counter reaches the threshold", async () => {
  let list = await medal.evaluate(b._id);
  assert.equal(list.find((m) => m.name === "Wealth Level").owned, false);
  await User.updateOne({ _id: b._id }, { $set: { wealth: 10000 } });
  list = await medal.evaluate(b._id);
  const wealth = list.find((m) => m.name === "Wealth Level");
  assert.equal(wealth.owned, true);
  assert.equal(wealth.progress, 10000);
  assert.ok((await medal.wornMedals(b._id)).some((m) => m.name === "Wealth Level"));
});

// ───────── Social ─────────
test("social: follow toggles, friends are mutual follows, visits are counted once per visitor", async () => {
  assert.deepEqual(await social.toggleFollow({ userId: a._id, targetId: b._id }), { following: true });
  assert.equal((await social.counts(a._id)).friends, 0);
  await social.toggleFollow({ userId: b._id, targetId: a._id });
  assert.equal((await social.counts(a._id)).friends, 1);
  assert.deepEqual(await social.toggleFollow({ userId: a._id, targetId: b._id }), { following: false });
  await assert.rejects(social.toggleFollow({ userId: a._id, targetId: a._id }), /yourself/);

  await social.profile({ viewerId: c._id, userId: b._id });
  await social.profile({ viewerId: c._id, userId: b._id });
  const p = await social.profile({ viewerId: b._id, userId: b._id });
  assert.equal(p.stats.visitors, 1);
  assert.equal(p.isSelf, true);
});

// ───────── Moments ─────────
test("moments: like toggles, comments count, only the author deletes, reports auto-hide", async () => {
  const m = await moments.create({ userId: a._id, text: "hello royal court" });
  assert.equal((await moments.toggleLike({ userId: b._id, momentId: m._id })).likeCount, 1);
  assert.equal((await moments.toggleLike({ userId: b._id, momentId: m._id })).likeCount, 0);
  await moments.addComment({ userId: b._id, momentId: m._id, text: "nice" });
  const feed = await moments.feed({ viewerId: b._id });
  assert.equal(feed[0].commentCount, 1);
  assert.equal(feed[0].latestComments[0].text, "nice");

  await assert.rejects(moments.remove({ userId: b._id, momentId: m._id }), /not found/);
  await assert.rejects(moments.create({ userId: a._id, text: "  " }), /Write something/);

  for (let i = 0; i < 5; i++) await moments.report({ momentId: m._id });
  assert.equal((await Moment.findById(m._id).lean()).isHidden, true);
  assert.equal((await moments.feed({ viewerId: b._id })).length, 0);
});

// ───────── Family ─────────
test("family: paid creation, apply + accept, capacity, owner leaving disbands", async () => {
  const before = await balance(a);
  const fam = await family.create({ userId: a._id, name: "Royal Cafe", requestId: "f1" });
  assert.equal(await balance(a), before - 100);
  await assert.rejects(family.create({ userId: a._id, name: "Second", requestId: "f2" }), /Leave your current agency/);

  const app = await family.apply({ userId: b._id, familyId: fam._id });
  await assert.rejects(family.decide({ userId: c._id, applicationId: app._id, accept: true }), /owner or admins/);
  await family.decide({ userId: a._id, applicationId: app._id, accept: true });
  assert.equal((await Family.findById(fam._id).lean()).memberCount, 2);
  assert.equal(String((await User.findById(b._id).lean()).familyId), String(fam._id));

  await Family.updateOne({ _id: fam._id }, { $set: { maxMembers: 2 } });
  await assert.rejects(family.apply({ userId: c._id, familyId: fam._id }), /full/);

  const out = await family.leave({ userId: a._id });
  assert.equal(out.disbanded, true);
  assert.equal((await User.findById(b._id).lean()).familyId, null);
});

// ───────── CP ─────────
test("cp: invite costs coins, accept pairs both users, other invites are cancelled, gifts add points", async () => {
  await User.updateOne({ _id: c._id }, { $set: { coin: 1000 } });
  const inv = await cp.invite({ userId: b._id, targetId: c._id, requestId: "c1" });
  const other = await cp.invite({ userId: a._id, targetId: c._id, requestId: "c2" });
  assert.equal(await balance(b), 1000 - 50);

  await cp.respond({ userId: c._id, relationId: inv._id, accept: true });
  assert.equal(String((await User.findById(b._id).lean()).cpPartnerId), String(c._id));
  assert.equal((await CpRelation.findById(other._id).lean()).status, "cancelled");
  await assert.rejects(cp.invite({ userId: a._id, targetId: b._id, requestId: "c3" }), /already has a CP/);

  await cp.addPoints(c._id, b._id, 300);
  assert.equal((await cp.mine(b._id)).active.points, 300);
  await cp.end({ userId: c._id });
  assert.equal((await User.findById(b._id).lean()).cpPartnerId, null);
});

// ───────── Controller response shape ─────────
test("controllers return {status, message, data} and turn business errors into status:false", async () => {
  const C = require("../controllers/client/royal.controller");
  const call = (handler, req) =>
    new Promise((resolve) => {
      const res = { headersSent: false, status() { return this; }, json(body) { resolve(body); } };
      handler({ query: {}, body: {}, ...req, user: { userId: a._id } }, res);
    });

  const items = await call(C.storeItems, { query: { category: "frame" } });
  assert.equal(items.status, true);
  assert.ok(Array.isArray(items.data));

  const bad = await call(C.storePurchase, { body: { itemId: "nope", requestId: "x" } });
  assert.deepEqual(bad, { status: false, message: "Invalid item." });

  const prof = await call(C.socialProfile, { query: {} });
  assert.equal(prof.status, true);
  assert.equal(prof.data.isSelf, true);
  assert.equal(prof.data.user.name, "alice");
});

// ───────── Stage 4: perks, exchange, wheel, complaints, BD, push ─────────
test("perks: active plans turn privilege labels into enforceable keys, removed on expiry", async () => {
  const king = await MembershipTier.findOne({ type: "nobility", level: 5 });
  const user = await mkUser("noble", 10_000_000);
  await membership.purchase({ userId: user._id, tierId: king._id, requestId: "k1" });
  const perks = (await User.findById(user._id).lean()).perks;
  for (const p of ["mic_wave", "anti_ban", "anti_blacklist", "nameplate", "top_list", "mini_card", "animated_avatar"]) assert.ok(perks.includes(p), `missing ${p}`);
  await UserMembership.updateMany({ userId: user._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  await membership.expireAll();
  assert.deepEqual((await User.findById(user._id).lean()).perks, []);
});

test("exchange: minimum enforced, diamonds debited once, coins credited, retry refunds", async () => {
  await updateConfig({ coinsPerDiamond: 2, minExchangeDiamonds: 100 });
  const user = await mkUser("dia", 0);
  await User.updateOne({ _id: user._id }, { $set: { diamonds: 500 } });
  await assert.rejects(economy.exchange({ userId: user._id, diamonds: 50, requestId: "e0" }), /Minimum/);
  const r = await economy.exchange({ userId: user._id, diamonds: 300, requestId: "e1" });
  assert.equal(r.coinsReceived, 600);
  const dup = await economy.exchange({ userId: user._id, diamonds: 300, requestId: "e1" });
  assert.equal(dup.duplicate, true);
  const after = await User.findById(user._id).lean();
  assert.equal(after.diamonds, 200);
  assert.equal(after.coin, 600);
  await assert.rejects(economy.exchange({ userId: user._id, diamonds: 300, requestId: "e2" }), /enough diamonds/);
});

test("lucky wheel: daily limit, prize credited server-side, weights respected", async () => {
  await updateConfig({ wheelEnabled: true, wheelDailySpins: 2, wheelPrizes: [{ label: "50", coins: 50, weight: 1 }, { label: "none", coins: 0, weight: 0 }] });
  const user = await mkUser("spinner", 0);
  const s1 = await economy.spin({ userId: user._id });
  assert.equal(s1.coins, 50);
  assert.equal(s1.spinsLeft, 1);
  await economy.spin({ userId: user._id });
  await assert.rejects(economy.spin({ userId: user._id }), /No spins left/);
  assert.equal((await User.findById(user._id).lean()).coin, 100);
  assert.equal((await GameSpin.findOne({ userId: user._id }).lean()).spins, 2);
  for (let i = 0; i < 50; i++) assert.equal(economy.pickPrize([{ weight: 0 }, { weight: 3 }]), 1);
});

test("voice gifts give diamonds to non-host receivers", async () => {
  await updateConfig({ giftDiamondPercent: 30 });
  const svc = require("../util/voiceRoom.service");
  const Gift = require("../models/gift.model");
  const VoiceRoom = require("../models/voiceRoom.model");
  const VoiceRoomMember = require("../models/voiceRoomMember.model");
  const [s, r] = await Promise.all([mkUser("gs", 10000), mkUser("gr", 0)]);
  const gift = await Gift.create({ title: "Rose", coin: 1000, isDelete: false });
  const room = await VoiceRoom.create({ roomId: "7777777", ownerId: s._id, name: "x", seatCount: 8, seats: svc.emptySeats(8), channel: "voice_7777777" });
  await VoiceRoomMember.create([{ roomId: room._id, userId: s._id, agoraUid: 1 }, { roomId: room._id, userId: r._id, agoraUid: 2 }]);
  await svc.sendGift({ room, senderId: s._id, receiverId: r._id, giftId: gift._id, giftCount: 1, requestId: "vg1" });
  assert.equal((await User.findById(r._id).lean()).diamonds, 300);
});

test("host complaints: validated, one open complaint per host, listed for the user", async () => {
  const hostUser = await mkUser("hostuser", 0);
  await Host.create({ userId: hostUser._id, name: "Host One", uniqueId: "H-1", status: 2 });
  await assert.rejects(complaint.fileComplaint({ userId: b._id, hostUniqueId: "H-1", category: "Nope", details: "long enough text" }), /complaint type/);
  await assert.rejects(complaint.fileComplaint({ userId: b._id, hostUniqueId: "H-404", category: "Fake profile", details: "long enough text" }), /No host/);
  await complaint.fileComplaint({ userId: b._id, hostUniqueId: "H-1", category: "Fake profile", details: "photos are not real" });
  await assert.rejects(complaint.fileComplaint({ userId: b._id, hostUniqueId: "H-1", category: "Other", details: "second complaint here" }), /already have an open/);
  const mine = await complaint.myComplaints(b._id);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].host.name, "Host One");
  assert.equal(mine[0].status, "pending");
});

test("BD centre: only BDs added by the admin; applying from the app is closed; BD sees assigned agencies with hosts", async () => {
  const user = await mkUser("bdguy", 0);
  const before = await bd.centre(user._id);
  assert.deepEqual([before.isBd, before.canApply], [false, false]);
  await assert.rejects(bd.apply({ userId: user._id, contact: "+91 99999 00000" }), /added by the admin/);

  //the admin adds the BD (BD Management)

  await User.updateOne({ _id: user._id }, { $set: { displayRoles: ["bd"] } });
  const agency = await Agency.create({ name: "KGF Agency", agencyCode: "KGF1", bdUserId: user._id });
  await Host.create({ userId: (await mkUser("h2", 0))._id, agencyId: agency._id, uniqueId: "H-2", status: 2 });
  const view = await bd.centre(user._id);
  assert.equal(view.isBd, true);
  assert.equal(view.totals.agencies, 1);
  assert.equal(view.totals.hosts, 1);
  await assert.rejects(bd.assignAgency({ agencyId: agency._id, bdUserId: b._id }), /not a BD/);
});

test("push never throws, even without a token or Firebase", async () => {
  await User.updateOne({ _id: c._id }, { $set: { fcmToken: "fcm_token_unavailable" } });
  assert.equal(await push.notifyUser(c._id, { title: "t", body: "b", type: "X" }), false);
  assert.equal(await push.notifyUser(null, { title: "t", body: "b", type: "X" }), false);
});
