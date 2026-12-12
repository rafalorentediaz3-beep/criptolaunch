# Match database connection pools

Normal queries use `database()`: prefer POSTGRES_URL and use Supabase's transaction pooler on port 6543 when the hostname ends in `.pooler.supabase.com`. A query pool holds at most two clients and releases idle clients after five seconds.

Only persistent LISTEN subscriptions and the referee's session advisory lock use `sessionDatabase()`: prefer POSTGRES_URL_NON_POOLING and the Supabase session pooler on port 5432. Each gateway/referee reserves at most one such session. The referee keeps its lock and LISTEN subscriptions on that same connection.

Queries, journal writes and pg_notify calls use the query pool. Multi-statement schema setup uses one checked-out client and an explicit transaction. No named prepared statements are used. TLS certificate verification remains enabled for remote databases.

Empty gateways and failed startup attempts close both pools. Idle query-client errors are handled; checked-out LISTEN connections and the referee lease keep their existing failure/reconnect handling.

This avoids spending the provider's 15 session slots on ordinary SQL. It does not remove provider limits; increasing traffic still requires monitoring the number of gateway instances and database throughput.

Provider reference: [Supabase connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres).

Validation: `npm test`, `npx tsc --noEmit`, `scripts/check-lobby-concurrency.mjs` and the public two-player browser check. The public checks create no mainnet transfers.
