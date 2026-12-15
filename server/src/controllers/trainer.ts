import { Request, Response } from "express";
import { randomUUID } from "crypto";
import { TrainerProfileCreationAttributes, subStatus, BillingProvider } from "../types/trainer";
import { sendError, sendSuccess } from "../utils/response";
import { getSequelizeValidationErrors } from "../utils/errors";
import { Trainer } from "../models/trainer";
import { Specialization } from "../models/specialization";
import { Op, FindAttributeOptions, Order, Transaction, Utils } from "sequelize";
import { unaccentILike } from "../utils/search";
import { minSessionPriceAttribute, minSessionPriceExpression } from "../utils/pricing";
import { User } from "../models/user";
import { UserRole } from "../types/common";
import { S3ImageService } from "../services/s3ImageService";
import { Sequelize } from "sequelize";
import "../utils/helper";
import { TrainerImage } from "../models/trainerImage";
import { TrainerTransformation } from "../models/trainerTransformation";
import { TrainerSpecialization } from "../models/trainerSpecialization";
import { TrainerGym } from "../models/trainerGym";
import { Gym } from "../models/gym";
import { stripe } from "../config/stripe";
import { makeUniqueSlug, trainerSlugBase } from "../utils/slug";
import { isMockTrainerEmail, mockVisibilityWhere } from "../utils/mockTrainer";
import { trainerPublicUrl } from "../utils/publicUrl";
import { trackTrainerProfileView } from "../services/profileViewTracking";
import { ProfileViewEvent } from "../models/profileViewEvent";
import { getTrainerAnalytics as getTrainerAnalyticsData } from "../services/trainerAnalytics";
import sequelize from "../db";
import { TrainerScheduleSlot } from "../models/trainerScheduleSlot";
import { TrainerWorkingHour } from "../models/trainerWorkingHour";
import { TrainerBlockedDate } from "../models/trainerBlockedDate";
import { TrainerPackage } from "../models/trainerPackage";
import { Review } from "../models/review";
import { BillingTransaction } from "../models/billingTransaction";
import { Issue } from "../models/issue";
import {
  buildPointFromLatLng,
  isValidLatitude,
  isValidLongitude,
  toFiniteNumber,
} from "../utils/geo";
import { resolveEntitlement } from "../services/billing/domain";
import { SystemClock } from "../services/billing/adapters/SystemClock";
import { isRevenueCatOnlyMode } from "../config/billingMode";
import { toBillingState } from "../services/billing/trainerBillingState";
import { billingService } from "../services/billing";
import { getMutuallyBlockedUserIds } from "../services/userBlocks";
import { recordTrainerContact } from "../services/trainerContactAlerts";
import { getRequestIp } from "../services/posterScanCounting";
import { TrainerContactChannel, TrainerContactEvent } from "../models/trainerContactEvent";
import { TrainerClient } from "../models/trainerClient";
import { ClientSessionPack } from "../models/clientSessionPack";
import { TrainerInviteCode } from "../models/trainerInviteCode";

const billingClock = new SystemClock();

const resolveTrainerEntitlement = (trainer: Trainer) =>
  resolveEntitlement(toBillingState(trainer), {
    isRevenueCatOnly: isRevenueCatOnlyMode(),
    clock: billingClock,
  });


interface SearchQuery {
  // Text search
  q?: string; // General search query

  // Location filters
  city?: string;
  state?: string;
  country?: string;
  lat?: string;
  lng?: string;
  radius?: string; // in km
  radiusKm?: string;

  // Rate filters
  minRate?: string;
  maxRate?: string;
  rateType?: "hourly" | "session"; // Which rate to filter by

  // Experience filters
  minExperience?: string;
  maxExperience?: string;

  // Rating filters
  minRating?: string;

  // Specialization filters
  specializations?: string; // Comma-separated IDs

  // Availability
  isAvailable?: string; // 'true' or 'false'
  isFeatured?: string;
  freeFirstSession?: string;
  gender?: "male" | "female" | "non_binary";

  // Sorting
  sortBy?:
    | "totalRating"
    | "experienceYears"
    | "hourlyRate"
    | "sessionRate"
    | "minSessionPrice"
    | "reviewCount"
    | "createdAt"
    | "distance";
  sortOrder?: "asc" | "desc";

  // Pagination
  page?: string;
  limit?: string;
}

const getSpecializationsForTrainers = async (trainerIds: number[]) => {
  if (trainerIds.length === 0) return new Map();

  const trainerSpecializations = await TrainerSpecialization.findAll({
    where: { trainerId: trainerIds },
    include: [
      {
        model: Specialization,
        attributes: ["id", "name", "description", "iconUrl"],
      },
    ],
    raw: false, // Important: get full model instances
  });

  // Group by trainerId
  const map = new Map<number, any[]>();

  trainerSpecializations.forEach((ts) => {
    if (!map.has(ts.trainerId)) {
      map.set(ts.trainerId, []);
    }

    // Create a combined object with specialization + through data
    const specWithThrough = {
      ...ts.specialization.toJSON(),
      TrainerSpecialization: {
        experienceLevel: ts.experienceLevel,
        certification: ts.certification,
      },
    };

    map.get(ts.trainerId)!.push(specWithThrough);
  });

  return map;
};

const ensureTrainerPublicId = async (trainer: Trainer): Promise<string> => {
  if (trainer.publicId) {
    return trainer.publicId;
  }

  const generated = randomUUID();
  console.log(`!!!!!!!!!!!!!!Generated publicId ${generated} for trainer ${trainer.id}`);
  await trainer.update({ publicId: generated });
  return generated;
};

