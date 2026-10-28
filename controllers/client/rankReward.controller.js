const svc = require("../../util/rankReward.service");

//the reward page of a ranking board (icon next to Daily / Weekly / Monthly)
exports.page = async (req, res) => {
  try {
    return res.status(200).json({ status: true, message: "Success", data: await svc.page({ board: req.query.type, period: req.query.period || "weekly" }) });
  } catch (error) {
    if (error instanceof svc.RankRewardError) return res.status(200).json({ status: false, message: error.message });
    console.error("rankReward.page", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
