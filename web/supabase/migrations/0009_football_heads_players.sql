CREATE TABLE IF NOT EXISTS cabezones.player_profiles (
  wallet text PRIMARY KEY,
  username text UNIQUE NOT NULL CHECK (username ~ '^[a-z0-9_]{3,15}$'),
  avatar_player integer NOT NULL CHECK (avatar_player >= 0),
  avatar_custom jsonb,
  last_seen bigint NOT NULL DEFAULT 0,
  CHECK ((avatar_player = 99) = (avatar_custom IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS player_profiles_online ON cabezones.player_profiles(last_seen DESC);

CREATE TABLE IF NOT EXISTS cabezones.player_auth_challenges (
  wallet text NOT NULL,
  origin text NOT NULL,
  input jsonb NOT NULL,
  expires bigint NOT NULL,
  PRIMARY KEY (wallet, origin)
);
CREATE INDEX IF NOT EXISTS player_auth_challenges_expiry ON cabezones.player_auth_challenges(expires);

CREATE TABLE IF NOT EXISTS cabezones.player_sessions (
  hash text PRIMARY KEY,
  wallet text NOT NULL,
  origin text NOT NULL,
  expires bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS player_sessions_expiry ON cabezones.player_sessions(expires);

CREATE TABLE IF NOT EXISTS cabezones.player_friendships (
  first_wallet text REFERENCES cabezones.player_profiles(wallet),
  second_wallet text REFERENCES cabezones.player_profiles(wallet),
  sender text NOT NULL CHECK (sender IN (first_wallet, second_wallet)),
  accepted boolean NOT NULL DEFAULT false,
  PRIMARY KEY (first_wallet, second_wallet),
  CHECK (first_wallet COLLATE "C" < second_wallet COLLATE "C")
);
CREATE INDEX IF NOT EXISTS player_friendships_second ON cabezones.player_friendships(second_wallet);

CREATE TABLE IF NOT EXISTS cabezones.player_challenges (
  id uuid PRIMARY KEY,
  challenger text NOT NULL REFERENCES cabezones.player_profiles(wallet),
  opponent text NOT NULL REFERENCES cabezones.player_profiles(wallet),
  stake_lamports bigint NOT NULL CHECK (stake_lamports > 0),
  state text NOT NULL CHECK (state IN ('pending', 'accepted', 'declined')),
  expires bigint NOT NULL,
  UNIQUE (challenger, opponent),
  CHECK (challenger <> opponent)
);
CREATE INDEX IF NOT EXISTS player_challenges_opponent ON cabezones.player_challenges(opponent, expires);
CREATE INDEX IF NOT EXISTS player_challenge_room ON cabezones.rooms ((data->>'challengeId')) WHERE data ? 'challengeId';

CREATE TABLE IF NOT EXISTS cabezones.player_messages (
  id uuid PRIMARY KEY,
  sender text NOT NULL REFERENCES cabezones.player_profiles(wallet),
  recipient text NOT NULL REFERENCES cabezones.player_profiles(wallet),
  body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 280),
  sent_at bigint NOT NULL,
  CHECK (sender <> recipient)
);
CREATE INDEX IF NOT EXISTS player_messages_sent ON cabezones.player_messages(sender, sent_at DESC);
CREATE INDEX IF NOT EXISTS player_messages_received ON cabezones.player_messages(recipient, sent_at DESC);

CREATE TABLE IF NOT EXISTS cabezones.player_wager_deposits (
  match_id text NOT NULL,
  side smallint NOT NULL CHECK (side IN (0, 1)),
  wallet text NOT NULL,
  lamports bigint NOT NULL CHECK (lamports > 0),
  PRIMARY KEY (match_id, side)
);
CREATE INDEX IF NOT EXISTS player_wager_deposits_wallet ON cabezones.player_wager_deposits(wallet);

CREATE OR REPLACE FUNCTION cabezones.record_player_wagers(room jsonb) RETURNS void
LANGUAGE sql SET search_path = pg_catalog AS $$
  INSERT INTO cabezones.player_wager_deposits(match_id, side, wallet, lamports)
  SELECT item.data->'ticket'->>'matchId', info.side, info.wallet, (item.data->'ticket'->>'stake')::bigint
  FROM (
    SELECT room AS data
    UNION ALL SELECT data FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(room->'pastStakes')='array' THEN room->'pastStakes' ELSE '[]'::jsonb END
    ) AS previous(data)
  ) item
  CROSS JOIN LATERAL (VALUES
    (0, item.data->'ticket'->>'host', item.data->'funded'->>0),
    (1, item.data->'ticket'->>'guest', item.data->'funded'->>1)
  ) AS info(side, wallet, funded)
  WHERE item.data->'ticket'->>'cluster' = 'mainnet-beta'
    AND item.data->'ticket'->>'matchId' ~ '^[0-9a-f]{64}$'
    AND item.data->'ticket'->>'stake' ~ '^[1-9][0-9]{0,15}$'
    AND info.funded='true' AND info.wallet ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
  ON CONFLICT (match_id, side) DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION cabezones.capture_player_wagers() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.data->'funded' IS NOT DISTINCT FROM OLD.data->'funded'
      AND NEW.data->'ticket' IS NOT DISTINCT FROM OLD.data->'ticket'
      AND NEW.data->'pastStakes' IS NOT DISTINCT FROM OLD.data->'pastStakes' THEN
      RETURN NEW;
    END IF;
  END IF;
  IF jsonb_typeof(NEW.data->'ticket')='object' OR NEW.data ? 'pastStakes' THEN
    PERFORM cabezones.record_player_wagers(NEW.data);
  END IF;
  RETURN NEW;
END;
$$;

DO $$ DECLARE tab text; BEGIN
  FOREACH tab IN ARRAY ARRAY['player_profiles','player_auth_challenges','player_sessions','player_friendships','player_challenges','player_messages','player_wager_deposits'] LOOP
    EXECUTE format('ALTER TABLE cabezones.%I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('REVOKE ALL ON cabezones.%I FROM PUBLIC', tab);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='football_heads_referee') AND NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname='cabezones' AND tablename=tab AND policyname='football_heads_referee'
    ) THEN
      EXECUTE format('CREATE POLICY football_heads_referee ON cabezones.%I TO football_heads_referee USING (true) WITH CHECK (true)', tab);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='football_heads_referee') THEN
    GRANT SELECT, INSERT, UPDATE ON cabezones.player_profiles, cabezones.player_challenges TO football_heads_referee;
    GRANT SELECT, INSERT ON cabezones.player_messages TO football_heads_referee;
    GRANT SELECT, INSERT, DELETE ON cabezones.player_sessions TO football_heads_referee;
    GRANT SELECT, INSERT, UPDATE, DELETE ON cabezones.player_auth_challenges, cabezones.player_friendships TO football_heads_referee;
    GRANT SELECT, INSERT ON cabezones.player_wager_deposits TO football_heads_referee;
    GRANT EXECUTE ON FUNCTION cabezones.record_player_wagers(jsonb), cabezones.capture_player_wagers() TO football_heads_referee;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='cabezones.rooms'::regclass AND tgname='capture_player_wagers') THEN
    CREATE TRIGGER capture_player_wagers AFTER INSERT OR UPDATE OF data ON cabezones.rooms
      FOR EACH ROW EXECUTE FUNCTION cabezones.capture_player_wagers();
  END IF;
END $$;

REVOKE EXECUTE ON FUNCTION cabezones.record_player_wagers(jsonb), cabezones.capture_player_wagers() FROM PUBLIC;
SELECT cabezones.record_player_wagers(data)
FROM cabezones.rooms WHERE jsonb_typeof(data->'ticket')='object' OR data ? 'pastStakes';
