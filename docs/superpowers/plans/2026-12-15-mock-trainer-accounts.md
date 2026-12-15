# Mock Trainer Accounts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A trainer profile created by an account on a mock email domain is shown only to that account, and is invisible to everyone else everywhere.

**Architecture:** A `trainer_profiles.is_mock` flag, set at creation from the account's email domain. One where-fragment (`mockVisibilityWhere`) decides visibility. It's reused by a `visibleTo` Trainer scope, which every trainer listing gets through `Trainer.listedFor(viewer)`, and by the single-trainer endpoints. The shared `/gyms` cache only ever holds the anonymous result.

**Tech Stack:** Express + TypeScript, Sequelize (sequelize-typescript), PostgreSQL, Jest + supertest.

**Spec:** `docs/superpowers/specs/2026-12-15-mock-trainer-accounts-design.md`

## Global Constraints

- Backend only: no file under `frontend/` changes.
- Env var `MOCK_TRAINER_EMAIL_DOMAINS`: comma-separated domains, e.g. `juroc.tech`. Unset or empty means no mocks.
- Column `trainer_profiles.is_mock BOOLEAN NOT NULL DEFAULT false`. Migration file `server/migrations/013_trainer_is_mock.sql` (012 belongs to PR #81).
- Mock owner's `/gyms` responses: `Cache-Control: private, no-store`. Cacheable `/gyms` responses also carry `Vary: Authorization`.
- `/t/:slug` returns 404 for every mock, owner included.

## Review Focus

1. **Deploying before the migration runs.** Every trainer query selects `is_mock`, so without the column all of them 500. The server must add the column at boot (`ensureSpatialAndSearchInfrastructure`), like 009 did. Task 1 verifies this against the local DB.
2. **Text search (`?q=`)** puts its own `Op.or` in the where. The `visibleTo` scope must not collide with it (Task 2 has a test with `q`).
3. **Cache order, both directions:** owner first, then anonymous, must not show the mock. Anonymous first, then owner, must still show it (Task 2).
4. **Email edge cases:** uppercase (`Mock-A@JUROC.TECH` → mock); a subdomain (`a@mail.juroc.tech` → not mock); messy env (` @juroc.tech , other.ro ` → both domains) (Task 1).
5. **Single-trainer lookups by `publicId` as well as numeric id** (`/trainer/:trainerId` accepts both): both must 404 for a non-owner (Task 3).

## Deviations from the spec (builder's calls)

- No `isTrainerVisibleTo(trainer, viewer)` post-check helper. Single-trainer endpoints AND `mockVisibilityWhere(viewer)` into their own `where`. A post-check silently passes when the query didn't select `is_mock` (e.g. `getTrainer`'s explicit attribute list), whereas a where-clause can't.
- `GET /gyms/:gymId` needs no cache header. It sends none today, so nothing caches it.

---

### Task 1: The mock flag, set at creation from the email domain

**Files:**
- Create: `server/src/utils/mockTrainer.ts`
- Create: `server/migrations/013_trainer_is_mock.sql`
- Modify: `server/src/models/trainer.ts` (column, `visibleTo` scope, `listedFor` static)
- Modify: `server/src/types/trainer.ts` (`isMock?: boolean` on `TrainerProfileAttributes`)
- Modify: `server/src/services/databaseBootstrap.ts` (boot-time `ADD COLUMN IF NOT EXISTS`, next to `free_first_session`)
- Modify: `server/src/controllers/trainer.ts` (`createTrainer`)
- Modify: `server/.env.example`
- Test: `server/src/tests/mockTrainerEmail.test.ts` (no DB), `server/src/tests/mockTrainerVisibility.test.ts` (DB)

**Interfaces:**
- Produces, in `src/utils/mockTrainer.ts`:
  - `isMockTrainerEmail(email: string | null | undefined): boolean`. Reads `MOCK_TRAINER_EMAIL_DOMAINS` at call time via `getOptionalEnv`. Splits on `,`, trims, lowercases, strips a leading `@`, drops empties. Compares exactly to the lowercased part after the last `@`.
  - `mockVisibilityWhere(viewerUserId: number | null): WhereOptions`. For `null` it's `{ isMock: false }`; for a number, `{ [Op.or]: [{ isMock: false }, { userId: viewerUserId }] }`.
- Produces, on `Trainer`:
  - Column `isMock!: boolean` → `is_mock`, `@AllowNull(false) @Default(false)`
  - Scope `visibleTo: (viewerUserId: number | null) => ({ where: { [Op.and]: [mockVisibilityWhere(viewerUserId)] } })`
  - `static listedFor(viewerUserId: number | null)` returns `this.scope("active", { method: ["visibleTo", viewerUserId] })`. It's the only way any trainer listing may be scoped from now on.

- [ ] **Step 1: Write the failing unit tests** in `mockTrainerEmail.test.ts`. No `withDatabase`; set/restore `process.env.MOCK_TRAINER_EMAIL_DOMAINS` around each test.

