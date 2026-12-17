//express
const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");

//controller
const C = require("../../controllers/client/royal.controller");

//validate user's access token
const validateUserToken = require("../../middleware/validateUserToken.middleware");

//image uploads (moments, family avatar)
const { safeUpload, handleUpload } = require("../../util/safeUpload");
const images = handleUpload(safeUpload({ maxMb: 8 }).array("images", 9));
const singleImage = handleUpload(safeUpload({ maxMb: 5 }).single("image"));

const guard = [checkAccessWithSecretKey(), validateUserToken];

// Private notification inbox, scoped to the authenticated user.
const notifications = require("../../controllers/client/notification.controller");
route.get("/notifications", ...guard, notifications.list);
route.patch("/notifications/read", ...guard, notifications.markRead);

//Mall / Bag
route.get("/store/items", ...guard, C.storeItems);
route.post("/store/purchase", ...guard, C.storePurchase);
route.get("/store/bag", ...guard, C.storeBag);
route.post("/store/equip", ...guard, C.storeEquip);

//SVIP / Nobility
route.get("/membership/tiers", ...guard, C.membershipTiers);
route.get("/membership/mine", ...guard, C.membershipMine);
route.post("/membership/purchase", ...guard, C.membershipPurchase);
route.post("/membership/claimDaily", ...guard, C.membershipClaimDaily);

//Medals
route.get("/medal/mine", ...guard, C.medalMine);
route.post("/medal/wear", ...guard, C.medalWear);

//Profile / follow / friends / visitors
route.get("/social/profile", ...guard, C.socialProfile);
route.get("/social/stats", ...guard, C.socialStats);
route.post("/social/follow", ...guard, C.socialFollow);
route.get("/social/list", ...guard, C.socialList);
route.get("/social/find", ...guard, C.socialFind);
route.get("/social/roleUsers", ...guard, C.socialRoleUsers);

//Moments
route.get("/moment/feed", ...guard, C.momentFeed);
route.post("/moment/create", ...guard, images, C.momentCreate);
route.post("/moment/like", ...guard, C.momentLike);
route.post("/moment/comment", ...guard, C.momentComment);
route.get("/moment/comments", ...guard, C.momentComments);
route.delete("/moment/delete", ...guard, C.momentDelete);
route.post("/moment/report", ...guard, C.momentReport);