export const getTrainerAnalytics = async (
  req: Request,
  res: Response
) => {
  try {
    if (!req.user) {
      sendError(res, 401, "User is not authenticated");
      return;
    }

    if (req.user.role !== UserRole.TRAINER) {
      sendError(res, 403, "You are not a trainer");
      return;
    }

    const trainer = await Trainer.findOne({
      where: { userId: req.user.id },
    });

    if (!trainer) {
      sendError(res, 404, "Trainer profile not found");
      return;
    }

    const analytics = await getTrainerAnalyticsData(trainer.id, trainer.profileViews || 0);

    // Builds released before this screen was rebuilt read the old fields and
    // crash on Object.values(undefined) without them. They get the old shape
    // with the demographics empty and no viewer IPs; drop this once the minimum
    // app version is past that release.
    const thisWeekViews = analytics.days.reduce((sum, d) => sum + d.views, 0);
    const legacy = {
      uniqueViewEvents: thisWeekViews,
      viewsByDay: analytics.days.map((d) => ({ date: d.date, label: d.date, count: d.views })),
      sourceBreakdown: analytics.sources,
      ageBreakdown: {
        under_18: 0, "18_24": 0, "25_34": 0, "35_44": 0, "45_54": 0, "55_plus": 0,
        unknown: thisWeekViews,
      },
      sexBreakdown: {
        male: 0, female: 0, non_binary: 0, other: 0, prefer_not_to_say: 0,
        unknown: thisWeekViews,
      },
      recentViews: [],
    };

    sendSuccess(res, 200, "Trainer analytics retrieved successfully", { ...analytics, ...legacy });
  } catch (error) {
    console.error("Error while fetching trainer analytics", error);
    sendError(res, 500, "Failed to retrieve trainer analytics");
  }
};

export const createTrainer = async (
  req: Request<{}, {}, TrainerProfileCreationAttributes>,
  res: Response
) => {
  try {
    const userId = req.user.id;
    // `gender` is stored on the user (users.sex), not the trainer profile.
    // Optional here so builds released before the gender picker can still
    // create a profile; the app makes it required.
    const { specializationIds, gender, ...profileData } = req.body as TrainerProfileCreationAttributes & {
      gender?: "male" | "female" | "non_binary";
    };

    if (req.user.role === "trainer") {
      sendError(res, 400, "You are a trainer already");
      return;
    }

    if (await Trainer.findOne({ where: { userId: req.user.id } })) {
      sendError(res, 400, "A trainer profile already exists");
      return;
    }

    if (specializationIds && specializationIds.length > 0) {
      const validSpecializations = await Specialization.findAll({
        where: { id: { [Op.in]: specializationIds }, isActive: true },
      });
      if (specializationIds?.length != validSpecializations.length) {
        sendError(res, 400, "One or more specializations are invalid");
        return;
      }
    }
    const user = await User.findByPk(userId);
    if (!user) {
      sendError(res, 404, "User not found");
      return;
    }

    const currentDate = new Date();
    const trialEndsAt = currentDate;
    // In revenuecat_only mode nobody can ever pay through Stripe, so creating a
    // customer here is an external call on the signup path — one more way signup
    // can fail — and sends a name and email to a processor that will never bill
    // them. createStripeSubscription creates one on demand if Stripe is enabled.
    const stripeCustomerId = isRevenueCatOnlyMode()
      ? ""
      : (
        await stripe.customers.create({
          email: user.email,
          name: `${user.firstName} ${user.lastName}`,
          metadata: {
            userId: user.id.toString(), // Pro-tip: Link Stripe back to your DB ID
          },
        })
      ).id;
    const stripeSubscriptionId = "";
    const subscriptionStatus = subStatus.TRIAL;
    const currentPeriodEndsAt = null;

    const trainerLocation = buildPointFromLatLng(
      toFiniteNumber(profileData.latitude),
      toFiniteNumber(profileData.longitude)
    );

    // Readable identifier for the public page at /t/<slug>. Resolved against the
    // existing slugs so a second Andrei Popescu becomes andrei-popescu-2, and set
    // at insert time so a row is never briefly without one.
    const slug = await makeUniqueSlug(
      trainerSlugBase(user.firstName, user.lastName, randomUUID()),
      async (candidate) => (await Trainer.count({ where: { slug: candidate } })) > 0
    );

    // The role and the trainer row are written together or not at all. The role
    // used to be saved first, on its own, so any failure after it (a bio over the
    // old VARCHAR(255)) left a "trainer" with no trainer profile: the app showed
    // "No trainer found" behind a Login button, and every retry answered "You are
    // a trainer already".
    const trainer = await sequelize.transaction(async (transaction) => {
      user.role = UserRole.TRAINER;
      if (gender) user.sex = gender;
      await user.save({ transaction });

      const created = await Trainer.create(
        {
          userId: userId,
          slug,
          bio: profileData.bio,
          experienceYears: profileData.experienceYears,
          hourlyRate: profileData.hourlyRate,
          sessionRate: profileData.sessionRate,
          locationCity: profileData.locationCity,
          locationState: profileData.locationState,
          locationCountry: profileData.locationCountry,
          latitude: profileData.latitude,
          longitude: profileData.longitude,
          instagramUrl: profileData.instagramUrl,
          facebookUrl: profileData.facebookUrl,
          whatsappUrl: profileData.whatsappUrl,
          location: trainerLocation ?? undefined,
          trialEndsAt,
          stripeCustomerId,
          stripeSubscriptionId,
          subscriptionStatus,
          // In the same insert, so a mock is never public, not even for a moment.
          isMock: isMockTrainerEmail(user.email),
        },
        { transaction }
      );

      if (specializationIds && specializationIds.length > 0) {
        const uniqueSpecializationIds = [...new Set(specializationIds)];
        await TrainerSpecialization.bulkCreate(
          uniqueSpecializationIds.map((specializationId) => ({
            trainerId: created.id,
            specializationId,
            experienceLevel: "beginner",
          })),
          { transaction }
        );
      }

      return created;
    });

    // Free access until converted. Awaited: trialEndsAt above is already in the
    // past, so until this writes the grant row the trainer is unentitled and every
    // endpoint behind the `subscription` middleware answers 402 — which silently
    // ate the packages the app posts right after signup. Only the local write is
    // awaited; grantFreeAccess pushes to RevenueCat in the background, so a slow
    // or down RevenueCat still cannot fail or delay signup. After the commit: it
    // reads the trainer row on its own connection, which cannot see it before.
    await billingService.grantFreeAccess(userId).catch((grantError) => {
      console.error("Free access grant failed", { userId }, grantError);
    });

    const trainerWithSpecializations = await Trainer.findByPk(trainer.id, {
      attributes: { exclude: ["id", "userId"] },
      include: [
        {
          model: Specialization,
          attributes: ["id", "name", "description", "iconUrl"],
          through: { attributes: [] },
        },
      ],
    });

    const { userId: trainerUserId, id, ...trainerData } = trainer.toJSON();
    if (!trainer) {
      sendError(res, 400, "Creating trainer profile has failed");
    }
    sendSuccess(
      res,
      200,
      "Trainer profile created succesfully",
      (trainerWithSpecializations?.toJSON() as any) || trainerData
    );
  } catch (error: unknown) {
    console.error("Error at creating trainer profile", error);
    const validationErrors = getSequelizeValidationErrors(error);
    if (validationErrors) {
      sendError(res, 400, "Validation trainer error", validationErrors);
      return;
    }
    sendError(res, 500, "Unexpected error while creating trainer happened");
  }
};

