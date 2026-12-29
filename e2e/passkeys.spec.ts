import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/** A real browser with a virtual authenticator, against the real Workers runtime. */
async function addAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { cdp, authenticatorId };
}

async function register(page: Page, username: string) {
  await page.goto("/");
  await page.getByLabel("Username").fill(username);
  await page.getByRole("button", { name: "Create a passkey" }).click();
  await expect(page.getByRole("heading", { name: `Signed in as ${username}` })).toBeVisible();
}

const cookie = async (context: BrowserContext, name: string) =>
  (await context.cookies()).find((c) => c.name === name)?.value;

test("register, sign out, sign in again", async ({ page }) => {
  await addAuthenticator(page);
  await register(page, "ada");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByLabel("Username")).toBeVisible();
  await page.getByRole("button", { name: "Sign in with your passkey" }).click();
  await expect(page.getByRole("heading", { name: "Signed in as ada" })).toBeVisible();
});

test("a revoked session is refused on the next request", async ({ page, browser, baseURL }) => {
  const first = await addAuthenticator(page);
  await register(page, "grace");

  // Same passkey on a second device.
  const { credentials } = await first.cdp.send("WebAuthn.getCredentials", { authenticatorId: first.authenticatorId });
  const other = await browser.newContext({ baseURL });
  const otherPage = await other.newPage();
  const second = await addAuthenticator(otherPage);
  await second.cdp.send("WebAuthn.addCredential", { authenticatorId: second.authenticatorId, credential: credentials[0]! });
  await otherPage.goto("/");
  await otherPage.getByRole("button", { name: "Sign in with your passkey" }).click();
  await expect(otherPage.getByRole("heading", { name: "Signed in as grace" })).toBeVisible();

  await page.reload();
  await page.getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByRole("button", { name: "Revoke" })).toHaveCount(0);
  expect((await other.request.get("/api/me")).status()).toBe(401);
  expect((await page.request.get("/api/me")).status()).toBe(200);
  await other.close();
});

test("sign out everywhere invalidates a copied cookie", async ({ page, request }) => {
  await addAuthenticator(page);
  await register(page, "linus");
  const stolen = { cookie: `session=${await cookie(page.context(), "session")}` };
  expect((await request.get("/api/me", { headers: stolen })).status()).toBe(200);
  await page.getByRole("button", { name: "Sign out everywhere" }).click();
  await expect(page.getByLabel("Username")).toBeVisible();
  expect((await request.get("/api/me", { headers: stolen })).status()).toBe(401);
});

test("a signed response cannot be replayed, even concurrently", async ({ page, request, baseURL }) => {
  await addAuthenticator(page);
  await register(page, "barbara");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();

  // Hold back the browser's own request, then send it five times at once.
  let headers: Record<string, string> = {};
  let body = "";
  await page.route("**/api/login/verify", async (route) => {
    headers = { cookie: `ceremony=${await cookie(page.context(), "ceremony")}`, origin: baseURL!, "content-type": "application/json" };
    body = route.request().postData()!;
    await route.abort();
  });
  await page.getByRole("button", { name: "Sign in with your passkey" }).click();
  await expect.poll(() => body).not.toBe("");

  const statuses = await Promise.all(
    Array.from({ length: 5 }, async () => (await request.post("/api/login/verify", { headers, data: body })).status()),
  );
  expect(statuses.sort()).toEqual([200, 400, 400, 400, 400]);
});

test("a username cannot be registered twice", async ({ page }) => {
  await addAuthenticator(page);
  await register(page, "margaret");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByLabel("Username").fill("MARGARET");
  await page.getByRole("button", { name: "Create a passkey" }).click();
  await expect(page.getByRole("status")).toHaveText("This username is taken");
});

test("forged input is refused", async ({ request, baseURL }) => {
  const post = (path: string, data: unknown, origin = baseURL!) =>
    request.post(path, { data, headers: { origin } }).then((r) => r.status());
  expect(await post("/api/login/options", {}, "https://evil.example")).toBe(403);
  expect(await post("/api/register/options", { username: "<script>" })).toBe(400);
  expect(await post("/api/login/verify", { id: "x" })).toBe(400);
  const session = "session=00000000-0000-0000-0000-000000000000.00000000-0000-0000-0000-000000000000.x";
  expect((await request.get("/api/me", { headers: { cookie: session } })).status()).toBe(401);
});

// Last on purpose: it exhausts the limit for the local address.
test("attempts are limited", async ({ request, baseURL }) => {
  const responses = await Promise.all(
    Array.from({ length: 50 }, () => request.post("/api/login/options", { data: {}, headers: { origin: baseURL! } })),
  );
  const blocked = responses.filter((r) => r.status() === 429);
  expect(blocked.length).toBeGreaterThanOrEqual(10);
  expect(Number(blocked[0]!.headers()["retry-after"])).toBeGreaterThan(0);
});
