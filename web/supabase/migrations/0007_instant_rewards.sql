ALTER TABLE cabezones.reward_settings ADD COLUMN IF NOT EXISTS instant_from bigint;

CREATE TABLE IF NOT EXISTS cabezones.reward_deposits (
  deposit_id text PRIMARY KEY,
  confirmed_at bigint NOT NULL,
  fee_lamports numeric(20,0) NOT NULL CHECK (fee_lamports > 0),
  creator_wallet text
);

CREATE TABLE IF NOT EXISTS cabezones.reward_deposit_credits (
  deposit_id text NOT NULL REFERENCES cabezones.reward_deposits(deposit_id),
  wallet text NOT NULL,
  lamports numeric(20,0) NOT NULL CHECK (lamports > 0),
  claim_id uuid,
  PRIMARY KEY (deposit_id, wallet),
  FOREIGN KEY (claim_id, wallet) REFERENCES cabezones.reward_claims(id, wallet)
);
CREATE INDEX IF NOT EXISTS reward_deposit_credits_available ON cabezones.reward_deposit_credits(wallet) WHERE claim_id IS NULL;

CREATE TABLE IF NOT EXISTS cabezones.reward_transfers (
  claim_id uuid PRIMARY KEY REFERENCES cabezones.reward_claims(id),
  signature text NOT NULL UNIQUE,
  wire_transaction text NOT NULL,
  last_valid_block_height bigint NOT NULL,
  source_wallet text NOT NULL
);

ALTER TABLE cabezones.reward_deposits ENABLE ROW LEVEL SECURITY;
ALTER TABLE cabezones.reward_deposit_credits ENABLE ROW LEVEL SECURITY;
ALTER TABLE cabezones.reward_transfers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cabezones.reward_deposits, cabezones.reward_deposit_credits, cabezones.reward_transfers FROM PUBLIC;

DO $$ DECLARE reward_table text; BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='football_heads_referee') THEN
    GRANT SELECT, INSERT ON cabezones.reward_deposits, cabezones.reward_transfers TO football_heads_referee;
    GRANT SELECT, INSERT, UPDATE ON cabezones.reward_deposit_credits TO football_heads_referee;
    FOREACH reward_table IN ARRAY ARRAY['reward_deposits','reward_deposit_credits','reward_transfers'] LOOP
      IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='cabezones' AND tablename=reward_table AND policyname='football_heads_referee') THEN
        EXECUTE format('CREATE POLICY football_heads_referee ON cabezones.%I TO football_heads_referee USING (true) WITH CHECK (true)', reward_table);
      END IF;
    END LOOP;
  END IF;
END $$;
