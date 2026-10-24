//express
const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");

//controller
const VoiceRoomController = require("../../controllers/client/voiceRoom.controller");

//validate user's access token
const validateUserToken = require("../../middleware/validateUserToken.middleware");

const guard = [checkAccessWithSecretKey(), validateUserToken];

route.post("/createVoiceRoom", ...guard, VoiceRoomController.createVoiceRoom);
route.get("/listVoiceRooms", ...guard, VoiceRoomController.listVoiceRooms);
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
route.get("/roleCatalogue", ...guard, VoiceRoomController.roleCatalogue);

module.exports = route;
