//express
const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");
const { checkPermission, MODULES } = require("../../middleware/checkPermission.middleware");

//controller
const MessageController = require("../../controllers/admin/message.controller");

//create message
route.post("/insertMessage", checkAccessWithSecretKey(), checkPermission(MODULES.HOST), MessageController.insertMessage);

//update message
route.patch("/updateMessage", checkAccessWithSecretKey(), checkPermission(MODULES.HOST), MessageController.updateMessage);

//get message
route.get("/fetchMessage", checkAccessWithSecretKey(), checkPermission(MODULES.HOST), MessageController.fetchMessage);

module.exports = route;
