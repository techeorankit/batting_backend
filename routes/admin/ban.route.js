//express
const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");
const { checkPermission, MODULES } = require("../../middleware/checkPermission.middleware");

//controller
const BanController = require("../../controllers/admin/ban.controller");

const gate = [checkPermission(MODULES.BAN), checkAccessWithSecretKey()];

//ban records (filter by Dream ID, device number, IP, type, state)
route.get("/list", ...gate, BanController.list);

//device and IP on record for a Dream ID (fills the New ban form)
route.get("/lookup", ...gate, BanController.lookup);

//new account / device / IP ban
route.post("/create", ...gate, BanController.create);

//change the reason or the end time of an active ban
route.patch("/revise", ...gate, BanController.revise);

//lift one or more bans
route.patch("/unlock", ...gate, BanController.unlock);

module.exports = route;