/**
 * POST /trainer/:trainerId/contact — the app reports a tap on one of the
 * trainer's contact buttons. Always 204 once validated: the app fires this
 * and forgets, so an ignored tap needs no different answer.
 */
export const recordContact = async (
  req: Request<{ trainerId: string }, {}, { channel: TrainerContactChannel }> & {
    user?: { id?: number };
  },
  res: Response
) => {
  try {
    const identifier = String(req.params.trainerId).trim();
    const numericId = Number(identifier);
    // Another account's mock trainer is "not found", like a wrong id.
    const trainer = await Trainer.findOne({
      where: {
        [Op.and]: [
          /^\d+$/.test(identifier) ? { id: numericId } : { publicId: identifier },
          mockVisibilityWhere(typeof req.user?.id === "number" ? req.user.id : null),
        ],
      },
    });

    if (!trainer) {
      sendError(res, 404, "Trainer not found");
      return;
    }

    await recordTrainerContact({
      trainer,
      userId: typeof req.user?.id === "number" ? req.user.id : null,
      ip: getRequestIp(req),
      channel: req.body.channel,
    });

    res.status(204).end();
  } catch (error) {
    console.error("[CONTACT] record failed:", error);
    sendError(res, 500, "Could not record the contact.");
  }
};

export const getTrainer = async (
  req: Request<{ trainerId: string }, {}, {}>,
  res: Response
) => {
  try {
    const trainerIdentifier = String(req.params.trainerId || "").trim();
    if (!trainerIdentifier) {
      sendError(res, 400, "The trainer id is invalid");
      return;
    }

    const numericTrainerId = Number(trainerIdentifier);
    const isNumericTrainerId = Number.isFinite(numericTrainerId) && numericTrainerId > 0;

    const trainerWhere = isNumericTrainerId
      ? { id: numericTrainerId }
      : { publicId: trainerIdentifier };

    const trainer = await Trainer.findOne({
      // Another account's mock trainer is "not found", like a wrong id.
      where: { [Op.and]: [trainerWhere, mockVisibilityWhere(req.user?.id ?? null)] },
      attributes: [
        "id",
        "publicId",
        "userId",
        "bio",
        "experienceYears",
        "hourlyRate",
        "sessionRate",
        minSessionPriceAttribute(),
        "locationCity",
        "locationState",
        "locationCountry",
        "latitude",
        "longitude",
        "instagramUrl",
        "facebookUrl",
        "whatsappUrl",
        "contactNameDative",
        "freeFirstSession",
        "isFeatured",
        "isAvailable",
        "profileViews",
        "totalRating",
        "reviewCount",
        "createdAt",
        "updatedAt",
      ],
      include: [
        {
          model: User,
          attributes: ["firstName", "lastName", "profileImageUrl"],
        },
        {
          model: TrainerImage,
          as: "images",
          attributes: ["id", "imageUrl", "category", "displayOrder", "createdAt"],
          required: false,
        },
      ],
      // { model, as } form is required when the association has an alias;
      // the bare model reference causes "Unable to find a valid association".
      order: [[{ model: TrainerImage, as: "images" }, "displayOrder", "ASC"]],
    });

    if (!trainer) {
      sendError(res, 404, "Trainer not found ");
      return;
    }

    const publicId = await ensureTrainerPublicId(trainer);
    const trainerNumericId = trainer.id;

    await trackTrainerProfileView({
      trainer,
      req: req as Request & { user?: { id?: number } },
    });

    const trainerGyms = await TrainerGym.findAll({
      where: { trainerId: trainerNumericId, isAvailable: true },
      include: [
        {
          model: Gym,
          attributes: [
            "id",
            "name",
            "address",
            "city",
            "state",
            "country",
            "latitude",
            "longitude",
            "rating",
            "reviewCount",
            "imageUrl",
          ],
        },
      ],
    });

    const availableGyms = trainerGyms
      .map((entry) => (entry.gym as any)?.toJSON?.())
      .filter(Boolean);

    const specializationsMap = await getSpecializationsForTrainers([trainerNumericId]);

    // Fetched on its own rather than as a second hasMany include, which would
    // multiply the image rows by the transformation rows.
    const transformations = await TrainerTransformation.findAll({
      where: { trainerId: trainerNumericId },
      attributes: ["id", "beforeImageUrl", "afterImageUrl", "description", "displayOrder"],
      order: [
        ["displayOrder", "ASC"],
        ["createdAt", "ASC"],
      ],
    });

    const entitlement = resolveTrainerEntitlement(trainer);
    const trainerJson = trainer.toJSON() as any;
    // Only credentials are public now: the gallery section was removed, and its
    // stored rows are left alone rather than shown. Drop the raw `images` array
    // so clients consume a stable, category-shaped response.
    const allImages: any[] = trainerJson.images ?? [];
    const credentialImages = allImages.filter((i) => i.category === "credential");
    delete trainerJson.images;

    const payload = {
      ...trainerJson,
      id: publicId,
      internalId: trainerNumericId,
      availableGyms,
      specializations: specializationsMap.get(trainerNumericId) ?? [],
      credentialImages,
      transformations: transformations.map((t) => t.toJSON()),
      isActive: entitlement.isActive,
      entitlement,
    };

    res.json(payload);
  } catch (error: unknown) {
    console.error("Error while fetching public trainer details", error);
    sendError(res, 500, "Failed to retrieve trainer details");
  }
};

