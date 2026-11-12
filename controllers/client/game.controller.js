const svc = require("../../util/game.service");

const handle = (name, fn) => async (req, res) => {
  try {
    return res.status(200).json({ status: true, message: "Success", data: await fn(req) });
  } catch (error) {
    if (error instanceof svc.GameError) return res.status(200).json({ status: false, message: error.message });
    console.error(`game.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

const me = (req) => req.user.userId;

//round games: Food Carnival, Fruit Spin, Turbo Race
exports.list = handle("list", () => svc.list());
exports.state = handle("state", (req) => svc.state({ game: String(req.query.game || ""), userId: me(req) }));
exports.bet = handle("bet", (req) => svc.bet({ game: String(req.body?.game || ""), userId: me(req), bets: req.body?.bets, requestId: req.body?.requestId }));
exports.history = handle("history", (req) => svc.history({ game: String(req.query.game || ""), userId: me(req), start: req.query.start, limit: req.query.limit }));
exports.ranking = handle("ranking", (req) => svc.ranking({ game: String(req.query.game || ""), period: req.query.period }));
