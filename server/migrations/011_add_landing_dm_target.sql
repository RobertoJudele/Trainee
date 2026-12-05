-- Trainer landing page v2: the "Ți-l scriu eu" button opens a DM to @salviofit
-- through /antrenori/go/dm, counted apart from the Instagram profile link.
--
-- sequelize.sync({ alter: false }) never adds a value to an existing enum, so
-- production needs this before the deploy. Without it the DM link still
-- redirects (the insert error is caught), but those clicks go uncounted.
--
-- Local:  docker compose exec -T db psql -U "$DB_USER" -d "$DB_NAME" < migrations/011_add_landing_dm_target.sql
-- Prod:   same, against the production db container (see server/DEPLOY.md).
--
-- Idempotent: safe to run multiple times. Postgres 16 allows ADD VALUE inside
-- a transaction as long as the new value is not used in the same one.

BEGIN;

ALTER TYPE enum_landing_events_target ADD VALUE IF NOT EXISTS 'dm';

COMMIT;
