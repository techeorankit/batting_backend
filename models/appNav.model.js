const mongoose = require("mongoose");

//App navigation managed from the admin panel: the items of the bottom bar and of the top header bar,
//and each bar's look (background picture and colours).
const NAV_BARS = ["bottom", "top"];

//what an item opens. Tab screens can be pages of the bottom bar; the others open on top of it.
const NAV_TAB_SCREENS = ["party", "moments", "messages", "me", "match", "explore", "games", "live"];
const NAV_ACTION_SCREENS = ["search", "myRoom", "create", "goLive", "wheel", "ranking", "mall", "family", "wallet", "topup", "cp", "weeklyStar", "level"];
const NAV_SCREENS = [...NAV_TAB_SCREENS, ...NAV_ACTION_SCREENS, "link"];

//built-in icons the app can draw when no picture is uploaded
const NAV_ICONS = [
  "favorite", "public", "chat", "person", "mic", "celebration", "sports_esports", "videocam", "search", "add", "casino", "emoji_events", "store",
  "groups", "photo", "wallet", "home", "star", "explore", "notifications", "local_fire_department", "card_giftcard", "diamond", "crown",
];

const appNavItemSchema = new mongoose.Schema(
  {
    bar: { type: String, enum: NAV_BARS, required: true },
    label: { type: String, trim: true, required: true, maxlength: 20 },
    screen: { type: String, enum: NAV_SCREENS, required: true },
    link: { type: String, trim: true, default: "" }, //https address when screen is "link"
    iconName: { type: String, enum: [...NAV_ICONS, ""], default: "" },
    icon: { type: String, default: "" }, //uploaded picture (wins over iconName)
    activeIcon: { type: String, default: "" }, //picture while selected (optional)
    isVisible: { type: Boolean, default: true }, //hidden items are not sent to the app
    isEnabled: { type: Boolean, default: true }, //disabled items show greyed out and say disabledMessage
    disabledMessage: { type: String, trim: true, default: "", maxlength: 80 },
    badge: { type: String, trim: true, default: "", maxlength: 6 }, //small label such as NEW or HOT
    isCenter: { type: Boolean, default: false }, //bottom bar: the raised centre button (one at most)
    placement: { type: String, enum: ["tab", "button"], default: "tab" }, //top bar: text tab on the left or round button on the right
    sort: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);
appNavItemSchema.index({ bar: 1, sort: 1 });

const appNavStyleSchema = new mongoose.Schema(
  {
    bar: { type: String, enum: NAV_BARS, required: true, unique: true },
    backgroundImage: { type: String, default: "" },
    backgroundColor: { type: String, default: "" }, //#RRGGBB, empty = the app's own design
    activeColor: { type: String, default: "" },
    textColor: { type: String, default: "" },
    activeTextColor: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false },
);

module.exports = {
  AppNavItem: mongoose.model("AppNavItem", appNavItemSchema),
  AppNavStyle: mongoose.model("AppNavStyle", appNavStyleSchema),
  NAV_BARS,
  NAV_TAB_SCREENS,
  NAV_ACTION_SCREENS,
  NAV_SCREENS,
  NAV_ICONS,
};
