//Invite & earn, coin sellers, Weekly Star, special IDs and party-room extras against a throwaway local database.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const emitted = [];
global.io = { in: () => ({ emit: (event, data) => emitted.push({ event, data }) }), to: () => ({ emit() {} }) };
global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_FEATURES || "mongodb://127.0.0.1:27017/dreamlive_features_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const History = require("../models/history.model");
const Gift = require("../models/gift.model");
const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const Referral = require("../models/referral.model");
const StarWeekResult = require("../models/starWeekResult.model");
const LuckyBag = require("../models/luckyBag.model");
const VoiceRoom = require("../models/voiceRoom.model");
const VoiceRoomMember = require("../models/voiceRoomMember.model");
const RoyalConfig = require("../models/royalConfig.model");
const referral = require("../util/referral.service");
const seller = require("../util/seller.service");
const star = require("../util/weeklyStar.service");
const store = require("../util/store.service");
const extras = require("../util/roomExtras.service");
const { weekRange } = require("../util/cpRank.service");
const { clearCache: clearConfig } = require("../util/royalConfig");
const { HISTORY_TYPE } = require("../types/constant");

const DAY = 24 * 3600 * 1000;
let n = 0;
const user = (name, extra = {}) => User.create({ name, uniqueId: String(10000000 + ++n), firebaseUid: `${name}-${n}`, coin: 0, ...extra });
const coinsOf = async (u) => (await User.findById(u._id).select("coin tradeCoins sellerCoins rechargedCoins").lean());

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), History.init(), Referral.init(), StarWeekResult.init(), Inventory.init(), RoyalConfig.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test.beforeEach(() => {
  clearConfig();
  star.clearCache();
});

test("referral: inviter earns once, own code and old accounts are refused", async () => {
  const inviter = await user("Inviter");
  const fresh = await user("Fresh");
  const old = await user("Old");
  await User.collection.updateOne({ _id: old._id }, { $set: { createdAt: new Date(Date.now() - 30 * DAY) } });

  await assert.rejects(referral.apply({ userId: fresh._id, code: fresh.uniqueId }), /own code/);
  await assert.rejects(referral.apply({ userId: old._id, code: inviter.uniqueId }), /within 7 days/);

  const r = await referral.apply({ userId: fresh._id, code: inviter.uniqueId });
  assert.equal(r.coins, 1000);
  await assert.rejects(referral.apply({ userId: fresh._id, code: inviter.uniqueId }), /already used/);
  assert.equal((await coinsOf(inviter)).coin, 1000);

  const s = await referral.summary(inviter._id);
  assert.equal(s.invitedCount, 1);
  assert.equal(s.earnedCoins, 1000);
  assert.equal(s.invited[0].user.name, "Fresh");
  assert.equal((await referral.summary(fresh._id)).canApply, false);
});

