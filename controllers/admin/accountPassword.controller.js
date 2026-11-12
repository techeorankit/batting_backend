const svc = require("../../util/password.service");
const roleSvc = require("../../util/role.service");

const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    if (error instanceof svc.PasswordError) return res.status(200).json({ status: false, message: error.message });
    console.error(`accountPassword.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

//Users → Account Password: the password a user logs in with together with their Dream ID
exports.find = action("find", (req) => svc.adminFind(req.query.dreamId));
exports.set = action("set", async (req) => {
  const r = await svc.adminSet({ dreamId: req.body?.dreamId, newPassword: req.body?.newPassword });
  //the audit log records who changed it, never the password
  await roleSvc.audit(roleSvc.actorOf(req), "accountPassword.set", "User", r._id, { uniqueId: r.uniqueId }, req.ip);
  return { __message: `Password set for ID ${r.specialId || r.uniqueId}.`, data: r };
});
exports.clear = action("clear", async (req) => {
  const r = await svc.adminClear({ dreamId: req.body?.dreamId });
  await roleSvc.audit(roleSvc.actorOf(req), "accountPassword.clear", "User", r._id, { uniqueId: r.uniqueId }, req.ip);
  return { __message: `Password removed for ID ${r.specialId || r.uniqueId}.`, data: r };
});
