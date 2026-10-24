const mongoose = require("mongoose");

const Moment = require("../models/moment.model");
const MomentLike = require("../models/momentLike.model");
const MomentComment = require("../models/momentComment.model");
const User = require("../models/user.model");
const UserFollow = require("../models/userFollow.model");

const { notify } = require("./push.service");

class MomentError extends Error {}
const nameOf = async (userId) => (await User.findById(userId).select("name").lean())?.name || "Someone";


const AUTHOR_FIELDS = "_id name image uniqueId specialId gender displayRoles isVip svipLevel nobilityLevel wealth charm equipped";
const MAX_TEXT = 1000;
const MAX_IMAGES = 9;
const HIDE_AFTER_REPORTS = 5; //auto-hide pending admin review

const clean = (text, max) => String(text || "").replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim().slice(0, max);

const create = async ({ userId, text, images }) => {
  const body = clean(text, MAX_TEXT);
  const pics = (images || []).slice(0, MAX_IMAGES);
  if (!body && pics.length === 0) throw new MomentError("Write something or add a photo.");
  const user = await User.findById(userId).select("isBlock").lean();
  if (!user || user.isBlock) throw new MomentError("User not allowed.");
  return Moment.create({ userId, text: body, images: pics });
};

//feed=all|following|mine (or a userId's moments); newest first; includes likedByMe
const feed = async ({ viewerId, scope = "all", userId, start = 1, limit = 20 }) => {
  const filter = { isHidden: false };
  if (userId) {
    if (!mongoose.Types.ObjectId.isValid(userId)) throw new MomentError("Invalid user.");
    filter.userId = userId;
  } else if (scope === "mine") filter.userId = viewerId;
  else if (scope === "following") {
    const ids = await UserFollow.find({ followerId: viewerId }).distinct("followingId");
    filter.userId = { $in: ids };
  }

  const rows = await Moment.find(filter)
    .sort({ createdAt: -1 })
    .skip((start - 1) * limit)
    .limit(limit)
    .populate("userId", AUTHOR_FIELDS)
    .lean();
  const liked = new Set((await MomentLike.find({ userId: viewerId, momentId: { $in: rows.map((r) => r._id) } }).select("momentId").lean()).map((l) => String(l.momentId)));

  //two latest comments for the preview line under each card
  const previews = await MomentComment.aggregate([
    { $match: { momentId: { $in: rows.map((r) => r._id) } } },
    { $sort: { createdAt: -1 } },
    { $group: { _id: "$momentId", comments: { $push: { text: "$text", userId: "$userId" } } } },
    { $project: { comments: { $slice: ["$comments", 2] } } },
  ]);
  const commenterIds = previews.flatMap((p) => p.comments.map((c) => c.userId));
  const commenters = new Map((await User.find({ _id: { $in: commenterIds } }).select("_id name").lean()).map((u) => [String(u._id), u.name]));
  const previewBy = new Map(previews.map((p) => [String(p._id), p.comments.map((c) => ({ text: c.text, name: commenters.get(String(c.userId)) || "" }))]));

  return rows
    .filter((r) => r.userId)
    .map(({ userId: author, ...m }) => ({ ...m, author, likedByMe: liked.has(String(m._id)), latestComments: previewBy.get(String(m._id)) || [] }));
};

const toggleLike = async ({ userId, momentId }) => {
  if (!mongoose.Types.ObjectId.isValid(momentId)) throw new MomentError("Invalid post.");
  if (!(await Moment.exists({ _id: momentId, isHidden: false }))) throw new MomentError("Post not found.");

  const removed = await MomentLike.deleteOne({ momentId, userId });
  if (removed.deletedCount === 1) {
    const m = await Moment.findByIdAndUpdate(momentId, { $inc: { likeCount: -1 } }, { new: true }).select("likeCount").lean();
    return { liked: false, likeCount: Math.max(0, m.likeCount) };
  }
  try {
    await MomentLike.create({ momentId, userId });
  } catch (error) {
    if (error?.code === 11000) return { liked: true, likeCount: (await Moment.findById(momentId).select("likeCount").lean()).likeCount };
    throw error;
  }
  const m = await Moment.findByIdAndUpdate(momentId, { $inc: { likeCount: 1 } }, { new: true }).select("likeCount userId").lean();
  if (String(m.userId) !== String(userId)) notify(m.userId, { title: "❤️ New like", body: `${await nameOf(userId)} liked your moment`, type: "MOMENT", extra: { momentId } });
  return { liked: true, likeCount: m.likeCount };
};

const addComment = async ({ userId, momentId, text, replyToUserId }) => {
  if (!mongoose.Types.ObjectId.isValid(momentId)) throw new MomentError("Invalid post.");
  const body = clean(text, 300);
  if (!body) throw new MomentError("Comment is empty.");
  const post = await Moment.findOne({ _id: momentId, isHidden: false }).select("userId").lean();
  if (!post) throw new MomentError("Post not found.");
  const comment = await MomentComment.create({ momentId, userId, text: body, replyToUserId: mongoose.Types.ObjectId.isValid(replyToUserId) ? replyToUserId : null });
  await Moment.updateOne({ _id: momentId }, { $inc: { commentCount: 1 } });
  const who = await nameOf(userId);
  if (String(post.userId) !== String(userId)) notify(post.userId, { title: "💬 New comment", body: `${who}: ${body.slice(0, 80)}`, type: "MOMENT", extra: { momentId } });
  if (comment.replyToUserId && String(comment.replyToUserId) !== String(userId) && String(comment.replyToUserId) !== String(post.userId)) {
    notify(comment.replyToUserId, { title: "💬 New reply", body: `${who}: ${body.slice(0, 80)}`, type: "MOMENT", extra: { momentId } });
  }
  return comment;
};

const comments = async ({ momentId, start = 1, limit = 50 }) => {
  if (!mongoose.Types.ObjectId.isValid(momentId)) throw new MomentError("Invalid post.");
  const rows = await MomentComment.find({ momentId }).sort({ createdAt: 1 }).skip((start - 1) * limit).limit(limit).populate("userId", "_id name image").populate("replyToUserId", "_id name").lean();
  return rows.map(({ userId, replyToUserId, ...c }) => ({ ...c, user: userId, replyTo: replyToUserId }));
};

const remove = async ({ userId, momentId, isAdmin = false }) => {
  if (!mongoose.Types.ObjectId.isValid(momentId)) throw new MomentError("Invalid post.");
  const filter = isAdmin ? { _id: momentId } : { _id: momentId, userId };
  const m = await Moment.findOneAndDelete(filter).lean();
  if (!m) throw new MomentError("Post not found.");
  await Promise.all([MomentLike.deleteMany({ momentId }), MomentComment.deleteMany({ momentId })]);
  return m;
};

const report = async ({ momentId }) => {
  if (!mongoose.Types.ObjectId.isValid(momentId)) throw new MomentError("Invalid post.");
  const m = await Moment.findByIdAndUpdate(momentId, { $inc: { reportCount: 1 } }, { new: true }).select("reportCount").lean();
  if (!m) throw new MomentError("Post not found.");
  if (m.reportCount >= HIDE_AFTER_REPORTS) await Moment.updateOne({ _id: momentId }, { $set: { isHidden: true } });
};

module.exports = { MomentError, create, feed, toggleLike, addComment, comments, remove, report };
