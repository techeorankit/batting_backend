const mongoose = require("mongoose");

const firebaseAdmin = require("../util/privateKey"); //promise of the initialised firebase-admin
const User = require("../models/user.model");
const VoiceRoom = require("../models/voiceRoom.model");
const VoiceRoomMember = require("../models/voiceRoomMember.model");
const svc = require("../util/voiceRoom.service");
const extras = require("../util/roomExtras.service");
const { cleanChatImage } = require("../util/chatImage");
const { VOICE_ROOM_ROLE } = require("../types/constant");

const parse = (data) => {
  if (data && typeof data === "object") return data;
  try {
    return JSON.parse(data || "{}");
  } catch (_) {
    return {};
  }
};

const MESSAGE_INTERVAL_MS = 700;
const GAME_INTERVAL_MS = 2500;

//per-socket rate limit; returns false while the previous call is too recent
const throttle = (socket, key, ms) => {
  const now = Date.now();
  if (socket.data[key] && now - socket.data[key] < ms) return false;
  socket.data[key] = now;
  return true;
};

const hasPerk = async (userId, perk) => Boolean(await User.exists({ _id: userId, perks: perk }));

const { publicLook } = svc;

//Voice party room events. Identity comes from a verified Firebase ID token sent in voiceRoomJoin,
//never from ids the client puts in later payloads.
module.exports = (socket) => {
  const fail = (message) => socket.emit("voiceRoomError", { message });

  const context = async () => {
    const ctx = socket.data.voice;
    if (!ctx) return null;
    const room = await VoiceRoom.findById(ctx.roomObjectId);
    if (!room || !room.isActive || room.isSuspended) return null;
    return { ...ctx, room, role: svc.roleOf(room, ctx.userId) };
  };

  const requireContext = async () => {
    const ctx = await context();
    if (!ctx) fail("You are not in an active voice room.");
    return ctx;
  };

  const memberSocketId = async (roomObjectId, userId) => (await VoiceRoomMember.findOne({ roomId: roomObjectId, userId }).select("socketId").lean())?.socketId;

  socket.on("voiceRoomJoin", async (data) => {
    try {
      const { roomId, idToken } = parse(data);
      if (!roomId || !idToken) return fail("roomId and idToken are required.");

      const decoded = await (await firebaseAdmin).auth().verifyIdToken(idToken);
      const user = await User.findOne({ firebaseUid: decoded.uid }).select("_id name image uniqueId specialId isBlock perks nobilityName svipLevel displayRoles equipped").lean();
      if (!user || user.isBlock) return fail("User is not allowed.");

      const room = await svc.findRoom(roomId);
      if (!room || !room.isActive || room.isSuspended || room.isDemo) return fail("This room is not available.");

      //presence row is created by the REST join (password and ban checks live there)
      const member = await VoiceRoomMember.findOneAndUpdate({ roomId: room._id, userId: user._id }, { $set: { socketId: socket.id } }, { new: true }).lean();
      if (!member) return fail("Join the room first.");

      if (socket.data.voice && String(socket.data.voice.roomObjectId) !== String(room._id)) {
        socket.leave(svc.socketRoom(socket.data.voice.roomObjectId));
        socket.leave(svc.moderatorSocketRoom(socket.data.voice.roomObjectId));
      }

      socket.data.voice = { userId: String(user._id), roomObjectId: String(room._id), agoraUid: member.agoraUid, name: user.name, image: user.image, look: publicLook(user), isDemo: Boolean(room.isDemo) };
      socket.join(svc.socketRoom(room._id));
      if (svc.isModerator(room, user._id)) socket.join(svc.moderatorSocketRoom(room._id));

      const state = await svc.broadcastState(room._id);
      socket.emit("voiceRoomState", state);
      const seated = room.seats.some((seat) => String(seat.userId) === String(user._id));
      if (seated) socket.emit("voicePublisherToken", { token: svc.buildRtcToken(room.channel, member.agoraUid, true) });
      if (room.welcomeMessage) socket.emit("voiceRoomMessage", { type: "system", text: room.welcomeMessage, at: Date.now() });
      socket.to(svc.socketRoom(room._id)).emit("voiceRoomMessage", { type: "join", user: publicLook(user), at: Date.now() });
      //entry effect / vehicle / nobility arrival is shown to everyone, including the user who joined
      const look = publicLook(user);
      if (look.entry || look.vehicle || look.perks.includes("entry_effect") || look.nobilityName) io.in(svc.socketRoom(room._id)).emit("voiceRoomEntry", { user: look, at: Date.now() });
      //demo rooms: recent chat so the newcomer does not walk into a silent room
    } catch (error) {
      console.error("voiceRoomJoin", error?.message);
      fail("Could not join the room.");
    }
  });

  socket.on("voiceRoomLeave", async () => {
    const ctx = socket.data.voice;
    if (!ctx) return;
    socket.data.voice = null;
    socket.leave(svc.socketRoom(ctx.roomObjectId));
    socket.leave(svc.moderatorSocketRoom(ctx.roomObjectId));
    await svc.leaveRoom(ctx.roomObjectId, ctx.userId).catch((e) => console.error("voiceRoomLeave", e?.message));
  });

  socket.on("voiceSeatTake", async (data) => {
    try {
      const ctx = await requireContext();
      if (!ctx) return;
      const seatIndex = Number(parse(data).seatIndex);
      const seat = ctx.room.seats.find((s) => s.index === seatIndex);
      if (!seat) return fail("Invalid seat.");
      if (seat.isLocked && ctx.role === VOICE_ROOM_ROLE.MEMBER) return fail("This seat is locked.");
      if (ctx.room.micMode === "apply" && ctx.role === VOICE_ROOM_ROLE.MEMBER) return fail("Mic is in apply mode. Request the mic and wait for approval.");

      //owner/admin may sit on a locked seat; unlock it for them first
      if (seat.isLocked) await VoiceRoom.updateOne({ _id: ctx.room._id, "seats.index": seatIndex }, { $set: { "seats.$.isLocked": false } });

      const ok = await svc.takeSeat(ctx.room._id, ctx.userId, ctx.agoraUid, seatIndex);
      if (!ok) return fail("This seat is already taken.");

      await svc.broadcastState(ctx.room._id);
      socket.emit("voicePublisherToken", { token: svc.buildRtcToken(ctx.room.channel, ctx.agoraUid, true), seatIndex });
    } catch (error) {
      console.error("voiceSeatTake", error?.message);
      fail("Could not take the seat.");
    }
  });

  socket.on("voiceTokenRefresh", async () => {
    try {
      const ctx = await requireContext();
      if (!ctx) return;
      const seated = ctx.room.seats.some((seat) => String(seat.userId) === ctx.userId);
      socket.emit("voiceRtcToken", { token: svc.buildRtcToken(ctx.room.channel, ctx.agoraUid, seated) });
    } catch (error) {
      console.error("voiceTokenRefresh", error?.message);
      fail("Could not refresh voice connection.");
    }
  });

  socket.on("voiceSeatLeave", async () => {
    try {
      const ctx = await requireContext();
      if (!ctx) return;
      await svc.clearUserSeat(ctx.room._id, ctx.userId);
      await svc.broadcastState(ctx.room._id);
    } catch (error) {
      console.error("voiceSeatLeave", error?.message);
    }
  });

  socket.on("voiceSelfMute", async (data) => {
    try {
      const ctx = await requireContext();
      if (!ctx) return;
      const muted = Boolean(parse(data).muted);
      await VoiceRoom.updateOne(
        { _id: ctx.room._id },
        { $set: { "seats.$[s].isSelfMuted": muted } },
        { arrayFilters: [{ "s.userId": new mongoose.Types.ObjectId(ctx.userId) }] },
      );
      await svc.broadcastState(ctx.room._id);
    } catch (error) {
      console.error("voiceSelfMute", error?.message);
    }
  });

  //owner/admin seat controls: lock, unlock, moderation mute, remove from seat
  socket.on("voiceSeatControl", async (data) => {
    try {
      const ctx = await requireContext();
      if (!ctx) return;
      if (ctx.role === VOICE_ROOM_ROLE.MEMBER) return fail("Only the owner or admins can manage seats.");

      const { seatIndex, action } = parse(data);
      //"Lock all" / "Unlock all": every empty seat (people already on a mic stay there)
      if (action === "lockAll" || action === "unlockAll") {
        await VoiceRoom.updateOne({ _id: ctx.room._id }, { $set: { "seats.$[s].isLocked": action === "lockAll" } }, { arrayFilters: [{ "s.userId": null }] });
        return void (await svc.broadcastState(ctx.room._id));
      }
      const seat = ctx.room.seats.find((s) => s.index === Number(seatIndex));
      if (!seat) return fail("Invalid seat.");

      //admins cannot act on the owner or other admins
      if (seat.userId && ctx.role === VOICE_ROOM_ROLE.ADMIN && svc.roleOf(ctx.room, seat.userId) !== VOICE_ROOM_ROLE.MEMBER) {
        return fail("You cannot manage this user.");
      }
      //anti-ban privilege: room admins cannot mute or move this user (the owner still can)
      if (seat.userId && ctx.role === VOICE_ROOM_ROLE.ADMIN && ["mute", "remove", "lock"].includes(action) && (await hasPerk(seat.userId, "anti_ban"))) {
        return fail("This user has the Anti-ban privilege.");
      }

      const set = {};
      if (action === "lock") Object.assign(set, { "seats.$.isLocked": true, "seats.$.userId": null, "seats.$.agoraUid": 0 });
      else if (action === "unlock") set["seats.$.isLocked"] = false;
      else if (action === "mute") set["seats.$.isMuted"] = true;
      else if (action === "unmute") set["seats.$.isMuted"] = false;
      else if (action === "remove") Object.assign(set, { "seats.$.userId": null, "seats.$.agoraUid": 0, "seats.$.isMuted": false });
      else return fail("Unknown seat action.");

      await VoiceRoom.updateOne({ _id: ctx.room._id, "seats.index": seat.index }, { $set: set });

      if (seat.userId && ["lock", "remove", "mute"].includes(action)) {
        const targetSocket = await memberSocketId(ctx.room._id, seat.userId);
        if (targetSocket) io.to(targetSocket).emit("voiceSeatModerated", { action, seatIndex: seat.index });
      }
      await svc.broadcastState(ctx.room._id);
    } catch (error) {
      console.error("voiceSeatControl", error?.message);
      fail("Seat action failed.");
    }
  });

  socket.on("voiceMicRequest", async () => {
    const ctx = await requireContext();
    if (!ctx) return;
    io.in(svc.moderatorSocketRoom(ctx.room._id)).emit("voiceMicRequested", { user: { _id: ctx.userId, name: ctx.name, image: ctx.image }, at: Date.now() });
    socket.emit("voiceRoomMessage", { type: "system", text: "Your request to speak was sent.", at: Date.now() });
  });

  socket.on("voiceMicApprove", async (data) => {
    try {
      const ctx = await requireContext();
      if (!ctx) return;
      if (ctx.role === VOICE_ROOM_ROLE.MEMBER) return fail("Only the owner or admins can approve.");

      const { userId, approve } = parse(data);
      if (!mongoose.Types.ObjectId.isValid(userId)) return fail("Invalid user.");
      const member = await VoiceRoomMember.findOne({ roomId: ctx.room._id, userId }).lean();
      if (!member) return fail("The user left the room.");

      if (!approve) {
        if (member.socketId) io.to(member.socketId).emit("voiceMicRejected", {});
        return;
      }

      const seatIndex = svc.firstFreeSeat(ctx.room);
      if (seatIndex === undefined) return fail("No free seat.");
      const ok = await svc.takeSeat(ctx.room._id, userId, member.agoraUid, seatIndex);
      if (!ok) return fail("Seat was taken, try again.");

      await svc.broadcastState(ctx.room._id);
      if (member.socketId) io.to(member.socketId).emit("voicePublisherToken", { token: svc.buildRtcToken(ctx.room.channel, member.agoraUid, true), seatIndex });
    } catch (error) {
      console.error("voiceMicApprove", error?.message);
      fail("Could not approve.");
    }
  });

  socket.on("voiceKick", async (data) => {
    try {
      const ctx = await requireContext();
      if (!ctx) return;
      const { userId, ban } = parse(data);
      if (!mongoose.Types.ObjectId.isValid(userId)) return fail("Invalid user.");
      if (ctx.role === VOICE_ROOM_ROLE.MEMBER) return fail("Only the owner or admins can remove users.");
      if (svc.roleOf(ctx.room, userId) === VOICE_ROOM_ROLE.OWNER) return fail("The owner cannot be removed.");
      if (ctx.role === VOICE_ROOM_ROLE.ADMIN && svc.roleOf(ctx.room, userId) === VOICE_ROOM_ROLE.ADMIN) return fail("Admins cannot remove admins.");
      if (ctx.role === VOICE_ROOM_ROLE.ADMIN && (await hasPerk(userId, "anti_ban"))) return fail("This user has the Anti-ban privilege.");
      if (ban && (await hasPerk(userId, "anti_blacklist"))) return fail("This user has the Anti-blacklist privilege and cannot be banned.");

      const targetSocket = await memberSocketId(ctx.room._id, userId);
      if (ban) await VoiceRoom.updateOne({ _id: ctx.room._id }, { $addToSet: { bannedUserIds: userId } });
      await svc.leaveRoom(ctx.room._id, userId);

      if (targetSocket) {
        io.to(targetSocket).emit("voiceRoomKicked", { roomId: String(ctx.room._id), banned: Boolean(ban) });
        io.in(targetSocket).socketsLeave([svc.socketRoom(ctx.room._id), svc.moderatorSocketRoom(ctx.room._id)]);
      }
    } catch (error) {
      console.error("voiceKick", error?.message);
      fail("Could not remove the user.");
    }
  });

  socket.on("voiceMessage", async (data) => {
    const ctx = socket.data.voice;
    if (!ctx) return;
    const now = Date.now();
    if (socket.data.voiceLastMessageAt && now - socket.data.voiceLastMessageAt < MESSAGE_INTERVAL_MS) return;
    socket.data.voiceLastMessageAt = now;

    const body = parse(data);
    const text = String(body.text || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 300);
    //a photo: uploaded first (POST /api/client/royal/chat/image), only our stored path is accepted
    const image = cleanChatImage(body.image);
    if (body.image && !image) return fail("This photo cannot be sent.");
    if (!text && !image) return;
    if (await extras.isMuted(ctx.roomObjectId, ctx.userId)) return fail("You are forbidden to chat in this room.");
    io.in(svc.socketRoom(ctx.roomObjectId)).emit("voiceRoomMessage", { type: image ? "image" : "text", text, image, user: ctx.look || { _id: ctx.userId, name: ctx.name, image: ctx.image }, at: now });
    if (ctx.isDemo) require("../util/voiceRoomDemo").react(ctx.roomObjectId, "message", ctx.name);
  });

  //animated sticker shown above the sender (and in the chat)
  socket.on("voiceSticker", async (data) => {
    try {
      const ctx = socket.data.voice;
      if (!ctx || !throttle(socket, "voiceLastStickerAt", 1500)) return;
      //an Emoji Chatroom picture / animation (or a bundled sticker id from older apps)
      const sticker = await require("../util/emoji.service").resolveSticker(String(parse(data).stickerId || ""), extras.stickerById);
      if (!sticker) return fail("Sticker not found.");
      if (await extras.isMuted(ctx.roomObjectId, ctx.userId)) return fail("You are forbidden to chat in this room.");
      io.in(svc.socketRoom(ctx.roomObjectId)).emit("voiceRoomSticker", { sticker, user: ctx.look || { _id: ctx.userId, name: ctx.name, image: ctx.image }, at: Date.now() });
    } catch (error) {
      console.error("voiceSticker", error?.message);
    }
  });

  //dice / rock-paper-scissors / lucky number: rolled on the server, shown to the whole room
  socket.on("voiceGame", async (data) => {
    try {
      const ctx = socket.data.voice;
      if (!ctx) return;
      if (!throttle(socket, "voiceLastGameAt", GAME_INTERVAL_MS)) return fail("Please wait a moment.");
      const { game, pick } = parse(data);
      const result = extras.playGame({ game: String(game || ""), pick: String(pick || "") });
      io.in(svc.socketRoom(ctx.roomObjectId)).emit("voiceRoomGame", { ...result, user: ctx.look || { _id: ctx.userId, name: ctx.name, image: ctx.image }, at: Date.now() });
    } catch (error) {
      if (error instanceof extras.RoomError) return fail(error.message);
      console.error("voiceGame", error?.message);
    }
  });

  //mic PK: owner/admin picks two seated users; gifts they receive are the score
  socket.on("voicePkStart", async (data) => {
    try {
      const ctx = await requireContext();
      if (!ctx) return;
      if (ctx.role === VOICE_ROOM_ROLE.MEMBER) return fail("Only the owner or admins can start a PK.");
      const { aUserId, bUserId, minutes } = parse(data);
      await extras.startPk({ room: ctx.room, aUserId, bUserId, minutes });
    } catch (error) {
      if (error instanceof extras.RoomError) return fail(error.message);
      console.error("voicePkStart", error?.message);
      fail("Could not start the PK.");
    }
  });

  socket.on("voicePkEnd", async () => {
    try {
      const ctx = await requireContext();
      if (!ctx) return;
      if (ctx.role === VOICE_ROOM_ROLE.MEMBER) return fail("Only the owner or admins can end a PK.");
      await extras.finishPk(ctx.room._id);
    } catch (error) {
      console.error("voicePkEnd", error?.message);
    }
  });

  socket.on("voiceGift", async (data) => {
    const ctx = await requireContext();
    if (!ctx) return;
    const { receiverId, receiverIds, giftId, giftCount, requestId } = parse(data);
    const announce = (result) =>
      io.in(svc.socketRoom(ctx.room._id)).emit("voiceRoomGift", {
        sender: { _id: ctx.userId, name: ctx.name, image: ctx.image },
        receiver: { _id: result.receiver._id, name: result.receiver.name, image: result.receiver.image },
        gift: result.gift,
        giftCount: result.count,
        totalCoin: result.totalCoin,
        at: Date.now(),
      });
    const pkUpdate = async () => {
      if (!ctx.room.pk?.endsAt) return;
      const pk = extras.pkState(await VoiceRoom.findById(ctx.room._id).select("pk").lean());
      if (pk) io.in(svc.socketRoom(ctx.room._id)).emit("voiceRoomPk", pk);
    };
    //"All": one gift to each chosen member
    if (Array.isArray(receiverIds)) {
      try {
        const out = await svc.sendGiftToMany({ room: ctx.room, senderId: ctx.userId, receiverIds, giftId, giftCount, requestId });
        out.results.forEach(announce);
        socket.emit("voiceGiftAck", { requestId, coin: out.senderCoin, sent: out.results.length, ...(out.error ? { error: out.error } : {}) });
        if (out.results.length) await pkUpdate();
      } catch (error) {
        if (error instanceof svc.VoiceGiftError) return socket.emit("voiceGiftAck", { requestId, error: error.message });
        console.error("voiceGift all", error?.message);
        socket.emit("voiceGiftAck", { requestId, error: "Gift failed, please try again." });
      }
      return;
    }
    try {
      const result = await svc.sendGift({ room: ctx.room, senderId: ctx.userId, receiverId, giftId, giftCount, requestId });
      if (result.duplicate) return socket.emit("voiceGiftAck", { requestId, duplicate: true });

      socket.emit("voiceGiftAck", { requestId, coin: result.senderCoin });
      io.in(svc.socketRoom(ctx.room._id)).emit("voiceRoomGift", {
        sender: { _id: ctx.userId, name: ctx.name, image: ctx.image },
        receiver: { _id: result.receiver._id, name: result.receiver.name, image: result.receiver.image },
        gift: result.gift,
        giftCount: result.count,
        totalCoin: result.totalCoin,
        at: Date.now(),
      });
      if (ctx.room.pk?.endsAt) {
        const pk = extras.pkState(await VoiceRoom.findById(ctx.room._id).select("pk").lean());
        if (pk) io.in(svc.socketRoom(ctx.room._id)).emit("voiceRoomPk", pk);
      }
    } catch (error) {
      if (error instanceof svc.VoiceGiftError) return socket.emit("voiceGiftAck", { requestId, error: error.message });
      console.error("voiceGift", error?.message);
      socket.emit("voiceGiftAck", { requestId, error: "Gift failed, please try again." });
    }
  });

  socket.on("disconnect", async () => {
    const ctx = socket.data.voice;
    if (!ctx) return;
    // Keep the seat briefly so a reconnect can rebind without another password.
    setTimeout(() => {
      svc.leaveRoom(ctx.roomObjectId, ctx.userId, socket.id).catch((e) => console.error("voice disconnect", e?.message));
    }, 20000).unref?.();
  });
};