// Deletes every row that references a trainer profile (FK-safe order) and the profile
// itself, inside the caller's transaction. Shared by trainer-only deletion and full
// account deletion. Order matters: schedule slots FK both the trainer and
// trainer_working_hours, so they go first. Issues keep their history — only the
// trainer link is nulled.
/**
 * Deletes a trainer profile and everything hanging off it, inside the caller's
 * transaction. Returns the gallery/credential/transformation image URLs it removed rows for, so
 * the caller can purge the objects from storage *after* the transaction commits
 * — an object deleted inside the transaction would be gone for good if the
 * transaction then rolled back.
 */
export const cascadeDeleteTrainer = async (
  trainerId: number,
  t: Transaction
): Promise<string[]> => {
  const images = await TrainerImage.findAll({
    where: { trainerId },
    attributes: ["imageUrl"],
    transaction: t,
  });
  const transformations = await TrainerTransformation.findAll({
    where: { trainerId },
    attributes: ["beforeImageUrl", "afterImageUrl"],
    transaction: t,
  });
  const imageUrls = [
    ...images.map((i) => i.imageUrl),
    ...transformations.flatMap((tr) => [tr.beforeImageUrl, tr.afterImageUrl]),
  ];

  await TrainerScheduleSlot.destroy({ where: { trainerId }, transaction: t });
  await TrainerWorkingHour.destroy({ where: { trainerId }, transaction: t });
  // ON DELETE NO ACTION in the database: left in place, they made Postgres refuse
  // to delete any trainer who had shared an invite code, connected a client,
  // given a session pack or had a contact tap.
  await TrainerClient.destroy({ where: { trainerId }, transaction: t });
  await ClientSessionPack.destroy({ where: { trainerId }, transaction: t });
  await TrainerInviteCode.destroy({ where: { trainerId }, transaction: t });
  await TrainerContactEvent.destroy({ where: { trainerId }, transaction: t });
  await TrainerBlockedDate.destroy({ where: { trainerId }, transaction: t });
  await TrainerGym.destroy({ where: { trainerId }, transaction: t });
  await TrainerImage.destroy({ where: { trainerId }, transaction: t });
  await TrainerTransformation.destroy({ where: { trainerId }, transaction: t });
  await TrainerSpecialization.destroy({ where: { trainerId }, transaction: t });
  await TrainerPackage.destroy({ where: { trainerId }, transaction: t });
  await Review.destroy({ where: { trainerId }, transaction: t });
  await ProfileViewEvent.destroy({ where: { trainerId }, transaction: t });
  await BillingTransaction.destroy({ where: { trainerId }, transaction: t });
  await Issue.update(
    { trainerId: null as unknown as undefined },
    { where: { trainerId }, transaction: t }
  );
  await Trainer.destroy({ where: { id: trainerId }, transaction: t });

  return imageUrls;
};

export const deleteTrainer = async (req: Request, res: Response) => {
  try {
    const userId = req.user.id;
    const trainer = await Trainer.findOne({ where: { userId: userId } });

    const user = await User.findByPk(userId);

    if (!user) {
      sendError(res, 404, "User nmot found");
      return;
    }

    if (!trainer) {
      sendError(res, 404, "No trainer found");
      return;
    }
    // Clear every row referencing this trainer, then the profile, in one transaction
    // so a mid-way failure can't leave the trainer half-deleted.
    let imageUrls: string[] = [];
    await sequelize.transaction(async (t) => {
      imageUrls = await cascadeDeleteTrainer(trainer.id, t);
      user.role = UserRole.CLIENT;
      await user.save({ transaction: t });
    });

    // Only after the transaction commits, so a rollback can't leave the rows
    // intact while the objects are already gone. The account survives here, so
    // the profile picture is deliberately left alone — only trainer gallery and
    // credential images go.
    await S3ImageService.deleteImagesByUrl(imageUrls);

    sendSuccess(res, 200, "Trainer deleted succesfully");
  } catch (error: unknown) {
    console.error("Error at deleting trainer", error);
    const validationErrors = getSequelizeValidationErrors(error);
    if (validationErrors) {
      sendError(res, 400, "Validation error: ", validationErrors);
      return;
    }
    sendError(res, 500, "Unknown errot at deleting trainer");
  }
};

