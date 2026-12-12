ALTER TABLE cabezones.reward_transfers ADD COLUMN IF NOT EXISTS net_lamports numeric(20,0)
  CHECK (net_lamports > 0);
