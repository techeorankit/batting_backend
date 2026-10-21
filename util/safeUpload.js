const multer = require("multer");
const path = require("path");

const storage = require("./multer");

const IMAGE_EXT = [".jpg", ".jpeg", ".png", ".webp", ".gif"];
const ANIMATION_EXT = [".svga", ".json"]; //SVGA and Lottie

//multer instance that only accepts images (and optionally animations), with a size limit
const safeUpload = ({ allowAnimation = false, maxMb = 5 } = {}) =>
  multer({
    storage,
    limits: { fileSize: maxMb * 1024 * 1024, files: 10 },
    fileFilter: (req, file, callback) => {
      const ext = path.extname(file.originalname || "").toLowerCase();
      const ok = IMAGE_EXT.includes(ext) || (allowAnimation && ANIMATION_EXT.includes(ext));
      if (!ok) return callback(new Error(`File type ${ext || "unknown"} is not allowed.`));
      callback(null, true);
    },
  });

//wraps a multer middleware so upload errors become a normal JSON response
const handleUpload = (middleware) => (req, res, next) =>
  middleware(req, res, (error) => {
    if (error) return res.status(200).json({ status: false, message: error.message || "Upload failed." });
    next();
  });

module.exports = { safeUpload, handleUpload };
