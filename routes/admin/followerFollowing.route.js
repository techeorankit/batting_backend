//express
const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");
const { checkPermission, MODULES } = require("../../middleware/checkPermission.middleware");

//controller
const FollowerFollowingController = require("../../controllers/admin/followerFollowing.controller");

//get list of following
route.get("/fetchFollowing", checkAccessWithSecretKey(), checkPermission(MODULES.USER, MODULES.HOST), FollowerFollowingController.fetchFollowing);

//get list of followers
route.get("/fetchFollowers", checkAccessWithSecretKey(), checkPermission(MODULES.USER, MODULES.HOST), FollowerFollowingController.fetchFollowers);

module.exports = route;
