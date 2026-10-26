const banSvc = require("../../util/ban.service");
const roleSvc = require("../../util/role.service");

//known errors answer with status false; anything else is a 500
const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    if (error instanceof banSvc.BanError) return res.status(200).json({ status: false, message: error.message });
    console.error(`ban.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

exports.list = action("list", (req) => banSvc.list(req.query || {}));

exports.lookup = action("lookup", (req) => banSvc.lookup(req.query.dreamId));

exports.create = action("create", async (req) => {
  const b = req.body || {};
  const actor = roleSvc.actorOf(req);
  const row = await banSvc.create({ actor, type: b.type, dreamId: b.dreamId, deviceId: b.deviceId, ip: b.ip, reason: b.reason, days: b.days, endAt: b.endAt });
  await roleSvc.audit(actor, "ban.create", "Ban", row._id, { type: row.type, uniqueId: row.uniqueId, deviceId: row.deviceId, ip: row.ip, endAt: row.endAt, reason: row.reason }, req.ip);
  return { __message: `${row.typeLabel} saved (ID ${row.banId}).`, data: row };
});

exports.revise = action("revise", async (req) => {
  const b = req.body || {};
  const row = await banSvc.revise({ id: req.query.id, reason: b.reason, days: b.days, endAt: b.endAt });
  await roleSvc.audit(roleSvc.actorOf(req), "ban.revise", "Ban", row._id, { endAt: row.endAt, reason: row.reason }, req.ip);
  return { __message: "Ban updated.", data: row };
});

exports.unlock = action("unlock", async (req) => {
  const b = req.body || {};
  const actor = roleSvc.actorOf(req);
  const r = await banSvc.unlock({ actor, ids: b.ids, note: b.note });
  await roleSvc.audit(actor, "ban.unlock", "Ban", null, { ids: b.ids, note: String(b.note || "") }, req.ip);
  return { __message: `${r.unlocked} ban(s) lifted.`, data: r };
});
