export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

export function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("cache-control", "no-store");
  return Response.json(body, { ...init, headers });
}

const MAX_BODY_BYTES = 64 * 1024;

export async function readJson<T>(request: Request): Promise<T> {
  if (Number(request.headers.get("content-length") ?? Infinity) > MAX_BODY_BYTES) {
    throw new HttpError(413, "Request body too large");
  }
  try {
    const body = await request.json();
    if (typeof body !== "object" || body === null) throw new Error();
    return body as T;
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
}

/** The __Host- prefix needs HTTPS, so it is dropped for http://localhost. */
function cookieName(url: URL, name: string): string {
  return url.protocol === "https:" ? `__Host-${name}` : name;
}

export function getCookie(request: Request, name: string): string | null {
  const wanted = cookieName(new URL(request.url), name);
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === wanted) return value.join("=");
  }
  return null;
}

export function setCookie(url: URL, name: string, value: string, maxAgeSeconds: number): string {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return `${cookieName(url, name)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure}`;
}

/** One IPv6 subscriber usually owns a whole /64, so that is what gets limited. */
export function networkOf(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head = "", tail] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups =
    tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":");
}
