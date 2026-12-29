const $ = (id) => document.getElementById(id);

// WebAuthn uses binary fields; the API uses base64url.
const decode = (text) =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const encode = (buffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

async function api(method, path, body) {
  const started = performance.now();
  const response = await fetch(path, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  const line = document.createElement("li");
  const label = document.createElement("span");
  const result = document.createElement("span");
  label.textContent = `${method} ${path.replace(/[0-9a-f-]{36}/, ":id")}`;
  result.textContent = `${response.status} · ${Math.round(performance.now() - started)} ms`;
  line.append(label, result);
  $("trace").prepend(line);
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}

async function register(username) {
  const options = await api("POST", "/api/register/options", { username });
  const credential = await navigator.credentials.create({
    publicKey: {
      ...options,
      challenge: decode(options.challenge),
      user: { ...options.user, id: decode(options.user.id) },
      excludeCredentials: [],
    },
  });
  await api("POST", "/api/register/verify", {
    id: credential.id,
    rawId: encode(credential.rawId),
    type: credential.type,
    clientExtensionResults: {},
    response: {
      clientDataJSON: encode(credential.response.clientDataJSON),
      attestationObject: encode(credential.response.attestationObject),
      transports: credential.response.getTransports?.() ?? [],
    },
  });
}

async function login() {
  const options = await api("POST", "/api/login/options", {});
  const credential = await navigator.credentials.get({
    publicKey: { ...options, challenge: decode(options.challenge), allowCredentials: [] },
  });
  const { clientDataJSON, authenticatorData, signature, userHandle } = credential.response;
  await api("POST", "/api/login/verify", {
    id: credential.id,
    rawId: encode(credential.rawId),
    type: credential.type,
    clientExtensionResults: {},
    response: {
      clientDataJSON: encode(clientDataJSON),
      authenticatorData: encode(authenticatorData),
      signature: encode(signature),
      userHandle: userHandle ? encode(userHandle) : undefined,
    },
  });
}

function device(userAgent) {
  const browser = [["Edg/", "Edge"], ["Firefox/", "Firefox"], ["Chrome/", "Chrome"], ["Safari/", "Safari"]].find(([k]) => userAgent.includes(k));
  const system = [["iPhone", "iPhone"], ["iPad", "iPad"], ["Android", "Android"], ["Mac OS", "Mac"], ["Windows", "Windows"], ["Linux", "Linux"]].find(([k]) => userAgent.includes(k));
  return `${browser?.[1] ?? "Browser"} on ${system?.[1] ?? "unknown device"}`;
}

async function refresh() {
  let user = null;
  try {
    user = await api("GET", "/api/me");
  } catch (error) {
    if (error.status !== 401) throw error;
  }
  $("signed-out").hidden = Boolean(user);
  $("signed-in").hidden = !user;
  if (!user) return;
  $("who").textContent = user.username;
  $("sessions").replaceChildren(
    ...user.sessions.map((session) => {
      const item = document.createElement("li");
      const text = document.createElement("div");
      const since = document.createElement("small");
      const button = document.createElement("button");
      text.textContent = device(session.userAgent) + (session.current ? " (this session)" : "");
      since.textContent = `Since ${new Date(session.createdAt).toLocaleString("en-GB")}`;
      text.append(since);
      button.type = "button";
      button.textContent = session.current ? "Sign out" : "Revoke";
      button.addEventListener("click", () => run(() => api("DELETE", `/api/sessions/${session.id}`)));
      item.append(text, button);
      return item;
    }),
  );
}

async function run(action) {
  $("message").hidden = true;
  document.querySelectorAll("button").forEach((b) => (b.disabled = true));
  let failure = null;
  try {
    await action();
  } catch (error) {
    failure = error;
  }
  try {
    await refresh();
  } catch (error) {
    failure ??= error;
  }
  if (failure) {
    $("message").textContent =
      failure.name === "NotAllowedError" ? "The passkey prompt was closed or timed out. Try again." : failure.message;
    $("message").hidden = false;
  }
  document.querySelectorAll("button").forEach((b) => (b.disabled = false));
}

$("register").addEventListener("submit", (event) => {
  event.preventDefault();
  run(() => register($("username").value.trim()));
});
$("login").addEventListener("click", () => run(login));
$("revoke-all").addEventListener("click", () => run(() => api("DELETE", "/api/sessions")));
run(async () => {});
