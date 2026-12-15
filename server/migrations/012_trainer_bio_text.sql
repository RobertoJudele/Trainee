-- trainer_profiles.bio was VARCHAR(255) (Sequelize DataType.STRING), while the
-- API accepts bios up to 1000 characters. A longer bio failed the INSERT with a
-- 500 at trainer signup, so the trainer profile was never created (a 262-character
-- bio did this on 2026-12-14). The model now declares TEXT; the 1000-character
-- cap stays in updateTrainerValidation.
--
-- VARCHAR -> TEXT is binary-compatible: no table rewrite, and the trigram index
-- idx_trainer_profiles_bio_trgm is kept.
--
-- If this ALTER was already run by hand, running it again is a no-op.
--
-- Local:  docker compose exec -T db psql -U "$DB_USER" -d "$DB_NAME" < migrations/012_trainer_bio_text.sql
-- Prod:   docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < migrations/012_trainer_bio_text.sql
--
-- Idempotent: safe to run multiple times.

BEGIN;

ALTER TABLE trainer_profiles ALTER COLUMN bio TYPE TEXT;

COMMIT;
