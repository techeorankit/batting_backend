const svc = require("../../util/game.service");
const roleSvc = require("../../util/role.service");

const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    if (error instanceof svc.GameError) return res.status(200).json({ status: false, message: error.message });
    console.error(`games.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

const fileOf = (req) => {
  const f = req.files?.image?.[0] || (req.file?.fieldname === "image" ? req.file : null);
  return f ? f.path.replace(/\\/g, "/") : "";
};

//Games: settings, odds and reports of Food Carnival, Fruit Spin and Turbo Race
exports.overview = action("overview", () => svc.adminOverview());
exports.save = action("save", async (req) => {
  const r = await svc.adminSave(req.body || {});
  await roleSvc.audit(roleSvc.actorOf(req), "games.save", "GameConfig", null, { key: r.key, isActive: r.isActive, betSec: r.betSec, showSec: r.showSec }, req.ip);
  return { __message: `${r.name} saved${r.isActive ? " (on)" : " (off)"}.`, data: r };
});
exports.image = action("image", (req) => {
  const path = fileOf(req);
  if (!path) throw new svc.GameError("Choose a picture.");
  return { path };
});
exports.stats = action("stats", (req) => svc.adminStats({ key: String(req.query.key || ""), days: req.query.days }));
exports.rounds = action("rounds", (req) => svc.adminRounds({ key: String(req.query.key || ""), start: req.query.start, limit: req.query.limit }));
exports.bets = action("bets", (req) => svc.adminBets({ key: String(req.query.key || ""), dreamId: req.query.dreamId, start: req.query.start, limit: req.query.limit }));