export const updateTrainer = async (req: Request, res: Response) => {
  try {
    const userId = req.user.id;
    const {
      bio,
      experienceYears,
      hourlyRate,
      sessionRate,
      locationCity,
      locationState,
      locationCountry,
      latitude,
      longitude,
      instagramUrl,
      facebookUrl,
      whatsappUrl,
      contactNameDative,
      freeFirstSession,
      gender,
      specializationIds,
    } = req.body;
    if (!userId) {
      sendError(res, 404, "User id not found");
      return;
    }

    const user = await User.findByPk(userId);
    if (!user) {
      sendError(res, 404, "User not found");
      return;
    }

    const trainer = await Trainer.findOne({ where: { userId: userId } });
    if (!trainer) {
      sendError(res, 404, "The user doesnt have a trainer profile");
      return;
    }

    const providedLatitude = toFiniteNumber(latitude);
    const providedLongitude = toFiniteNumber(longitude);

    if (
      latitude !== undefined &&
      (providedLatitude === undefined || !isValidLatitude(providedLatitude))
    ) {
      sendError(res, 400, "Latitude must be between -90 and 90.");
      return;
    }

    if (
      longitude !== undefined &&
      (providedLongitude === undefined || !isValidLongitude(providedLongitude))
    ) {
      sendError(res, 400, "Longitude must be between -180 and 180.");
      return;
    }

    const nextLatitude = providedLatitude ?? toFiniteNumber(trainer.latitude);
    const nextLongitude = providedLongitude ?? toFiniteNumber(trainer.longitude);
    const nextLocation = buildPointFromLatLng(nextLatitude, nextLongitude);
    const nextInstagramUrl =
      instagramUrl === undefined ? trainer.instagramUrl : instagramUrl || null;
    const nextFacebookUrl =
      facebookUrl === undefined ? trainer.facebookUrl : facebookUrl || null;
    const nextWhatsappUrl =
      whatsappUrl === undefined ? trainer.whatsappUrl : whatsappUrl || null;
    const nextContactNameDative =
      contactNameDative === undefined ? trainer.contactNameDative : contactNameDative || null;

    await trainer.update({
      bio: bio ?? trainer.bio,
      experienceYears: experienceYears ?? trainer.experienceYears,
      hourlyRate: hourlyRate ?? trainer.hourlyRate,
      sessionRate: sessionRate ?? trainer.sessionRate,
      locationCity: locationCity ?? trainer.locationCity,
      locationState: locationState ?? trainer.locationState,
      locationCountry: locationCountry ?? trainer.locationCountry,
      latitude: nextLatitude ?? trainer.latitude,
      longitude: nextLongitude ?? trainer.longitude,
      instagramUrl: nextInstagramUrl,
      facebookUrl: nextFacebookUrl,
      whatsappUrl: nextWhatsappUrl,
      contactNameDative: nextContactNameDative,
      freeFirstSession: freeFirstSession ?? trainer.freeFirstSession,
      location: nextLocation ?? trainer.location,
    });

    if (Array.isArray(specializationIds)) {
      const uniqueSpecializationIds = [...new Set(specializationIds)].filter(
        (id) => Number.isInteger(id) && id > 0
      );

      const validSpecializations = await Specialization.findAll({
        where: { id: { [Op.in]: uniqueSpecializationIds }, isActive: true },
        attributes: ["id"],
      });

      if (uniqueSpecializationIds.length !== validSpecializations.length) {
        sendError(res, 400, "One or more specializations are invalid");
        return;
      }

      await TrainerSpecialization.destroy({ where: { trainerId: trainer.id } });

      if (uniqueSpecializationIds.length > 0) {
        await TrainerSpecialization.bulkCreate(
          uniqueSpecializationIds.map((specializationId) => ({
            trainerId: trainer.id,
            specializationId,
            experienceLevel: "beginner",
          }))
        );
      }
    }

    const updatedTrainer = await Trainer.findByPk(trainer.id, {
      attributes: { exclude: ["id", "userId"] },
      include: [
        {
          model: Specialization,
          attributes: ["id", "name", "description", "iconUrl"],
          through: { attributes: [] },
        },
      ],
    });

    // The trainer's gender sits on their user row (users.sex); it drives the
    // search filter.
    if (gender !== undefined && gender !== user.sex) {
      user.sex = gender;
      await user.save();
    }

    sendSuccess(res, 200, "Trainer updated succesfully", {
      ...(updatedTrainer?.toJSON() as any),
      gender: user.sex ?? null,
    });
  } catch (error: unknown) {
    console.error("Error at updating trainer", error);
    const validationErrors = getSequelizeValidationErrors(error);
    if (validationErrors) {
      sendError(res, 400, "Validation error: ", validationErrors);
      return;
    }
    sendError(res, 500, "Unknown errot at updating trainer");
  }
};

