const storeSvc = require("../../util/store.service");
const membershipSvc = require("../../util/membership.service");
const medalSvc = require("../../util/medal.service");
const socialSvc = require("../../util/social.service");
const momentSvc = require("../../util/moment.service");
const familySvc = require("../../util/family.service");
const cpSvc = require("../../util/cp.service");
const cpRankSvc = require("../../util/cpRank.service");
const referralSvc = require("../../util/referral.service");
const sellerSvc = require("../../util/seller.service");
const starSvc = require("../../util/weeklyStar.service");
const dmSvc = require("../../util/dm.service");
const Announcement = require("../../models/announcement.model");
const Banner = require("../../models/banner.model");
const economySvc = require("../../util/economy.service");
const bdSvc = require("../../util/bd.service");
const complaintSvc = require("../../util/complaint.service");
const { getConfig } = require("../../util/royalConfig");
const { deleteFile } = require("../../util/deletefile");

//removes files uploaded with a request that then failed
const removeUploads = (req) => {
  const list = Array.isArray(req.files) ? req.files : Object.values(req.files || {}).flat();
  if (req.file) list.push(req.file);
  list.forEach((f) => deleteFile(f));
};

const KNOWN_ERRORS = [economySvc.EconomyError, bdSvc.BdError, complaintSvc.ComplaintError, storeSvc.StoreError, membershipSvc.MembershipError, medalSvc.MedalError, socialSvc.SocialError, momentSvc.MomentError, familySvc.FamilyError, cpSvc.CpError, cpRankSvc.CpRankError, referralSvc.ReferralError, sellerSvc.SellerError, starSvc.StarError, dmSvc.DmError];

const page = (q) => ({ start: Math.max(1, parseInt(q.start) || 1), limit: Math.min(50, Math.max(1, parseInt(q.limit) || 20)) });

