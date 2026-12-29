import { exports } from "cloudflare:workers";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { getCookie, HttpError, json, networkOf, readJson, setCookie } from "./http";
import { SESSION_TTL_MS, type CeremonyState } from "./objects";

export { Ceremony, RateLimiter, UserSessions } from "./objects";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const USERNAME = /^[a-z0-9_.-]{3,32}$/i;

interface Context {
  request: Request;
  env: Env;
  url: URL;
}

interface CredentialRow {
  id: string;
  user_id: string;
  username: string;
  public_key: ArrayBuffer | number[];
  counter: number;
  transports: string;
}

// --- Ceremonies -------------------------------------------------------------

async function startCeremony(ctx: Context, state: CeremonyState, options: unknown) {
  const id = crypto.randomUUID();
  await exports.Ceremony.getByName(id).start(state);
  return json(options, { headers: { "set-cookie": setCookie(ctx.url, "ceremony", id, 300) } });
}

async function consumeCeremony<K extends CeremonyState["kind"]>(ctx: Context, kind: K) {
  const id = getCookie(ctx.request, "ceremony");
  const state = id && UUID.test(id) ? await exports.Ceremony.getByName(id).consume() : null;
  if (state?.kind !== kind) throw new HttpError(400, "This attempt expired or was already used");
  return state as Extract<CeremonyState, { kind: K }>;
}

