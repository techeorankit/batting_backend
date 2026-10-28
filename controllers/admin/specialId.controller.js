const svc = require("../../util/specialId.service");
const roleSvc = require("../../util/role.service");

const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    if (error instanceof svc.SpecialIdError) return res.status(200).json({ status: false, message: error.message });
    console.error(`specialId.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
const actor = (req) => roleSvc.actorOf(req);

//Special ID: the IDs sold in the Mall, giving one to a user, taking it back
exports.list = action("list", (req) => svc.list(req.query));
exports.create = action("create", async (req) => {
  const r = await svc.create(req.body || {});
  await roleSvc.audit(actor(req), "specialId.create", "StoreItem", null, { added: r.added.length, skipped: r.skipped.length, price: req.body?.price }, req.ip);
  return { __message: `${r.added.length} added${r.skipped.length ? `, ${r.skipped.length} skipped` : ""}.`, data: r };
});
exports.update = action("update", async (req) => {
  const i = await svc.update(req.query.id, req.body || {});
  await roleSvc.audit(actor(req), "specialId.update", "StoreItem", i._id, { name: i.name, price: i.price, isActive: i.isActive }, req.ip);
  return { __message: `${i.name} saved.`, data: i };
});
exports.remove = action("remove", async (req) => {
  const i = await svc.remove(req.query.id);
  await roleSvc.audit(actor(req), "specialId.delete", "StoreItem", i._id, { name: i.name }, req.ip);
  return { __message: `${i.name} deleted.`, data: i };
});
exports.give = action("give", async (req) => {
  const b = req.body || {};
  const r = await svc.give({ dreamId: b.dreamId, itemId: b.itemId, name: b.name, days: b.days, by: actor(req)?.email || "admin" });
  await roleSvc.audit(actor(req), "specialId.give", "User", r.user._id, { id: r.id, expiresAt: r.expiresAt }, req.ip);
  return { __message: `${r.user.name} now has special ID ${r.id}${r.permanent ? " (permanent)" : ""}.`, data: r };
});
exports.revoke = action("revoke", async (req) => {
  const r = await svc.revoke(req.body?.itemId);
  await roleSvc.audit(actor(req), "specialId.revoke", "User", r.user?._id || null, { id: r.id }, req.ip);
  return { __message: `Special ID ${r.id} taken back${r.user ? ` from ${r.user.name}` : ""}.`, data: r };
});
