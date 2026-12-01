//express
const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");

//controller
const C = require("../../controllers/admin/royal.controller");

const { checkPermission, MODULES } = require("../../middleware/checkPermission.middleware");
const { safeUpload, handleUpload } = require("../../util/safeUpload");

const art = handleUpload(
  safeUpload({ allowAnimation: true, maxMb: 15 }).fields([
    { name: "image", maxCount: 1 },
    { name: "animation", maxCount: 1 },
    { name: "badgeImage", maxCount: 1 },
  ]),
);

const access = checkAccessWithSecretKey();

route.get("/catalogueOptions", access, C.catalogueOptions);

//Mall items
route.get("/storeItem/list", checkPermission(MODULES.MALL), access, C.storeItem.list);
route.post("/storeItem/create", checkPermission(MODULES.MALL), access, art, C.storeItem.create);
route.patch("/storeItem/update", checkPermission(MODULES.MALL), access, art, C.storeItem.update);
route.delete("/storeItem/delete", checkPermission(MODULES.MALL), access, C.storeItem.remove);
route.patch("/storeItem/give", checkPermission(MODULES.MALL), access, C.giveStoreItem);
//Special ID: IDs sold in the Mall, give / take back
const SID = require("../../controllers/admin/specialId.controller");
const mall = [checkPermission(MODULES.MALL), access];
route.get("/specialId/list", ...mall, SID.list);
route.post("/specialId", ...mall, SID.create);
route.patch("/specialId", ...mall, SID.update);
route.delete("/specialId", ...mall, SID.remove);
route.patch("/specialId/give", ...mall, SID.give);
route.patch("/specialId/revoke", ...mall, SID.revoke);

//SVIP / Nobility plans
route.get("/membershipTier/list", checkPermission(MODULES.MEMBERSHIP), access, C.membershipTier.list);
route.post("/membershipTier/create", checkPermission(MODULES.MEMBERSHIP), access, art, C.membershipTier.create);
route.patch("/membershipTier/update", checkPermission(MODULES.MEMBERSHIP), access, art, C.membershipTier.update);
route.delete("/membershipTier/delete", checkPermission(MODULES.MEMBERSHIP), access, C.membershipTier.remove);

//Medals
route.get("/medal/list", checkPermission(MODULES.MEDAL), access, C.medal.list);
route.post("/medal/create", checkPermission(MODULES.MEDAL), access, art, C.medal.create);
route.patch("/medal/update", checkPermission(MODULES.MEDAL), access, art, C.medal.update);
route.delete("/medal/delete", checkPermission(MODULES.MEDAL), access, C.medal.remove);
route.post("/medal/award", checkPermission(MODULES.MEDAL), access, C.awardMedal);
route.post("/medal/revoke", checkPermission(MODULES.MEDAL), access, C.revokeMedal);
//Medal Center: medals per tab, holders, one user's medals, give / take by Dream ID
const MA = require("../../controllers/admin/medalAdmin.controller");
route.get("/medalCenter/medals", checkPermission(MODULES.MEDAL), access, MA.medals);
route.get("/medalCenter/holders", checkPermission(MODULES.MEDAL), access, MA.holders);
route.get("/medalCenter/user", checkPermission(MODULES.MEDAL), access, MA.user);
route.patch("/medalCenter/give", checkPermission(MODULES.MEDAL), access, MA.give);
route.patch("/medalCenter/take", checkPermission(MODULES.MEDAL), access, MA.take);

//Official notices (Messages tab)
//App banners (Party tab carousel)
route.get("/banner/list", checkPermission(MODULES.BANNER), access, C.banner.list);
route.post("/banner/create", checkPermission(MODULES.BANNER), access, art, C.banner.create);
route.patch("/banner/update", checkPermission(MODULES.BANNER), access, art, C.banner.update);
route.delete("/banner/delete", checkPermission(MODULES.BANNER), access, C.banner.remove);