```ts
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
```

- [ ] **Step 2: Write the failing creation tests** in `mockTrainerVisibility.test.ts` (`import "./withDatabase"`), `describe("creating a trainer")`. Each test POSTs `/trainer/create` with a valid body (copy the one in `trainer.test.ts`) for a user made with `createTestUser({ email })`, then reads `Trainer.findOne({ where: { userId } })`:
  - `"marks a profile created from a mock domain as a mock"`: env `juroc.tech`, email `mock-a@juroc.tech` → `isMock === true`
  - `"leaves any other profile public"`: env `juroc.tech`, email `real@gmail.com` → `isMock === false`

- [ ] **Step 3: Run both files and confirm they fail.** `cd server && npx jest src/tests/mockTrainerEmail.test.ts src/tests/mockTrainerVisibility.test.ts`. Expected: the unit file fails to compile (`isMockTrainerEmail` missing), and the creation tests fail on `isMock` being `undefined`.

- [ ] **Step 4: Implement** `src/utils/mockTrainer.ts`, the model column/scope/static, the type, and `isMock: isMockTrainerEmail(user.email)` in `createTrainer`'s `Trainer.create`. Add the boot-time `ALTER TABLE trainer_profiles ADD COLUMN IF NOT EXISTS is_mock BOOLEAN NOT NULL DEFAULT FALSE;` with a one-line comment. Migration 013 has the same `ALTER`, in the header style of `009` (Local/Prod commands; prod uses `docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <`). Add to `.env.example`: `MOCK_TRAINER_EMAIL_DOMAINS=`, with a comment saying a trainer profile from these domains is visible only to its own account.

- [ ] **Step 5: Run both files; expect PASS.** Then `npx tsc --noEmit -p .`; expect exit 0.

- [ ] **Step 6: Check boot without the migration (Review Focus 1).** The local DB (`trainee_db_local`) has no `is_mock` column. Run `ensureSpatialAndSearchInfrastructure` against it once, via `npx ts-node -e` importing `../db` and the bootstrap. Never point at the VPS. Then confirm `information_schema.columns` shows `is_mock`.

- [ ] **Step 7: Commit:** `feat(trainer): is_mock flag, set at creation for mock email domains`

### Task 2: Every trainer listing hides other people's mocks

**Files:**
- Modify: `server/src/controllers/gym.ts` (`getAllGyms`, `getGymById`)
- Modify: `server/src/routes/gym.ts` (`optionalAuthenticate` on `GET /` and `GET /:gymId`, after `publicReadRateLimit`)
- Modify: `server/src/controllers/trainer.ts` (`searchTrainers`: all three `Trainer.scope("active")`)
- Modify: `server/src/controllers/recommendation.ts` (`suggestTrainers`)
- Modify: `server/src/controllers/posterLanding.ts` (`countVisibleTrainers` → `Trainer.listedFor(null)`)
- Modify: `server/src/controllers/trainerSpecialization.ts` (`getAllTrainerSpecializations`)
- Create: `server/src/tests/noUnscopedTrainerListing.test.ts`
- Test: `server/src/tests/mockTrainerVisibility.test.ts`

**Interfaces:**
- Consumes: `Trainer.listedFor(viewerUserId)` and `mockVisibilityWhere(viewer)` from Task 1.
- Viewer = `req.user?.id ?? null` everywhere.

- [ ] **Step 1: Write the failing tests** in `mockTrainerVisibility.test.ts`. Shared setup per test: a gym (`createTestGym`) and a mock (`createTestTrainer()` then `trainer.update({ isMock: true })`) with `TrainerGym.create({ trainerId, gymId, isAvailable: true })`; `invalidateGymCache()` in `beforeEach`. "Other" = `createTestUser()`'s token.
  - `GET /gyms` (no lat/lng): the gym's `availableTrainerCount` is `0` for anonymous and for other, and `1` for the owner, whose response has `Cache-Control` `private, no-store`.
  - `"does not leak the owner's count through the cache"`: owner request, then anonymous → `0`.
  - `"does not serve the owner the cached anonymous count"`: anonymous request, then owner → `1`.
  - `GET /gyms/:gymId`: `trainers` has no entry with the mock's `id` for anonymous/other; it has one for the owner.
  - `GET /trainer/search` and `GET /trainer/search?q=<mock's lastName>`: `data.trainers[].internalId` excludes the mock for anonymous, and includes it for the owner (`Authorization` header).
  - `GET /recommendations/trainers`: `data.trainers[].internalId` excludes the mock for other, and includes it for the owner.
  - `GET /p/:code` (poster linked to the gym, built like `makePoster` in `posterLandingRoutes.test.ts`, plus one real trainer at the gym): `res.text` contains `<b>1</b> antrenor`.
  - `GET /trainer-specializations` (mock has one `TrainerSpecialization` row): no entry with `trainerId === mock.id` for other, and one for the owner.