export const getSelfTrainer = async (req: Request, res: Response) => {
  try {
    const userId = req.user.id;
    if (!userId) {
      sendError(res, 404, "User not found!");
      return;
    }

    const trainer = await Trainer.findOne({
      where: { userId: userId },
      attributes: { exclude: ["userId"] },
      include: [
        {
          model: Specialization,
          attributes: ["id", "name", "description", "iconUrl"],
          through: { attributes: [] },
        },
      ],
    });
    if (!trainer) {
      sendError(res, 404, "Trainer for this profile doesnt exist!");
      return;
    }

    const owner = await User.findByPk(userId, { attributes: ["sex"] });
    const entitlement = resolveTrainerEntitlement(trainer);
    const responsePayload = {
      ...(trainer.toJSON() as any),
      gender: owner?.sex ?? null,
      isActive: entitlement.isActive,
      entitlement,
      // Assembled here, not in the app: the app knows the API host, not the
      // public website's, and building it client-side would freeze the domain
      // into a released build. Null until PUBLIC_WEB_URL is set, which the app
      // treats as "no link to share yet".
      publicProfileUrl: trainerPublicUrl(trainer.slug),
    };

    sendSuccess(res, 200, "Trainer profile retrieved successfully", responsePayload);
  } catch (error: unknown) {
    console.error("Error at  getting self trainer", error);
    const validationErrors = getSequelizeValidationErrors(error);
    if (validationErrors) {
      sendError(res, 400, "Validation error: ", validationErrors);
      return;
    }
    sendError(res, 500, "Unknown errot at getting self trainer");
  }
};

