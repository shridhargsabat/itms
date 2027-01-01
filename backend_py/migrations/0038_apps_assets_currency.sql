-- 0038_apps_assets_currency.sql — A8/A9: real currency on discovered apps
-- and assets. Both carried bare money amounts (monthly_cost / unit_cost);
-- the ISO code now travels with the amount. Existing rows backfill to the
-- INR default (ITMS default currency, licenses.rs pattern); the CHECK
-- rejects anything that is not a 3-letter uppercase code.
ALTER TABLE discovered_apps ADD COLUMN IF NOT EXISTS currency VARCHAR(3) NOT NULL DEFAULT 'INR';
ALTER TABLE assets ADD COLUMN IF NOT EXISTS currency VARCHAR(3) NOT NULL DEFAULT 'INR';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'discovered_apps_currency_code_check'
    ) THEN
        ALTER TABLE discovered_apps
            ADD CONSTRAINT discovered_apps_currency_code_check
            CHECK (currency ~ '^[A-Z]{3}$');
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'assets_currency_code_check'
    ) THEN
        ALTER TABLE assets
            ADD CONSTRAINT assets_currency_code_check
            CHECK (currency ~ '^[A-Z]{3}$');
    END IF;
END $$;
