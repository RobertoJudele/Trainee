import { Request, Response } from "express";
import { Op, where } from "sequelize";
import { Trainer } from "../models/trainer";
import { AuthenticatedRequest } from "../types/common";
import { TrainerSpecializationCreationAttributes } from "../types/trainerSpecialization";
import { sendError, sendSuccess } from "../utils/response";
import { getSequelizeValidationErrors } from "../utils/errors";
import { Specialization } from "../models/specialization";
import { TrainerSpecialization } from "../models/trainerSpecialization";
import { link } from "fs";
import { User } from "../models/user";
import { mockVisibilityWhere } from "../utils/mockTrainer";

interface AddSpecializationRequest {
  specializations: Array<TrainerSpecializationCreationAttributes>;
}

interface UpdatingSpecializationRequest {
  specialization: {
    experienceLevel?: "beginner" | "intermediate" | "expert";
    certification?: string;
  };
}

export const createTrainerSpecialization = async (
  req: AuthenticatedRequest,
  res: Response
) => {
  try {
    const userId = req.user?.id;
    const { specializations } = req.body as AddSpecializationRequest;

    const trainer = await Trainer.findOne({ where: { userId: userId } });
    if (!trainer) {
      return sendError(res, 403, "Trainer doesnt exist for this user");
    }

    if (!Array.isArray(specializations) || specializations.length === 0) {
      return sendError(res, 400, "Specializztions must be a non empty array");
    }

    const specializationIds = specializations.map((s) => s.specializationId);

    const validSpecializationsIds = await Specialization.findAll({
      where: {
        id: { [Op.in]: specializationIds },
        isActive: true,
      },
    });

    if (specializationIds.length != validSpecializationsIds.length) {
      return sendError(
        res,
        400,
        "One or more specialization ids are invalid or inactive"
      );
    }

    const existingLinks = await TrainerSpecialization.findAll({
      where: {
        trainerId: trainer.id,
        specializationId: { [Op.in]: specializationIds },
      },
    });

    const existingSpecializationId = new Set(
      existingLinks.map((link) => link.specializationId)
    );

    const specializationsToAdd = specializations.filter(
      (spec) => !existingSpecializationId.has(spec.specializationId)
    );

    if (specializationsToAdd.length === 0) {
      return sendError(res, 409, "You already have all the specs");
    }

    const recordsToCreate = specializationsToAdd.map((spec) => ({
      trainerId: trainer.id,
      specializationId: spec.specializationId,
      experienceLevel: spec.experienceLevel,
      certification: spec.certification,
    }));

    const newTrainerSpecializations =
      await TrainerSpecialization.bulkCreate(recordsToCreate);

    sendSuccess(res, 201, "Specializations added succesfully");
  } catch (error: unknown) {
    console.error("Error adding specializations to trainer:", error);
    const validationErrors = getSequelizeValidationErrors(error);
    if (validationErrors) {
      return sendError(res, 400, "Validation failed", validationErrors);
    }
    sendError(res, 500, "Failed to add specializations.");
  }
};

export const getAllTrainerSpecializations = async (
  req: AuthenticatedRequest,
  res: Response
) => {
  try {
    // ✅ Get data separately to avoid association issues
    const trainerSpecializations = await TrainerSpecialization.findAll({
      attributes: [
        "id",
        "trainerId",
        "specializationId",
        "experienceLevel",
        "certification",
        "createdAt",
      ],
      order: [["createdAt", "DESC"]],
    });

    // ✅ Get trainer and specialization data separately
    const enrichedData = await Promise.all(
      trainerSpecializations.map(async (ts) => {
        // Another account's mock trainer comes back null and its rows are
        // dropped below: this list returns every trainer to any logged-in user.
        const trainer = await Trainer.findOne({
          where: {
            [Op.and]: [{ id: ts.trainerId }, mockVisibilityWhere(req.user?.id ?? null)],
          },
          attributes: ["id", "bio", "experienceYears", "hourlyRate"],
          include: [
            {
              model: User,
              attributes: ["firstName", "lastName", "profileImageUrl"],
            },
          ],
        });

        const specialization = await Specialization.findByPk(
          ts.specializationId,
          {
            attributes: ["id", "name", "description", "iconUrl", "isActive"],
          }
        );

        return {
          ...ts.toJSON(),
          Trainer: trainer?.toJSON() || null,
          Specialization: specialization?.toJSON() || null,
        };
      })
    );

    sendSuccess(
      res,
      200,
      "Trainer specializations retrieved successfully",
      enrichedData.filter((row) => row.Trainer !== null)
    );
  } catch (error: unknown) {
    console.error("Error getting trainer specializations:", error);
    sendError(res, 500, "Failed to get trainer specializations");
  }
};
