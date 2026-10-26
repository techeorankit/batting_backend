//express
const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");

//controller
const VoiceRoomController = require("../../controllers/admin/voiceRoom.controller");

const { checkPermission, MODULES } = require("../../middleware/checkPermission.middleware");

//list voice rooms with live stats
route.get("/retrieveVoiceRooms", checkPermission(MODULES.VOICE_ROOM), checkAccessWithSecretKey(), VoiceRoomController.retrieveVoiceRooms);

//suspend or restore a voice room
route.patch("/modifyVoiceRoomSuspension", checkPermission(MODULES.VOICE_ROOM), checkAccessWithSecretKey(), VoiceRoomController.modifyVoiceRoomSuspension);

//Room list: filters, ban / hide / pin / recommend, revise, mic positions, gift history, clean chat
const gate = [checkPermission(MODULES.VOICE_ROOM), checkAccessWithSecretKey()];
route.get("/roomList", ...gate, VoiceRoomController.roomList);
route.patch("/roomFlag", ...gate, VoiceRoomController.roomFlag);
route.patch("/roomRevise", ...gate, VoiceRoomController.roomRevise);
route.get("/roomSeats", ...gate, VoiceRoomController.roomSeats);
route.patch("/roomMicSettings", ...gate, VoiceRoomController.roomMicSettings);
route.get("/roomGiftHistory", ...gate, VoiceRoomController.roomGiftHistory);
route.patch("/roomClearChat", ...gate, VoiceRoomController.roomClearChat);

module.exports = route;
