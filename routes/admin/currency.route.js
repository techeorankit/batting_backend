const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");
const { checkPermission, MODULES } = require("../../middleware/checkPermission.middleware");

//controller
const currencyController = require("../../controllers/admin/currency.controller");

//create currency
route.post("/createCurrency", checkAccessWithSecretKey(), checkPermission(MODULES.SETTING), currencyController.createCurrency);

//update currency
route.patch("/updateCurrency", checkAccessWithSecretKey(), checkPermission(MODULES.SETTING), currencyController.updateCurrency);

//get currencies
route.get("/fetchCurrencyData", checkAccessWithSecretKey(), currencyController.fetchCurrencyData);

//delete currency
route.delete("/destroyCurrency", checkAccessWithSecretKey(), checkPermission(MODULES.SETTING), currencyController.destroyCurrency);

//set default currency
route.patch("/setdefaultCurrency", checkAccessWithSecretKey(), checkPermission(MODULES.SETTING), currencyController.setdefaultCurrency);

//get default currency
route.get("/getDefaultCurrency", checkAccessWithSecretKey(), currencyController.getDefaultCurrency);

module.exports = route;
