//express
const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");

//controller
const UserController = require("../../controllers/admin/user.controller");

const { checkPermission, MODULES } = require("../../middleware/checkPermission.middleware");

//get users
route.get("/retrieveUserList", checkPermission(MODULES.USER), checkAccessWithSecretKey(), UserController.retrieveUserList);

//toggle user's block status
route.patch("/modifyUserBlockStatus", checkPermission(MODULES.USER), checkAccessWithSecretKey(), UserController.modifyUserBlockStatus);

//edit a user's profile (name, gender, bio, age, country)
route.patch("/editUserProfile", checkPermission(MODULES.USER), checkAccessWithSecretKey(), UserController.editUserProfile);

//reset parts of a user's data (coins, diamonds, levels, profile, password)
route.patch("/resetUserData", checkPermission(MODULES.USER), checkAccessWithSecretKey(), UserController.resetUserData);
route.patch("/resetAllUsers", checkPermission(MODULES.USER), checkAccessWithSecretKey(), UserController.resetAllUsers);

//get user's profile
route.get("/fetchUserProfile", checkPermission(MODULES.USER), checkAccessWithSecretKey(), UserController.fetchUserProfile);

//admin can add or deduct coins from a user's wallet
route.patch("/updateUserCoin", checkPermission(MODULES.USER), checkAccessWithSecretKey(), UserController.updateUserCoin);

module.exports = route;
