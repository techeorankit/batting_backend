//express
const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");
const { checkPermission, MODULES } = require("../../middleware/checkPermission.middleware");

//controller
const HistoryController = require("../../controllers/admin/history.controller");

//get coin history ( user )
route.get("/getCoinTransactionHistory", checkAccessWithSecretKey(), checkPermission(MODULES.USER, MODULES.HOST, MODULES.PLAN_HISTORY), HistoryController.getCoinTransactionHistory);

//get call history ( user )
route.get("/fetchCallTransactionHistory", checkAccessWithSecretKey(), checkPermission(MODULES.USER, MODULES.HOST, MODULES.PLAN_HISTORY), HistoryController.fetchCallTransactionHistory);

//get gift history ( user )
route.get("/retrieveGiftTransactionHistory", checkAccessWithSecretKey(), checkPermission(MODULES.USER, MODULES.HOST, MODULES.PLAN_HISTORY), HistoryController.retrieveGiftTransactionHistory);

//get vipPlan purchase history ( user )
route.get("/getVIPPlanTransactionHistory", checkAccessWithSecretKey(), checkPermission(MODULES.USER, MODULES.HOST, MODULES.PLAN_HISTORY), HistoryController.getVIPPlanTransactionHistory);

//get coin history ( host )
route.get("/fetchCoinTransactionHistory", checkAccessWithSecretKey(), checkPermission(MODULES.USER, MODULES.HOST, MODULES.PLAN_HISTORY), HistoryController.fetchCoinTransactionHistory);

//get call history ( host )
route.get("/listCallTransactions", checkAccessWithSecretKey(), checkPermission(MODULES.USER, MODULES.HOST, MODULES.PLAN_HISTORY), HistoryController.listCallTransactions);

//get gift history ( host )
route.get("/fetchGiftTransactionHistory", checkAccessWithSecretKey(), checkPermission(MODULES.USER, MODULES.HOST, MODULES.PLAN_HISTORY), HistoryController.fetchGiftTransactionHistory);

module.exports = route;
