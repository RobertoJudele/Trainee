-- Mock trainers: a profile Robi builds for a trainer he is recruiting, shown
-- only to the account that owns it (see server/src/utils/mockTrainer.ts).
-- createTrainer sets it for accounts whose email domain is listed in
-- MOCK_TRAINER_EMAIL_DOMAINS.
--
-- The server also adds this column on boot (ensureSpatialAndSearchInfrastructure,
-- before it starts listening), so this does not have to run before the deploy.
-- It exists so the schema is explicit, like 005-012. Run once per environment.
--
-- Local:  docker compose exec -T db psql -U "$DB_USER" -d "$DB_NAME" < migrations/013_trainer_is_mock.sql
-- Prod:   docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < migrations/013_trainer_is_mock.sql
--
-- Idempotent: safe to run multiple times.

BEGIN;

ALTER TABLE trainer_profiles ADD COLUMN IF NOT EXISTS is_mock BOOLEAN NOT NULL DEFAULT FALSE;

COMMIT;
