const mongoose = require("mongoose");

const { VOICE_ROOM_SEAT_COUNTS } = require("../types/constant");

const seatSchema = new mongoose.Schema(
  {
    index: { type: Number, required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    agoraUid: { type: Number, default: 0 },
    isLocked: { type: Boolean, default: false },
    isMuted: { type: Boolean, default: false }, //muted by owner/admin; the user cannot unmute themselves
    isSelfMuted: { type: Boolean, default: false },
  },
  { _id: false },
);

const voiceRoomSchema = new mongoose.Schema(
  {
    roomId: { type: String, unique: true, trim: true }, //public numeric id shown in the app
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    admins: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
    bannedUserIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
    mutedUserIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }], //"forbidden": cannot chat in this room
    micMode: { type: String, enum: ["free", "apply"], default: "free" }, //apply: members ask, moderators approve
    themeImage: { type: String, default: "" }, //owner's own background (theme "custom")
    //Chatroom Theme (admin): a theme key or "custom" (adminThemeImage) fixed on this room; the owner cannot change it
    adminTheme: { type: String, default: "" },
    adminThemeImage: { type: String, default: "" },
    adminThemeBy: { type: String, default: "" },
    adminThemeAt: { type: Date, default: null },
    //mic PK between two seated users: gifts they receive until endsAt decide the winner
    pk: {
      aUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
      bUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
      aScore: { type: Number, default: 0 },
      bScore: { type: Number, default: 0 },
      endsAt: { type: Date, default: null },
    },

    name: { type: String, trim: true, default: "" },
    announcement: { type: String, trim: true, default: "" },
    welcomeMessage: { type: String, trim: true, default: "" },
    coverImage: { type: String, default: "" },
    theme: { type: String, default: "" }, //"" = the default theme (Chatroom Theme); a theme key; or "custom" (themeImage)
    category: { type: String, trim: true, lowercase: true, default: "chat" },
    country: { type: String, trim: true, lowercase: true, default: "" },
    language: { type: String, trim: true, lowercase: true, default: "" },

    passwordHash: { type: String, default: "", select: false },
    isPasswordProtected: { type: Boolean, default: false },

    //party rooms are checked against VOICE_ROOM_SEAT_COUNTS by their controllers;
    //a video live has 1 broadcaster seat + setting.liveGuestSeats guest seats
    seatCount: { type: Number, default: 8, min: 2, max: Math.max(...VOICE_ROOM_SEAT_COUNTS) },
    seats: { type: [seatSchema], default: [] },

    channel: { type: String, unique: true },
    isActive: { type: Boolean, default: true },
    isSuspended: { type: Boolean, default: false }, //set by admin ("banned" in the Room list)
    //admin Room list: hidden rooms are left out of the app lists, pinned ones come first, recommended next
    isHidden: { type: Boolean, default: false },
    isPinned: { type: Boolean, default: false },
    verified: { type: require("./verifiedSchema"), default: () => ({}) }, //Official Verify: official room tick
    pinnedAt: { type: Date, default: null },
    isRecommended: { type: Boolean, default: false },

    participantCount: { type: Number, default: 0 },
    giftCoins: { type: Number, default: 0 }, //room popularity (a video live counts only its current session)
    lastActiveAt: { type: Date, default: Date.now },
    //"video": any user's camera live (the owner broadcasts on seat 0, guests may join seats with audio)
    mode: { type: String, enum: ["audio", "video"], default: "audio" },
    liveStartedAt: { type: Date, default: null },
    peakViewers: { type: Number, default: 0 },
    liveNotifiedAt: { type: Date, default: null }, //last "is live" push to followers (rate limit)
    //demo rooms (scripts/seedRoyalDemo.js): the cast is put back on its seats after every restart
    //and util/voiceRoomDemo.js plays chat, gifts and entries while real users are listening
    isDemo: { type: Boolean, default: false },
    demoCast: {
      type: [{ userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, seatIndex: { type: Number, default: -1 }, _id: false }], //-1 = audience
      default: [],
      select: false,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

voiceRoomSchema.index({ ownerId: 1 });
voiceRoomSchema.index({ ownerId: 1 }, { unique: true, name: "one_active_video_live_per_owner", partialFilterExpression: { mode: "video", isActive: true } });
voiceRoomSchema.index({ isActive: 1, isSuspended: 1, participantCount: -1, giftCoins: -1 });
voiceRoomSchema.index({ country: 1, isActive: 1 });

module.exports = mongoose.model("VoiceRoom", voiceRoomSchema);
