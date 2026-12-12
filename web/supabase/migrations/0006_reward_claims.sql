CREATE SCHEMA IF NOT EXISTS cabezones;
REVOKE ALL ON SCHEMA cabezones FROM PUBLIC;

CREATE TABLE IF NOT EXISTS cabezones.reward_days (
  reward_day date PRIMARY KEY,
  fee_lamports numeric(20,0) NOT NULL CHECK (fee_lamports >= 0),
  creator_wallet text
);

CREATE TABLE IF NOT EXISTS cabezones.reward_kol_status (
  mint text PRIMARY KEY,
  eligible_wallet text,
  verified_until bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS cabezones.reward_settings (
  singleton boolean PRIMARY KEY CHECK (singleton),
  player_start_day date NOT NULL
);

CREATE TABLE IF NOT EXISTS cabezones.reward_claims (
  id uuid PRIMARY KEY,
  wallet text NOT NULL,
  claim_day date NOT NULL,
  requested_at bigint NOT NULL,
  lamports numeric(20,0) NOT NULL CHECK (lamports > 0),
  signature text UNIQUE,
  paid_day date,
  UNIQUE (wallet, claim_day),
  UNIQUE (wallet, paid_day),
  UNIQUE (id, wallet),
  CHECK ((signature IS NULL) = (paid_day IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS reward_claims_one_open_per_wallet ON cabezones.reward_claims(wallet) WHERE signature IS NULL;

CREATE TABLE IF NOT EXISTS cabezones.reward_credits (
  reward_day date NOT NULL REFERENCES cabezones.reward_days(reward_day),
  wallet text NOT NULL,
  lamports numeric(20,0) NOT NULL CHECK (lamports > 0),
  claim_id uuid,
  PRIMARY KEY (reward_day, wallet),
  FOREIGN KEY (claim_id, wallet) REFERENCES cabezones.reward_claims(id, wallet)
);
CREATE INDEX IF NOT EXISTS reward_credits_available ON cabezones.reward_credits(wallet, reward_day) WHERE claim_id IS NULL;

ALTER TABLE cabezones.reward_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE cabezones.reward_kol_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE cabezones.reward_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE cabezones.reward_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE cabezones.reward_credits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cabezones.reward_days, cabezones.reward_kol_status, cabezones.reward_settings, cabezones.reward_claims, cabezones.reward_credits FROM PUBLIC;

DO $$ DECLARE reward_table text; BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='football_heads_referee') THEN
    GRANT SELECT, INSERT ON cabezones.reward_days TO football_heads_referee;
    GRANT SELECT ON cabezones.reward_kol_status, cabezones.reward_settings TO football_heads_referee;
    GRANT SELECT, INSERT, UPDATE ON cabezones.reward_claims, cabezones.reward_credits TO football_heads_referee;
    FOREACH reward_table IN ARRAY ARRAY['reward_days','reward_kol_status','reward_settings','reward_claims','reward_credits'] LOOP
      IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='cabezones' AND tablename=reward_table AND policyname='football_heads_referee') THEN
        EXECUTE format('CREATE POLICY football_heads_referee ON cabezones.%I TO football_heads_referee USING (true) WITH CHECK (true)', reward_table);
      END IF;
    END LOOP;
  END IF;
END $$;
