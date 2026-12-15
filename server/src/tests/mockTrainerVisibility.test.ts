// A mock trainer (a profile created from a MOCK_TRAINER_EMAIL_DOMAINS account)
// is shown only to the account that owns it: Robi demos the map to a prospect
// logged in as the mock, and no one else may ever see it.
import "./withDatabase";
import { describe, it, expect, afterEach, beforeEach } from "@jest/globals";
import request from "supertest";
import { app } from "../index";
import { createTestGym, createTestTrainer, createTestUser } from "./helpers";
import { Specialization } from "../models/specialization";
import { Trainer } from "../models/trainer";
import { TrainerGym } from "../models/trainerGym";
import { TrainerSpecialization } from "../models/trainerSpecialization";
import { PosterCode } from "../models/posterCode";
import { invalidateGymCache } from "../controllers/gym";

const ORIGINAL_DOMAINS = process.env.MOCK_TRAINER_EMAIL_DOMAINS;

const createBody = async () => {
  const specs = await Specialization.findAll({ limit: 1 });
  return {
    bio: "Antrenor de forță.",
    experienceYears: 5,
    locationCity: "Bucharest",
    locationState: "Bucharest",
    locationCountry: "Romania",
    specializationIds: [specs[0].id],
  };
};

describe("creating a trainer", () => {
  afterEach(() => {
    if (ORIGINAL_DOMAINS === undefined) delete process.env.MOCK_TRAINER_EMAIL_DOMAINS;
    else process.env.MOCK_TRAINER_EMAIL_DOMAINS = ORIGINAL_DOMAINS;
  });

  const createAs = async (email: string): Promise<Trainer | null> => {
    const { user, token } = await createTestUser({ email });
    const res = await request(app)
      .post("/trainer/create")
      .set("Authorization", `Bearer ${token}`)
      .send(await createBody());
    expect(res.status).toBe(200);
    return Trainer.findOne({ where: { userId: user.id } });
  };

  it("marks a profile created from a mock domain as a mock", async () => {
    process.env.MOCK_TRAINER_EMAIL_DOMAINS = "juroc.tech";
    const trainer = await createAs(`mock-a-${Date.now()}@juroc.tech`);
    expect(trainer?.isMock).toBe(true);
  });

  it("leaves any other profile public", async () => {
    process.env.MOCK_TRAINER_EMAIL_DOMAINS = "juroc.tech";
    const trainer = await createAs(`real-${Date.now()}@gmail.com`);
    expect(trainer?.isMock).toBe(false);
  });
});

let counter = 0;

/** A trainer marked as a mock, listed at a fresh gym. */
const makeMockAtGym = async () => {
  counter += 1;
  const owner = await createTestTrainer({ firstName: "Mock", lastName: `Demo${counter}x${Date.now()}` });
  await owner.trainer.update({ isMock: true });
  const { gym } = await createTestGym();
  await TrainerGym.create({ trainerId: owner.trainer.id, gymId: gym.id, isAvailable: true });
  return { ...owner, gym };
};

const auth = (token?: string) => (token ? { Authorization: `Bearer ${token}` } : {});

