const test = require("node:test");
const assert = require("node:assert/strict");
const { checkPermission, MODULES } = require("../middleware/checkPermission.middleware");

//runs the middleware and reports whether it let the request through, or the status it answered with
const run = (mw, req) => {
  let status = null;
  let passed = false;
  const res = { status: (s) => ((status = s), { json: () => {} }) };
  mw(req, res, () => (passed = true));
  return passed ? "next" : status;
};
const staff = (permissions, method = "GET") => ({ method, subadmin: { role: { permissions } } });

test("checkPermission: super-admin always passes", () => {
  assert.equal(run(checkPermission(MODULES.SETTING), { method: "PATCH", admin: {} }), "next");
});

test("checkPermission: staff needs the module and the action of the HTTP method", () => {
  const mw = checkPermission(MODULES.COIN_SELLER);
  assert.equal(run(mw, staff([{ module: "Coin Seller", actions: ["List"] }])), "next");
  assert.equal(run(mw, staff([{ module: "Coin Seller", actions: ["List"] }], "PATCH")), 403);
  assert.equal(run(mw, staff([{ module: "Coin Seller", actions: ["Update"] }], "PATCH")), "next");
  //the old "User Role" grant no longer opens the reseller endpoints
  assert.equal(run(mw, staff([{ module: "User Role", actions: ["List", "Update"] }])), 403);
});

test("checkPermission: shared endpoints accept any of the listed modules", () => {
  const mw = checkPermission(MODULES.USER, MODULES.HOST, MODULES.PLAN_HISTORY);
  assert.equal(run(mw, staff([{ module: "Host", actions: ["List"] }])), "next");
  assert.equal(run(mw, staff([{ module: "Plan History", actions: ["List"] }])), "next");
  assert.equal(run(mw, staff([{ module: "Gift", actions: ["List"] }])), 403);
  assert.equal(run(mw, staff([{ module: "User", actions: ["Create"] }])), 403);
});
