# Edge Passkeys

Passwordless sign-in on Cloudflare Workers, with sessions that can be revoked at once from any device.

- **Workers** (TypeScript) serve the API. Static assets serve the demo page.
- **D1** stores users and their public keys.
- **Durable Objects** hold everything that needs one consistent answer: challenges, sessions and rate limits.

## Run it

```sh
npm install
npm run dev        # http://localhost:8787
npm run typecheck
npx playwright install chromium && npm test
```

The tests build the app, then drive a real browser with a virtual authenticator against the local Workers runtime.

The dev server does not apply `public/_headers`, so the Content Security Policy is only active in the tests and once deployed.

## Deploy it

```sh
npx cf auth login
npx cf d1 create --name passkeys-db   # prints the database uuid
cp .env.example .env                  # set D1_DATABASE_ID to that uuid
npm run db:remote
npm run deploy
```

In CI, set `D1_DATABASE_ID` as an environment variable instead. Local development and tests do not need it.

Passkeys are bound to the hostname. Those created on `workers.dev` will not work on a custom domain, so choose the domain first.

## How a sign-in works

1. `POST /api/login/options` creates a challenge, stores it in a `Ceremony` object and sets a five-minute cookie.
2. The browser signs the challenge with the passkey.
3. `POST /api/login/verify` consumes the challenge, reads the public key from D1 and checks the signature.
4. The user's `UserSessions` object creates a session. The cookie holds a random secret; the object keeps only its hash.
5. Every authenticated request asks that object whether the session is still valid.

## Design decisions

| Decision | Why | Cost |
|---|---|---|
| Passkeys only | No password to leak or phish, and no password hashing, which would not fit in the 10 ms of CPU per request on the Workers Free plan | Account recovery needs its own design |
| One Durable Object per challenge | A challenge is used once, even when requests arrive together. KV is eventually consistent, so it cannot guarantee that | One short-lived object per attempt |
| One Durable Object per user for sessions | Revocation applies to the next request. A stateless JWT stays valid until it expires | One extra call per authenticated request, slower when the user is far from the object |
| D1 for users and keys | Relational data, and a `UNIQUE` constraint settles username races | Sign-in depends on the primary database location |
| Rate limit in a Durable Object | An exact count per network (IPv4 address or IPv6 /64) | A fixed window allows a short burst across its boundary, and people behind one shared address share the limit |

## Known limits

- No account recovery, and one passkey per account. A lost passkey means a lost account.
- Registration reveals whether a username exists. Sign-in does not.
- Sessions last seven days and are not renewed by activity.
- Latency has not been measured in production.

## What would come next

1. Add a second passkey from a signed-in session, then recovery codes.
2. Measure p50 and p99 from several regions, then decide whether a short session cache is worth a delay in revocation.
3. Add Turnstile to registration, since a per-network limit does not stop a distributed attack.

## License

See [LICENSE](LICENSE).
