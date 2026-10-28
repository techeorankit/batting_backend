const svc = require("../../util/medalAdmin.service");
const roleSvc = require("../../util/role.service");

const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    if (error instanceof svc.MedalAdminError) return res.status(200).json({ status: false, message: error.message });
    console.error(`medalAdmin.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
const actor = (req) => roleSvc.actorOf(req);

//Medal Center: medals per tab, holders, one user's medals, give / take
exports.medals = action("medals", (req) => svc.medals(req.query.category));
exports.holders = action("holders", (req) => svc.holders(req.query));
exports.user = action("user", (req) => svc.userMedals(req.query.dreamId));
exports.give = action("give", async (req) => {
  const b = req.body || {};
  const r = await svc.give({ dreamId: b.dreamId, medalId: b.medalId, days: b.days });
  await roleSvc.audit(actor(req), "medal.award", "User", r.user._id, { medal: r.medal.name, userUniqueId: r.user.uniqueId, expiresAt: r.expiresAt }, req.ip);
  return { __message: `${r.medal.name} given to ${r.user.name}${r.expiresAt ? ` until ${new Date(r.expiresAt).toISOString().slice(0, 10)}` : " (permanent)"}.`, data: r };
});
exports.take = action("take", async (req) => {
  const b = req.body || {};
  const r = await svc.take({ dreamId: b.dreamId, medalId: b.medalId });
  await roleSvc.audit(actor(req), "medal.revoke", "User", r.user._id, { medalId: b.medalId, userUniqueId: r.user.uniqueId }, req.ip);
  return { __message: `Medal taken from ${r.user.name}.`, data: r };
});
