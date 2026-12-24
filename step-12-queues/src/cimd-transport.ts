const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const FETCH_TIMEOUT_MS = 5000;
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".test", ".example", ".invalid", ".onion"];

function isBlockedHostname(rawHostname: string): boolean {
  const hostname = rawHostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (hostname === "localhost" || hostname === "::1" || hostname === "[::1]") return true;
  if (BLOCKED_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) return true;

  const ipv4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b, c] = ipv4.slice(1).map(Number);
    if (a > 255 || b > 255 || c > 255 || Number(ipv4[4]) > 255) return true;
    if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
  }

  const ipv6 = hostname.match(/^([0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)$/);
  if (ipv6 && hostname.includes(":")) {
    if (hostname.startsWith("fc") || hostname.startsWith("fd") || hostname.startsWith("fe8") || hostname.startsWith("fe9") || hostname.startsWith("fea") || hostname.startsWith("feb")) return true;
  }
  return false;
}

export async function fetchClientMetadataResource(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const original = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(original);
  if (url.protocol !== "https:") {
    throw new Error("Client metadata URLs must use HTTPS");
  }
  if (url.username || url.password) {
    throw new Error("Client metadata URLs must not contain credentials");
  }
  if (isBlockedHostname(url.hostname)) {
    throw new Error("Client metadata URLs must use a public host");
  }

  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  if (method !== "GET" && method !== "HEAD") {
    throw new Error("Only GET and HEAD are allowed for client metadata");
  }

  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

  const response = await fetch(url, {
    ...init,
    method,
    redirect: "manual",
    signal: combinedSignal,
  });

  if (REDIRECT_STATUSES.has(response.status) || (response.type as string) === "opaqueredirect") {
    throw new Error("Client metadata redirects are not allowed");
  }
  if (response.status !== 200 && response.status !== 304) {
    throw new Error(`Unexpected client metadata status ${response.status}`);
  }
  return response;
}