//Family
route.get("/family/list", ...guard, C.familyList);
route.get("/family/detail", ...guard, C.familyDetail);
route.get("/family/mine", ...guard, C.familyMine);
route.post("/family/create", ...guard, singleImage, C.familyCreate);
route.post("/family/apply", ...guard, C.familyApply);
route.get("/family/applications", ...guard, C.familyApplications);
route.post("/family/decide", ...guard, C.familyDecide);
route.post("/family/leave", ...guard, C.familyLeave);
route.post("/family/kick", ...guard, C.familyKick);
route.post("/family/setAdmin", ...guard, C.familySetAdmin);
route.patch("/family/update", ...guard, singleImage, C.familyUpdate);
route.get("/family/myData", ...guard, C.familyMyData);
route.get("/family/report", ...guard, C.familyReport);
route.get("/family/stars", ...guard, C.familyStars);
route.get("/family/records", ...guard, C.familyRecords);
route.get("/family/rules", ...guard, C.familyRules);
route.get("/family/levels", ...guard, C.familyLevels);
//Wealth & Charm level settings (the app works out the levels with them)
route.get("/userLevels", ...guard, async (req, res) => {
  try {
    return res.status(200).json({ status: true, message: "Success", data: await require("../../util/userLevel.service").settings() });
  } catch (error) {
    console.error("userLevels", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
});

//Official notices
route.get("/announcements", ...guard, C.announcements);
route.get("/banners", ...guard, C.banners);
route.get("/appNav", ...guard, C.appNav);

//Exchange, lucky wheel, BD centre, host complaint, owner contact
route.get("/exchange/info", ...guard, C.exchangeInfo);
route.post("/exchange", ...guard, C.exchange);
route.get("/game/wheel", ...guard, C.wheelInfo);
route.post("/game/wheel/spin", ...guard, C.wheelSpin);
route.get("/bd/centre", ...guard, C.bdCentre);
route.post("/bd/apply", ...guard, C.bdApply);
route.post("/bd/agencyApply", ...guard, singleImage, C.agencyApply);
route.get("/bd/record", ...guard, C.bdRecord);
route.post("/bd/createAgency", ...guard, C.bdCreateAgency);
route.get("/bd/agencyApplications", ...guard, C.agencyApplications);
route.get("/complaint/categories", ...guard, C.complaintCategories);
route.post("/complaint", ...guard, singleImage, C.complaintFile);
route.get("/complaint/mine", ...guard, C.complaintMine);
route.get("/contact", ...guard, C.ownerContact);

//CP
route.get("/cp/mine", ...guard, C.cpMine);
route.post("/cp/invite", ...guard, C.cpInvite);
route.post("/cp/respond", ...guard, C.cpRespond);
route.post("/cp/end", ...guard, C.cpEnd);
route.get("/cp/ranking", ...guard, C.cpRanking);
route.get("/cp/rank", ...guard, C.cpRank);

//Invite & earn
route.get("/referral", ...guard, C.referral);
route.post("/referral/apply", ...guard, C.referralApply);

//Coin seller management
route.get("/seller/info", ...guard, C.sellerInfo);
route.post("/seller/transfer", ...guard, C.sellerTransfer);
route.post("/seller/toWallet", ...guard, C.sellerToWallet);
route.get("/seller/records", ...guard, C.sellerRecords);
route.patch("/seller/whatsapp", ...guard, C.sellerWhatsapp);

//User-to-user chat (live delivery over socket.io: dmAuth / dmSend / dmMessage)
route.get("/social/relation", ...guard, C.socialRelation);
route.get("/dm/threads", ...guard, C.dmThreads);
route.get("/dm/history", ...guard, C.dmHistory);
route.post("/dm/send", ...guard, C.dmSend);
route.post("/dm/read", ...guard, C.dmRead);
route.post("/chat/image", ...guard, singleImage, C.chatImage); //photo for a DM or a voice-room chat

//Account & Password (Account login)
route.get("/account/security", ...guard, C.accountSecurity);
route.post("/account/password", ...guard, C.accountPassword);

//Weekly Star
route.get("/star", ...guard, C.weeklyStar);

//Guild Reward (host timing) in party rooms
const GR = require("../../controllers/client/guildReward.controller");
route.get("/guildReward/tasks", ...guard, GR.tasks);
route.post("/guildReward/claim", ...guard, GR.claim);
route.get("/roomReward/tiers", ...guard, GR.roomTiers);
route.get("/roomReward/achievers", ...guard, GR.roomAchievers);
route.post("/roomReward/claim", ...guard, GR.roomClaim);

//My Crystals Coin (salary wallet) and host salary
const SA = require("../../controllers/client/salary.controller");
route.get("/crystal/wallet", ...guard, SA.wallet);
route.get("/crystal/sellers", ...guard, SA.sellers);
route.get("/crystal/seller", ...guard, SA.seller);
route.get("/crystal/agency", ...guard, SA.agency);
route.get("/crystal/logs", ...guard, SA.logs);
route.get("/crystal/withdraws", ...guard, SA.withdraws);
route.post("/crystal/recharge", ...guard, SA.recharge);
route.post("/crystal/transfer", ...guard, SA.transfer);
route.post("/crystal/withdraw", ...guard, SA.withdraw);
//super coins seller: crystal withdraws sent to them (Records → Received), accept (seller Balance coins) or cancel (crystals back)
route.get("/crystal/sellerRequests", ...guard, SA.sellerRequests);
route.post("/crystal/sellerRequests/accept", ...guard, SA.sellerAccept);
route.post("/crystal/sellerRequests/cancel", ...guard, SA.sellerCancel);
route.get("/salary/mine", ...guard, SA.mySalary);
route.get("/salary/policies", ...guard, SA.policies);

module.exports = route;
