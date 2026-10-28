const svc = require("../../util/familyLevel.service");
const roleSvc = require("../../util/role.service");
const { deleteFile } = require("../../util/deletefile");

const badgeOf = (req) => {
  const f = req.files?.image?.[0] || req.files?.badgeImage?.[0] || (req.file?.fieldname === "image" ? req.file : null);
  return f ? f.path.replace(/\\/g, "/") : "";
};

//known errors answer with status false (and drop an uploaded badge); anything else is a 500
const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    const pic = badgeOf(req);
    if (pic) deleteFile({ path: pic });
    if (error instanceof svc.FamilyLevelError) return res.status(200).json({ status: false, message: error.message });
    console.error(`familyLevel.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
const actor = (req) => roleSvc.actorOf(req);

exports.levels = action("levels", () => svc.adminLevels());

exports.createLevel = action("createLevel", async (req) => {
  const l = await svc.createLevel(req.body || {}, badgeOf(req));
  await roleSvc.audit(actor(req), "familyLevel.create", "FamilyLevel", l._id, { name: l.name, exp: l.exp }, req.ip);
  return { __message: `Level ${l.name} created.`, data: l };
});

exports.updateLevel = action("updateLevel", async (req) => {
  const l = await svc.updateLevel(req.query.id, req.body || {}, badgeOf(req));
  await roleSvc.audit(actor(req), "familyLevel.update", "FamilyLevel", l._id, { name: l.name, exp: l.exp, maxMembers: l.maxMembers }, req.ip);
  return { __message: `Level ${l.name} updated.`, data: l };
});

exports.deleteLevel = action("deleteLevel", async (req) => {
  const l = await svc.removeLevel(req.query.id);
  await roleSvc.audit(actor(req), "familyLevel.delete", "FamilyLevel", l._id, { name: l.name }, req.ip);
  return { __message: `Level ${l.name} deleted.`, data: l };
});

exports.settings = action("settings", () => svc.settings());
exports.saveSettings = action("saveSettings", async (req) => {
  const s = await svc.saveSettings(req.body || {});
  await roleSvc.audit(actor(req), "familyLevel.settings", "RoyalConfig", null, { expPerCoin: s.expPerCoin }, req.ip);
  return { __message: "Agency settings saved.", data: s };
});

exports.adjustExp = action("adjustExp", async (req) => {
  const b = req.body || {};
  const r = await svc.adjustExp({ actor: actor(req), id: b.familyId, mode: b.mode, amount: b.amount, note: b.note });
  await roleSvc.audit(actor(req), "family.exp", "Family", r._id, { mode: b.mode, amount: b.amount, exp: r.exp }, req.ip);
  return { __message: `EXP is now ${r.exp.toLocaleString("en-US")} (Level ${r.level?.name || "-"}).`, data: r };
});
