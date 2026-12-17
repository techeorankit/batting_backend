const crystal = require("../../util/crystal.service");
const salary = require("../../util/salary.service");

const handle = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    if (error instanceof crystal.CrystalError || error instanceof salary.SalaryError) return res.status(200).json({ status: false, message: error.message });
    console.error(`salary.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
const me = (req) => req.user.userId;
const fmt = (n) => Number(n || 0).toLocaleString("en-US");

//My Crystals Coin: balance, rates, my host agent, payment methods
exports.wallet = handle("wallet", async (req) => {
  const [wallet, estimate] = await Promise.all([crystal.wallet(me(req)), salary.estimate(me(req)).catch((error) => (console.error("salary.estimate", error?.message), null))]);
  return { ...wallet, salary: estimate };
});
exports.sellers = handle("sellers", () => crystal.superSellers());
//the super coins seller / agency typed by ID on the withdraw screens
exports.seller = handle("seller", (req) => crystal.sellerById(req.query.id));
exports.agency = handle("agency", (req) => crystal.agencyLookup(me(req), req.query.id));
exports.logs = handle("logs", (req) => crystal.logs(me(req), { page: req.query.start, limit: req.query.limit }));
exports.withdraws = handle("withdraws", (req) => crystal.myWithdraws(me(req)));

exports.recharge = handle("recharge", async (req) => {
  const r = await crystal.recharge({ userId: me(req), crystals: req.body?.crystals, requestId: req.body?.requestId });
  return { __message: r.duplicate ? "Already done." : `${fmt(r.coins)} coins added to your seller Balance.`, data: r };
});

exports.transfer = handle("transfer", async (req) => {
  const b = req.body || {};
  const r = await crystal.transfer({ userId: me(req), toUserId: b.toUserId, toId: b.toId, agencyId: b.agencyId, channel: b.channel, crystals: b.crystals, billing: b.billing, requestId: b.requestId });
  const done = r.pendingSeller
    ? r.self
      ? `${fmt(b.crystals)} crystals sent. Accept them in Coin Seller → Records → Received.`
      : `${fmt(b.crystals)} crystals sent to ${r.to.name}. Waiting for the seller to accept.`
    : r.self
      ? "Your withdrawal request is under review."
      : `${fmt(b.crystals)} crystals sent to ${r.to.name}.`;
  return { __message: r.duplicate ? "Already done." : done, data: r };
});

exports.withdraw = handle("withdraw", async (req) => {
  const b = req.body || {};
  const r = await crystal.withdraw({ userId: me(req), crystals: b.crystals, paymentMethodId: b.paymentMethodId, paymentDetails: b.paymentDetails, billing: b.billing, requestId: b.requestId });
  return { __message: r.duplicate ? "Already done." : "Your withdrawal request is under review.", data: r };
});

exports.sellerRequests = handle("sellerRequests", (req) => crystal.sellerRequests({ sellerId: me(req), start: req.query.start, limit: req.query.limit }));
exports.sellerAccept = handle("sellerAccept", async (req) => {
  const r = await crystal.sellerAccept({ sellerId: me(req), id: req.body?.id });
  return { __message: `Accepted. ${fmt(r.coins)} coins added to your wallet.`, data: r };
});
exports.sellerCancel = handle("sellerCancel", async (req) => {
  const r = await crystal.sellerCancel({ sellerId: me(req), id: req.body?.id });
  return { __message: "Cancelled. The crystals went back to the user.", data: r };
});

//the host's month so far and the salary policy
exports.mySalary = handle("mySalary", (req) => salary.mine(me(req)));
exports.policies = handle("policies", () => salary.policies());