//wraps a handler: business errors become { status:false, message }, others are logged as 500
const handle = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req, res);
    if (res.headersSent) return;
    return res.status(200).json({ status: true, message: "Success", ...(data && data.__message ? { message: data.__message } : {}), data: data && data.__message ? data.data : data });
  } catch (error) {
    removeUploads(req);
    if (KNOWN_ERRORS.some((E) => error instanceof E)) return res.status(200).json({ status: false, message: error.message });
    console.error(`royal.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

const me = (req) => req.user.userId;
const filePath = (f) => (f ? f.path.replace(/\\/g, "/") : "");

// ───────── Mall / Bag ─────────
exports.storeItems = handle("storeItems", (req) => storeSvc.listItems({ category: req.query.category }));
exports.storePurchase = handle("storePurchase", async (req) => {
  const r = await storeSvc.purchase({ userId: me(req), itemId: req.body?.itemId, requestId: req.body?.requestId, receiverId: req.body?.receiverId });
  return { __message: r.duplicate ? "Already processed." : r.gifted ? "Gift sent!" : "Purchased!", data: r };
});
exports.storeBag = handle("storeBag", (req) => storeSvc.bag(me(req)));
exports.storeEquip = handle("storeEquip", (req) => storeSvc.setEquipped({ userId: me(req), inventoryId: req.body?.inventoryId, equip: req.body?.equip !== false }));

// ───────── SVIP / Nobility ─────────
exports.membershipTiers = handle("membershipTiers", (req) => membershipSvc.tiers(req.query.type === "nobility" ? "nobility" : "svip"));
exports.membershipMine = handle("membershipMine", (req) => membershipSvc.myMemberships(me(req)));
exports.membershipPurchase = handle("membershipPurchase", async (req) => {
  const r = await membershipSvc.purchase({ userId: me(req), tierId: req.body?.tierId, requestId: req.body?.requestId });
  return { __message: r.duplicate ? "Already processed." : `${r.name} activated!`, data: r };
});
exports.membershipClaimDaily = handle("membershipClaimDaily", async (req) => {
  const r = await membershipSvc.claimDaily({ userId: me(req), type: req.body?.type === "nobility" ? "nobility" : "svip" });
  return { __message: `You received ${r.reward} coins.`, data: r };
});

// ───────── Medals ─────────
exports.medalMine = handle("medalMine", (req) => medalSvc.evaluate(me(req)));
exports.medalWear = handle("medalWear", (req) => medalSvc.setWorn({ userId: me(req), medalId: req.body?.medalId, worn: req.body?.worn !== false }));

// ───────── Social / profile ─────────
exports.socialProfile = handle("socialProfile", (req) => socialSvc.profile({ viewerId: me(req), userId: req.query.userId || me(req) }));
exports.socialStats = handle("socialStats", (req) => socialSvc.counts(me(req)));
exports.socialFollow = handle("socialFollow", (req) => socialSvc.toggleFollow({ userId: me(req), targetId: req.body?.targetId }));
exports.socialFind = handle("socialFind", (req) => socialSvc.findByUniqueId(req.query.uniqueId));
exports.socialRoleUsers = handle("socialRoleUsers", (req) => socialSvc.usersWithRole(req.query.role));
exports.socialList = handle("socialList", (req) => socialSvc.list({ userId: req.query.userId || me(req), type: req.query.type, ...page(req.query) }));

// ───────── Moments ─────────
exports.momentFeed = handle("momentFeed", (req) => momentSvc.feed({ viewerId: me(req), scope: req.query.scope, userId: req.query.userId, ...page(req.query) }));
exports.momentCreate = handle("momentCreate", (req) => momentSvc.create({ userId: me(req), text: req.body?.text, images: (req.files || []).map(filePath) }));
exports.momentLike = handle("momentLike", (req) => momentSvc.toggleLike({ userId: me(req), momentId: req.body?.momentId }));
exports.momentComment = handle("momentComment", (req) => momentSvc.addComment({ userId: me(req), momentId: req.body?.momentId, text: req.body?.text, replyToUserId: req.body?.replyToUserId }));
exports.momentComments = handle("momentComments", (req) => momentSvc.comments({ momentId: req.query.momentId, ...page(req.query) }));
exports.momentDelete = handle("momentDelete", async (req) => {
  const m = await momentSvc.remove({ userId: me(req), momentId: req.query.momentId });
  (m.images || []).forEach((path) => deleteFile(path));
  return { __message: "Post deleted.", data: null };
});
exports.momentReport = handle("momentReport", async (req) => {
  await momentSvc.report({ momentId: req.body?.momentId });
  return { __message: "Thanks, we will review this post.", data: null };
});

// ───────── Family ─────────
exports.familyList = handle("familyList", (req) => familySvc.list({ tab: req.query.tab, search: req.query.search, ...page(req.query) }));
exports.familyDetail = handle("familyDetail", (req) => familySvc.detail({ familyId: req.query.familyId, viewerId: me(req) }));
exports.familyMine = handle("familyMine", async (req) => {
  const m = await familySvc.membershipOf(me(req));
  return m ? familySvc.detail({ familyId: m.familyId, viewerId: me(req) }) : null;
});
exports.familyCreate = handle("familyCreate", (req) =>
  familySvc.create({ userId: me(req), name: req.body?.name, announcement: req.body?.announcement, image: filePath(req.file), requestId: req.body?.requestId, familyType: req.body?.familyType }),
);
exports.familyApply = handle("familyApply", async (req) => {
  await familySvc.apply({ userId: me(req), familyId: req.body?.familyId });
  return { __message: "Application sent.", data: null };
});
exports.familyApplications = handle("familyApplications", (req) => familySvc.applications({ userId: me(req), familyId: req.query.familyId }));
exports.familyDecide = handle("familyDecide", (req) => familySvc.decide({ userId: me(req), applicationId: req.body?.applicationId, accept: req.body?.accept === true }));
exports.familyLeave = handle("familyLeave", (req) => familySvc.leave({ userId: me(req) }));
exports.familyKick = handle("familyKick", (req) => familySvc.kick({ userId: me(req), memberUserId: req.body?.userId }));
exports.familySetAdmin = handle("familySetAdmin", (req) => familySvc.setAdmin({ userId: me(req), memberUserId: req.body?.userId, isAdmin: req.body?.isAdmin === true }));
exports.familyUpdate = handle("familyUpdate", (req) => familySvc.update({ userId: me(req), name: req.body?.name, announcement: req.body?.announcement, image: filePath(req.file), familyType: req.body?.familyType }));
exports.familyMyData = handle("familyMyData", (req) => familySvc.myData({ familyId: req.query.familyId, viewerId: me(req) }));
exports.familyReport = handle("familyReport", (req) => familySvc.report({ familyId: req.query.familyId, viewerId: me(req), from: req.query.from, to: req.query.to }));
exports.familyStars = handle("familyStars", (req) => familySvc.starRanking(req.query.familyId, 100));
exports.familyRecords = handle("familyRecords", (req) => familySvc.records({ familyId: req.query.familyId, ...page(req.query) }));
exports.familyRules = handle("familyRules", async () => ({ rules: await familySvc.rules() }));
exports.familyLevels = handle("familyLevels", async () => (await require("../../util/familyLevel.service").levels()).map((l) => ({ _id: l._id, name: l.name, exp: l.exp, maxMembers: l.maxMembers, badge: l.badge || "", color: l.color || "" })));

// ───────── Official notices ─────────
exports.announcements = handle("announcements", (req) => {
  const category = String(req.query.category || "");
  const filter = { isActive: true };
  if (["notice", "service", "agency"].includes(category)) filter.category = category;
  return Announcement.find(filter).sort({ sort: 1, createdAt: -1 }).limit(50).lean();
});

// ───────── App banners ─────────
exports.banners = handle("banners", (req) => {
  const placement = Banner.BANNER_PLACEMENTS.includes(req.query.placement) ? req.query.placement : "party";
  //switched on and inside its dates (no end date = no expiry)
  return Banner.find(Banner.liveFilter(placement)).sort({ sort: 1, createdAt: -1 }).limit(10).select("title image link").lean();
});

// ───────── App navigation (bottom bar and top header bar) ─────────
exports.appNav = handle("appNav", () => require("../../util/appNav.service").appConfig());

// ───────── Exchange (diamonds → coins) ─────────
exports.exchangeInfo = handle("exchangeInfo", (req) => economySvc.exchangeInfo(me(req)));
exports.exchange = handle("exchange", async (req) => {
  const r = await economySvc.exchange({ userId: me(req), diamonds: req.body?.diamonds, requestId: req.body?.requestId });
  return { __message: r.duplicate ? "Already processed." : `You received ${r.coinsReceived} coins.`, data: r };
});

// ───────── Lucky wheel ─────────
exports.wheelInfo = handle("wheelInfo", (req) => economySvc.wheelInfo(me(req)));
exports.wheelSpin = handle("wheelSpin", (req) => economySvc.spin({ userId: me(req) }));

// ───────── BD centre ─────────
exports.bdCentre = handle("bdCentre", (req) => bdSvc.centre(me(req)));
exports.bdApply = handle("bdApply", async (req) => {
  await bdSvc.apply({ userId: me(req), contact: req.body?.contact, message: req.body?.message });
  return { __message: "Application sent. Our team will contact you.", data: null };
});

// ───────── Host complaint ─────────
exports.complaintCategories = handle("complaintCategories", () => complaintSvc.CATEGORIES);
exports.complaintFile = handle("complaintFile", async (req) => {
  await complaintSvc.fileComplaint({ userId: me(req), hostUniqueId: req.body?.hostUniqueId, category: req.body?.category, details: req.body?.details, evidenceImage: filePath(req.file) });
  return { __message: "Complaint submitted. We will review it soon.", data: null };
});
exports.complaintMine = handle("complaintMine", (req) => complaintSvc.myComplaints(me(req)));

// ───────── Owner contact ─────────
exports.ownerContact = handle("ownerContact", async () => {
  const cfg = await getConfig();
  return { whatsapp: cfg.ownerWhatsapp, email: cfg.ownerEmail, telegram: cfg.ownerTelegram, note: cfg.ownerNote };
});

// ───────── CP ─────────
exports.cpMine = handle("cpMine", (req) => cpSvc.mine(me(req)));
exports.cpInvite = handle("cpInvite", async (req) => {
  await cpSvc.invite({ userId: me(req), targetId: req.body?.targetId, requestId: req.body?.requestId });
  return { __message: "CP invitation sent.", data: null };
});
exports.cpRespond = handle("cpRespond", (req) => cpSvc.respond({ userId: me(req), relationId: req.body?.relationId, accept: req.body?.accept === true }));
exports.cpEnd = handle("cpEnd", async (req) => {
  await cpSvc.end({ userId: me(req) });
  return { __message: "CP ended.", data: null };
});
exports.cpRanking = handle("cpRanking", () => cpSvc.ranking(20));

//CP Rank screen: ?tab=week|cumulative|history|bless
exports.cpRank = handle("cpRank", (req) => cpRankSvc.board({ tab: String(req.query.tab || "week"), limit: req.query.limit }));

// ───────── Invite & earn ─────────
exports.referral = handle("referral", (req) => referralSvc.summary(me(req)));
exports.referralApply = handle("referralApply", async (req) => {
  const r = await referralSvc.apply({ userId: me(req), code: req.body?.code });
  return { __message: `Invite code applied. ${r.inviter.name || "Your friend"} got ${r.coins} coins!`, data: r };
});

// ───────── Coin seller ─────────
exports.sellerInfo = handle("sellerInfo", (req) => sellerSvc.info(me(req)));
exports.sellerTransfer = handle("sellerTransfer", async (req) => {
  const b = req.body || {};
  const r = await sellerSvc.transfer({ userId: me(req), targetId: b.targetId, amount: b.amount, source: b.source === "balance" ? "balance" : "trade", requestId: b.requestId, note: b.note });
  const where = r.self ? "your wallet" : r.to === "seller_balance" ? `${r.target?.name || "the seller"}'s seller Balance` : `${r.target?.name || "the user"}'s wallet`;
  return { __message: r.duplicate ? "Already processed." : `${r.coins} coins sent to ${where}.`, data: r };
});
exports.sellerToWallet = handle("sellerToWallet", async (req) => {
  const b = req.body || {};
  const r = await sellerSvc.toWallet({ userId: me(req), amount: b.amount, source: b.source === "trade" ? "trade" : "balance", requestId: b.requestId });
  return { __message: r.duplicate ? "Already processed." : `${r.coins} coins moved to your wallet.`, data: r };
});
exports.sellerWhatsapp = handle("sellerWhatsapp", async (req) => ({ __message: "WhatsApp saved.", data: await sellerSvc.setWhatsapp({ userId: me(req), whatsapp: req.body?.whatsapp }) }));
exports.sellerRecords = handle("sellerRecords", (req) => sellerSvc.records({ userId: me(req), type: ["in", "recharge", "wallet"].includes(req.query.type) ? req.query.type : "out", ...page(req.query) }));

// ───────── Weekly Star ─────────
exports.weeklyStar = handle("weeklyStar", (req) => starSvc.board({ tab: String(req.query.tab || "this") }));

// ───────── User-to-user chat ─────────
exports.socialRelation = handle("socialRelation", (req) => dmSvc.relation(me(req), req.query.userId));
exports.dmThreads = handle("dmThreads", (req) => dmSvc.threads({ me: me(req) }));
exports.dmHistory = handle("dmHistory", (req) => dmSvc.history({ me: me(req), other: req.query.userId, before: req.query.before }));
//REST fallback when the socket is down (same rules and de-duplication as the socket event)
exports.dmSend = handle("dmSend", (req) => dmSvc.send({ senderId: me(req), receiverId: req.body?.toUserId, text: req.body?.text, image: req.body?.image, clientId: req.body?.clientId }));
//a photo for a chat (user-to-user or voice room): stored first, then sent as { image: path }
exports.chatImage = handle("chatImage", (req) => {
  if (!req.file) throw new dmSvc.DmError("Choose a photo to send.");
  return { image: filePath(req.file) };
});
exports.dmRead = handle("dmRead", (req) => dmSvc.markRead({ me: me(req), other: req.body?.userId }));

// ───────── Agency application (BD Centre) ─────────
exports.agencyApply = handle("agencyApply", async (req) => {
  const app = await bdSvc.applyAgency({ userId: me(req), body: req.body || {}, logo: filePath(req.file) });
  return { __message: "Application sent! Our team will review it soon.", data: app };
});
exports.agencyApplications = handle("agencyApplications", (req) => bdSvc.myAgencyApplications(me(req)));

// ───────── BD Record / BD Center ─────────
exports.bdRecord = handle("bdRecord", (req) => bdSvc.record({ bdUserId: me(req), from: req.query.from, to: req.query.to }));
exports.bdCreateAgency = handle("bdCreateAgency", async (req) => {
  const b = req.body || {};
  const r = await bdSvc.createAgencyByBd({ bdUserId: me(req), ownerId: b.ownerId, ownerNickname: b.ownerNickname, memberIds: b.memberIds, whatsapp: b.whatsapp, familyType: b.familyType });
  const skippedNote = r.skipped?.length ? ` Already in another agency, so not added to this one's member list: ${r.skipped.join(", ")}.` : "";
  return { __message: `Agency "${r.agency.name}" created with ${r.members} members.${skippedNote}`, data: r };
});

// ───────── Account & Password ─────────
const passwordSvc = require("../../util/password.service");
exports.accountSecurity = async (req, res) => {
  try {
    return res.status(200).json({ status: true, message: "Success", data: await passwordSvc.status(me(req)) });
  } catch (error) {
    if (error instanceof passwordSvc.PasswordError) return res.status(200).json({ status: false, message: error.message });
    console.error("royal.accountSecurity", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
exports.accountPassword = async (req, res) => {
  try {
    const r = await passwordSvc.setPassword({ userId: me(req), currentPassword: req.body?.currentPassword, newPassword: req.body?.newPassword });
    return res.status(200).json({ status: true, message: "Password saved. You can now log in with your ID and password.", data: r });
  } catch (error) {
    if (error instanceof passwordSvc.PasswordError) return res.status(200).json({ status: false, message: error.message });
    console.error("royal.accountPassword", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
