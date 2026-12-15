import { Request, Response } from "express";
import { Trainer } from "../models/trainer";
import { Op } from "sequelize";
import { mockVisibilityWhere } from "../utils/mockTrainer";
import { User } from "../models/user";
import { Gym } from "../models/gym";
import { TrainerGym } from "../models/trainerGym";
import { Specialization } from "../models/specialization";
import { TrainerImage } from "../models/trainerImage";
import { TrainerPackage } from "../models/trainerPackage";
import { TrainerTransformation } from "../models/trainerTransformation";
import { publicWebBaseUrl } from "../utils/publicUrl";
import { appleStoreUrl, playStoreUrl } from "../utils/storeLinks";
import {
  renderPublicProfile,
  renderNotFound,
  PageOptions,
  PublicProfileData,
} from "../services/publicProfilePage";

/**
 * Public, unauthenticated trainer page at /t/<slug> — the link a trainer puts in
 * their Instagram bio.
 *
 * Serves HTML, not JSON, and is deliberately outside /trainer: search engines and
 * link-preview crawlers fetch it, and it must keep working if the API surface
 * changes.
 */

const pageOptions = (): PageOptions => ({
  // Empty until a consumer domain exists, which makes the renderer omit
  // canonical/og:url rather than emit a relative one.
  baseUrl: publicWebBaseUrl(),
  appleStoreUrl: appleStoreUrl(),
  playStoreUrl: playStoreUrl(),
});

export const getPublicTrainerPage = async (req: Request, res: Response) => {
  const slug = String(req.params.slug || "").trim().toLowerCase();

  try {
    // Gyms hang off TrainerGym, not off Trainer directly — there is no
    // Trainer↔Gym association, so they are fetched separately the same way
    // getPublicTrainerDetails does.
    const trainer = slug
      ? await Trainer.findOne({
          // A mock trainer never has a public page, not even for its owner:
          // the web has no app session to tell who is looking.
          where: { [Op.and]: [{ slug }, mockVisibilityWhere(null)] },
          include: [
            { model: User, attributes: ["firstName", "lastName", "profileImageUrl"] },
            { model: Specialization, attributes: ["name"] },
            {
              model: TrainerImage,
              as: "images",
              attributes: ["imageUrl", "category", "displayOrder"],
              required: false,
            },
          ],
        })
      : null;

    if (!trainer) {
      // 404 status with a real page: a wrong link should look intentional, and
      // the noindex keeps dead slugs out of search results.
      res.status(404).type("html").send(renderNotFound(pageOptions()));
      return;
    }

    // Same rows the app's trainer page reads: only the gyms the trainer is still
    // available at, packages in the trainer's order, transformations in theirs.
    // Separate queries rather than more includes, which would multiply the rows.
    const [trainerGyms, packages, transformations] = await Promise.all([
      TrainerGym.findAll({
        where: { trainerId: trainer.id, isAvailable: true },
        include: [{ model: Gym, attributes: ["name", "city"] }],
      }),
      TrainerPackage.findAll({
        where: { trainerId: trainer.id },
        attributes: ["name", "price", "sessionCount"],
        order: [
          ["sortOrder", "ASC"],
          ["createdAt", "ASC"],
        ],
      }),
      TrainerTransformation.findAll({
        where: { trainerId: trainer.id },
        attributes: ["beforeImageUrl", "afterImageUrl", "description"],
        order: [
          ["displayOrder", "ASC"],
          ["createdAt", "ASC"],
        ],
      }),
    ]);

    const anyTrainer = trainer as unknown as {
      user?: { firstName?: string; lastName?: string; profileImageUrl?: string | null };
      specializations?: { name: string }[];
      images?: { imageUrl: string; category: string; displayOrder: number }[];
    };

    // Sorted here rather than in the query: ordering an included association on
    // findOne needs the { model, as } order form, and this list is at most ten rows.
    const imageUrls = (category: string): string[] =>
      (anyTrainer.images ?? [])
        .filter((image) => image.category === category)
        .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))
        .map((image) => image.imageUrl)
        .filter(Boolean);

    const fullName =
      [anyTrainer.user?.firstName, anyTrainer.user?.lastName].filter(Boolean).join(" ") ||
      "Antrenor personal";

    const data: PublicProfileData = {
      slug,
      fullName,
      firstName: anyTrainer.user?.firstName ?? null,
      photoUrl: anyTrainer.user?.profileImageUrl ?? null,
      bio: trainer.bio ?? null,
      city: trainer.locationCity ?? null,
      experienceYears: trainer.experienceYears ?? null,
      rating: Number(trainer.totalRating ?? 0),
      reviewCount: Number(trainer.reviewCount ?? 0),
      specializations: (anyTrainer.specializations ?? []).map((s) => s.name).filter(Boolean),
      gyms: trainerGyms
        .map((entry) => (entry as unknown as { gym?: { name: string; city?: string | null } }).gym)
        .filter((gym): gym is { name: string; city?: string | null } => Boolean(gym?.name))
        .map((gym) => ({ name: gym.name, city: gym.city ?? null })),
      credentialImages: imageUrls("credential"),
      transformations: transformations.map((t) => ({
        beforeImageUrl: t.beforeImageUrl,
        afterImageUrl: t.afterImageUrl,
        description: t.description,
      })),
      sessionRate: trainer.sessionRate ?? null,
      packages: packages.map((p) => ({ name: p.name, price: p.price, sessionCount: p.sessionCount })),
      freeFirstSession: Boolean(trainer.freeFirstSession),
      isAvailable: trainer.isAvailable !== false,
      instagramUrl: trainer.instagramUrl ?? null,
      facebookUrl: trainer.facebookUrl ?? null,
      whatsappUrl: trainer.whatsappUrl ?? null,
    };

    // Crawlers and social scrapers hit this repeatedly; a short cache spares the
    // database without making an edited profile stale for long.
    res.set("Cache-Control", "public, max-age=300");
    res.type("html").send(renderPublicProfile(data, pageOptions()));
  } catch (error) {
    console.error(`Public trainer page failed for slug "${slug}":`, error);
    res.status(500).type("html").send(renderNotFound(pageOptions()));
  }
};
