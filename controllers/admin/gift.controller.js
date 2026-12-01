const Gift = require("../../models/gift.model");
const GiftCategory = require("../../models/giftCategory.model");

//deletefile
const { deleteFile, deleteFiles } = require("../../util/deletefile");

//create gift
exports.addGift = async (req, res, next) => {
  try {
    const { type, giftCategoryId, coin } = req.body;

    if (!type || !giftCategoryId || !coin) {
      if (req.files) deleteFiles(req.files);
      return res.status(200).json({ status: false, message: "Oops! Invalid details." });
    }

    const giftCategory = await GiftCategory.findById(giftCategoryId).select("_id name").lean();

    if (!giftCategory) {
      if (req.files) deleteFiles(req.files);
      return res.status(200).json({ status: false, message: "GiftCategory does not exist." });
    }

    const giftData = {
      type,
      giftCategoryId,
      title: String(req.body.title || "").trim(),
      coin: coin,
      image: req.files?.image ? req.files.image[0].path : "",
      svgaImage: type == 3 && req.files?.svgaImage ? req.files.svgaImage[0].path : "",
      filename: req.files?.image ? req.files?.image[0].filename : "",
    };

    const gift = new Gift(giftData);
    await gift.save();

    return res.status(200).json({ status: true, message: "Gift has been created by the admin.", data: { ...gift.toObject(), giftCategory } });
  } catch (error) {
    if (req.files) deleteFiles(req.files);
    console.error(error);
    return res.status(500).json({ status: false, message: error.message || "Internal Server Error" });
  }
};

//update gift
exports.modifyGift = async (req, res, next) => {
  try {
    const { giftId } = req.query;
    const { giftCategoryId } = req.body;

    if (!giftId) {
      if (req.files) deleteFiles(req.files);
      return res.status(200).json({ status: false, message: "giftId must be required." });
    }

    const [gift, giftCategory] = await Promise.all([
      Gift.findById(giftId).select("_id giftCategoryId title type coin image svgaImage"),
      giftCategoryId ? GiftCategory.findById(giftCategoryId).select("_id name").lean() : null,
    ]);

    if (!gift) {
      if (req.files) deleteFiles(req.files);
      return res.status(200).json({ status: false, message: "gift does not found." });
    }

    if (giftCategoryId && !giftCategory) {
      if (req.files) deleteFiles(req.files);
      return res.status(200).json({ status: false, message: "GiftCategory does not found." });
    }

    if (req.body.title !== undefined) gift.title = String(req.body.title).trim();
    gift.type = req.body.type ? req.body.type : gift.type;
    gift.coin = req.body.coin ? req.body.coin : gift.coin;
    gift.giftCategoryId = req.body.giftCategoryId ? req.body.giftCategoryId : gift.giftCategoryId;

    if (req.files.image) {
      if (gift.image) {
        deleteFile(gift?.image);
      }

      gift.image = req.files.image ? req.files.image[0].path : gift.image;
    }

    if (req.body.type == 3 && req.files.svgaImage) {
      if (gift.svgaImage) {
        deleteFile(gift?.svgaImage);
      }

      gift.svgaImage = req.files.svgaImage ? req.files.svgaImage[0].path : gift.svgaImage;
    }

    await gift.save();

    return res.status(200).json({ status: true, message: "Gift has been updated by the admin.", data: { ...gift.toObject(), giftCategory } });
  } catch (error) {
    if (req.files) deleteFiles(req.files);
    console.log(error);
    return res.status(200).json({ status: false, message: error.message || "Internal Server Error" });
  }
};

//get gifts
exports.retrieveGifts = async (req, res, next) => {
  try {
    const gift = await Gift.aggregate([
      {
        $match: { isDelete: false },
      },
      {
        $lookup: {
          from: "giftcategories",
          localField: "giftCategoryId",
          foreignField: "_id",
          as: "category",
        },
      },
      {
        $unwind: {
          path: "$category",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $group: {
          _id: "$giftCategoryId",
          categoryName: { $first: "$category.name" },
          gifts: {
            $push: {
              _id: "$_id",
              title: "$title",
              type: "$type",
              image: "$image",
              svgaImage: "$svgaImage",
              coin: "$coin",
              createdAt: "$createdAt",
            },
          },
        },
      },
      { $sort: { "gifts.createdAt": -1 } },
    ]);

    return res.status(200).json({
      status: true,
      message: "Retrive gifts for the admin.",
      data: gift,
    });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ status: false, message: error.message || "Internal Server Error" });
  }
};

//delete gift
exports.discardGift = async (req, res, next) => {
  try {
    const { giftId } = req.query;

    if (!giftId) {
      return res.status(200).json({ status: false, message: "giftId must be required." });
    }

    const gift = await Gift.findById(giftId).select("_id").lean();
    if (!gift) {
      return res.status(200).json({ status: false, message: "Gift does not exist." });
    }

    res.status(200).json({ status: true, message: "Gift has been marked as deleted by the admin." });

    //await Gift.findByIdAndUpdate(giftId, { isDelete: true });
    await Gift.findByIdAndDelete(giftId);
  } catch (error) {
    return res.status(500).json({ status: false, message: error.message || "Internal Server Error" });
  }
};
