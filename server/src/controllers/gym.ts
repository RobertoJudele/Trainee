import { Request, Response } from "express";
import { Op, Sequelize, FindAttributeOptions, Order } from "sequelize";
import { Gym } from "../models/gym";
import { TrainerGym } from "../models/trainerGym";
import { Trainer } from "../models/trainer";
import { User } from "../models/user";
import { sendError, sendSuccess } from "../utils/response";
import { AuthenticatedRequest } from "../types/common";
import { minSessionPriceAttribute } from "../utils/pricing";
import {
  buildPointFromLatLng,
  isValidLatitude,
  isValidLongitude,
  toFiniteNumber,
} from "../utils/geo";

const GYM_CACHE_TTL_MS = 30_000;
let gymBulkCache: { data: any[]; expiresAt: number } | null = null;

export function invalidateGymCache(): void {
  gymBulkCache = null;
}

// ─────────────────────────────────────────────
// GET /gyms  — all active gyms (map markers)
// Returns minimal data needed to render markers
// ─────────────────────────────────────────────
export const getAllGyms = async (req: AuthenticatedRequest, res: Response) => {
  try {
    // A viewer who owns a mock trainer sees it counted at its gym (the demo), so
    // their response is theirs alone: it never reads or fills the shared cache
    // and is never stored by an HTTP cache. Everyone else gets the anonymous
    // result, which is the only thing the cache ever holds.
    const viewerId = req.user?.id ?? null;
    const ownsMock =
      viewerId !== null &&
      (await Trainer.count({ where: { userId: viewerId, isMock: true } })) > 0;
    const listingViewer = ownsMock ? viewerId : null;

    const lat = toFiniteNumber(req.query.lat);
    const lng = toFiniteNumber(req.query.lng);
    const radiusKm = toFiniteNumber(req.query.radiusKm);

    const hasGeoReference =
      lat !== undefined &&
      lng !== undefined &&
      isValidLatitude(lat) &&
      isValidLongitude(lng);

    if ((req.query.lat !== undefined || req.query.lng !== undefined) && !hasGeoReference) {
      sendError(res, 400, "Invalid lat/lng query parameters");
      return;
    }

    const hasRadiusFilter =
      hasGeoReference && radiusKm !== undefined && Number.isFinite(radiusKm) && radiusKm > 0;

    if (!ownsMock && !hasGeoReference && gymBulkCache && gymBulkCache.expiresAt > Date.now()) {
      res.set("Cache-Control", "public, max-age=30");
      res.set("Vary", "Authorization");
      sendSuccess(res, 200, "Gyms retrieved successfully", gymBulkCache.data);
      return;
    }

    const where: Record<string | symbol, unknown> = { isActive: true };
    const attributes: FindAttributeOptions = [
      "id",
      "name",
      "address",
      "city",
      "state",
      "latitude",
      "longitude",
      "rating",
      "reviewCount",
      "openingHours",
      "phone",
      "imageUrl",
    ];

    let order: Order = [["name", "ASC"]];
    let distanceLiteral: string | null = null;

    if (hasGeoReference) {
      where.location = { [Op.ne]: null };

      distanceLiteral = `
        ST_Distance(
          "Gym"."location"::geography,
          ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography
        )
      `;

      attributes.push([Sequelize.literal(distanceLiteral), "distanceMeters"]);
      order = [[Sequelize.literal(distanceLiteral), "ASC"], ["name", "ASC"]];

      if (hasRadiusFilter) {
        const radiusMeters = Number(radiusKm) * 1000;
        where[Op.and] = [
          Sequelize.literal(`
            ST_DWithin(
              "Gym"."location"::geography,
              ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography,
              ${radiusMeters}
            )
          `),
        ];
      }
    }

    const gyms = await Gym.findAll({
      where,
      attributes,
      order,
    });

    // Attach available trainer count to each gym. Scoped to active
    // subscriptions so the pin badge matches the list inside the pin.
    const gymIds = gyms.map((g) => g.id);
    const counts = await TrainerGym.findAll({
      where: { gymId: { [Op.in]: gymIds }, isAvailable: true },
      attributes: ["gymId"],
      include: [
        {
          model: Trainer.listedFor(listingViewer),
          as: "trainer",
          attributes: [],
          required: true,
        },
      ],
    });

    const countMap = counts.reduce<Record<number, number>>((acc, tg) => {
      acc[tg.gymId] = (acc[tg.gymId] ?? 0) + 1;
      return acc;
    }, {});

    const data = gyms.map((g) => {
      const json = g.toJSON() as any;
      const distanceMeters = toFiniteNumber(json.distanceMeters);

      return {
        ...json,
        availableTrainerCount: countMap[g.id] ?? 0,
        distanceKm:
          distanceMeters !== undefined
            ? Number((distanceMeters / 1000).toFixed(2))
            : undefined,
      };
    });

    if (ownsMock) {
      res.set("Cache-Control", "private, no-store");
    } else if (!hasGeoReference) {
      gymBulkCache = { data, expiresAt: Date.now() + GYM_CACHE_TTL_MS };
      res.set("Cache-Control", "public, max-age=30");
      res.set("Vary", "Authorization");
    }

    sendSuccess(res, 200, "Gyms retrieved successfully", data);
  } catch (error) {
    console.error("getAllGyms error:", error);
    sendError(res, 500, "Failed to retrieve gyms");
  }
};

