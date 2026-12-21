import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = new Set([
  "https://movsat-saas.vercel.app",
  "https://movsat-saas-6v5hmpbk9-mov4.vercel.app",
  "http://localhost:5173",
]);

const RESOURCE_PATHS: Record<string, (id: string) => string> = {
  vehicles: () => "/vehicles",
  devices: () => "/devices/",
  users: () => "/users/",
  tracking: (id) => "/vehicles/" + encodeURIComponent(id) + "/tracking/",
  trajectories: (id) => "/vehicles/" + encodeURIComponent(id) + "/trajectories/",
  vehicle_devices: (id) => "/vehicles/" + encodeURIComponent(id) + "/associations/devices",
  vehicle_users: (id) => "/vehicles/" + encodeURIComponent(id) + "/associations/users",
};

function corsHeaders(req: Request): Headers {
  const headers = new Headers({
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Content-Type": "application/json; charset=utf-8",
  });
  const origin = req.headers.get("Origin");
  const isMovSatPreviewOrigin = origin !== null &&
    /^https:\/\/movsat-saas-[a-z0-9-]+-mov4\.vercel\.app$/i.test(origin);
  if (origin && (ALLOWED_ORIGINS.has(origin) || isMovSatPreviewOrigin)) {
    headers.set("Access-Control-Allow-Origin", origin);
  }
  return headers;
}

function jsonResponse(req: Request, status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), { status, headers: corsHeaders(req) });
}

function validDate(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value + "T00:00:00Z")) &&
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
}

let cachedSoftruckToken: string | null = null;
let cachedSoftruckTokenUntil = 0;
let softruckLoginInFlight: Promise<{ token?: string; status?: number; retryAfter?: string }> | null = null;

