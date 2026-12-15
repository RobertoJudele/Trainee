import "./withDatabase";
import { describe, it, expect } from "@jest/globals";
import request from "supertest";
import { app } from "../index";
import { createTestTrainer, createTestUser } from "./helpers";
import { User } from "../models/user";
import { Trainer } from "../models/trainer";
import { ClientSessionPack } from "../models/clientSessionPack";
import { UserBlock } from "../models/userBlock";

describe("User API", () => {
  describe("PUT /users", () => {
    it("should update user profile", async () => {
      const { token } = await createTestUser();

      const res = await request(app)
        .put("/users")
        .set("Authorization", `Bearer ${token}`)
        .send({
          firstName: "Updated",
          lastName: "Name",
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it("should reject update without auth", async () => {
      const res = await request(app)
        .put("/users")
        .send({ firstName: "Hacker" });

      expect(res.status).toBe(401);
    });

    it("should reject invalid field values", async () => {
      const { token } = await createTestUser();

      const res = await request(app)
        .put("/users")
        .set("Authorization", `Bearer ${token}`)
        .send({ firstName: "A" });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  describe("DELETE /users", () => {
    it("should delete user account", async () => {
      const { token } = await createTestUser();

      const res = await request(app)
        .delete("/users")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it("should reject delete without auth", async () => {
      const res = await request(app).delete("/users");

      expect(res.status).toBe(401);
    });
  });
});

// Deleting an account used to 500 once the user was linked to anyone: the rows
// below point at users / trainer_profiles with ON DELETE NO ACTION, and
// deleteProfile left them in place, so Postgres refused to drop the user.
describe("DELETE /users once the account is linked to others", () => {
  /** A trainer and a client connected the way the app does it: by invite code. */
  const connectByInviteCode = async () => {
    const trainer = await createTestTrainer();
    const client = await createTestUser();
    const mine = await request(app)
      .get("/trainer-invites/mine")
      .set("Authorization", `Bearer ${trainer.token}`);
    expect(mine.status).toBe(200);
    const redeem = await request(app)
      .post("/trainer-invites/redeem")
      .set("Authorization", `Bearer ${client.token}`)
      .send({ code: mine.body.data.code });
    expect(redeem.status).toBe(200);
    return { trainer, client };
  };

  const deleteAccount = (token: string) =>
    request(app).delete("/users").set("Authorization", `Bearer ${token}`);

  it("deletes a client connected to a trainer by invite code, and keeps the trainer", async () => {
    const { trainer, client } = await connectByInviteCode();

    const res = await deleteAccount(client.token);

    expect(res.status).toBe(200);
    expect(await User.findByPk(client.user.id)).toBeNull();
    expect(await Trainer.findByPk(trainer.trainer.id)).not.toBeNull();
  });

  it("deletes a client who has a session pack from their trainer", async () => {
    const { trainer, client } = await connectByInviteCode();
    await ClientSessionPack.create({
      trainerId: trainer.trainer.id,
      clientId: client.user.id,
      name: "8 ședințe",
      totalSessions: 8,
      usedSessions: 2,
    } as any);

    expect((await deleteAccount(client.token)).status).toBe(200);
    expect(await User.findByPk(client.user.id)).toBeNull();
  });

  it("deletes a user who blocked someone, and a user who was blocked", async () => {
    const blocker = await createTestUser();
    const blocked = await createTestUser();
    await UserBlock.create({ blockerId: blocker.user.id, blockedId: blocked.user.id } as any);
    const blocker2 = await createTestUser();
    const blocked2 = await createTestUser();
    await UserBlock.create({ blockerId: blocker2.user.id, blockedId: blocked2.user.id } as any);

    expect((await deleteAccount(blocked.token)).status).toBe(200);
    expect((await deleteAccount(blocker2.token)).status).toBe(200);
    expect(await User.findByPk(blocker.user.id)).not.toBeNull();
    expect(await User.findByPk(blocked2.user.id)).not.toBeNull();
  });

  it("deletes a trainer who shared an invite code, has a client with a pack and a contact tap, and keeps the client", async () => {
    const { trainer, client } = await connectByInviteCode();
    await ClientSessionPack.create({
      trainerId: trainer.trainer.id,
      clientId: client.user.id,
      name: "4 ședințe",
      totalSessions: 4,
      usedSessions: 0,
    } as any);
    const tap = await request(app)
      .post(`/trainer/${trainer.trainer.id}/contact`)
      .set("Authorization", `Bearer ${client.token}`)
      .send({ channel: "whatsapp" });
    expect(tap.status).toBe(204);

    const res = await deleteAccount(trainer.token);

    expect(res.status).toBe(200);
    expect(await Trainer.findByPk(trainer.trainer.id)).toBeNull();
    expect(await User.findByPk(client.user.id)).not.toBeNull();
  });

  it("deletes just the trainer profile of a trainer with a connected client", async () => {
    const { trainer } = await connectByInviteCode();

    const res = await request(app)
      .delete("/trainer")
      .set("Authorization", `Bearer ${trainer.token}`);

    expect(res.status).toBe(200);
    expect(await Trainer.findByPk(trainer.trainer.id)).toBeNull();
  });
});
