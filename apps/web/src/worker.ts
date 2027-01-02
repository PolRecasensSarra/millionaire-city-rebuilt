import crypto from "crypto";
import { assetPaths } from "../generated/gameData";
import { clearSessionCookie, createSessionCookie, hasValidSession, isConfigured, isLoginKeyValid, type AuthSecrets } from "./auth";
import type { GameSave } from "./gameSave";
import { backupsPage, loginPage, passwordPage } from "./pages";

export { GameSave } from "./gameSave";

interface Env extends AuthSecrets {
  ASSETS: Fetcher;
  GAME: DurableObjectNamespace<GameSave>;
}

const DATAS = "/mcity/0.501/Datas";
// Same replacements the local server makes for files missing from the archive.
const FALLBACKS: Array<[RegExp, string]> = [
  [/^\/mcity\/0\.501\/Datas\/feed\/[^/]+\.jpe?g$/i, `${DATAS}/feed/new_feed_upgrades_0.jpg`],
  [/^\/mcity\/0\.501\/Datas\/feed\/[^/]+\.png$/i, `${DATAS}/feed/newitemimage.png`],
  [/^\/mcity\/0\.501\/Datas\/Assets\/items\/CommerceTypes\/icons\/[^/]+\.png$/i, `${DATAS}/Assets/items/CommerceTypes/icons/commerce_bank.png`],
  [/^\/mcity\/0\.501\/Datas\/Assets\/missions\/icons\/[^/]+\.png$/i, `${DATAS}/Assets/missions/icons/build.png`],
  [/^\/mcity\/0\.501\/Datas\/Assets\/items\/CommerceTypes\/[^/]+\.swf$/i, `${DATAS}/Assets/items/CommerceTypes/common.swf`]
];
const ASSET_ROOTS = /^\/(mcity\/0\.501|cbar|client|ruffle)\/|^\/favicon\.ico$/;
const CROSS_DOMAIN_POLICY = '<cross-domain-policy><allow-access-from domain="*" /></cross-domain-policy>';
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  // Ruffle keeps the game running in a hidden tab from a worker it creates as a blob.
  "worker-src 'self' blob:",
  "object-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'"
].join("; ");
// Ruffle builds a function from text for every call from the game to the page. Without this the calls are lost, and the
// game stays paused forever waiting for the answer to a gold purchase.
const GAME_CONTENT_SECURITY_POLICY = CONTENT_SECURITY_POLICY.replace("script-src", "script-src 'unsafe-eval'");

export default {
  async fetch(request, env): Promise<Response> {
    const response = await route(request, env);
    const headers = new Headers(response.headers);
    headers.set("x-content-type-options", "nosniff");
    headers.set("x-robots-tag", "noindex, nofollow");
    // Not "no-referrer": with it the browser hides the origin of the sign-out form and the check in route() refuses it.
    headers.set("referrer-policy", "same-origin");
    if (!headers.has("cache-control")) {
      headers.set("cache-control", "no-store");
    }
    if (headers.get("content-type")?.startsWith("text/html")) {
      const isGame = new URL(request.url).pathname === "/launcher";
      headers.set("content-security-policy", isGame ? GAME_CONTENT_SECURITY_POLICY : CONTENT_SECURITY_POLICY);
    }
    return new Response(response.body, { status: response.status, headers });
  }
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const secure = url.protocol === "https:";
  const game = () => env.GAME.get(env.GAME.idFromName("save"), { locationHint: "weur" });

  const origin = request.headers.get("origin");
  if (request.method !== "GET" && request.method !== "HEAD" && origin !== null && origin !== url.origin) {
    return new Response("Forbidden", { status: 403 });
  }

  if (pathname === "/robots.txt") {
    return new Response("User-agent: *\nDisallow: /\n");
  }

  // Public on purpose: it only computes values in the browser, and nothing changes until they are pasted in Cloudflare.
  if (pathname === "/contrasenya" && request.method === "GET") {
    return html(passwordPage());
  }

  const authenticated = hasValidSession(env, request.headers.get("cookie"));
  if (pathname === "/login") {
    if (request.method === "POST") {
      return login(request, env, game(), secure);
    }
    return authenticated ? redirect("/launcher") : html(loginPage(isConfigured(env)));
  }
  if (!authenticated) {
    return request.method === "GET" && request.headers.get("accept")?.includes("text/html")
      ? redirect("/login")
      : new Response("Unauthorized", { status: 401 });
  }

  if (pathname === "/logout" && request.method === "POST") {
    return new Response(null, { status: 303, headers: { location: "/login", "set-cookie": clearSessionCookie(secure) } });
  }
  if (pathname === "/") {
    return redirect("/launcher");
  }
  if (pathname === "/copies" && request.method === "GET") {
    return html(backupsPage());
  }
  if (pathname === "/crossdomain.xml" || pathname === "/fb/crossdomain.xml") {
    return new Response(CROSS_DOMAIN_POLICY, { headers: { "content-type": "application/xml" } });
  }
  if (pathname.endsWith("/event/track")) {
    return new Response("ok");
  }
  if (pathname === "/fb/me/friends") {
    return Response.json({ data: [] });
  }
  if (pathname === "/fb/method/friends.getAppUsers") {
    return Response.json([]);
  }
  if (pathname === "/fb/method/pages.isFan") {
    return Response.json(true);
  }

  const assetRequest = (request.method === "GET" || request.method === "HEAD") && ASSET_ROOTS.test(pathname);
  const assetPath = assetRequest ? resolveAsset(pathname) : undefined;
  if (assetPath) {
    return asset(request, env, url, assetPath);
  }
  return game().fetch(request);
}

async function login(request: Request, env: Env, game: DurableObjectStub<GameSave>, secure: boolean): Promise<Response> {
  const client = crypto.createHash("sha256").update(request.headers.get("cf-connecting-ip") ?? "local").digest("hex");
  const delay = await game.loginDelay(client);
  if (delay > 0) {
    return Response.json({ ok: false, error: "too-many-attempts", retryAfter: delay }, { status: 429 });
  }

  const body = (await request.json().catch(() => ({}))) as { key?: unknown };
  const succeeded = isLoginKeyValid(env, body?.key);
  await game.recordLogin(client, succeeded);
  return succeeded
    ? Response.json({ ok: true }, { headers: { "set-cookie": createSessionCookie(env, secure) } })
    : Response.json({ ok: false, error: "wrong-credentials" }, { status: 401 });
}

/** Finds the archived file for a path, ignoring upper/lower case like the local server does. */
function resolveAsset(pathname: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  const exact = assetPaths[decoded.toLowerCase()];
  return exact ?? FALLBACKS.find(([pattern]) => pattern.test(decoded))?.[1];
}

async function asset(request: Request, env: Env, url: URL, path: string): Promise<Response> {
  const response = await env.ASSETS.fetch(
    new Request(new URL(encodeURI(path), url.origin), { method: request.method, headers: request.headers })
  );
  const headers = new Headers(response.headers);
  // The browser keeps the files for a day, which speeds up loading and saves daily requests.
  headers.set("cache-control", "private, max-age=86400");
  return new Response(response.body, { status: response.status, headers });
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

function html(body: string): Response {
  return new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
}