- [ ] **Step 2: Write the guard test** `noUnscopedTrainerListing.test.ts`, in the style of `noHandRolledSubscriptionFilter.test.ts`: no file under `src/` except `models/trainer.ts` and `tests/**` contains `scope("active")` or `scope('active')`. Message: "use Trainer.listedFor(viewer)".
- [ ] **Step 3: Run the two files; expect failures.** The guard names gym.ts, trainer.ts, recommendation.ts and posterLanding.ts. The visibility tests fail where a non-owner sees the mock.
- [ ] **Step 4: Implement.**
  - Replace every `Trainer.scope("active")` with `Trainer.listedFor(viewer)`; `posterLanding` uses `null`.
  - `getAllGyms`: if the viewer is set and `Trainer.count({ where: { userId: viewer, isMock: true } }) > 0`, it skips the cache read and the cache write, sets `Cache-Control: private, no-store`, and lists with `listedFor(viewer)`. Otherwise it behaves as today with `listedFor(null)`, and adds `Vary: Authorization` wherever it sets `public, max-age=30`.
  - `getAllTrainerSpecializations`: look up each trainer with `Trainer.findOne({ where: { [Op.and]: [{ id: ts.trainerId }, mockVisibilityWhere(viewer)] } })` (keep its attributes/include), and drop the rows whose trainer is null.
- [ ] **Step 5: Run both files; expect PASS.** Then run `src/tests/gymStaff.test.ts`, `posterLandingRoutes.test.ts`, `recommendation.test.ts`, `freeFirstSession.test.ts`, `trainerSpecialization.test.ts` and `noHandRolledSubscriptionFilter.test.ts`. Expected: only the 2 known gymStaff failures ("active-subscription scoping on gym pins"), which fail on `origin/main` too.
- [ ] **Step 6: Commit:** `feat(trainer): listings show a mock trainer only to its own account`

### Task 3: Direct links to a mock answer 404 for everyone else

**Files:**
- Modify: `server/src/controllers/trainer.ts` (`getTrainer`, `recordContact`)
- Modify: `server/src/routes/trainer.ts` (`optionalAuthenticate` on `GET /:trainerId`)
- Modify: `server/src/controllers/trainerPackages.ts` (`getTrainerPackages`)
- Modify: `server/src/routes/trainerPackages.ts` (`optionalAuthenticate` on `GET /:trainerId`)
- Modify: `server/src/controllers/review.ts` (`getReviews`: `findByPk` → `findOne` with the fragment)
- Modify: `server/src/controllers/publicProfile.ts` (`getPublicTrainerPage`: `mockVisibilityWhere(null)`)
- Test: `server/src/tests/mockTrainerVisibility.test.ts`

**Interfaces:**
- Consumes: `mockVisibilityWhere(viewer)` from Task 1. Each lookup's where becomes `{ [Op.and]: [<its current where>, mockVisibilityWhere(viewer)] }`, so the endpoint's existing "not found" path answers.

- [ ] **Step 1: Write the failing tests**, `describe("direct links to a mock")`:
  - `GET /trainer/:id` by numeric id **and** by `publicId`: 404 for anonymous and for other; 200 for the owner.
  - `POST /trainer/:id/contact` with `{ channel: "whatsapp" }`: 404 for anonymous.
  - `GET /trainer-packages/:id`: 404 for anonymous; 200 for the owner.
  - `GET /reviews/:id`: 404 for anonymous; 200 for the owner.
  - `GET /t/:slug` (set a slug on the mock first): 404, even with the owner's `Authorization` header.
  - Control: the same five requests for a non-mock trainer by an anonymous visitor give 200/204, so the 404s come from the mock flag.
- [ ] **Step 2: Run; expect** the mock cases to fail with 200/204 where 404 is expected.
- [ ] **Step 3: Implement.** `getTrainerPackages` gains a `Trainer.findOne({ where: { [Op.and]: [{ id: trainerId }, mockVisibilityWhere(viewer)] }, attributes: ["id"] })` → `sendError(res, 404, "Trainer not found")` when null.
- [ ] **Step 4: Run the file; expect PASS.** Then `publicProfilePage.test.ts`, `review.test.ts`, `trainerPackages.test.ts`, `trainer.test.ts`; expect PASS.
- [ ] **Step 5: Commit:** `feat(trainer): direct links to a mock trainer 404 for everyone else`

### Task 4: Whole-branch verification

- [ ] **Step 1:** `cd server && npx tsc --noEmit -p . && npm test`. Expected: everything passes except the 2 known gymStaff failures. Name any other failure in the report.
- [ ] **Step 2:** `git diff origin/main --stat -- frontend` prints nothing (backend only).
- [ ] **Step 3:** Review the branch diff against the spec's table, one row at a time.