async function registerOptions(ctx: Context) {
  const { username } = await readJson<{ username?: unknown }>(ctx.request);
  if (typeof username !== "string" || !USERNAME.test(username)) {
    throw new HttpError(400, "Use 3 to 32 letters, digits, dots, dashes or underscores");
  }
  // Checked before the prompt, to avoid leaving an unusable passkey on the device.
  const taken = await ctx.env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(username).first();
  if (taken) throw new HttpError(409, "This username is taken");

  const userId = crypto.randomUUID();
  const options = await generateRegistrationOptions({
    rpName: "Edge Passkeys",
    rpID: ctx.url.hostname,
    userName: username,
    userID: new TextEncoder().encode(userId),
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  return startCeremony(ctx, { kind: "register", challenge: options.challenge, userId, username }, options);
}

async function registerVerify(ctx: Context) {
  const response = await readJson<RegistrationResponseJSON>(ctx.request);
  const state = await consumeCeremony(ctx, "register");

  const result = await verifyRegistrationResponse({
    response,
    expectedChallenge: state.challenge,
    expectedOrigin: ctx.url.origin,
    expectedRPID: ctx.url.hostname,
  }).catch(() => null);
  if (!result?.verified || !result.registrationInfo) throw new HttpError(400, "Passkey could not be verified");

  const { credential, credentialBackedUp } = result.registrationInfo;
  const now = Date.now();
  try {
    // A D1 batch is a transaction. The UNIQUE constraint settles any username race.
    await ctx.env.DB.batch([
      ctx.env.DB.prepare("INSERT INTO users (id, username, created_at) VALUES (?, ?, ?)").bind(
        state.userId,
        state.username,
        now,
      ),
      ctx.env.DB.prepare(
        `INSERT INTO credentials (id, user_id, public_key, counter, transports, backed_up, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        credential.id,
        state.userId,
        credential.publicKey,
        credential.counter,
        JSON.stringify(credential.transports ?? []),
        credentialBackedUp ? 1 : 0,
        now,
      ),
    ]);
  } catch (error) {
    if (String(error).includes("UNIQUE")) throw new HttpError(409, "This username is taken");
    throw error;
  }
  return openSession(ctx, state.userId, state.username, 201);
}

async function loginOptions(ctx: Context) {
  // No username and no credential list: the browser offers the passkeys it holds,
  // and the API never reveals which accounts have one.
  const options = await generateAuthenticationOptions({
    rpID: ctx.url.hostname,
    userVerification: "required",
  });
  return startCeremony(ctx, { kind: "login", challenge: options.challenge }, options);
}

async function loginVerify(ctx: Context) {
  const response = await readJson<AuthenticationResponseJSON>(ctx.request);
  const state = await consumeCeremony(ctx, "login");
  const refused = new HttpError(401, "Sign-in refused");
  if (typeof response.id !== "string") throw refused;

  const row = await ctx.env.DB.prepare(
    `SELECT c.id, c.user_id, u.username, c.public_key, c.counter, c.transports
     FROM credentials c JOIN users u ON u.id = c.user_id WHERE c.id = ?`,
  )
    .bind(response.id)
    .first<CredentialRow>();
  if (!row) throw refused;

  const result = await verifyAuthenticationResponse({
    response,
    expectedChallenge: state.challenge,
    expectedOrigin: ctx.url.origin,
    expectedRPID: ctx.url.hostname,
    credential: {
      id: row.id,
      publicKey: new Uint8Array(row.public_key),
      counter: row.counter,
      transports: JSON.parse(row.transports) as AuthenticatorTransport[],
    },
  }).catch(() => null);
  if (!result?.verified) throw refused;

  await ctx.env.DB.prepare("UPDATE credentials SET counter = ?, last_used_at = ? WHERE id = ?")
    .bind(result.authenticationInfo.newCounter, Date.now(), row.id)
    .run();
  return openSession(ctx, row.user_id, row.username, 200);
}

// --- Sessions ---------------------------------------------------------------

/** The cookie carries the user id, so a check goes straight to the right object. */
async function openSession(ctx: Context, userId: string, username: string, status: number) {
  const userAgent = ctx.request.headers.get("user-agent") ?? "Unknown device";
  const { id, secret } = await exports.UserSessions.getByName(userId).create(userAgent);
  const headers = new Headers();
  headers.append("set-cookie", setCookie(ctx.url, "session", `${userId}.${id}.${secret}`, SESSION_TTL_MS / 1000));
  headers.append("set-cookie", setCookie(ctx.url, "ceremony", "", 0));
  return json({ username }, { status, headers });
}

async function requireSession(ctx: Context) {
  const [userId, id, secret] = (getCookie(ctx.request, "session") ?? "").split(".");
  if (userId && id && secret && UUID.test(userId) && UUID.test(id)) {
    const sessions = exports.UserSessions.getByName(userId);
    if (await sessions.verify(id, secret)) return { userId, id, sessions };
  }
  throw new HttpError(401, "Not signed in", { "set-cookie": setCookie(ctx.url, "session", "", 0) });
}

async function me(ctx: Context) {
  const { userId, id, sessions } = await requireSession(ctx);
  const [user, list] = await Promise.all([
    ctx.env.DB.prepare("SELECT username FROM users WHERE id = ?").bind(userId).first<{ username: string }>(),
    sessions.list(),
  ]);
  return json({
    username: user?.username,
    sessions: list.map((s) => ({ ...s, current: s.id === id })),
  });
}

async function revokeSession(ctx: Context, target: string) {
  const { id, sessions } = await requireSession(ctx);
  // The object only holds this user's sessions, so another user's id is simply not found.
  if (!(await sessions.revoke(target))) throw new HttpError(404, "No such session");
  return json(
    { revoked: target },
    target === id ? { headers: { "set-cookie": setCookie(ctx.url, "session", "", 0) } } : {},
  );
}

async function revokeAllSessions(ctx: Context) {
  const { sessions } = await requireSession(ctx);
  await sessions.revokeAll();
  return json({ revoked: "all" }, { headers: { "set-cookie": setCookie(ctx.url, "session", "", 0) } });
}

// --- Entry point ------------------------------------------------------------

async function limit(ctx: Context) {
  const network = networkOf(ctx.request.headers.get("cf-connecting-ip") ?? "local");
  const wait = await exports.RateLimiter.getByName(network).hit(ctx.env.RATE_LIMIT_PER_MINUTE, 60_000);
  if (wait > 0) throw new HttpError(429, `Too many attempts. Try again in ${wait} s`, { "retry-after": String(wait) });
}

const ceremonies: Record<string, (ctx: Context) => Promise<Response>> = {
  "/api/register/options": registerOptions,
  "/api/register/verify": registerVerify,
  "/api/login/options": loginOptions,
  "/api/login/verify": loginVerify,
};

async function route(ctx: Context): Promise<Response> {
  const { method, headers } = ctx.request;
  const { pathname, origin } = ctx.url;

  // Second barrier against cross-site requests, after SameSite=Strict.
  if (method !== "GET" && headers.get("origin") !== origin) throw new HttpError(403, "Cross-origin request refused");

  const ceremony = method === "POST" && Object.hasOwn(ceremonies, pathname) ? ceremonies[pathname] : undefined;
  if (ceremony) {
    await limit(ctx);
    return ceremony(ctx);
  }
  if (method === "GET" && pathname === "/api/me") return me(ctx);
  if (method === "DELETE" && pathname === "/api/sessions") return revokeAllSessions(ctx);
  const target = pathname.match(/^\/api\/sessions\/([^/]+)$/)?.[1];
  if (method === "DELETE" && target) return revokeSession(ctx, target);
  throw new HttpError(404, "Not found");
}

export default {
  async fetch(request, env): Promise<Response> {
    try {
      return await route({ request, env, url: new URL(request.url) });
    } catch (error) {
      if (error instanceof HttpError) {
        return json({ error: error.message }, { status: error.status, headers: error.headers });
      }
      console.error(error);
      return json({ error: "Internal error" }, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
