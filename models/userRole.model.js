const mongoose = require("mongoose");

const { ROLE_KEYS } = require("../types/roles");

//one grant of a display role to a user; kept after revocation/expiry as history
const userRoleSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    role: { type: String, enum: ROLE_KEYS, required: true },
    expiresAt: { type: Date, default: null }, //null = permanent
    note: { type: String, trim: true, default: "" },

    grantedByType: { type: String, enum: ["admin", "subadmin"], required: true },
    grantedById: { type: mongoose.Schema.Types.ObjectId, required: true },

    revokedAt: { type: Date, default: null },
    revokedById: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

userRoleSchema.index({ userId: 1, revokedAt: 1 });
userRoleSchema.index({ role: 1, revokedAt: 1 });
userRoleSchema.index({ expiresAt: 1 });

module.exports = mongoose.model("UserRole", userRoleSchema);
