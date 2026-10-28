const salary = require("../../util/salary.service");
const crystal = require("../../util/crystal.service");
const roleSvc = require("../../util/role.service");

const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    if (error instanceof salary.SalaryError || error instanceof crystal.CrystalError) return res.status(200).json({ status: false, message: error.message });
    console.error(`salary.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
const actor = (req) => roleSvc.actorOf(req);
const who = (req) => actor(req)?.email || "admin";

//Salary policy (live / audio tables) and the crystal settings
exports.policies = action("policies", () => salary.policies());
exports.savePolicy = action("savePolicy", async (req) => {
  const p = await salary.savePolicy(req.query.type, req.body || {});
  await roleSvc.audit(actor(req), "salary.policy", "SalaryPolicy", p._id, { type: p.type, levels: p.levels.length }, req.ip);
  return { __message: `${p.title} saved.`, data: p };
});
exports.settings = action("settings", () => salary.settings());
exports.saveSettings = action("saveSettings", async (req) => {
  const s = await salary.saveSettings(req.body || {});
  await roleSvc.audit(actor(req), "salary.settings", "RoyalConfig", null, s, req.ip);
  return { __message: "Salary settings saved.", data: s };
});

//Host salary: a month's progress, paying a finished month, paid records
exports.preview = action("preview", (req) => salary.preview(req.query));
exports.settle = action("settle", async (req) => {
  const r = await salary.settle(req.body?.month, who(req));
  await roleSvc.audit(actor(req), "salary.settle", "SalaryRecord", null, r, req.ip);
  return { __message: `${r.month}: ${r.paid} host salaries paid (${r.crystals.toLocaleString("en-US")} crystals)${r.skipped ? `, ${r.skipped} already paid` : ""}.`, data: r };
});
exports.records = action("records", (req) => salary.records(req.query));

//crystals: Official Withdraw requests, the crystal log, add / take
exports.withdraws = action("withdraws", (req) => crystal.withdrawList(req.query));
exports.handleWithdraw = action("handleWithdraw", async (req) => {
  const b = req.body || {};
  const r = await crystal.handleWithdraw({ id: b.id, action: b.action, reason: b.reason, by: who(req) });
  await roleSvc.audit(actor(req), `crystal.withdraw.${b.action}`, "CrystalWithdraw", r._id, { crystals: r.crystals, usd: r.usd, reason: r.reason }, req.ip);
  return { __message: b.action === "pay" ? "Marked as paid." : "Declined; the crystals were given back.", data: r };
});
//Seller Withdraw: coin sellers holding crystals, paying them, and their history
exports.sellers = action("sellers", (req) => crystal.sellerOverview(req.query));
exports.sellerPay = action("sellerPay", async (req) => {
  const b = req.body || {};
  const r = await crystal.sellerPay({ userId: b.userId, crystals: b.crystals, method: b.method, reference: b.reference, note: b.note, by: who(req) });
  await roleSvc.audit(actor(req), "crystal.sellerPay", "CrystalWithdraw", r._id, { seller: r.user.uniqueId, crystals: r.crystals, usd: r.usd, method: r.paymentMethod, reference: r.reference }, req.ip);
  return { __message: `Paid ${r.user.name} $${r.usd.toFixed(2)} for ${r.crystals.toLocaleString("en-US")} crystals.`, data: r };
});
exports.sellerHistory = action("sellerHistory", (req) => crystal.sellerHistory(req.query));
exports.sellerReceived = action("sellerReceived", (req) => crystal.sellerReceived(req.query));
exports.logs = action("logs", (req) => crystal.adminLogs(req.query));
exports.adjust = action("adjust", async (req) => {
  const b = req.body || {};
  const u = await crystal.adjust({ dreamId: b.dreamId, mode: b.mode, crystals: b.crystals, note: b.note, by: who(req) });
  await roleSvc.audit(actor(req), `crystal.${b.mode}`, "User", u._id, { crystals: Number(b.crystals), note: b.note || "" }, req.ip);
  return { __message: `${u.name} now has ${(u.crystals || 0).toLocaleString("en-US")} crystals.`, data: u };
});