test("coin seller: sales come from Balance + Trade Account as one pool, exact and idempotent", async () => {
  //a Supplier has no Trade Account; a Super supplier sells from it
  const supplier = await user("Supplier", { tradeCoins: 500, displayRoles: ["coin_seller"] });
  await assert.rejects(seller.transfer({ userId: supplier._id, targetId: (await user("B0")).uniqueId, amount: 10, source: "trade", requestId: "s0" }), /Not enough coins in your Balance./);
  const normal = await user("Seller", { coin: 500, tradeCoins: 500, displayRoles: ["super_coin_seller"] });
  const superSeller = await user("Super", { coin: 0, tradeCoins: 0, displayRoles: ["super_coin_seller"] });
  const buyer = await user("Buyer");
  const nobody = await user("Nobody", { coin: 100 });

  await assert.rejects(seller.transfer({ userId: nobody._id, targetId: buyer.uniqueId, amount: 10, requestId: "x1" }), /Only coin sellers/);
  await assert.rejects(seller.transfer({ userId: normal._id, targetId: buyer.uniqueId, amount: 501, requestId: "x3" }), /Trade Account/);

  const first = await seller.transfer({ userId: normal._id, targetId: buyer.uniqueId, amount: 200, requestId: "t1" });
  const again = await seller.transfer({ userId: normal._id, targetId: buyer.uniqueId, amount: 200, requestId: "t1" });
  assert.equal(first.tradeCoins, 300);
  assert.equal(again.duplicate, true);
  //Balance + Trade Account are one pool (never the personal wallet): an empty Balance sells from the Trade Account
  const fromTrade = await seller.transfer({ userId: normal._id, targetId: buyer.uniqueId, amount: 50, source: "balance", requestId: "t2" });
  assert.deepEqual([fromTrade.source, fromTrade.tradeCoins, fromTrade.sellerCoins], ["trade", 250, 0]);
  await seller.adjustAccount({ userId: normal._id, amount: 100, account: "balance", note: "top up" });
  await seller.transfer({ userId: normal._id, targetId: buyer.uniqueId, amount: 50, source: "balance", requestId: "t3" });
  //more than the chosen account holds: the rest comes from the other one
  const split = await seller.transfer({ userId: normal._id, targetId: buyer.uniqueId, amount: 100, source: "balance", requestId: "t3b" });
  assert.deepEqual([split.source, split.taken.balance, split.taken.trade], ["both", 50, 50]);
  await assert.rejects(seller.transfer({ userId: normal._id, targetId: buyer.uniqueId, amount: 201, source: "trade", requestId: "t3c" }), /Not enough coins in your Trade Account [+] Balance/);
  const after = await User.findById(normal._id).select("coin tradeCoins sellerCoins").lean();
  assert.deepEqual([after.coin, after.tradeCoins, after.sellerCoins], [500, 200, 0]);
  //a normal user gets gold coins in the wallet, counted as a recharge
  assert.deepEqual([(await coinsOf(buyer)).coin, (await coinsOf(buyer)).sellerCoins, (await coinsOf(buyer)).rechargedCoins], [400, 0, 400]);
  //only accounts that hold coins are offered
  assert.deepEqual((await seller.info(normal._id)).sources.map((s) => s.key), ["balance", "trade"]);
  const r = await seller.rechargeBalance({ userId: normal._id, coins: 470000, price: 100, paymentGateway: "Razorpay" });
  assert.equal(r.sellerCoins, 470000);
  assert.equal((await seller.records({ userId: normal._id, type: "recharge" }))[0].kind, "Recharge Online");
  await assert.rejects(seller.rechargeBalance({ userId: nobody._id, coins: 10 }), /Only active coin sellers/);

  await assert.rejects(seller.adjustTrade({ userId: nobody._id, amount: 100 }), /not a coin seller/);
  await seller.adjustTrade({ userId: superSeller._id, amount: 1000, note: "top up" });
  //two taps at once with different ids: only what the trade account holds can leave it
  const results = await Promise.allSettled([
    seller.transfer({ userId: superSeller._id, targetId: buyer.uniqueId, amount: 700, source: "trade", requestId: "s1" }),
    seller.transfer({ userId: superSeller._id, targetId: buyer.uniqueId, amount: 700, source: "trade", requestId: "s2" }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await coinsOf(superSeller)).tradeCoins, 300);
  assert.deepEqual([(await coinsOf(buyer)).coin, (await coinsOf(buyer)).sellerCoins], [1100, 0]);

  const out = await seller.records({ userId: superSeller._id, type: "out" });
  assert.equal(out.length, 1);
  assert.equal(out[0].source, "trade");
  assert.equal((await seller.info(superSeller._id)).last24h.coins, 700);
  //another coin seller gets the coins in their seller Balance
  const shop = await user("OtherShop", { displayRoles: ["coin_seller"] });
  const toShop = await seller.transfer({ userId: superSeller._id, targetId: shop.uniqueId, amount: 100, source: "trade", requestId: "s3" });
  assert.equal(toShop.to, "seller_balance");
  assert.deepEqual([(await coinsOf(shop)).coin || 0, (await coinsOf(shop)).sellerCoins], [0, 100]);
});

test("seller recharges own ID: coins leave Balance / Trade Account and land in the wallet (gold coins)", async () => {
  const me = await user("SelfTransfer", { coin: 75, sellerCoins: 100, tradeCoins: 500, displayRoles: ["super_coin_seller"] });
  const first = await seller.transfer({ userId: me._id, targetId: me.uniqueId, amount: 200, source: "trade", requestId: "self-trade" });
  assert.deepEqual([first.self, first.to, first.coin, first.sellerCoins, first.tradeCoins], [true, "wallet", 275, 100, 300]);
  assert.equal((await seller.transfer({ userId: me._id, targetId: me.uniqueId, amount: 200, source: "trade", requestId: "self-trade" })).duplicate, true);
  const second = await seller.transfer({ userId: me._id, targetId: me.uniqueId, amount: 100, source: "balance", requestId: "self-balance" });
  assert.deepEqual([second.coin, second.sellerCoins, second.tradeCoins], [375, 0, 300]);
  await assert.rejects(seller.transfer({ userId: me._id, targetId: me.uniqueId, amount: 301, source: "trade", requestId: "self-short" }), /Not enough coins/);
  const after = await coinsOf(me);
  //not a recharge and not a sale
  assert.deepEqual([after.coin, after.sellerCoins, after.tradeCoins, after.rechargedCoins || 0], [375, 0, 300, 0]);
  const social = require("../util/social.service");
  let listed = (await social.usersWithRole("coin_seller")).find((u) => String(u._id) === String(me._id));
  assert.deepEqual([listed.sellerBalance, listed.sellerWeekCoins, listed.sellerTotalCoins, listed.sellerTransferCount], [300, 0, 0, 0]);
  const buyer = await user("ListBuyer");
  await seller.transfer({ userId: me._id, targetId: buyer.uniqueId, amount: 50, source: "trade", requestId: "list-sale" });
  listed = (await social.usersWithRole("coin_seller")).find((u) => String(u._id) === String(me._id));
  assert.deepEqual([listed.sellerBalance, listed.sellerWeekCoins, listed.sellerTotalCoins, listed.sellerTransferCount], [250, 50, 50, 1]);
});

test("reseller licence: issued by Dream ID with stock, paused and resumed", async () => {
  const UserRole = require("../models/userRole.model");
  const AuditLog = require("../models/auditLog.model");
  await Promise.all([UserRole.init(), AuditLog.init()]);
  const actor = { type: "admin", id: new mongoose.Types.ObjectId(), email: "admin@test" };
  const agent = await user("Agent");
  const buyer = await user("Buyer2");
  await assert.rejects(seller.register({ actor, uniqueId: "nope", initialStock: 10 }), /No user/);
  const row = await seller.register({ actor, uniqueId: agent.uniqueId, type: "super", name: "Dubai Fast Pay", parentAgency: "Royal Falcon", whatsapp: "+971501234567", discountRate: 15, commissionRate: 7, initialStock: 500000 });
  assert.equal(row.tradeCoins, 500000);
  assert.equal(row.name, "Dubai Fast Pay");
  assert.ok((await User.findById(agent._id).lean()).displayRoles.includes("super_coin_seller"));
  await assert.rejects(seller.register({ actor, uniqueId: agent.uniqueId }), /already has a seller licence/);
  //a super supplier sees both accounts, also the empty Balance
  assert.deepEqual((await seller.info(agent._id)).sources.map((s) => `${s.key}:${s.coins}`), ["balance:0", "trade:500000"]);
  //an account the admin switches off disappears and cannot be used
  await seller.updateLicence({ actor, id: row._id, fields: { tradeEnabled: false } });
  assert.deepEqual((await seller.info(agent._id)).sources.map((s) => s.key), ["balance"]);
  await assert.rejects(seller.transfer({ userId: agent._id, targetId: buyer.uniqueId, amount: 10, source: "trade", requestId: "off1" }), /Not enough coins in your Balance./);
  await seller.updateLicence({ actor, id: row._id, fields: { tradeEnabled: true } });

  //sells from the stock it was given
  await seller.transfer({ userId: agent._id, targetId: buyer.uniqueId, amount: 1000, source: "trade", requestId: "lic1" });
  assert.equal((await coinsOf(agent)).tradeCoins, 499000);
  assert.deepEqual([(await coinsOf(buyer)).coin, (await coinsOf(buyer)).sellerCoins], [1000, 0]);

  //paused: no role, no selling; resumed as super
  await seller.updateLicence({ actor, id: row._id, fields: { isActive: false } });
  assert.equal((await User.findById(agent._id).lean()).displayRoles.includes("coin_seller"), false);
  await assert.rejects(seller.transfer({ userId: agent._id, targetId: buyer.uniqueId, amount: 10, source: "trade", requestId: "lic2" }), /Only coin sellers/);
  const back = await seller.updateLicence({ actor, id: row._id, fields: { isActive: true, type: "super" } });
  assert.equal(back.type, "super");
  const roles = (await User.findById(agent._id).lean()).displayRoles;
  assert.ok(roles.includes("super_coin_seller") && !roles.includes("coin_seller"));
  assert.ok((await seller.adminList({ search: agent.uniqueId })).some((r) => r.name === "Dubai Fast Pay"));
});

test("coin seller: total of switched-on accounts, admin coin reset, own WhatsApp, role-only seller toggled", async () => {
  const actor = { type: "admin", id: new mongoose.Types.ObjectId(), email: "admin@test" };
  const agent = await user("Mixer");
  const row = await seller.register({ actor, uniqueId: agent.uniqueId, type: "super", initialStock: 300, initialBalance: 200 });
  assert.equal((await seller.info(agent._id)).totalCoins, 500);
  assert.equal(row.totalCoins, 500);
  //as a Supplier the app shows the Balance only
  await seller.updateLicence({ actor, id: row._id, fields: { type: "normal" } });
  const asSupplier = await seller.info(agent._id);
  assert.deepEqual([asSupplier.totalCoins, asSupplier.tradeEnabled, asSupplier.sources.map((x) => x.key)], [200, false, ["balance"]]);
  assert.equal((await seller.adminList({ search: agent.uniqueId }))[0].totalCoins, 200);
  await seller.updateLicence({ actor, id: row._id, fields: { type: "super" } });
  assert.deepEqual((await seller.info(agent._id)).sources.map((x) => x.key), ["balance", "trade"]);
  //Trade Account switched off: only the Balance counts
  await seller.updateLicence({ actor, id: row._id, fields: { tradeEnabled: false } });
  const info = await seller.info(agent._id);
  assert.equal(info.totalCoins, 200);
  assert.equal(info.tradeEnabled, false);
  await seller.updateLicence({ actor, id: row._id, fields: { tradeEnabled: true } });

  //reset one account, then everything; each clear is logged
  const r1 = await seller.resetAccount({ userId: agent._id, account: "trade" });
  assert.deepEqual(r1.cleared, { trade: 300 });
  assert.equal(r1.sellerCoins, 200);
  const r2 = await seller.resetAccount({ userId: agent._id, account: "all", note: "audit" });
  assert.deepEqual(r2.cleared, { balance: 200, trade: 0 });
  assert.equal((await seller.info(agent._id)).totalCoins, 0);
  const logs = await History.find({ userId: agent._id, userCoin: { $lt: 0 } }).lean();
  assert.deepEqual(logs.map((h) => h.userCoin).sort((a, b) => a - b), [-300, -200]);
  const plain = await user("NotSeller");
  await assert.rejects(seller.resetAccount({ userId: plain._id }), /not a coin seller/);

  //the seller sets the WhatsApp buyers see
  await assert.rejects(seller.setWhatsapp({ userId: agent._id, whatsapp: "call me" }), /valid WhatsApp/);
  assert.equal((await seller.setWhatsapp({ userId: agent._id, whatsapp: "+923001112223" })).whatsapp, "+923001112223");
  assert.equal((await seller.info(agent._id)).whatsapp, "+923001112223");
  await assert.rejects(seller.setWhatsapp({ userId: plain._id, whatsapp: "+923001112223" }), /Only coin sellers/);

  //delete: coins cleared and logged, role and licence gone, no longer in the admin list
  const CoinSeller = require("../models/coinSeller.model");
  const gone = await user("Gone");
  await seller.register({ actor, uniqueId: gone.uniqueId, initialStock: 70, initialBalance: 30 });
  const del = await seller.removeSeller({ actor, userId: gone._id });
  assert.deepEqual(del.cleared, { balance: 30, trade: 70 });
  const after = await User.findById(gone._id).lean();
  assert.deepEqual([after.tradeCoins, after.sellerCoins, after.displayRoles.includes("coin_seller")], [0, 0, false]);
  assert.equal(await CoinSeller.countDocuments({ userId: gone._id }), 0);
  assert.equal((await seller.adminList({ search: gone.uniqueId })).length, 0);
  await assert.rejects(seller.removeSeller({ actor, userId: gone._id }), /not a coin seller/);
  //can be registered again later
  assert.ok((await seller.register({ actor, uniqueId: gone.uniqueId }))._id);

  //a seller holding only the role gets a licence when the admin toggles it by userId
  const old = await user("RoleOnly");
  await require("../util/role.service").grantRole({ actor, user: old, role: "coin_seller" });
  assert.ok((await User.findById(old._id).lean()).displayRoles.includes("coin_seller"));
  const off = await seller.updateLicence({ actor, userId: old._id, fields: { isActive: false } });
  assert.equal(off.isActive, false);
  assert.ok(off._id);
  assert.equal((await User.findById(old._id).lean()).displayRoles.includes("coin_seller"), false);
});

test("special ID: one owner at a time, shown as the user's ID once equipped", async () => {
  const item = await StoreItem.create({ category: "special_id", name: "888888", price: 100, durationDays: 30 });
  const rich = await user("Rich", { coin: 1000 });
  const other = await user("Other", { coin: 1000 });
  const bought = await store.purchase({ userId: rich._id, itemId: item._id, requestId: "sp1" });
  assert.equal(bought.duplicate, false);
  await assert.rejects(store.purchase({ userId: other._id, itemId: item._id, requestId: "sp2" }), /already belongs/);

  const inv = await Inventory.findOne({ userId: rich._id, itemId: item._id }).lean();
  await store.setEquipped({ userId: rich._id, inventoryId: inv._id, equip: true });
  assert.equal((await User.findById(rich._id).lean()).specialId, "888888");
  const list = await store.listItems({ category: "special_id" });
  assert.equal(list.find((i) => i.name === "888888").isTaken, true);
  //the special ID works as an invite code / transfer target too
  const fresh = await user("Fresh2");
  await referral.apply({ userId: fresh._id, code: "888888" });
  assert.equal((await coinsOf(rich)).coin, 1900);
});

test("weekly star: lists count only the week's star gifts; settling pays the top 3 once", async () => {
  const [g1, g2, g3] = await Gift.create([{ coin: 10 }, { coin: 900 }, { coin: 50 }]);
  await RoyalConfig.updateOne({}, { $set: { starGiftIds: [g1._id, g2._id] } }, { upsert: true });
  clearConfig();
  await star.ensureDefaults();
  const [s1, s2, r1] = await Promise.all([user("S1"), user("S2"), user("R1")]);
  const { start } = weekRange();
  const lastWeek = new Date(start.getTime() - 3 * DAY);
  const send = (from, gift, count, createdAt = new Date()) =>
    History.create({ uniqueId: `SH-${++n}`, type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: from._id, receiverUserId: r1._id, giftId: gift._id, giftCount: count, userCoin: gift.coin * count, date: "", createdAt });
  await Promise.all([send(s1, g1, 5), send(s2, g2, 2), send(s2, g3, 99), send(s1, g1, 7, lastWeek)]);

  const board = await star.board({ tab: "this" });
  assert.equal(board.gifts.length, 2);
  assert.deepEqual(board.supporters.map((r) => [r.user.name, r.score]), [["S1", 5], ["S2", 2]]);
  assert.deepEqual(board.charm.map((r) => [r.user.name, r.score]), [["R1", 7]]);
  assert.equal((await star.board({ tab: "reward" })).rewards.giving[0].coins, 30000);

  //the week before the feature existed is skipped
  assert.equal((await star.settleLastWeek()).skipped, true);
  //once the week is known it pays exactly once
  await StarWeekResult.create({ weekStart: new Date(start.getTime() - 7 * DAY), weekEnd: start, giftIds: [g1._id] });
  const settled = await star.settleLastWeek();
  assert.equal(settled.alreadySettled, false);
  assert.equal((await star.settleLastWeek()).alreadySettled, true);
  assert.equal((await coinsOf(s1)).coin, 30000);
  assert.equal((await coinsOf(r1)).coin, 30000);
});

test("lucky bag: shares add up, one grab per person, leftovers go back", async () => {
  const shares = extras.split(1000, 7);
  assert.equal(shares.length, 7);
  assert.equal(shares.reduce((s, x) => s + x, 0), 1000);
  assert.ok(shares.every((x) => x >= 1));

  const owner = await user("BagOwner", { coin: 5000 });
  const room = await VoiceRoom.create({ roomId: "7000001", ownerId: owner._id, channel: "bag-room", seats: [] });
  const guests = await Promise.all([1, 2, 3].map((i) => user(`G${i}`)));
  const outsider = await user("Outsider");
  await VoiceRoomMember.create([owner, ...guests].map((u, i) => ({ roomId: room._id, userId: u._id, agoraUid: 100 + i })));

  await assert.rejects(extras.sendLuckyBag({ roomId: room._id, userId: owner._id, total: 50, count: 2, requestId: "b0" }), /100 to/);
  const sent = await extras.sendLuckyBag({ roomId: room._id, userId: owner._id, total: 1000, count: 2, requestId: "b1" });
  assert.equal(sent.coin, 4000);
  assert.ok(emitted.some((e) => e.event === "voiceRoomLuckyBag"));

  await assert.rejects(extras.grabLuckyBag({ bagId: sent.bagId, userId: outsider._id }), /Join the room/);
  const grabs = await Promise.allSettled(guests.map((g) => extras.grabLuckyBag({ bagId: sent.bagId, userId: g._id })));
  const ok = grabs.filter((g) => g.status === "fulfilled");
  assert.equal(ok.length, 2);
  assert.equal(ok.reduce((s, g) => s + g.value.coins, 0), 1000);
  await assert.rejects(extras.grabLuckyBag({ bagId: sent.bagId, userId: ok.length && guests[grabs.indexOf(ok[0])]._id }), /already opened/);

  //an unopened bag returns everything to the sender after it expires
  const second = await extras.sendLuckyBag({ roomId: room._id, userId: owner._id, total: 300, count: 3, requestId: "b2" });
  await extras.grabLuckyBag({ bagId: second.bagId, userId: guests[0]._id });
  await LuckyBag.updateOne({ _id: second.bagId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  const leftover = (await LuckyBag.findById(second.bagId).lean()).amounts.reduce((s, x) => s + x, 0);
  await extras.refundExpiredBags();
  await extras.refundExpiredBags();
  assert.equal((await coinsOf(owner)).coin, 3700 + leftover);
});

test("room games: results come from the server and stay in range", () => {
  for (let i = 0; i < 50; i++) {
    const dice = extras.playGame({ game: "dice" }).result;
    assert.ok(dice >= 1 && dice <= 6);
    const num = extras.playGame({ game: "number" }).result;
    assert.ok(num >= 0 && num <= 99);
    const rps = extras.playGame({ game: "rps", pick: "rock" });
    assert.equal(rps.result, "rock");
    assert.equal(rps.outcome, rps.house === "rock" ? "draw" : rps.house === "scissors" ? "win" : "lose");
  }
  assert.throws(() => extras.playGame({ game: "ludo" }), /Unknown game/);
});

test("mic PK: gifts to either side raise its score", async () => {
  const [o, a, b] = await Promise.all([user("PkO"), user("PkA"), user("PkB")]);
  const room = await VoiceRoom.create({
    roomId: "7000002",
    ownerId: o._id,
    channel: "pk-room",
    seats: [
      { index: 0, userId: a._id, agoraUid: 1 },
      { index: 1, userId: b._id, agoraUid: 2 },
      { index: 2, userId: null },
    ],
  });
  await assert.rejects(extras.startPk({ room, aUserId: a._id, bUserId: o._id }), /on a mic/);
  await extras.startPk({ room, aUserId: a._id, bUserId: b._id, minutes: 1 });
  await extras.addPkScore(room._id, a._id, 300);
  await extras.addPkScore(room._id, b._id, 100);
  const pk = extras.pkState(await VoiceRoom.findById(room._id).lean());
  assert.deepEqual([pk.aScore, pk.bScore], [300, 100]);
  await extras.finishPk(room._id);
  const end = emitted.find((e) => e.event === "voiceRoomPkEnd");
  assert.equal(end.data.winner, String(a._id));
  assert.equal(extras.pkState(await VoiceRoom.findById(room._id).lean()), null);
});

test("direct messages: follow to write, replies allowed, live delivery, unread and read", async () => {
  const UserFollow = require("../models/userFollow.model");
  const DirectMessage = require("../models/directMessage.model");
  const DmThread = require("../models/dmThread.model");
  const dm = require("../util/dm.service");
  await Promise.all([DirectMessage.init(), DmThread.init(), UserFollow.init()]);
  const [a, b] = await Promise.all([user("DmA"), user("DmB")]);

  await assert.rejects(dm.send({ senderId: a._id, receiverId: b._id, text: "hi" }), /Follow this user/);
  await UserFollow.create({ followerId: a._id, followingId: b._id });
  assert.deepEqual(await dm.relation(a._id, b._id), { isFollowing: true, followsMe: false, isSeller: false, canMessage: true });
  assert.equal((await dm.relation(b._id, a._id)).canMessage, false);

  emitted.length = 0;
  const first = await dm.send({ senderId: a._id, receiverId: b._id, text: "  hello  ", clientId: "c1" });
  assert.equal(first.message.text, "hello");
  assert.ok(emitted.some((e) => e.event === "dmMessage"));
  assert.equal((await dm.send({ senderId: a._id, receiverId: b._id, text: "hello", clientId: "c1" })).duplicate, true);

  //b does not follow a, but may answer
  assert.equal((await dm.relation(b._id, a._id)).canMessage, true);
  await dm.send({ senderId: b._id, receiverId: a._id, text: "hey!" });
  await dm.send({ senderId: a._id, receiverId: b._id, text: "how are you" });

  const inboxB = await dm.threads({ me: b._id });
  assert.equal(inboxB.unread, 2);
  assert.equal(inboxB.threads[0].lastText, "how are you");
  const h = await dm.history({ me: b._id, other: a._id });
  assert.deepEqual(h.messages.map((m) => m.text), ["how are you", "hey!", "hello"]);
  assert.equal((await dm.markRead({ me: b._id, other: a._id })).read, 2);
  assert.equal((await dm.threads({ me: b._id })).unread, 0);
  await assert.rejects(dm.send({ senderId: a._id, receiverId: a._id, text: "me" }), /yourself/);
});

test("direct messages: a photo alone or with text; only our stored pictures are accepted", async () => {
  const UserFollow = require("../models/userFollow.model");
  const dm = require("../util/dm.service");
  const { cleanChatImage } = require("../util/chatImage");
  const [a, b] = await Promise.all([user("PicA"), user("PicB")]);
  await UserFollow.create({ followerId: a._id, followingId: b._id });

  assert.equal(cleanChatImage("storage\\1734.jpg"), "storage/1734.jpg");
  for (const bad of ["https://evil.example/x.jpg", "storage/../setting.js", "storage/a.svga", "uploads/a.png"]) assert.equal(cleanChatImage(bad), "");

  const pic = await dm.send({ senderId: a._id, receiverId: b._id, image: "storage/1734000.jpg", clientId: "p1" });
  assert.equal(pic.message.image, "storage/1734000.jpg");
  assert.equal(pic.message.text, "");
  assert.equal((await dm.threads({ me: b._id })).threads[0].lastText, "📷 Photo");
  const both = await dm.send({ senderId: a._id, receiverId: b._id, text: "look", image: "storage/1734001.png" });
  assert.deepEqual([both.message.text, both.message.image], ["look", "storage/1734001.png"]);
  assert.equal((await dm.threads({ me: b._id })).threads[0].lastText, "look");
  await assert.rejects(dm.send({ senderId: a._id, receiverId: b._id, image: "https://evil.example/x.jpg" }), /cannot be sent/);
  await assert.rejects(dm.send({ senderId: a._id, receiverId: b._id, text: "  " }), /Write a message/);
  assert.deepEqual((await dm.history({ me: b._id, other: a._id })).messages.map((m) => m.image), ["storage/1734001.png", "storage/1734000.jpg"]);
});

test("agency application: validated, one open at a time, decided once; seller list shows WhatsApp", async () => {
  const bd = require("../util/bd.service");
  const social = require("../util/social.service");
  const CoinSeller = require("../models/coinSeller.model");
  const u = await user("AgencyBoss");
  await assert.rejects(bd.applyAgency({ userId: u._id, body: { agencyName: "Royal Falcon", ownerName: "Ali", whatsapp: "abc", country: "UAE" } }), /WhatsApp/);
  const app = await bd.applyAgency({ userId: u._id, body: { agencyName: "Royal Falcon", ownerName: "Ali", whatsapp: "+971 50 1234567", country: "UAE", expectedHosts: 20 } });
  await assert.rejects(bd.applyAgency({ userId: u._id, body: { agencyName: "X", ownerName: "Y", whatsapp: "+911234567890", country: "IN" } }), /already under review/);
  assert.equal((await bd.listAgencyApplications({ status: "pending" })).data.some((a) => String(a._id) === String(app._id)), true);
  await bd.decideAgencyApplication({ id: app._id, approve: true, note: "" });
  await assert.rejects(bd.decideAgencyApplication({ id: app._id, approve: false }), /already decided/);
  assert.equal((await bd.myAgencyApplications(u._id))[0].status, "approved");

  const s = await user("ListSeller", { displayRoles: ["super_coin_seller"] });
  await CoinSeller.create({ userId: s._id, name: "Fast Pay", whatsapp: "+923001112223", type: "super" });
  const row = (await social.usersWithRole("coin_seller")).find((r) => String(r._id) === String(s._id));
  assert.equal(row.sellerWhatsapp, "+923001112223");
  const inList = async () => (await social.usersWithRole("coin_seller")).some((r) => String(r._id) === String(s._id));
  //taken off the list by the admin: still a seller, just not listed
  await CoinSeller.updateOne({ userId: s._id }, { $set: { listed: false } });
  assert.equal(await inList(), false);
  await CoinSeller.updateOne({ userId: s._id }, { $set: { listed: true } });
  assert.equal(await inList(), true);
  await CoinSeller.updateOne({ userId: s._id }, { $set: { isActive: false } });
  assert.equal(await inList(), false);
});

test("BD Center: a BD opens an agency with owner + members; the record shows income and salaries", async () => {
  const bd = require("../util/bd.service");
  const Agency = require("../models/agency.model");
  const Host = require("../models/host.model");
  global.settingJSON = { minCoinsToConvert: 100, currency: { symbol: "$" } };
  const theBd = await user("TheBd", { displayRoles: ["bd"] });
  const notBd = await user("NotBd");
  const owner = await user("FamOwner");
  const m = await Promise.all([1, 2, 3, 4].map((i) => user(`Mem${i}`)));
  const host = await Host.create({ name: "H", userId: m[0]._id, status: 2 });

  const base = { ownerId: owner.uniqueId, ownerNickname: "Royal Family", whatsapp: "+923001234567", familyType: "live" };
  //the BD picks Audio or Live, as when a user creates an agency
  await assert.rejects(bd.createAgencyByBd({ bdUserId: theBd._id, ...base, familyType: "", memberIds: m.map((u) => u.uniqueId) }), /Audio or Live/);
  await assert.rejects(bd.createAgencyByBd({ bdUserId: notBd._id, ...base, memberIds: m.map((u) => u.uniqueId) }), /Only BDs/);
  await assert.rejects(bd.createAgencyByBd({ bdUserId: theBd._id, ...base, memberIds: [m[0].uniqueId, m[1].uniqueId] }), /at least 3/);
  await assert.rejects(bd.createAgencyByBd({ bdUserId: theBd._id, ...base, memberIds: `${m[0].uniqueId}\n${m[1].uniqueId}\n99999999` }), /not found: 99999999/);

  const r = await bd.createAgencyByBd({ bdUserId: theBd._id, ...base, memberIds: m.map((u) => u.uniqueId).join("\n") });
  assert.equal(r.members, 4);
  const agency = await Agency.findById(r.agency._id).lean();
  assert.equal(String(agency.bdUserId), String(theBd._id));
  assert.equal(String((await Host.findById(host._id).lean()).agencyId), String(agency._id));
  //the agency has its Family page with the owner and all members
  const Family = require("../models/family.model");
  const fam = await Family.findById(r.family._id).lean();
  assert.equal(String(fam.agencyId), String(agency._id));
  assert.equal(fam.memberCount, 5);
  assert.equal(fam.familyType, "live");
  assert.equal(String((await User.findById(m[2]._id).lean()).familyId), String(fam._id));
  await assert.rejects(bd.createAgencyByBd({ bdUserId: theBd._id, ...base, memberIds: m.map((u) => u.uniqueId) }), /already in an agency|already owns an agency/);
  //a member already in a family stays out of the new page but joins the agency
  const owner2 = await user("FamOwner2");
  const extra = await Promise.all([1, 2, 3].map((i) => user(`Mem2${i}`)));
  await require("../models/familyMember.model").create({ familyId: fam._id, userId: extra[0]._id, role: "member" });
  const r2 = await bd.createAgencyByBd({ bdUserId: theBd._id, ownerId: owner2.uniqueId, ownerNickname: "Second", whatsapp: "+923001234568", familyType: "voice", memberIds: extra.map((u) => u.uniqueId) });
  assert.equal((await Family.findById(r2.family._id).lean()).familyType, "voice");
  assert.deepEqual(r2.skipped, [extra[0].uniqueId]);
  assert.equal((await Family.findById(r2.family._id).lean()).memberCount, 3);

  await History.create({ uniqueId: "BDH-1", type: 10, userId: m[1]._id, hostId: host._id, agencyId: agency._id, userCoin: 1000, hostCoin: 900, agencyCoin: 200, date: "" });
  const rec = await bd.record({ bdUserId: theBd._id });
  const row = rec.agencies.find((a) => String(a._id) === String(agency._id));
  assert.equal(row.income, 900);
  assert.equal(row.familyType, "live");
  assert.equal(row.members, 4);
  assert.equal(row.agentSalary, 2); //200 coins at 100 coins per $
  assert.equal(rec.totals.newAgencies >= 1, true);
  assert.equal(rec.totals.hosts, 1);
  await assert.rejects(bd.record({ bdUserId: notBd._id }), /Only BDs/);
  global.settingJSON = {};
});

test("account login: password set in the app, verified by Dream ID, locked after repeated mistakes", async () => {
  const pw = require("../util/password.service");
  const u = await user("PwUser", { firebaseUid: "fb-uid-pw" });
  const noPw = await user("NoPw");

  await assert.rejects(pw.verifyLogin({ account: noPw.uniqueId, password: "abc12345" }), /no password yet/);
  await assert.rejects(pw.setPassword({ userId: u._id, newPassword: "short1" + "" }).then(() => pw.setPassword({ userId: u._id, currentPassword: "x", newPassword: "abcdefgh" })), /current password is wrong/);
  assert.equal((await pw.status(u._id)).hasPassword, true);
  //stored only as a hash and never selected by default
  const raw = await User.findById(u._id).lean();
  assert.equal(raw.passwordHash, undefined);
  const withHash = await User.findById(u._id).select("+passwordHash").lean();
  assert.notEqual(withHash.passwordHash, "short1");

  assert.deepEqual(await pw.verifyLogin({ account: u.uniqueId, password: "short1" }), { firebaseUid: "fb-uid-pw" });
  await assert.rejects(pw.setPassword({ userId: u._id, currentPassword: "short1", newPassword: "onlyletters" }), /letters and numbers/);
  await pw.setPassword({ userId: u._id, currentPassword: "short1", newPassword: "newpass99" });
  await assert.rejects(pw.verifyLogin({ account: u.uniqueId, password: "short1" }), /Wrong ID or password/);

  for (let i = 0; i < 4; i++) await assert.rejects(pw.verifyLogin({ account: u.uniqueId, password: "nope" + i }), /Wrong ID or password/);
  //now locked, even with the right password
  await assert.rejects(pw.verifyLogin({ account: u.uniqueId, password: "newpass99" }), /Too many wrong passwords/);
  await assert.rejects(pw.verifyLogin({ account: "00000000", password: "whatever1" }), /Wrong ID or password/);
});

test("account login: the ID as people type it; the admin sets, resets and removes a password", async () => {
  const pw = require("../util/password.service");
  const u = await user("AdminPw", { firebaseUid: "fb-uid-admin-pw" });
  const noUid = await user("NoUid");
  await User.updateOne({ _id: noUid._id }, { $set: { firebaseUid: "" } });
  const special = await user("Idol", { firebaseUid: "fb-uid-idol", specialId: "idol" });

  //no password yet: the message says how to get one
  await assert.rejects(pw.verifyLogin({ account: u.uniqueId, password: "abc12345" }), /no password yet/);
  const before = await pw.adminFind(`ID: ${u.uniqueId}`);
  assert.deepEqual([before.uniqueId, before.hasPassword, before.canLogin], [u.uniqueId, false, true]);

  await assert.rejects(pw.adminSet({ dreamId: u.uniqueId, newPassword: "abc" }), /at least 6/);
  await assert.rejects(pw.adminSet({ dreamId: "nobody", newPassword: "abc12345" }), /No user with this ID/);
  await assert.rejects(pw.adminSet({ dreamId: noUid.uniqueId, newPassword: "abc12345" }), /cannot use password login/);
  const set = await pw.adminSet({ dreamId: ` ${u.uniqueId} `, newPassword: "abc12345" });
  assert.equal(set.hasPassword, true);
  assert.equal(JSON.stringify(set).includes("abc12345"), false); //never sent back

  //the ID typed in different ways
  for (const typed of [u.uniqueId, ` ${u.uniqueId} `, `ID: ${u.uniqueId}`, `id ${u.uniqueId}`]) {
    assert.deepEqual(await pw.verifyLogin({ account: typed, password: "abc12345" }), { firebaseUid: "fb-uid-admin-pw" });
  }
  //a special ID that starts with "id" is not cut
  await pw.adminSet({ dreamId: "idol", newPassword: "star2026" });
  assert.deepEqual(await pw.verifyLogin({ account: "idol", password: "star2026" }), { firebaseUid: "fb-uid-idol" });
  assert.equal((await pw.adminFind("idol")).uniqueId, special.uniqueId);

  //a locked account is unlocked by a reset
  for (let i = 0; i < 5; i++) await assert.rejects(pw.verifyLogin({ account: u.uniqueId, password: "wrong" + i }), /Wrong ID or password/);
  await assert.rejects(pw.verifyLogin({ account: u.uniqueId, password: "abc12345" }), /Too many wrong passwords/);
  await pw.adminSet({ dreamId: u.uniqueId, newPassword: "reset777" });
  assert.deepEqual(await pw.verifyLogin({ account: u.uniqueId, password: "reset777" }), { firebaseUid: "fb-uid-admin-pw" });

  //the user can change it in the app with the admin's password as the current one
  await pw.setPassword({ userId: u._id, currentPassword: "reset777", newPassword: "mine2026" });
  assert.deepEqual(await pw.verifyLogin({ account: u.uniqueId, password: "mine2026" }), { firebaseUid: "fb-uid-admin-pw" });

  //removed: ID login stops
  const cleared = await pw.adminClear({ dreamId: u.uniqueId });
  assert.equal(cleared.hasPassword, false);
  await assert.rejects(pw.verifyLogin({ account: u.uniqueId, password: "mine2026" }), /no password yet/);
});

test("admin BD management: add by Dream ID, switch to leader, list with agencies, remove", async () => {
  const bd = require("../util/bd.service");
  const Agency = require("../models/agency.model");
  const actor = { type: "admin", id: new mongoose.Types.ObjectId(), email: "admin@test" };
  const u = await user("NewBd");
  await assert.rejects(bd.addBd({ actor, uniqueId: "nobody-here" }), /No user/);
  await bd.addBd({ actor, uniqueId: u.uniqueId, role: "bd" });
  assert.ok((await User.findById(u._id).lean()).displayRoles.includes("bd"));
  await bd.addBd({ actor, uniqueId: u.uniqueId, role: "bd_leader" });
  const roles = (await User.findById(u._id).lean()).displayRoles;
  assert.ok(roles.includes("bd_leader") && !roles.includes("bd"));
  await Agency.create({ agencyCode: "AGBD01", name: "BD Agency", bdUserId: u._id });
  const row = (await bd.listBds({ search: u.uniqueId }))[0];
  assert.deepEqual([row.role, row.agencies], ["bd_leader", 1]);
  await bd.removeBd({ actor, userId: u._id });
  assert.equal((await User.findById(u._id).lean()).displayRoles.some((r) => r === "bd" || r === "bd_leader"), false);
  assert.equal(String((await Agency.findOne({ agencyCode: "AGBD01" }).lean()).bdUserId), String(u._id)); //agencies kept
  await assert.rejects(bd.removeBd({ actor, userId: u._id }), /not a BD/);
});

test("coin seller: move coins from the seller Balance / Trade Account to the own wallet, once per request, never below zero", async () => {
  const s = await user("SelfMover", { coin: 50, sellerCoins: 1000, tradeCoins: 400, displayRoles: ["coin_seller"] });
  const nobody = await user("NotSeller", { coin: 10, sellerCoins: 500 });

  await assert.rejects(seller.toWallet({ userId: nobody._id, amount: 10, requestId: "w0" }), /Only coin sellers/);
  await assert.rejects(seller.toWallet({ userId: s._id, amount: 0, requestId: "w1" }), /valid quantity/);
  await assert.rejects(seller.toWallet({ userId: s._id, amount: 1001, requestId: "w2" }), /Not enough coins in your Balance/);
  //a Supplier has no Trade Account: its coins are never used
  await assert.rejects(seller.toWallet({ userId: s._id, amount: 1001, source: "trade", requestId: "w3" }), /Not enough coins in your Balance./);

  const first = await seller.toWallet({ userId: s._id, amount: 300, requestId: "w4" });
  const again = await seller.toWallet({ userId: s._id, amount: 300, requestId: "w4" });
  assert.deepEqual([first.coins, first.coin, first.sellerCoins, first.tradeCoins], [300, 350, 700, 400]);
  assert.equal(again.duplicate, true);
  const fresh = await User.findById(s._id).lean();
  assert.deepEqual([fresh.coin, fresh.sellerCoins, fresh.rechargedCoins || 0], [350, 700, 0], "moved once, not counted as a recharge");

  //not a sale: the sales list and the 24 h total stay empty; the wallet list shows it
  assert.equal((await seller.records({ userId: s._id, type: "out" })).length, 0);
  const moves = await seller.records({ userId: s._id, type: "wallet" });
  assert.deepEqual(moves.map((m) => [m.coins, m.kind, m.source]), [[300, "To my wallet", "balance"]]);
  assert.equal((await seller.info(s._id)).last24h.coins, 0);

  //a super supplier can also move from the Trade Account
  const sup = await user("SuperMover", { coin: 0, tradeCoins: 200, displayRoles: ["super_coin_seller"] });
  const t = await seller.toWallet({ userId: sup._id, amount: 200, source: "trade", requestId: "w5" });
  assert.deepEqual([t.coin, t.tradeCoins], [200, 0]);
  //one pool: more than the Trade Account holds takes the rest from the Balance
  await seller.adjustAccount({ userId: sup._id, amount: 300, account: "balance" });
  await seller.adjustTrade({ userId: sup._id, amount: 100 });
  const both = await seller.toWallet({ userId: sup._id, amount: 250, source: "trade", requestId: "w6" });
  assert.deepEqual([both.source, both.taken.trade, both.taken.balance, both.coin, both.tradeCoins, both.sellerCoins], ["both", 100, 150, 450, 0, 150]);
  assert.equal((await seller.records({ userId: sup._id, type: "wallet" }))[0].source, "both");
});