// ─────────────────────────────────────────────
// GET /gyms/:gymId  — single gym details + trainers
// ─────────────────────────────────────────────
export const getGymById = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const gymId = parseInt(req.params.gymId);
    if (isNaN(gymId)) {
      sendError(res, 400, "Invalid gym id");
      return;
    }

    const gym = await Gym.findByPk(gymId, {
      attributes: [
        "id", "name", "address", "city", "state", "country",
        "latitude", "longitude", "phone", "openingHours",
        "imageUrl", "rating", "reviewCount", "isActive",
      ],
    });

    if (!gym) {
      sendError(res, 404, "Gym not found");
      return;
    }

    // Fetch trainers linked to this gym with their availability.
    // Ordered by rankingScore (the Bayesian-shrunk rating search sorts by), so
    // the sequence is deterministic; the client groups approved staff into
    // their own section from staffStatus.
    const trainerGyms = await TrainerGym.findAll({
      where: { gymId },
      include: [
        {
          // Scoped + required so a lapsed subscriber drops out of the pin
          // entirely, matching what search and recommendations already do.
          model: Trainer.listedFor(req.user?.id ?? null),
          as: "trainer",
          required: true,
          attributes: [
            "id", "bio", "experienceYears", "hourlyRate",
            "sessionRate", "totalRating", "reviewCount",
            minSessionPriceAttribute("trainer"),
          ],
          include: [
            {
              model: User,
              attributes: ["firstName", "lastName", "profileImageUrl"],
            },
          ],
        },
      ],
      order: [[{ model: Trainer, as: "trainer" }, "rankingScore", "DESC"]],
    });

    const trainers = trainerGyms.map((tg) => {
      const trainerJson = (tg.trainer as any)?.toJSON?.() ?? {};
      return {
        ...trainerJson,
        isAvailableAtGym: tg.isAvailable,
        staffStatus: tg.staffStatus,
      };
    });

    sendSuccess(res, 200, "Gym retrieved successfully", {
      ...gym.toJSON(),
      trainers,
    });
  } catch (error) {
    console.error("getGymById error:", error);
    sendError(res, 500, "Failed to retrieve gym");
  }
};

// ─────────────────────────────────────────────
// GET /gyms/my-gyms  — gyms the logged-in trainer joined
// ─────────────────────────────────────────────
export const getMyGyms = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.user!.id;

    const trainer = await Trainer.findOne({ where: { userId } });
    if (!trainer) {
      sendError(res, 404, "!!!!!!Trainer profile not found");
      return;
    }

    const trainerGyms = await TrainerGym.findAll({
      where: { trainerId: trainer.id },
      include: [
        {
          model: Gym,
          attributes: [
            "id", "name", "address", "city", "state",
            "latitude", "longitude", "openingHours", "imageUrl", "rating",
          ],
        },
      ],
    });

    const data = trainerGyms.map((tg) => ({
      ...(tg.gym as any)?.toJSON?.(),
      isAvailable: tg.isAvailable,
      staffStatus: tg.staffStatus,
      trainerGymId: tg.id,
    }));

    sendSuccess(res, 200, "My gyms retrieved successfully", data);
  } catch (error) {
    console.error("getMyGyms error:", error);
    sendError(res, 500, "Failed to retrieve your gyms");
  }
};

