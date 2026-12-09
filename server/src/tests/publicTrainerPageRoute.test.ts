import "./withDatabase";
import { describe, it, expect } from "@jest/globals";
import request from "supertest";
import { app } from "../index";
import { createTestTrainer, createTestGym } from "./helpers";
import { TrainerPackage } from "../models/trainerPackage";
import { TrainerGym } from "../models/trainerGym";
import { TrainerTransformation } from "../models/trainerTransformation";

// The data side of /t/<slug>: what the controller loads must match what the
// app's trainer page shows for the same trainer.
describe("GET /t/:slug", () => {
  async function trainerWithSlug(slug: string) {
    const { user, trainer } = await createTestTrainer({ firstName: "Andrei", lastName: "Popescu" });
    await trainer.update({ slug, sessionRate: 200, whatsappUrl: "+40721234567" });
    return { user, trainer };
  }

  it("quotes the trainer's packages instead of the old session rate", async () => {
    const { trainer } = await trainerWithSlug("andrei-pret");
    await TrainerPackage.create({ trainerId: trainer.id, name: "O ședință", price: 120, sessionCount: 1, sortOrder: 0 } as any);
    await TrainerPackage.create({ trainerId: trainer.id, name: "Pachet 10", price: 1000, sessionCount: 10, sortOrder: 1 } as any);

    const res = await request(app).get("/t/andrei-pret");

    expect(res.status).toBe(200);
    expect(res.text).toContain("de la 100 lei o ședință");
    expect(res.text).not.toContain("200 lei");
  });

  it("lists only the gyms where the trainer is available, like the app", async () => {
    const { trainer } = await trainerWithSlug("andrei-sali");
    const { gym: active } = await createTestGym({ name: "Sala Activă" });
    const { gym: left } = await createTestGym({ name: "Sala Părăsită" });
    await TrainerGym.create({ trainerId: trainer.id, gymId: active.id, isAvailable: true } as any);
    await TrainerGym.create({ trainerId: trainer.id, gymId: left.id, isAvailable: false } as any);

    const res = await request(app).get("/t/andrei-sali");

    expect(res.text).toContain("Sala Activă");
    expect(res.text).not.toContain("Sala Părăsită");
  });

  it("shows the client transformations", async () => {
    const { trainer } = await trainerWithSlug("andrei-rezultate");
    await TrainerTransformation.create({
      trainerId: trainer.id,
      beforeImageUrl: "https://cdn.example.com/b.jpg",
      afterImageUrl: "https://cdn.example.com/a.jpg",
      description: "−12 kg în 4 luni",
    } as any);

    const res = await request(app).get("/t/andrei-rezultate");

    expect(res.text).toContain("Rezultate clienți");
    expect(res.text).toContain("−12 kg în 4 luni");
  });

  it("links WhatsApp from a bare number, with the trainer's first name in the message", async () => {
    await trainerWithSlug("andrei-contact");

    const res = await request(app).get("/t/andrei-contact");

    expect(res.text).toContain("Scrie-i pe WhatsApp");
    expect(res.text).toContain("https://wa.me/40721234567?text=Bun%C4%83%2C%20Andrei!");
  });
});