//App navigation: bottom bar and top header bar items, their icons and each bar's look
const navArt = handleUpload(safeUpload({ allowAnimation: true, maxMb: 6 }).fields([{ name: "icon", maxCount: 1 }, { name: "activeIcon", maxCount: 1 }, { name: "backgroundImage", maxCount: 1 }]));
route.get("/appNav/list", checkPermission(MODULES.APP_NAV), access, C.appNav.list);
route.post("/appNav/create", checkPermission(MODULES.APP_NAV), access, navArt, C.appNav.create);
route.patch("/appNav/update", checkPermission(MODULES.APP_NAV), access, navArt, C.appNav.update);
route.delete("/appNav/delete", checkPermission(MODULES.APP_NAV), access, C.appNav.remove);
route.patch("/appNav/reorder", checkPermission(MODULES.APP_NAV), access, C.appNav.reorder);
route.patch("/appNav/style", checkPermission(MODULES.APP_NAV), access, navArt, C.appNav.style);

route.get("/announcement/list", checkPermission(MODULES.ANNOUNCEMENT), access, C.announcement.list);
route.post("/announcement/create", checkPermission(MODULES.ANNOUNCEMENT), access, art, C.announcement.create);
route.patch("/announcement/update", checkPermission(MODULES.ANNOUNCEMENT), access, art, C.announcement.update);
route.delete("/announcement/delete", checkPermission(MODULES.ANNOUNCEMENT), access, C.announcement.remove);

//Moments moderation
route.get("/moment/list", checkPermission(MODULES.MOMENT), access, C.listMoments);
route.patch("/moment/toggleHidden", checkPermission(MODULES.MOMENT), access, C.toggleMomentHidden);
route.delete("/moment/delete", checkPermission(MODULES.MOMENT), access, C.deleteMoment);

//Royal settings (exchange, contact, BD, lucky wheel, costs)
route.get("/settings", checkPermission(MODULES.ROYAL_SETTINGS), access, C.getSettings);
route.patch("/settings", checkPermission(MODULES.ROYAL_SETTINGS), access, C.updateSettings);

//BD
route.get("/bd/applications", checkPermission(MODULES.BD), access, C.listBdApplications);
route.patch("/bd/decide", checkPermission(MODULES.BD), access, C.decideBdApplication);
route.get("/bd/agencies", checkPermission(MODULES.BD), access, C.listAgenciesForBd);
route.patch("/bd/assign", checkPermission(MODULES.BD), access, C.assignAgencyBd);
route.get("/bd/list", checkPermission(MODULES.BD), access, C.listBds);
route.post("/bd/add", checkPermission(MODULES.BD), access, C.addBd);
route.patch("/bd/remove", checkPermission(MODULES.BD), access, C.removeBd);
route.get("/bd/agencyApplications", checkPermission(MODULES.BD), access, C.listAgencyApplications);
route.patch("/bd/agencyDecide", checkPermission(MODULES.BD), access, C.decideAgencyApplication);

