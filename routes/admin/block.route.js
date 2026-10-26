//express
const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");
const { checkPermission, MODULES } = require("../../middleware/checkPermission.middleware");

//controller
const BlockController = require("../../controllers/admin/block.controller");

//get blocked hosts for a user
route.get("/listBlockedHostsForUser", checkAccessWithSecretKey(), checkPermission(MODULES.USER, MODULES.HOST), BlockController.listBlockedHostsForUser);

//get blocked users for a host
route.get("/listBlockedUsersForHost", checkAccessWithSecretKey(), checkPermission(MODULES.USER, MODULES.HOST), BlockController.listBlockedUsersForHost);

module.exports = route;
