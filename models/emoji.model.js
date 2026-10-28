const mongoose = require("mongoose");

//Emoji Chatroom: packs of emojis for the party-room chat, set in the admin panel. An emoji is a normal emoji character (typed
//into the message), a picture, or an animation (GIF / animated WebP) sent as a sticker that shows in the chat and on the seat.
const EMOJI_TYPES = ["emoji", "image", "animated"];

const emojiPackSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, required: true },
    icon: { type: String, default: "" }, //tab icon: an emoji character or a picture path
    sort: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, versionKey: false },
);
emojiPackSchema.index({ sort: 1, createdAt: 1 });

const emojiSchema = new mongoose.Schema(
  {
    packId: { type: mongoose.Schema.Types.ObjectId, ref: "EmojiPack", required: true },
    type: { type: String, enum: EMOJI_TYPES, required: true },
    char: { type: String, default: "" }, //type emoji
    image: { type: String, default: "" }, //type image / animated
    name: { type: String, trim: true, default: "" },
    sort: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    legacyId: { type: String, default: "" }, //bundled sticker id (older apps send it)
  },
  { timestamps: true, versionKey: false },
);
emojiSchema.index({ packId: 1, sort: 1, createdAt: 1 });
emojiSchema.index({ legacyId: 1 }, { partialFilterExpression: { legacyId: { $gt: "" } } });

const EmojiPack = mongoose.model("EmojiPack", emojiPackSchema);
const Emoji = mongoose.model("Emoji", emojiSchema);

module.exports = { EmojiPack, Emoji, EMOJI_TYPES };
