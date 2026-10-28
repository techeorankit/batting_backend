const svc = require("../../util/guildAdmin.service");
const roleSvc = require("../../util/role.service");
const { deleteFile } = require("../../util/deletefile");

const imageOf = (req) => {
  const f = req.files?.image?.[0] || (req.file?.fieldname === "image" ? req.file : null);
  return f ? f.path.replace(/\\/g, "/") : "";
};

//known errors answer with status false (and drop an uploaded picture); anything else is a 500
const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    const pic = imageOf(req);
    if (pic) deleteFile({ path: pic });
    if (error instanceof svc.GuildError) return res.status(200).json({ status: false, message: error.message });
    console.error(`guild.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

const actor = (req) => roleSvc.actorOf(req);

exports.guilds = action("guilds", (req) => svc.guilds(req.query || {}));

exports.createGuild = action("createGuild", async (req) => {
  const b = req.body || {};
  const g = await svc.createGuild({ actor: actor(req), ownerDream: b.ownerDream, name: b.name, announcement: b.announcement, image: imageOf(req), maxMembers: b.maxMembers, familyType: b.familyType });
  await roleSvc.audit(actor(req), "guild.create", "Family", g._id, { name: g.name, guildId: g.familyId }, req.ip);
  return { __message: `Guild "${g.name}" created (ID ${g.familyId}).`, data: g };
});

exports.reviseGuild = action("reviseGuild", async (req) => {
  const b = req.body || {};
  const g = await svc.reviseGuild({ actor: actor(req), id: req.query.id, kind: req.query.kind, name: b.name, announcement: b.announcement, image: imageOf(req), maxMembers: b.maxMembers, agencyFields: b });
  await roleSvc.audit(actor(req), "guild.revise", req.query.kind === "agency" ? "Agency" : "Family", g._id, { changed: Object.keys(b) }, req.ip);
  return { __message: "Guild updated.", data: g };
});

exports.setBlock = action("setBlock", async (req) => {
  const r = await svc.setBlock({ actor: actor(req), id: req.query.id, isBlock: req.body?.isBlock });
  await roleSvc.audit(actor(req), r.isBlock ? "agency.block" : "agency.unblock", "Agency", r._id, { name: r.name }, req.ip);
  return { __message: `Agency ${r.isBlock ? "disabled (blocked)" : "enabled"}.`, data: r };
});

exports.deleteGuild = action("deleteGuild", async (req) => {
  const kind = req.query.kind === "agency" ? "agency" : "guild";
  const ids = [].concat(req.body?.ids || req.query.id || []);
  let done = 0;
  for (const id of ids) {
    const r = await svc.removeGuild({ actor: actor(req), id, kind });
    await roleSvc.audit(actor(req), "guild.delete", kind === "agency" ? "Agency" : "Family", r._id, { members: r.members }, req.ip);
    done++;
  }
  return { __message: `${done} guild(s) deleted.`, data: { deleted: done } };
});

exports.members = action("members", (req) => svc.members(req.query || {}));

exports.addMember = action("addMember", async (req) => {
  const b = req.body || {};
  const r = await svc.addMember({ actor: actor(req), guild: b.guild, id: b.id, kind: b.kind, dreamId: b.dreamId, role: b.role });
  await roleSvc.audit(actor(req), "guild.addMember", "Family", null, r, req.ip);
  return { __message: `${r.dreamId} added to ${r.agency || "guild"} (${r.guildId})${r.role === "owner" ? " as owner" : ""}.`, data: r };
});

exports.setRole = action("setRole", async (req) => {
  const r = await svc.setRole({ actor: actor(req), id: req.query.id, role: req.body?.role });
  await roleSvc.audit(actor(req), "guild.role", "FamilyMember", req.query.id, r, req.ip);
  return { __message: "Role updated.", data: r };
});

exports.removeMember = action("removeMember", async (req) => {
  const r = await svc.removeMember({ actor: actor(req), id: req.query.id });
  await roleSvc.audit(actor(req), "guild.removeMember", "FamilyMember", req.query.id, r, req.ip);
  return { __message: "Member removed.", data: r };
});

exports.operations = action("operations", (req) => svc.operations(req.query || {}));
exports.dailyRewards = action("dailyRewards", (req) => svc.dailyRewards(req.query || {}));
exports.dailyRewardDetail = action("dailyRewardDetail", (req) => svc.dailyRewardDetail({ userId: req.query.userId, day: req.query.day }));
