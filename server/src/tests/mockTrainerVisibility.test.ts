// A mock trainer (a profile created from a MOCK_TRAINER_EMAIL_DOMAINS account)
// is shown only to the account that owns it: Robi demos the map to a prospect
// logged in as the mock, and no one else may ever see it.
import "./withDatabase";
import { describe, it, expect, afterEach } from "@jest/globals";
import request from "supertest";
import { app } from "../index";
import { createTestUser } from "./helpers";
import { Specialization } from "../models/specialization";
import { Trainer } from "../models/trainer";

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
