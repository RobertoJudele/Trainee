# Mock trainer accounts — design

Date: 2026-12-15 · Branch: `feat/mock-trainer-accounts` · Size: small (backend only)

## Intent

Robi recruits trainers in person. Salvio's main selling point is that clients
find trainers **on the map**, so the pitch is: open the app, open the map, tap
the prospect's gym, and the prospect is listed there. For that Robi needs a
trainer profile built for the prospect (their name, photo, a bio he writes,
their gym) that looks exactly like a live one, which **only the account that
owns it can see**. No client, no other trainer, no web visitor may ever see it.

## Goals

- A mock trainer is visible to **its own account** wherever the app shows
  trainers: map pin counts, the gym sheet's trainer list, the trainer page.
- A mock trainer is invisible to **everyone else**, everywhere: lists, counts,
  direct links by id/slug, and cached responses.
- Making a mock uses only the app's existing screens.
- Ships as a server deploy alone; works with the app builds already released.

## Non-goals

- No app changes and no release. A trainer account's home screen has no
  "Find trainers" or recommendations; the demo is the map.
- No in-app switch for mock on/off, no admin viewer of mocks.

## Anti-goals (failure even if it "works")

- A mock appearing to a real client, even for a minute (e.g. between creating
  the profile and marking it).
- A mock leaking through the shared 30-second gym cache, an HTTP cache, or a
  public count ("3 trainers at this gym" on the poster page).

## Approaches considered

1. **Unlisted link** (`/t/<slug>` DM'd to the prospect) — least work, but
   anyone with the link sees it, and the map, the actual selling point, isn't
   part of the demo. Rejected.
2. **Allowlist viewer**: mocks visible to Robi's real account (user IDs in
   config). Works, but needs a config list, and mock creation would need a seed
   script or SQL, since Robi's account already has its own trainer profile.
3. **Owner-only mock accounts** ← **chosen** (Robi's idea). Robi signs up a
   separate account per prospect, makes it a trainer through the normal
   screens, and a mock profile is shown only to the account that owns it.
   Simplest rule, no config list, creation needs nothing new.

## Design

1. **Column** `trainer_profiles.is_mock BOOLEAN NOT NULL DEFAULT false`, in
   the model and `server/migrations/013_trainer_is_mock.sql` (012 is taken by
   PR #81).

2. **Marked at creation, by email domain** *(Claude's call)*. `createTrainer`
   sets `isMock = true` when the user's email domain is listed in the env var
   `MOCK_TRAINER_EMAIL_DOMAINS` (comma-separated, e.g. `juroc.tech`). Because
   the flag is set in the same insert, a mock is never public, not even
   briefly. Unset env = no mocks. Manual SQL still works for any account.

3. **One visibility rule, in one place.** A Trainer scope
   `visibleTo(viewerUserId | null)` → `is_mock = false OR user_id = viewer`,
   wrapped in `Op.and` like `activeSubscriptionWhere` so it never collides with
   a caller's `Op.or`. Plus a helper for single-trainer endpoints:
   `isTrainerVisibleTo(trainer, viewerUserId)`.

4. **Where it applies**

   | Surface | Change |
   |---|---|
   | `GET /gyms` (map pins, counts) | `optionalAuthenticate`; counts use `visibleTo(viewer)`. The shared bulk cache only ever holds the anonymous result. A viewer who owns a mock bypasses it and gets `Cache-Control: private, no-store`. |
   | `GET /gyms/:gymId` (gym sheet) | `optionalAuthenticate`; trainer list uses `visibleTo(viewer)`; `private, no-store` when the response contains a mock |
   | `GET /trainer/search` | `visibleTo(viewer)` (route already has `optionalAuthenticate`) |
   | `GET /recommendations/trainers` | `visibleTo(viewer)` |
   | `GET /trainer/:trainerId` | `optionalAuthenticate`; 404 unless visible |
   | `POST /trainer/:trainerId/contact` | 404 unless visible |
   | `GET /trainer-packages/:trainerId` | `optionalAuthenticate`; 404 unless visible |
   | `GET /reviews/:trainerId` | 404 unless visible (already `optionalAuthenticate`) |
   | `GET /t/:slug` (web page) | mocks always 404 (no app session on the web) |
   | `/p/:code` poster count | `visibleTo(null)`: mocks never counted |
   | `GET /trainer-specializations` | exclude mocks not owned by the viewer |

5. **Guard test**, in the style of `noHandRolledSubscriptionFilter.test.ts`:
   every `Trainer.scope("active")` in `src/` must also apply `visibleTo`, so a
   future listing can't forget it.

6. **Tests** per surface: a mock is invisible to an anonymous visitor and to
   another logged-in user, and visible to its owner. Cache test: the owner
   loads `/gyms`, then an anonymous request within 30 s doesn't see the mock
   count. Creation test: a `@juroc.tech` account becomes a mock, a `@gmail.com`
   one doesn't.

## Using it (runbook)

One-time: set `MOCK_TRAINER_EMAIL_DOMAINS=juroc.tech` in the VPS `.env`, run
migration 013, deploy.

Per prospect (~5 min, on the phone):
1. Log out → sign up as `mock-<name>@juroc.tech` with the prospect's first and
   last name (signup needs no email verification).
2. "Become a trainer": bio, packages → profile photo → map → their gym →
   "List myself here".
3. Demo. Afterwards, log out and back into your own account. Delete the mock
   with the app's "Delete account" when it's no longer needed.

## Known side effects (accepted)

- A mock gets the same free-access grant as any new trainer (needed for
  packages and other gated features), so RevenueCat gets one customer per mock.
- Admin-only views (issues, gym staff requests) may show mocks; the admin is
  Robi.

## Left to the builder

Helper and scope names; how `GET /gyms` learns the viewer owns a mock (one
indexed lookup per authenticated request is fine); test file layout.
