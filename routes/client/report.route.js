//express
const express = require("express");
const route = express.Router();

const checkAccessWithSecretKey = require("../../checkAccess");

//controller
const reportController = require("../../controllers/client/report.controller");

// Submit report
//signed-in users only; the controller checks the reporter is the caller (or the caller's host account)
route.post("/submitReport", checkAccessWithSecretKey(), require("../../middleware/validateUserToken.middleware"), reportController.submitReport);

module.exports = route;
