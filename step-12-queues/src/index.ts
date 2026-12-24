import { requireMcpAuth } from "@better-auth/mcp";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import type { Identity } from "./identity";
import { resolveIdentity, toAuthInfo } from "./identity";
import { resolveTenant, type TenantContext } from "./tenant";
import { auth, MCP_SCOPES, RESOURCE_URL } from "./auth";
import { createServer } from "./mcp-server";
import { UserState } from "./durable-objects";
import queueConsumer from "./queues";

// Durable Object classes must be exported from the Worker's entry module.
export { UserState };

const ALLOWED_ORIGIN_HOSTNAMES = [
  "localhost",
  "127.0.0.1",
  "[::1]",
  "learn-mcp-step-12.agent-run.workers.dev",
  "claude.ai",
  "chatgpt.com",
  "chat.openai.com",
];

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function html(body: string, status = 200): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stockroom sign in</title><style>body{font:16px system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem;line-height:1.5}label{display:block;margin:.8rem 0}input{width:100%;padding:.5rem;box-sizing:border-box}button{padding:.6rem 1rem;margin:.4rem .4rem .4rem 0}</style></head><body>${body}</body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

function signedQuery(request: Request): string {
  const params = new URLSearchParams(new URL(request.url).search);
  if (!params.has("sig")) return "";
  const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const filtered = new URLSearchParams();
  for (const [key, value] of params.entries()) {
    if (signed.has(key)) filtered.append(key, value);
  }
  return filtered.toString();
}

async function validSignedQuery(request: Request): Promise<string | undefined> {
  const query = signedQuery(request);
  if (!query) return undefined;
  const { secret } = await auth.$context;
  return (await verifyOAuthQueryParams(query, secret)) ? query : undefined;
}

function signInPage(query: string, error = ""): Response {
  const hidden = [...new URLSearchParams(query).entries()]
    .map(([key, value]) => `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(value)}">`)
    .join("");
  return html(
    `<h1>Sign in to Stockroom</h1>${error ? `<p role="alert">${escapeHtml(error)}</p>` : ""}<form method="post" action="/sign-in${query ? `?${escapeHtml(query)}` : ""}">${hidden}<label>Name (new accounts)<input name="name" autocomplete="name"></label><label>Email<input name="email" type="email" required autocomplete="email"></label><label>Password<input name="password" type="password" required minlength="8" autocomplete="current-password"></label><button name="action" value="sign-in">Sign in</button><button name="action" value="sign-up">Create account</button></form>`,
  );
}

async function authResultRedirect(response: Response, request: Request): Promise<Response> {
  const headers = new Headers();
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) headers.set("set-cookie", setCookie);
  let payload: { redirect?: boolean; url?: string } = {};
  try {
    payload = (await response.clone().json()) as typeof payload;
  } catch {
    // Better Auth answers some endpoints with an empty body; fall through.
  }
  if (payload.redirect && payload.url) {
    headers.set("location", payload.url);
    return new Response(null, { status: 303, headers });
  }
  if (response.ok) {
    headers.set("location", `/consent?${signedQuery(request)}`);
    return new Response(null, { status: 303, headers });
  }
  return html(`<h1>Sign in failed</h1><p>${escapeHtml(await response.text())}</p><p><a href="/sign-in?${escapeHtml(signedQuery(request))}">Try again</a></p>`, response.status);
}

// Some client embedded browsers (Claude Desktop) post our own forms without an
// Origin header. Treat a missing origin as same-origin unless Fetch Metadata
// says the request is cross-site, so Better Auth's origin check still guards
// real cross-site posts.
function browserOrigin(request: Request): string | undefined {
  const origin = request.headers.get("origin");
  if (origin) return origin;
  if (request.headers.get("sec-fetch-site") === "cross-site") return undefined;
  return new URL(request.url).origin;
}

async function handleSignIn(request: Request): Promise<Response> {
  if (request.method === "GET") return signInPage(signedQuery(request));
  if (request.method !== "POST") return html("Method not allowed", 405);

  const form = await request.formData();
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  const name = String(form.get("name") ?? "");
  const isSignUp = form.get("action") === "sign-up";
  if (isSignUp && name.length < 2) return signInPage(signedQuery(request), "Please enter your name.");

  const url = new URL(`/api/auth/${isSignUp ? "sign-up" : "sign-in"}/email`, request.url);
  url.search = signedQuery(request);
  const origin = browserOrigin(request);
  const authRequest = new Request(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(origin ? { origin } : {}),
      ...(request.headers.get("cookie") ? { cookie: request.headers.get("cookie") as string } : {}),
    },
    body: JSON.stringify(isSignUp ? { name, email, password } : { email, password }),
  });
  return authResultRedirect(await auth.handler(authRequest), request);
}