// ─────────────────────────────────────────────
// POST /gyms/:gymId/join  — trainer joins a gym
// ─────────────────────────────────────────────
export const joinGym = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const gymId = parseInt(req.params.gymId);

    if (isNaN(gymId)) {
      sendError(res, 400, "Invalid gym id");
      return;
    }

    const trainer = await Trainer.findOne({ where: { userId } });
    if (!trainer) {
      sendError(res, 404, "You need a trainer profile first");
      return;
    }

    const gym = await Gym.findByPk(gymId);
    if (!gym || !gym.isActive) {
      sendError(res, 404, "Gym not found");
      return;
    }

    const existing = await TrainerGym.findOne({
      where: { trainerId: trainer.id, gymId },
    });
    if (existing) {
      sendError(res, 409, "You are already registered at this gym");
      return;
    }

    const trainerGym = await TrainerGym.create({
      trainerId: trainer.id,
      gymId,
      isAvailable: true,
    });

    invalidateGymCache();
    sendSuccess(res, 201, "Successfully joined gym", trainerGym);
  } catch (error) {
    console.error("joinGym error:", error);
    sendError(res, 500, "Failed to join gym");
  }
};

// ─────────────────────────────────────────────
// PATCH /gyms/:gymId/availability  — toggle trainer availability at a gym
// ─────────────────────────────────────────────
export const setGymAvailability = async (
  req: AuthenticatedRequest,
  res: Response
) => {
  try {
    const userId = req.user!.id;
    const gymId = parseInt(req.params.gymId);
    const { isAvailable } = req.body as { isAvailable: boolean };

    if (isNaN(gymId)) {
      sendError(res, 400, "Invalid gym id");
      return;
    }

    if (typeof isAvailable !== "boolean") {
      sendError(res, 400, "isAvailable must be a boolean");
      return;
    }

    const trainer = await Trainer.findOne({ where: { userId } });
    if (!trainer) {
      sendError(res, 404, "Trainer profile not found");
      return;
    }

    const trainerGym = await TrainerGym.findOne({
      where: { trainerId: trainer.id, gymId },
    });

    if (!trainerGym) {
      sendError(res, 404, "You are not registered at this gym");
      return;
    }

    await trainerGym.update({ isAvailable });

    invalidateGymCache();
    sendSuccess(res, 200, `Availability set to ${isAvailable}`, trainerGym);
  } catch (error) {
    console.error("setGymAvailability error:", error);
    sendError(res, 500, "Failed to update availability");
  }
};

// ─────────────────────────────────────────────
// POST /gyms/:gymId/staff-request  — trainer asks to be listed as gym staff
// Grants nothing: an admin reviews it. Only "approved" ever affects ordering,
// so no cache invalidation is needed here.
// ─────────────────────────────────────────────
export const requestGymStaff = async (
  req: AuthenticatedRequest,
  res: Response
) => {
  try {
    const userId = req.user!.id;
    const gymId = parseInt(req.params.gymId);

    if (isNaN(gymId)) {
      sendError(res, 400, "Invalid gym id");
      return;
    }

    const trainer = await Trainer.findOne({ where: { userId } });
    if (!trainer) {
      sendError(res, 404, "Trainer profile not found");
      return;
    }

    const trainerGym = await TrainerGym.findOne({
      where: { trainerId: trainer.id, gymId },
    });

    if (!trainerGym) {
      sendError(res, 404, "You are not registered at this gym");
      return;
    }

    // Already pending or approved — nothing to do, and not an error.
    if (
      trainerGym.staffStatus === "pending" ||
      trainerGym.staffStatus === "approved"
    ) {
      sendSuccess(res, 200, "Staff request already submitted", trainerGym);
      return;
    }

    await trainerGym.update({
      staffStatus: "pending",
      staffRequestedAt: new Date(),
      staffReviewedAt: null,
      staffReviewedBy: null,
    });

    sendSuccess(res, 200, "Staff request submitted", trainerGym);
  } catch (error) {
    console.error("requestGymStaff error:", error);
    sendError(res, 500, "Failed to submit staff request");
  }
};

