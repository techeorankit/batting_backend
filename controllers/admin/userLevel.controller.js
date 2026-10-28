const svc = require("../../util/userLevel.service");
const roleSvc = require("../../util/role.service");
const { deleteFile } = require("../../util/deletefile");

const fileOf = (req) => {
  const f = req.files?.image?.[0] || (req.file?.fieldname === "image" ? req.file : null);
  return f ? f.path.replace(/\\/g, "/") : "";
};

const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    const pic = fileOf(req);
    if (pic) deleteFile({ path: pic });
    if (error instanceof svc.UserLevelError) return res.status(200).json({ status: false, message: error.message });
    console.error(`userLevel.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
const actor = (req) => roleSvc.actorOf(req);

//Wealth & Charm levels: the curves, bands and text
exports.settings = action("settings", () => svc.settings());
exports.save = action("save", async (req) => {
  const t = await svc.save(req.query.track, req.body || {});
  await roleSvc.audit(actor(req), "userLevel.save", "RoyalConfig", null, { track: req.query.track, base: t.base, power: t.power, maxLevel: t.maxLevel, bands: t.bands.length }, req.ip);
  return { __message: `${t.title} level saved.`, data: t };
});
exports.reset = action("reset", async (req) => {
  const t = await svc.reset(req.query.track);
  await roleSvc.audit(actor(req), "userLevel.reset", "RoyalConfig", null, { track: req.query.track }, req.ip);
  return { __message: `${t.title} level is back to the default.`, data: t };
});
//a band icon picture (its path is then saved with the band)
exports.icon = action("icon", (req) => {
  const path = fileOf(req);
  if (!path) throw new svc.UserLevelError("Choose a picture.");
  return { path };
});

//one user's level
exports.user = action("user", (req) => svc.findUser(req.query.dreamId));
exports.top = action("top", (req) => svc.top(req.query.track, req.query.limit));
exports.adjust = action("adjust", async (req) => {
  const b = req.body || {};
  const r = await svc.adjust({ dreamId: b.dreamId, track: b.track, mode: b.mode, value: b.value });
  await roleSvc.audit(actor(req), "userLevel.adjust", "User", r.user._id, { track: b.track, mode: b.mode, value: b.value, before: r.before, after: r.after }, req.ip);
  const lv = b.track === "receive" ? r.user.receiveLevel : r.user.sendLevel;
  return { __message: `${r.user.name}: ${b.track === "receive" ? "Charm" : "Wealth"} Lv ${lv} (${r.after.toLocaleString("en-US")} EXP).`, data: r };
});