//Families
//Guild (agency) pages: information, members, anchor operation record, daily reward record
const G = require("../../controllers/admin/guild.controller");
const guild = [checkPermission(MODULES.FAMILY), access];
route.get("/guild/list", ...guild, G.guilds);
route.post("/guild/create", ...guild, art, G.createGuild);
route.patch("/guild/revise", ...guild, art, G.reviseGuild);
route.delete("/guild/delete", ...guild, G.deleteGuild);
route.patch("/guild/block", ...guild, G.setBlock);
//agency levels, EXP rate, rules, and EXP of one agency
const FL = require("../../controllers/admin/familyLevel.controller");
route.get("/familyLevel/list", ...guild, FL.levels);
route.post("/familyLevel", ...guild, art, FL.createLevel);
route.patch("/familyLevel", ...guild, art, FL.updateLevel);
route.delete("/familyLevel", ...guild, FL.deleteLevel);
route.get("/familyLevel/settings", ...guild, FL.settings);
route.patch("/familyLevel/settings", ...guild, FL.saveSettings);
route.patch("/guild/exp", ...guild, FL.adjustExp);
//Emoji Chatroom: emoji packs of the party-room chat
const EM = require("../../controllers/admin/emoji.controller");
const emoji = [checkPermission(MODULES.VOICE_ROOM), access];
const emojiFiles = handleUpload(safeUpload({ maxMb: 8 }).fields([{ name: "images", maxCount: 50 }, { name: "icon", maxCount: 1 }]));
route.get("/emoji/packs", ...emoji, EM.packs);
route.post("/emoji/pack", ...emoji, emojiFiles, EM.createPack);
route.patch("/emoji/pack", ...emoji, emojiFiles, EM.updatePack);
route.delete("/emoji/pack", ...emoji, EM.deletePack);
route.get("/emoji/list", ...emoji, EM.emojis);
route.post("/emoji/text", ...emoji, EM.addText);
route.post("/emoji/files", ...emoji, emojiFiles, EM.addFiles);
route.patch("/emoji", ...emoji, EM.updateEmoji);
route.patch("/emoji/delete", ...emoji, EM.deleteEmojis);
//Chatroom Theme: party-room backgrounds, the default, and a theme fixed on one room
const RT = require("../../controllers/admin/roomTheme.controller");
const themePic = handleUpload(safeUpload({ maxMb: 8 }).fields([{ name: "image", maxCount: 1 }]));
route.get("/roomTheme/list", ...emoji, RT.library);
route.post("/roomTheme", ...emoji, themePic, RT.addTheme);
route.patch("/roomTheme", ...emoji, themePic, RT.updateTheme);
route.delete("/roomTheme", ...emoji, RT.removeTheme);
route.patch("/roomTheme/default", ...emoji, RT.setDefault);
route.patch("/roomTheme/applyDefault", ...emoji, RT.applyDefaultToAll);
route.get("/roomTheme/rooms", ...emoji, RT.rooms);
route.patch("/roomTheme/room", ...emoji, themePic, RT.setRoom);
route.patch("/roomTheme/room/clear", ...emoji, RT.clearRoom);
//Wealth & Charm levels: curves, badges, Level page text, one user's level
const UL = require("../../controllers/admin/userLevel.controller");
const levels = [checkPermission(MODULES.USER), access];
const levelIcon = handleUpload(safeUpload({ maxMb: 4 }).fields([{ name: "image", maxCount: 1 }]));
route.get("/userLevel/settings", ...levels, UL.settings);
route.patch("/userLevel/settings", ...levels, UL.save);
route.patch("/userLevel/reset", ...levels, UL.reset);
route.post("/userLevel/icon", ...levels, levelIcon, UL.icon);
route.get("/userLevel/user", ...levels, UL.user);
route.get("/userLevel/top", ...levels, UL.top);
route.patch("/userLevel/adjust", ...levels, UL.adjust);
//Official Verify: blue tick of users, rooms and coin sellers
const VF = require("../../controllers/admin/verify.controller");
const verify = [checkPermission(MODULES.VERIFY), access];
route.get("/verify/list", ...verify, VF.list);
route.get("/verify/counts", ...verify, VF.counts);
route.patch("/verify", ...verify, VF.set);
//Ranking rewards: top 3 prizes per board and period
const RR = require("../../controllers/admin/rankReward.controller");
const ranks = [checkPermission(MODULES.MALL), access];
route.get("/rankReward/overview", ...ranks, RR.overview);
route.get("/rankReward", ...ranks, RR.settings);
route.patch("/rankReward", ...ranks, RR.save);
route.get("/rankReward/results", ...ranks, RR.results);
//Account Password: a user's Dream ID + password login (set / reset / remove)
const AP = require("../../controllers/admin/accountPassword.controller");
const accountPw = [checkPermission(MODULES.USER), access];
route.get("/accountPassword", ...accountPw, AP.find);
route.patch("/accountPassword", ...accountPw, AP.set);
route.patch("/accountPassword/clear", ...accountPw, AP.clear);
//Games: settings, odds and reports of the round games
const GA = require("../../controllers/admin/game.controller");
const games = [checkPermission(MODULES.GAMES), access];
const gameImage = handleUpload(safeUpload({ maxMb: 4 }).fields([{ name: "image", maxCount: 1 }]));
route.get("/games", ...games, GA.overview);
route.patch("/games", ...games, GA.save);
route.post("/games/image", ...games, gameImage, GA.image);
route.get("/games/stats", ...games, GA.stats);
route.get("/games/rounds", ...games, GA.rounds);
route.get("/games/bets", ...games, GA.bets);
//User Salary: policies, host salary, crystals
const SA = require("../../controllers/admin/salary.controller");
const salary = [checkPermission(MODULES.SALARY), access];
route.get("/salary/policies", ...salary, SA.policies);
route.patch("/salary/policy", ...salary, SA.savePolicy);
route.get("/salary/settings", ...salary, SA.settings);
route.patch("/salary/settings", ...salary, SA.saveSettings);
route.get("/salary/preview", ...salary, SA.preview);
route.patch("/salary/settle", ...salary, SA.settle);
route.get("/salary/records", ...salary, SA.records);
route.get("/crystal/withdraws", ...salary, SA.withdraws);
route.patch("/crystal/withdraw", ...salary, SA.handleWithdraw);
route.get("/crystal/logs", ...salary, SA.logs);
route.get("/crystal/sellers", ...salary, SA.sellers);
route.patch("/crystal/sellerPay", ...salary, SA.sellerPay);
route.get("/crystal/sellerHistory", ...salary, SA.sellerHistory);
route.get("/crystal/sellerReceived", ...salary, SA.sellerReceived);
route.patch("/crystal/adjust", ...salary, SA.adjust);
//Salary User: add / take a user's coins, diamonds and crystals
const WA = require("../../controllers/admin/walletAdmin.controller");
route.get("/wallet/user", ...salary, WA.user);
route.patch("/wallet/adjust", ...salary, WA.adjust);
route.get("/wallet/logs", ...salary, WA.logs);
route.get("/guild/members", ...guild, G.members);
route.post("/guild/member/add", ...guild, G.addMember);
route.patch("/guild/member/role", ...guild, G.setRole);
route.delete("/guild/member/remove", ...guild, G.removeMember);
route.get("/guild/operations", ...guild, G.operations);
route.get("/guild/dailyRewards", ...guild, G.dailyRewards);
route.get("/guild/dailyRewardDetail", ...guild, G.dailyRewardDetail);