describe("listings show a mock only to its own account", () => {
  beforeEach(() => {
    invalidateGymCache();
  });

  const pinCount = async (gymId: number, token?: string) => {
    const res = await request(app).get("/gyms").set(auth(token));
    expect(res.status).toBe(200);
    return {
      count: res.body.data.find((g: { id: number }) => g.id === gymId)?.availableTrainerCount,
      cacheControl: res.headers["cache-control"],
    };
  };

  it("GET /gyms counts the mock only for its owner, and never caches that", async () => {
    const mock = await makeMockAtGym();
    const { token: other } = await createTestUser();

    expect((await pinCount(mock.gym.id)).count).toBe(0);
    expect((await pinCount(mock.gym.id, other)).count).toBe(0);
    const owner = await pinCount(mock.gym.id, mock.token);
    expect(owner.count).toBe(1);
    expect(owner.cacheControl).toBe("private, no-store");
  });

  it("does not leak the owner's count through the cache", async () => {
    const mock = await makeMockAtGym();
    expect((await pinCount(mock.gym.id, mock.token)).count).toBe(1);
    expect((await pinCount(mock.gym.id)).count).toBe(0);
  });

  it("does not serve the owner the cached anonymous count", async () => {
    const mock = await makeMockAtGym();
    expect((await pinCount(mock.gym.id)).count).toBe(0);
    expect((await pinCount(mock.gym.id, mock.token)).count).toBe(1);
  });

  it("GET /gyms/:gymId lists the mock only for its owner", async () => {
    const mock = await makeMockAtGym();
    const { token: other } = await createTestUser();
    const ids = async (token?: string) =>
      (await request(app).get(`/gyms/${mock.gym.id}`).set(auth(token))).body.data.trainers.map(
        (t: { id: number }) => t.id
      );

    expect(await ids()).not.toContain(mock.trainer.id);
    expect(await ids(other)).not.toContain(mock.trainer.id);
    expect(await ids(mock.token)).toContain(mock.trainer.id);
  });

  it("GET /trainer/search finds the mock only for its owner, with or without a text query", async () => {
    const mock = await makeMockAtGym();
    const lastName = (await mock.user.reload()).lastName;
    const ids = async (query: string, token?: string) =>
      (await request(app).get(`/trainer/search${query}`).set(auth(token))).body.data.trainers.map(
        (t: { internalId: number }) => t.internalId
      );

    expect(await ids("?limit=50")).not.toContain(mock.trainer.id);
    expect(await ids("?limit=50", mock.token)).toContain(mock.trainer.id);
    expect(await ids(`?limit=50&q=${lastName}`)).not.toContain(mock.trainer.id);
    expect(await ids(`?limit=50&q=${lastName}`, mock.token)).toContain(mock.trainer.id);
  });

  it("GET /recommendations/trainers suggests the mock only to its owner", async () => {
    const mock = await makeMockAtGym();
    const { token: other } = await createTestUser();
    const ids = async (token: string) =>
      (await request(app).get("/recommendations/trainers?limit=50").set(auth(token))).body.data.trainers.map(
        (t: { internalId: number }) => t.internalId
      );

    expect(await ids(other)).not.toContain(mock.trainer.id);
    expect(await ids(mock.token)).toContain(mock.trainer.id);
  });

  it("the gym poster page never counts a mock", async () => {
    const mock = await makeMockAtGym();
    const { trainer: real } = await createTestTrainer();
    await TrainerGym.create({ trainerId: real.id, gymId: mock.gym.id, isAvailable: true });
    const poster = await PosterCode.create({
      code: `mock${counter}${Date.now().toString(36).slice(-4)}`,
      label: "Sala de test",
      gymId: mock.gym.id,
    } as any);

    const res = await request(app).get(`/p/${poster.code}`);

    expect(res.text).toContain("<b>1</b> antrenor");
  });

  it("GET /trainer-specializations lists the mock only for its owner", async () => {
    const mock = await makeMockAtGym();
    const specs = await Specialization.findAll({ limit: 1 });
    await TrainerSpecialization.create({
      trainerId: mock.trainer.id,
      specializationId: specs[0].id,
      experienceLevel: "beginner",
    } as any);
    const { token: other } = await createTestUser();
    const trainerIds = async (token: string) =>
      (await request(app).get("/trainer-specializations").set(auth(token))).body.data.map(
        (row: { trainerId: number }) => row.trainerId
      );

    expect(await trainerIds(other)).not.toContain(mock.trainer.id);
    expect(await trainerIds(mock.token)).toContain(mock.trainer.id);
  });
});

describe("direct links to a mock answer 404 for everyone else", () => {
  /** A trainer with a slug, made a mock when asked. */
  const makeTrainer = async (isMock: boolean) => {
    counter += 1;
    const t = await createTestTrainer();
    await t.trainer.update({ isMock, slug: `${isMock ? "mock" : "real"}-link-${counter}-${Date.now()}` });
    return t;
  };

  const statuses = async (trainer: Trainer, token?: string) => ({
    byId: (await request(app).get(`/trainer/${trainer.id}`).set(auth(token))).status,
    byPublicId: (await request(app).get(`/trainer/${trainer.publicId}`).set(auth(token))).status,
    contact: (
      await request(app)
        .post(`/trainer/${trainer.id}/contact`)
        .set(auth(token))
        .send({ channel: "whatsapp" })
    ).status,
    packages: (await request(app).get(`/trainer-packages/${trainer.id}`).set(auth(token))).status,
    reviews: (await request(app).get(`/reviews/${trainer.id}`).set(auth(token))).status,
    webPage: (await request(app).get(`/t/${trainer.slug}`).set(auth(token))).status,
  });

  it("404s every direct link to a mock for an anonymous visitor and for another user", async () => {
    const mock = await makeTrainer(true);
    const { token: other } = await createTestUser();
    const all404 = { byId: 404, byPublicId: 404, contact: 404, packages: 404, reviews: 404, webPage: 404 };

    expect(await statuses(mock.trainer)).toEqual(all404);
    expect(await statuses(mock.trainer, other)).toEqual(all404);
  });

  it("opens the app's links for the owner, but never the public web page", async () => {
    const mock = await makeTrainer(true);
    const owner = await statuses(mock.trainer, mock.token);

    expect(owner.byId).toBe(200);
    expect(owner.byPublicId).toBe(200);
    expect(owner.packages).toBe(200);
    expect(owner.reviews).toBe(200);
    expect(owner.webPage).toBe(404);
  });

  it("leaves a real trainer's links open to anyone (control)", async () => {
    const real = await makeTrainer(false);

    expect(await statuses(real.trainer)).toEqual({
      byId: 200, byPublicId: 200, contact: 204, packages: 200, reviews: 200, webPage: 200,
    });
  });
});
