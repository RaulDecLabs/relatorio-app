/**
 * Consulta o GA4 na hora para números que não podem ser somados dia a dia.
 *
 * Usuários são únicos no período: quem visita na segunda e volta na quinta é 1 usuário,
 * mas aparece nas duas linhas diárias. Por isso o total de usuários do período vem direto
 * da API do GA4 (sem a dimensão data), igual ao "Resumo dos relatórios" do GA4.
 *
 * Só roda no servidor. Usa GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN.
 */

export interface UsuariosPeriodo {
  usuarios: number;
  usuarios_ativos: number;
  novos_usuarios: number;
  sessoes: number;
}

const limpa = (v?: string) => (v || "").trim().replace(/^['"`]+|['"`]+$/g, "");

let tokenCache: { valor: string; expira: number } | null = null;
const cache = new Map<string, { valor: UsuariosPeriodo; expira: number }>();
const TIMEOUT_MS = 12_000;

async function tokenGoogle(): Promise<string | null> {
  if (tokenCache && tokenCache.expira > Date.now()) return tokenCache.valor;
  const client_id = limpa(process.env.GOOGLE_CLIENT_ID);
  const client_secret = limpa(process.env.GOOGLE_CLIENT_SECRET);
  const refresh_token = limpa(process.env.GOOGLE_REFRESH_TOKEN);
  if (!client_id || !client_secret || !refresh_token) return null;
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id, client_secret, refresh_token, grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`Google OAuth ${r.status}`);
  const j: any = await r.json();
  tokenCache = { valor: j.access_token, expira: Date.now() + (Number(j.expires_in || 3600) - 120) * 1000 };
  return tokenCache.valor;
}

/** Usuários únicos do período. Retorna null se o GA4 não estiver configurado ou falhar. */
export async function usuariosDoPeriodo(propertyId: string | null | undefined, inicio: string, fim: string): Promise<UsuariosPeriodo | null> {
  const prop = String(propertyId || "").trim();
  if (!/^\d+$/.test(prop)) return null;
  const chave = `${prop}|${inicio}|${fim}`;
  const c = cache.get(chave);
  if (c && c.expira > Date.now()) return c.valor;
  try {
    const token = await tokenGoogle();
    if (!token) return null;
    const r = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${prop}:runReport`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        dateRanges: [{ startDate: inicio, endDate: fim }],
        metrics: [{ name: "totalUsers" }, { name: "activeUsers" }, { name: "newUsers" }, { name: "sessions" }],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) {
      console.error("[ga4-ao-vivo]", r.status, (await r.text()).slice(0, 300));
      return null;
    }
    const j: any = await r.json();
    const v = (j.rows?.[0]?.metricValues || []).map((m: any) => Number(m.value) || 0);
    const valor: UsuariosPeriodo = { usuarios: v[0] || 0, usuarios_ativos: v[1] || 0, novos_usuarios: v[2] || 0, sessoes: v[3] || 0 };
    cache.set(chave, { valor, expira: Date.now() + 30 * 60_000 });
    if (cache.size > 500) cache.delete(cache.keys().next().value as string);
    return valor;
  } catch (e) {
    console.error("[ga4-ao-vivo]", String(e));
    return null;
  }
}