async function getSoftruckToken(baseUrl: string, username: string, password: string) {
  if (cachedSoftruckToken && Date.now() < cachedSoftruckTokenUntil) {
    return { token: cachedSoftruckToken };
  }
  if (softruckLoginInFlight) return await softruckLoginInFlight;

  softruckLoginInFlight = (async () => {
    const response = await fetch(baseUrl + "/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "api-consumer-version": "front_phoenix-web",
      },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      return {
        status: response.status,
        retryAfter: response.headers.get("retry-after") ?? undefined,
      };
    }
    const loginData = await response.json();
    const token = loginData?.token ?? loginData?.data?.token;
    if (typeof token !== "string" || !token) return {};
    const expiresIn = Number(loginData?.expires_in ?? loginData?.data?.expires_in ?? 300);
    const safeTtlMs = Math.max(30_000, Math.min(Number.isFinite(expiresIn) ? expiresIn * 1000 - 30_000 : 270_000, 270_000));
    cachedSoftruckToken = token;
    cachedSoftruckTokenUntil = Date.now() + safeTtlMs;
    return { token };
  })().finally(() => {
    softruckLoginInFlight = null;
  });

  return await softruckLoginInFlight;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (req.method !== "GET") return jsonResponse(req, 405, { error: "method_not_allowed" });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const softruckUsername = Deno.env.get("SOFTRUCK_API_USERNAME");
  const softruckPassword = Deno.env.get("SOFTRUCK_PASSWORD");
  // The panel's static public-key identifies the organization; it is not a Bearer token.
  const softruckBaseUrl = "https://api.app.softruck.com/api/v5";

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return jsonResponse(req, 500, { error: "server_configuration_missing" });
  }
  if (!softruckUsername || !softruckPassword) {
    return jsonResponse(req, 503, {
      error: "softruck_credentials_not_configured",
      required_secrets: ["SOFTRUCK_API_USERNAME", "SOFTRUCK_PASSWORD"],
    });
  }

  const bearer = req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!bearer) return jsonResponse(req, 401, { error: "session_required" });

  try {
    const userClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error: authError } = await userClient.auth.getUser(bearer);
    if (authError || !user) return jsonResponse(req, 401, { error: "invalid_or_expired_session" });

    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: profile, error: profileError } = await adminClient
      .from("profiles").select("role").eq("id", user.id).maybeSingle();
    if (profileError) {
      console.error("Softruck role check failed:", profileError.message);
      return jsonResponse(req, 500, { error: "profile_check_failed" });
    }
    if (profile?.role !== "administrador" && profile?.role !== "diretoria") {
      return jsonResponse(req, 403, { error: "administrator_required" });
    }

    const incoming = new URL(req.url);
    const resource = incoming.searchParams.get("resource") ?? "trajectories";
    const pathBuilder = RESOURCE_PATHS[resource];
    if (!pathBuilder) {
      return jsonResponse(req, 400, {
        error: "unsupported_resource",
        allowed: Object.keys(RESOURCE_PATHS),
      });
    }

    const id = incoming.searchParams.get("id") ?? "";
    if ((resource === "vehicle_devices" || resource === "vehicle_users" || resource === "tracking" || resource === "trajectories") && !id) {
      return jsonResponse(req, 400, { error: "vehicle_id_required" });
    }

    const page = Number(incoming.searchParams.get("page") ?? "1");
    const limit = Number(incoming.searchParams.get("limit") ?? "100");
    if (!Number.isInteger(page) || page < 1) return jsonResponse(req, 400, { error: "invalid_page" });
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return jsonResponse(req, 400, { error: "invalid_limit", min: 1, max: 100 });
    }

    const query = new URLSearchParams();
    query.set("page", String(page));
    query.set("limit", String(limit));

    if (resource === "vehicles") {
      // Reproduz a consulta V5 validada no painel da Softruck:
      // Consulta mínima da frota: os históricos de usuários são buscados
      // separadamente em /vehicles/{id}/associations/users.
      query.set("count", "true");
      query.set("page", String(page));
      query.set("limit", String(limit));
      query.set("attributes", "*");
    }

    if (resource === "tracking") {
      const deviceId = incoming.searchParams.get("device_id") ?? "";
      if (!/^[a-zA-Z0-9]{15}$/.test(deviceId)) {
        return jsonResponse(req, 400, { error: "valid_device_id_required" });
      }
      query.set("format", "JSON");
      const trackingUrl = new URL(softruckBaseUrl + "/vehicles/" + encodeURIComponent(id) + "/tracking/" + encodeURIComponent(deviceId));
      for (const [key, value] of query) trackingUrl.searchParams.set(key, value);
    } else if (resource === "trajectories") {
      const start = incoming.searchParams.get("from");
      const end = incoming.searchParams.get("to");
      if (!validDate(start) || !validDate(end) || start > end) {
        return jsonResponse(req, 400, {
          error: "invalid_date_range",
          required: { from: "YYYY-MM-DD", to: "YYYY-MM-DD" },
        });
      }
      const days = (Date.parse(end + "T00:00:00Z") - Date.parse(start + "T00:00:00Z")) / 86400000;
      if (days > 31) return jsonResponse(req, 400, { error: "date_range_too_large", max_days: 32 });
      query.set("filters[date][gte]", start.replaceAll("-", ""));
      query.set("filters[date][lte]", end.replaceAll("-", ""));
    }

    // A listagem V5 usa a query literal validada no painel da Softruck.
    // Não serializar com URLSearchParams: ele transforma os colchetes dos
    // parâmetros aninhados em %5B/%5D, diferente da URL de referência validada.
    const upstreamQuery = resource === "vehicles"
      // A V5 encapsula os filtros em q (Base64), como comprovado no F12
      // de /vehicles/{id}/associations/users.
      ? "q=" + encodeURIComponent(btoa(
          "count=true&page=" + String(page) +
          "&limit=" + String(limit) +
          "&attributes=*" +
          "&includes=last_gps" +
          "&includes[enterprise]=name,cnpj" +
          "&includes[devices]=name,imei,code" +
          "&includes[tags]=*" +
          "&sort[plate]=1"
        ))
      : resource === "vehicle_users"
        ? "q=" + encodeURIComponent(btoa(
            "count=true&page=" + String(page) +
            "&limit=" + String(limit) +
            "&includes[user]=name,username,email,phone1,deleted_at" +
            "&sort[created_at]=-1"
          ))
        : query.toString();
    const upstreamUrl = softruckBaseUrl + pathBuilder(id) +
      (upstreamQuery ? "?" + upstreamQuery : "");
    console.info("Softruck upstream request", JSON.stringify({
      resource,
      method: "GET",
      path: pathBuilder(id),
      query: upstreamQuery,
    }));

    let upstream: Response;
    try {
      const login = await getSoftruckToken(softruckBaseUrl, softruckUsername, softruckPassword);
      if (login.status) {
        console.error("Softruck login failed", JSON.stringify({ status: login.status }));
        return jsonResponse(req, 502, {
          error: login.status === 429 ? "softruck_login_rate_limited" : "softruck_login_failed",
          upstream_status: login.status,
          retry_after: login.retryAfter,
          hint: login.status === 429
            ? "A Softruck limitou temporariamente novas autenticações. Aguarde o intervalo indicado e tente novamente."
            : "A Softruck recusou o login. Confira os Secrets configurados.",
        });
      }
      const accessToken = login.token;
      if (!accessToken) {
        console.error("Softruck login response missing access token");
        return jsonResponse(req, 502, { error: "softruck_login_token_missing" });
      }
      upstream = await fetch(upstreamUrl, {
        method: "GET",
        headers: {
          Authorization: "Bearer " + accessToken,
          Accept: "application/json",
          "api-consumer-version": "front_phoenix-web",
        },
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error("Unknown upstream error");
      console.error("Softruck API connection failed", JSON.stringify({ name: err.name, message: err.message }));
      return jsonResponse(req, 502, { error: "softruck_connection_failed" });
    }

    if (!upstream.ok) {
      const upstreamDetail = (await upstream.clone().text()).slice(0, 600);
      console.error("Softruck API returned non-2xx", JSON.stringify({ resource, status: upstream.status, detail: upstreamDetail }));
      return jsonResponse(req, 502, {
        error: "softruck_request_failed",
        resource,
        upstream_status: upstream.status,
        upstream_detail: upstreamDetail,
        upstream_path: pathBuilder(id),
        upstream_query: upstreamQuery,
        hint: upstream.status === 401 || upstream.status === 403
          ? "A autenticação V5 foi recusada. Confira o usuário e a senha configurados nos Secrets da função."
          : undefined,
      });
    }
    if (!(upstream.headers.get("content-type") ?? "").includes("application/json")) {
      return jsonResponse(req, 502, { error: "softruck_unexpected_content_type", resource });
    }

    let data: unknown;
    try {
      data = await upstream.json();
    } catch {
      return jsonResponse(req, 502, { error: "softruck_invalid_json", resource });
    }

    return jsonResponse(req, 200, {
      ok: true,
      source: "softruck_api_v5_login",
      resource,
      endpoint: pathBuilder(id),
      query: { page, limit },
      data,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error("Unknown error");
    console.error("Unexpected Softruck function error", JSON.stringify({ name: err.name, message: err.message }));
    return jsonResponse(req, 500, { error: "softruck_proxy_unavailable" });
  }
});