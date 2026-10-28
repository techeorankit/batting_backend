const svc = require("../../util/rankReward.service");
const roleSvc = require("../../util/role.service");

const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    if (error instanceof svc.RankRewardError) return res.status(200).json({ status: false, message: error.message });
    console.error(`rankReward.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

//Ranking rewards: what the top 3 of each board / period win, and the paid periods
exports.overview = action("overview", () => svc.overview());
exports.settings = action("settings", (req) => svc.settings(req.query));
exports.save = action("save", async (req) => {
  const r = await svc.save(req.body || {});
  await roleSvc.audit(roleSvc.actorOf(req), "rankReward.save", "RankReward", null, { board: r.board, period: r.period, isActive: r.isActive }, req.ip);
  return { __message: `${r.board} ${r.period} rewards saved${r.isActive ? " (on)" : " (off)"}.`, data: r };
});
exports.results = action("results", (req) => svc.results(req.query));
