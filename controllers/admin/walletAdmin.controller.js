const svc = require("../../util/walletAdmin.service");
const roleSvc = require("../../util/role.service");

const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    if (error instanceof svc.WalletAdminError) return res.status(200).json({ status: false, message: error.message });
    console.error(`walletAdmin.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
const actor = (req) => roleSvc.actorOf(req);

//Salary User: one user's coins, diamonds and crystals
exports.user = action("user", (req) => svc.findUser(req.query.dreamId));
exports.adjust = action("adjust", async (req) => {
  const b = req.body || {};
  const r = await svc.adjust({ dreamId: b.dreamId, currency: b.currency, mode: b.mode, amount: b.amount, note: b.note, by: actor(req)?.email || "admin" });
  await roleSvc.audit(actor(req), `wallet.${r.log.currency}.${r.log.mode}`, "User", r.user._id, { amount: r.log.amount, before: r.log.before, after: r.log.after, note: r.log.note }, req.ip);
  return { __message: r.message, data: r };
});
exports.logs = action("logs", (req) => svc.logs(req.query));
