const svc = require("../../util/verify.service");
const roleSvc = require("../../util/role.service");

const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    if (error instanceof svc.VerifyError) return res.status(200).json({ status: false, message: error.message });
    console.error(`verify.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
const actor = (req) => roleSvc.actorOf(req);
const WHAT = { user: "User", room: "Room", seller: "Coin seller" };

//Official Verify: users, rooms and coin sellers with the blue tick
exports.list = action("list", (req) => svc.list(req.query));
exports.counts = action("counts", () => svc.counts());
exports.set = action("set", async (req) => {
  const b = req.body || {};
  const r = await svc.set({ kind: b.kind, id: b.id, verified: b.verified, label: b.label, by: actor(req)?.email || "admin" });
  await roleSvc.audit(actor(req), r.verified.isVerified ? "verify.give" : "verify.take", WHAT[r.kind], null, { id: b.id, name: r.name, label: r.verified.label }, req.ip);
  return { __message: `${WHAT[r.kind]} ${r.name}: ${r.verified.isVerified ? `verified (${r.verified.label})` : "tick removed"}.`, data: r };
});