async function handleConsent(request: Request): Promise<Response> {
  const query = await validSignedQuery(request);
  if (!query)
    return html(
      "<h1>Sign-in link expired</h1><p>This sign-in link is missing or older than its 1-hour limit. Go back to Claude or ChatGPT, start Connect again, and finish signing in and allowing access in one go.</p>",
      400,
    );
  if (request.method === "GET") {
    const params = new URLSearchParams(query);
    const clientId = params.get("client_id") ?? "unknown client";
    let clientHost = clientId;
    try {
      clientHost = new URL(clientId).host;
    } catch {
      // Non-URL client IDs are shown as they are.
    }
    const scopes = params.get("scope")?.split(" ").filter(Boolean) ?? [];
    const scopeList = scopes.map((scope) => `<li>${escapeHtml(scope)}</li>`).join("");
    const hidden = [...params.entries()]
      .map(([key, value]) => `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(value)}">`)
      .join("");
    return html(
      `<h1>Authorize ${escapeHtml(clientHost)}</h1><p>The app identified by <strong>${escapeHtml(clientHost)}</strong> asks to connect to your Stockroom notes server.</p><p>Client ID: <code>${escapeHtml(clientId)}</code></p><h2>Requested access</h2><ul>${scopeList}</ul><form method="post" action="/consent?${escapeHtml(query)}">${hidden}<button name="accept" value="true">Allow</button><button name="accept" value="false">Deny</button></form>`,
    );
  }
  if (request.method !== "POST") return html("Method not allowed", 405);

  const form = await request.formData();
  const accept = form.get("accept") === "true";
  const oauthQuery = String(form.get("oauth_query") ?? "") || query;
  const consentHeaders = new Headers(request.headers);
  const consentOrigin = browserOrigin(request);
  if (consentOrigin) consentHeaders.set("origin", consentOrigin);
  const result = await auth.api.oauth2Consent({
    body: { accept, oauth_query: oauthQuery },
    headers: consentHeaders,
  });
  const headers = new Headers({ location: result.url });
  const setCookie = (result as unknown as { headers?: Headers }).headers?.get("set-cookie");
  if (setCookie) headers.set("set-cookie", setCookie);
  return new Response(null, { status: 303, headers });
}

const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    const identity = await resolveIdentity(claims);
    if (!identity) {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32001, message: "Your account is no longer a member of this company." },
        }),
        { status: 403, headers: { "content-type": "application/json" } },
      );
    }
    return mcpHandler.fetch(request, { authInfo: toAuthInfo(request, claims, identity) });
  },
  { resource: RESOURCE_URL, challengeScopes: [...MCP_SCOPES] },
);

export const mcpHandler = createMcpHandler(
  async (ctx) => {
    const identity = ctx.authInfo?.extra?.identity as Identity;
    const tenant = await resolveTenant(identity.orgId, identity.userId);
    if (!tenant) {
      throw new Error("Tenant not found: user is not a member of this company.");
    }
    return createServer(tenant);
  },
  {
    allowedOriginHostnames: ALLOWED_ORIGIN_HOSTNAMES,
  },
);
function allowedOrigin(origin: string | null): string | undefined {
  if (!origin) return undefined;
  try {
    return ALLOWED_ORIGIN_HOSTNAMES.includes(new URL(origin).host) ? origin : undefined;
  } catch {
    return undefined;
  }
}

function withBrowserHeaders(response: Response, request: Request): Response {
  const origin = allowedOrigin(request.headers.get("origin"));
  if (!origin) return response;
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("vary", "Origin");
  headers.set("access-control-expose-headers", "WWW-Authenticate, mcp-session-id");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function corsPreflight(request: Request): Response {
  const origin = allowedOrigin(request.headers.get("origin"));
  if (!origin) return new Response(null, { status: 204 });
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "access-control-allow-headers":
        request.headers.get("access-control-request-headers") ?? "content-type, authorization",
      "access-control-allow-credentials": "true",
      "access-control-max-age": "86400",
      vary: "Origin, Access-Control-Request-Headers",
    },
  });
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return Promise.resolve(
        new Response("MCP server is running. Connect your client to /mcp.\n", {
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
      );
    }
    if (request.method === "GET" && url.pathname === "/favicon.ico") {
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (url.pathname === "/sign-in") return handleSignIn(request);
    if (url.pathname === "/consent") return handleConsent(request);
    if (url.pathname === "/mcp") {
      if (request.method === "OPTIONS") {
        return mcpHandler.fetch(request).then((response) => withBrowserHeaders(response, request));
      }
      return protectedMcp(request).then((response) => withBrowserHeaders(response, request));
    }
    if (request.method === "OPTIONS") return Promise.resolve(corsPreflight(request));
    return auth.handler(request).then((response) => withBrowserHeaders(response, request));
  },
  queue(batch: MessageBatch<unknown>, env: Env, ctx: ExecutionContext): Promise<void> {
    return queueConsumer.queue(batch, env, ctx);
  },
} satisfies ExportedHandler<Env>;
