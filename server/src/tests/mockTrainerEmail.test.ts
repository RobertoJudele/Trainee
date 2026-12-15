import { describe, it, expect, afterEach } from "@jest/globals";
import { isMockTrainerEmail } from "../utils/mockTrainer";

const ORIGINAL = process.env.MOCK_TRAINER_EMAIL_DOMAINS;

describe("isMockTrainerEmail", () => {
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.MOCK_TRAINER_EMAIL_DOMAINS;
    else process.env.MOCK_TRAINER_EMAIL_DOMAINS = ORIGINAL;
  });

  it("matches a listed domain, ignoring case", () => {
    process.env.MOCK_TRAINER_EMAIL_DOMAINS = "juroc.tech";
    expect(isMockTrainerEmail("mock-andrei@juroc.tech")).toBe(true);
    expect(isMockTrainerEmail("Mock-A@JUROC.TECH")).toBe(true);
  });

  it("does not match another domain or a subdomain", () => {
    process.env.MOCK_TRAINER_EMAIL_DOMAINS = "juroc.tech";
    expect(isMockTrainerEmail("robi@gmail.com")).toBe(false);
    expect(isMockTrainerEmail("a@mail.juroc.tech")).toBe(false);
  });

  it("parses a messy list", () => {
    process.env.MOCK_TRAINER_EMAIL_DOMAINS = " @juroc.tech , other.ro ,";
    expect(isMockTrainerEmail("x@other.ro")).toBe(true);
    expect(isMockTrainerEmail("x@juroc.tech")).toBe(true);
  });

  it("makes nobody a mock when unset or empty", () => {
    delete process.env.MOCK_TRAINER_EMAIL_DOMAINS;
    expect(isMockTrainerEmail("x@juroc.tech")).toBe(false);
    process.env.MOCK_TRAINER_EMAIL_DOMAINS = "";
    expect(isMockTrainerEmail("x@juroc.tech")).toBe(false);
    expect(isMockTrainerEmail(undefined)).toBe(false);
  });
});
