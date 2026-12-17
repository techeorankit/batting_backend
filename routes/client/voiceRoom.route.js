//express
const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");

//controller
const VoiceRoomController = require("../../controllers/client/voiceRoom.controller");
const Extras = require("../../controllers/client/roomExtras.controller");
const { safeUpload, handleUpload } = require("../../util/safeUpload");
const roomImage = handleUpload(safeUpload({ allowAnimation: true, maxMb: 6 }).single("image"));

//validate user's access token
const validateUserToken = require("../../middleware/validateUserToken.middleware");

const guard = [checkAccessWithSecretKey(), validateUserToken];

route.post("/createVoiceRoom", ...guard, VoiceRoomController.createVoiceRoom);
route.get("/listVoiceRooms", ...guard, VoiceRoomController.listVoiceRooms);
route.get("/roomCountries", ...guard, VoiceRoomController.roomCountries);
route.get("/searchAll", ...guard, VoiceRoomController.searchAll);
route.get("/myVoiceRoom", ...guard, VoiceRoomController.myVoiceRoom);
route.post("/joinVoiceRoom", ...guard, VoiceRoomController.joinVoiceRoom);
route.post("/leaveVoiceRoom", ...guard, VoiceRoomController.leaveVoiceRoom);
route.patch("/updateVoiceRoom", ...guard, VoiceRoomController.updateVoiceRoom);
route.post("/setVoiceRoomAdmin", ...guard, VoiceRoomController.setVoiceRoomAdmin);
route.post("/closeVoiceRoom", ...guard, VoiceRoomController.closeVoiceRoom);
route.post("/startLive", ...guard, VoiceRoomController.startLive);
route.get("/voiceRoomGifts", ...guard, VoiceRoomController.voiceRoomGifts);
route.get("/voiceRanking", ...guard, VoiceRoomController.voiceRanking);
route.get("/rankings", ...guard, VoiceRoomController.rankings);
route.get("/rankReward", ...guard, require("../../controllers/client/rankReward.controller").page);
//round games (Food Carnival, Fruit Spin, Turbo Race)
const GM = require("../../controllers/client/game.controller");
route.get("/games", ...guard, GM.list);
route.get("/game/state", ...guard, GM.state);
route.post("/game/bet", ...guard, GM.bet);
route.get("/game/history", ...guard, GM.history);
route.get("/game/ranking", ...guard, GM.ranking);
route.get("/roleCatalogue", ...guard, VoiceRoomController.roleCatalogue);

//room extras: themes, stickers, images, contribution, user management, invites, lucky bags
route.get("/roomThemes", ...guard, Extras.themes);
route.get("/roomStickers", ...guard, Extras.stickers);
route.get("/roomEmojis", ...guard, Extras.emojis);
route.post("/roomImage", ...guard, roomImage, Extras.uploadImage);
route.get("/roomContribution", ...guard, Extras.contribution);
route.get("/roomUsers", ...guard, Extras.users);
route.post("/roomManageUser", ...guard, Extras.manageUser);
route.post("/roomInvite", ...guard, Extras.invite);
route.post("/luckyBag/send", ...guard, Extras.luckyBagSend);
route.post("/luckyBag/grab", ...guard, Extras.luckyBagGrab);

module.exports = route;