route.get("/family/list", checkPermission(MODULES.FAMILY), access, C.listFamilies);
route.patch("/family/disband", checkPermission(MODULES.FAMILY), access, C.disbandFamily);

//Coin sellers (trade accounts of super sellers)
route.get("/seller/list", checkPermission(MODULES.COIN_SELLER), access, C.listSellers);
route.patch("/seller/trade", checkPermission(MODULES.COIN_SELLER), access, C.adjustSellerTrade);
route.post("/seller/register", checkPermission(MODULES.COIN_SELLER), access, C.registerSeller);
route.patch("/seller/update", checkPermission(MODULES.COIN_SELLER), access, C.updateSeller);
route.patch("/seller/reset", checkPermission(MODULES.COIN_SELLER), access, C.resetSeller);
route.delete("/seller/delete", checkPermission(MODULES.COIN_SELLER), access, C.deleteSeller);

//Guild Reward: host timing tasks, claim records, mic minutes
const GRW = require("../../controllers/admin/guildReward.controller");
route.get("/guildReward/tasks", ...guild, GRW.tasks);
route.get("/guildReward/options", ...guild, GRW.options);
route.post("/guildReward/task", ...guild, GRW.createTask);
route.patch("/guildReward/task", ...guild, GRW.updateTask);
route.delete("/guildReward/task", ...guild, GRW.deleteTask);
route.get("/guildReward/claims", ...guild, GRW.claims);
route.get("/guildReward/hostTimes", ...guild, GRW.hostTimes);
route.get("/roomReward/tiers", ...guild, GRW.roomTiers);
route.get("/roomReward/achievers", ...guild, GRW.roomAchievers);
route.post("/roomReward/tier", ...guild, GRW.createRoomTier);
route.patch("/roomReward/tier", ...guild, GRW.updateRoomTier);
route.delete("/roomReward/tier", ...guild, GRW.deleteRoomTier);

module.exports = route;
