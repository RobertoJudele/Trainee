import authReducer, { setCredentials, setTrainerProfile, type User } from "../authSlice";
import type { TrainerProfileAttributes } from "../../../src/types/trainer";

const client: User = {
  id: 63,
  email: "client@example.com",
  firstName: "Test",
  lastName: "Client",
  role: "client",
};

const newTrainer = { bio: "Antrenor de forță." } as TrainerProfileAttributes;

const loggedInClient = authReducer(
  undefined,
  setCredentials({ user: client, token: "access", refreshToken: "refresh" })
);

describe("authSlice: a client who just created a trainer profile", () => {
  // CreateTrainer relies on this: the role and the new profile go in one
  // setCredentials, so the profile screen has it without a refetch.
  it("keeps the trainer profile passed together with the role change", () => {
    const state = authReducer(
      loggedInClient,
      setCredentials({ user: { ...client, role: "trainer" }, token: "access", trainer: newTrainer })
    );

    expect(state.user?.role).toBe("trainer");
    expect(state.trainer).toBe(newTrainer);
    expect(state.refreshToken).toBe("refresh");
  });

  // What CreateTrainer used to do: profile first, role second. A role change
  // without a trainer clears the stored one, so this order threw it away.
  it("drops a profile stored before a role change that does not carry it", () => {
    const withProfile = authReducer(loggedInClient, setTrainerProfile(newTrainer));
    const state = authReducer(
      withProfile,
      setCredentials({ user: { ...client, role: "trainer" }, token: "access" })
    );

    expect(state.trainer).toBeNull();
  });
});