export const searchTrainers = async (
  req: Request<{}, {}, {}, SearchQuery>,
  res: Response
) => {
  try {
    const {
      q,
      city,
      state,
      country,
      lat,
      lng,
      radius,
      radiusKm,
      minRate,
      maxRate,
      rateType = "session",
      minExperience,
      maxExperience,
      minRating,
      specializations,
      isAvailable,
      isFeatured,
      gender,
      freeFirstSession,
      sortBy = "totalRating",
      sortOrder = "desc",
      page = "1",
      limit = "20",
    } = req.query;

    // Active-subscription and mock filtering is applied via Trainer.listedFor() on
    // every query below — do not hand-roll it here (keeps one source of truth).
    const trainerWhere: any = {};
    const userWhere: any = {};

    // req.user is optional here — /trainer/search stays open to anonymous
    // callers (optionalAuthenticate) — so an unblocked, unauthenticated visitor
    // sees the same results as before. Mutual: a trainer who blocked this
    // client is excluded too, not just trainers the client blocked.
    const blockedUserIds = await getMutuallyBlockedUserIds(req.user?.id);
    if (blockedUserIds.length > 0) {
      trainerWhere.userId = { [Op.notIn]: blockedUserIds };
    }
    // Only the viewer's own mock trainer, if any, joins the results.
    const searchViewerId: number | null = req.user?.id ?? null;

    const latValue = toFiniteNumber(lat);
    const lngValue = toFiniteNumber(lng);
    const radiusValue = toFiniteNumber(radiusKm ?? radius);

    const hasGeoReference =
      latValue !== undefined &&
      lngValue !== undefined &&
      isValidLatitude(latValue) &&
      isValidLongitude(lngValue);

    if ((lat !== undefined || lng !== undefined) && !hasGeoReference) {
      sendError(res, 400, "lat/lng must be valid coordinates");
      return;
    }

    if ((radius !== undefined || radiusKm !== undefined) && (!radiusValue || radiusValue <= 0)) {
      sendError(res, 400, "radius must be a positive number in kilometers");
      return;
    }

    const hasRadiusFilter = hasGeoReference && radiusValue !== undefined && radiusValue > 0;
    const distanceExpression = hasGeoReference
      ? `
          ST_Distance(
            "Trainer"."location"::geography,
            ST_SetSRID(ST_MakePoint(${lngValue}, ${latValue}), 4326)::geography
          )
        `
      : null;

    const applyGeoFilters = (whereClause: any): void => {
      if (!hasGeoReference) {
        return;
      }

      whereClause.location = { [Op.ne]: null };

      if (hasRadiusFilter) {
        const existingAnd = Array.isArray(whereClause[Op.and]) ? whereClause[Op.and] : [];
        whereClause[Op.and] = [
          ...existingAnd,
          Sequelize.literal(`
            ST_DWithin(
              "Trainer"."location"::geography,
              ST_SetSRID(ST_MakePoint(${lngValue}, ${latValue}), 4326)::geography,
              ${radiusValue! * 1000}
            )
          `),
        ];
      }
    };

    // Location filters — diacritic-insensitive, so "bucuresti" finds "București".
    const applyLocationFilters = (whereClause: any): void => {
      const conditions: Utils.Where[] = [];
      if (city) conditions.push(unaccentILike('"Trainer"."location_city"', city));
      if (state) conditions.push(unaccentILike('"Trainer"."location_state"', state));
      if (country) conditions.push(unaccentILike('"Trainer"."location_country"', country));
      if (conditions.length === 0) return;

      const existingAnd = Array.isArray(whereClause[Op.and]) ? whereClause[Op.and] : [];
      whereClause[Op.and] = [...existingAnd, ...conditions];
    };

    if (isAvailable === "true") trainerWhere.isAvailable = true;
    if (isFeatured === "true") trainerWhere.isFeatured = true;
    if (freeFirstSession === "true") trainerWhere.freeFirstSession = true;

    applyLocationFilters(trainerWhere);

    // Rate filters
    if (minRate || maxRate) {
      const rateField = rateType === "hourly" ? "hourlyRate" : "sessionRate";
      trainerWhere[rateField] = {};
      if (minRate) trainerWhere[rateField][Op.gte] = parseFloat(minRate);
      if (maxRate) trainerWhere[rateField][Op.lte] = parseFloat(maxRate);
    }

    // Experience filters
    if (minExperience || maxExperience) {
      trainerWhere.experienceYears = {};
      if (minExperience) trainerWhere.experienceYears[Op.gte] = parseInt(minExperience);
      if (maxExperience) trainerWhere.experienceYears[Op.lte] = parseInt(maxExperience);
    }

    // Rating filter
    if (minRating) {
      trainerWhere.totalRating = { [Op.gte]: parseFloat(minRating) };
    }

    applyGeoFilters(trainerWhere);

    // Text search — bio and city/state on trainer, name on user. City is in here and
    // not just behind the City filter field because typing a place name into the search
    // bar is the obvious way to look for trainers there.
    // NOTE: publicId is a UUID column; Postgres has no ILIKE operator for uuid
    // (operator does not exist: uuid ~~*), so we must NOT match it with iLike.
    if (q) {
      const normalizedQuery = String(q).trim();
      trainerWhere[Op.or] = [
        unaccentILike('"Trainer"."bio"', normalizedQuery),
        unaccentILike('"Trainer"."location_city"', normalizedQuery),
        unaccentILike('"Trainer"."location_state"', normalizedQuery),
      ];
      // Every word has to match the first or the last name, so "robi judele"
      // and "judele robi" both find Robi Judele. Matching the whole phrase
      // against each column alone found nobody for a full name.
      const nameWords = normalizedQuery.split(/\s+/).filter(Boolean);
      userWhere[Op.and] = nameWords.map((word) => ({
        [Op.or]: [
          unaccentILike('"User"."first_name"', word),
          unaccentILike('"User"."last_name"', word),
        ],
      }));
    }

    const offset = (parseInt(page) - 1) * parseInt(limit);

    const validSortFields = [
      "totalRating",
      "experienceYears",
      "hourlyRate",
      "sessionRate",
      "minSessionPrice",
      "reviewCount",
      "createdAt",
      "distance",
    ];
    const safeSortBy = validSortFields.includes(sortBy) ? sortBy : "totalRating";
    const safeSortOrder = sortOrder === "asc" ? "ASC" : "DESC";

    // Specialization filter — find trainer IDs that have ALL requested specializations
    let specializationTrainerIds: number[] | null = null;
    if (specializations) {
      const specIds = specializations
        .split(",")
        .map((id) => parseInt(id.trim()))
        .filter((id) => !isNaN(id));

      if (specIds.length > 0) {
        const matches = await TrainerSpecialization.findAll({
          where: { specializationId: { [Op.in]: specIds } },
          attributes: ["trainerId"],
          group: ["trainerId"],
          having: Sequelize.literal(`COUNT(DISTINCT "specialization_id") = ${specIds.length}`),
        });
        specializationTrainerIds = matches.map((m) => m.trainerId);

        // If no trainers match, return empty immediately
        if (specializationTrainerIds.length === 0) {
          return sendSuccess(res, 200, "Search result successful", {
            trainers: [],
            pagination: {
              total: 0,
              page: parseInt(page),
              limit: parseInt(limit),
              totalPages: 0,
              hasNextPage: false,
              hasPreviousPage: false,
            },
          });
        }

        trainerWhere.id = { [Op.in]: specializationTrainerIds };
      }
    }

    // When text searching by name, we need to OR across trainer bio + user name.
    // Strategy: if q is set, run two queries and merge IDs.
    let finalTrainerWhere = { ...trainerWhere };

    if (q) {
      // Find trainer IDs matching by user name
      const userMatches = await User.findAll({
        where: userWhere,
        attributes: ["id"],
      });
      const userIds = userMatches.map((u: any) => u.id);

      const trainersByName = await Trainer.listedFor(searchViewerId).findAll({
        where: { userId: { [Op.in]: userIds } },
        attributes: ["id"],
      });
      const trainerIdsByName = trainersByName.map((t) => t.id);

      // Combine: trainers matching bio OR name
      const { [Op.or]: bioOr, ...restWhere } = trainerWhere;
      const bioTrainerWhere = { ...restWhere, [Op.or]: bioOr };

      const trainersByBio = await Trainer.listedFor(searchViewerId).findAll({
        where: bioTrainerWhere,
        attributes: ["id"],
      });
      const trainerIdsByBio = trainersByBio.map((t) => t.id);

      const combinedIds = [...new Set([...trainerIdsByName, ...trainerIdsByBio])];

      // No matches for the text query — return empty immediately
      if (combinedIds.length === 0) {
        return sendSuccess(res, 200, "Search result successful", {
          trainers: [],
          pagination: {
            total: 0,
            page: parseInt(page),
            limit: parseInt(limit),
            totalPages: 0,
            hasNextPage: false,
            hasPreviousPage: false,
          },
        });
      }

      // Merge with specialization filter if active
      if (specializationTrainerIds !== null) {
        const specSet = new Set(specializationTrainerIds);
        finalTrainerWhere = { id: { [Op.in]: combinedIds.filter((id) => specSet.has(id)) } };
      } else {
        finalTrainerWhere = { id: { [Op.in]: combinedIds } };
      }

      // Re-apply non-text filters
      if (isAvailable === "true") finalTrainerWhere.isAvailable = true;
      if (isFeatured === "true") finalTrainerWhere.isFeatured = true;
      if (freeFirstSession === "true") finalTrainerWhere.freeFirstSession = true;
      applyLocationFilters(finalTrainerWhere);
      if (minRate || maxRate) {
        const rateField = rateType === "hourly" ? "hourlyRate" : "sessionRate";
        finalTrainerWhere[rateField] = {};
        if (minRate) finalTrainerWhere[rateField][Op.gte] = parseFloat(minRate);
        if (maxRate) finalTrainerWhere[rateField][Op.lte] = parseFloat(maxRate);
      }
      if (minExperience || maxExperience) {
        finalTrainerWhere.experienceYears = {};
        if (minExperience) finalTrainerWhere.experienceYears[Op.gte] = parseInt(minExperience);
        if (maxExperience) finalTrainerWhere.experienceYears[Op.lte] = parseInt(maxExperience);
      }
      if (minRating) finalTrainerWhere.totalRating = { [Op.gte]: parseFloat(minRating) };
      if (blockedUserIds.length > 0) {
        finalTrainerWhere.userId = { [Op.notIn]: blockedUserIds };
      }

      applyGeoFilters(finalTrainerWhere);
    }

    const trainerAttributes: FindAttributeOptions = [
      "id",
      "publicId",
      "bio",
      "experienceYears",
      "hourlyRate",
      "sessionRate",
      "locationCity",
      "locationState",
      "locationCountry",
      "latitude",
      "longitude",
      "instagramUrl",
      "facebookUrl",
      "whatsappUrl",
      "isAvailable",
      "isFeatured",
      "freeFirstSession",
      "profileViews",
      "totalRating",
      "reviewCount",
      // Selected so the ORDER BY still resolves once pagination wraps the rows in a
      // derived table — same reason minSessionPrice orders by its alias below.
      "rankingScore",
      "createdAt",
      "updatedAt",
      minSessionPriceAttribute(),
    ];

    if (distanceExpression) {
      trainerAttributes.push([Sequelize.literal(distanceExpression), "distanceMeters"]);
    }

    // "totalRating" stays the public sort name so the app keeps sending it, but we
    // order by the shrunk score: raw mean ranking hands the top of the list to any
    // new profile with three 5-star reviews. Display still uses totalRating.
    const rankColumn = safeSortBy === "totalRating" ? "rankingScore" : safeSortBy;
    const resolvedSortBy = rankColumn === "distance" && !distanceExpression ? "rankingScore" : rankColumn;
    const orderClause: Order =
      resolvedSortBy === "distance" && distanceExpression
        ? [[Sequelize.literal(distanceExpression), safeSortOrder], ["rankingScore", "DESC"]]
        : resolvedSortBy === "minSessionPrice"
          // Not a real column, so order by the SELECT alias rather than repeating the
          // expression: pagination wraps the rows in a derived table whose columns are
          // already aliased to camelCase, and "Trainer"."session_rate" does not exist
          // out there. Trainers with neither packages nor a session rate come out NULL,
          // which Postgres sorts last on ASC, so priceless profiles don't head the list.
          ? [[Sequelize.literal('"minSessionPrice"'), safeSortOrder], ["rankingScore", "DESC"]]
          : [[resolvedSortBy, safeSortOrder]];

    const { count, rows } = await Trainer.listedFor(searchViewerId).findAndCountAll({
      where: finalTrainerWhere,
      limit: parseInt(limit),
      offset,
      attributes: trainerAttributes,
      include: [
        {
          model: User,
          attributes: ["firstName", "lastName", "profileImageUrl"],
          required: true,
          // Trainers who haven't set a gender drop out while the filter is on.
          ...(gender ? { where: { sex: gender } } : {}),
        },
        {
          model: TrainerImage,
          attributes: ["imageUrl", "isPrimary"],
          required: false,
        },
      ],
      order: orderClause,
      distinct: true,
    });

    // Fetch specializations separately for the returned trainers
    const trainerIds = rows.map((t) => t.id);
    await Promise.all(rows.map((trainer) => ensureTrainerPublicId(trainer)));
    const specializationsMap = await getSpecializationsForTrainers(trainerIds);

    const trainersData = rows.map((trainer) => {
      const json = trainer.toJSON() as any;
      const distanceMeters = toFiniteNumber(json.distanceMeters);

      return {
        id: trainer.publicId || String(trainer.id),
        internalId: trainer.id,
        bio: json.bio,
        experienceYears: json.experienceYears,
        hourlyRate: json.hourlyRate,
        sessionRate: json.sessionRate,
        minSessionPrice: json.minSessionPrice,
        locationCity: json.locationCity,
        locationState: json.locationState,
        locationCountry: json.locationCountry,
        latitude: json.latitude,
        longitude: json.longitude,
        instagramUrl: json.instagramUrl,
        facebookUrl: json.facebookUrl,
        whatsappUrl: json.whatsappUrl,
        isAvailable: json.isAvailable,
        isFeatured: json.isFeatured,
        freeFirstSession: json.freeFirstSession,
        profileViews: json.profileViews,
        totalRating: json.totalRating,
        reviewCount: json.reviewCount,
        distanceKm:
          distanceMeters !== undefined
            ? Number((distanceMeters / 1000).toFixed(2))
            : undefined,
        createdAt: json.createdAt,
        updatedAt: json.updatedAt,
        user: json.user,
        images: json.images ?? [],
        specializations: specializationsMap.get(trainer.id) ?? [],
      };
    });

    const totalPages = Math.ceil(count / parseInt(limit));

    sendSuccess(res, 200, "Search result successful", {
      trainers: trainersData,
      pagination: {
        total: count,
        page: parseInt(page),
        limit: parseInt(limit),
        totalPages,
        hasNextPage: totalPages > parseInt(page),
        hasPreviousPage: parseInt(page) > 1,
      },
    });
  } catch (error: unknown) {
    console.error("Search trainers error:", error);
    sendError(res, 500, "Search failed");
  }
};