// ─────────────────────────────────────────────
// PATCH /gyms/:gymId/staff-request/:trainerId  — admin approves or rejects
// ─────────────────────────────────────────────
export const reviewGymStaff = async (
  req: AuthenticatedRequest,
  res: Response
) => {
  try {
    const gymId = parseInt(req.params.gymId);
    const trainerId = parseInt(req.params.trainerId);
    const { approve } = req.body as { approve: boolean };

    if (isNaN(gymId) || isNaN(trainerId)) {
      sendError(res, 400, "Invalid gym or trainer id");
      return;
    }

    if (typeof approve !== "boolean") {
      sendError(res, 400, "approve must be a boolean");
      return;
    }

    const trainerGym = await TrainerGym.findOne({ where: { trainerId, gymId } });
    if (!trainerGym) {
      sendError(res, 404, "No affiliation between this trainer and gym");
      return;
    }

    await trainerGym.update({
      staffStatus: approve ? "approved" : "rejected",
      staffReviewedAt: new Date(),
      staffReviewedBy: req.user!.id,
    });

    // Staff status changes pin ordering, which the bulk gym cache feeds.
    invalidateGymCache();
    sendSuccess(
      res,
      200,
      approve ? "Staff request approved" : "Staff request rejected",
      trainerGym
    );
  } catch (error) {
    console.error("reviewGymStaff error:", error);
    sendError(res, 500, "Failed to review staff request");
  }
};

// ─────────────────────────────────────────────
// GET /gyms/staff-requests  — admin queue of pending staff requests
// ─────────────────────────────────────────────
export const listGymStaffRequests = async (_req: Request, res: Response) => {
  try {
    const pending = await TrainerGym.findAll({
      where: { staffStatus: "pending" },
      attributes: ["id", "trainerId", "gymId", "staffRequestedAt"],
      include: [
        { model: Gym, attributes: ["name", "city"] },
        {
          model: Trainer,
          attributes: ["id"],
          include: [{ model: User, attributes: ["firstName", "lastName"] }],
        },
      ],
      order: [["staffRequestedAt", "ASC"]],
    });

    const data = pending.map((tg) => {
      const trainerUser = (tg.trainer as any)?.user;
      return {
        id: tg.id,
        trainerId: tg.trainerId,
        gymId: tg.gymId,
        staffRequestedAt: tg.staffRequestedAt,
        gymName: (tg.gym as any)?.name ?? "",
        gymCity: (tg.gym as any)?.city ?? "",
        trainerName: `${trainerUser?.firstName ?? ""} ${trainerUser?.lastName ?? ""}`.trim(),
      };
    });

    sendSuccess(res, 200, "Staff requests retrieved successfully", data);
  } catch (error) {
    console.error("listGymStaffRequests error:", error);
    sendError(res, 500, "Failed to retrieve staff requests");
  }
};

// ─────────────────────────────────────────────
// DELETE /gyms/:gymId/leave  — trainer leaves a gym
// ─────────────────────────────────────────────
export const leaveGym = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const gymId = parseInt(req.params.gymId);

    if (isNaN(gymId)) {
      sendError(res, 400, "Invalid gym id");
      return;
    }

    const trainer = await Trainer.findOne({ where: { userId } });
    if (!trainer) {
      sendError(res, 404, "Trainer profile not found");
      return;
    }

    const trainerGym = await TrainerGym.findOne({
      where: { trainerId: trainer.id, gymId },
    });

    if (!trainerGym) {
      sendError(res, 404, "You are not registered at this gym");
      return;
    }

    await trainerGym.destroy();

    invalidateGymCache();
    sendSuccess(res, 200, "Successfully left gym");
  } catch (error) {
    console.error("leaveGym error:", error);
    sendError(res, 500, "Failed to leave gym");
  }
};

// ─────────────────────────────────────────────
// POST /gyms  — admin creates a gym
// ─────────────────────────────────────────────
export const createGym = async (req: Request, res: Response) => {
  try {
    const {
      name, address, city, state, country,
      latitude, longitude, phone, openingHours, imageUrl,
    } = req.body;

    if (!name || !address || !city || latitude == null || longitude == null) {
      sendError(res, 400, "name, address, city, latitude and longitude are required");
      return;
    }

    const parsedLatitude = toFiniteNumber(latitude);
    const parsedLongitude = toFiniteNumber(longitude);

    if (
      parsedLatitude === undefined ||
      parsedLongitude === undefined ||
      !isValidLatitude(parsedLatitude) ||
      !isValidLongitude(parsedLongitude)
    ) {
      sendError(res, 400, "Invalid latitude/longitude values");
      return;
    }

    const location = buildPointFromLatLng(parsedLatitude, parsedLongitude);

    const gym = await Gym.create({
      name, address, city, state, country,
      latitude: parsedLatitude,
      longitude: parsedLongitude,
      location: location ?? undefined,
      phone, openingHours, imageUrl,
    });

    invalidateGymCache();
    sendSuccess(res, 201, "Gym created successfully", gym);
  } catch (error) {
    console.error("createGym error:", error);
    sendError(res, 500, "Failed to create gym");
  }
};