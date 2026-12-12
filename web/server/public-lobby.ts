import type { Pool } from "pg";
import type { LobbyRoom } from "../lib/online/protocol.ts";

export async function publicLobby(pool: Pool, now = Date.now()): Promise<LobbyRoom[]> {
  const result = await pool.query(`SELECT r.code, r.data->>'host' AS host,
    r.data->>'stake' AS stake, (r.data->>'hostTeam')::int AS team, r.data ? 'challengeId' AS challenge
    FROM cabezones.rooms r
    JOIN cabezones.peers p ON p.address=r.data->>'host'
    JOIN cabezones.sessions s ON s.hash=p.session_hash AND s.address=p.address AND s.origin=p.origin
    WHERE r.data->>'phase'='waiting' AND r.data->'connected'->>0='true'
      AND COALESCE((r.data->>'expiresAt')::bigint, (r.data->>'createdAt')::bigint + 3600000)>$1
      AND s.expires>$1 AND r.updated>$2
      AND EXISTS(SELECT 1 FROM cabezones.runtime WHERE singleton=true AND heartbeat>$2)
    ORDER BY r.data->>'createdAt', r.code`, [now, now - 15_000]);
  return result.rows.map(({ challenge, ...room }) => ({ ...room, ...(challenge && { challenge: true }) }));
}
