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

module.exports = route;
