// Comandas SAROM: confere a senha única no servidor e devolve uma sessão da conta da equipe.
// A senha não fica no site: aqui só existe o hash (tabela comandas_config, sem acesso público).
// Limites: 5 erros em 15 min por aparelho/IP e 20 erros em 24 h no total (aí bloqueia até passar).
import { createClient } from "npm:@supabase/supabase-js@2";

const URL = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const EMAIL = "equipe@comandas-sarom.app";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const resp = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });

async function sha256hex(t: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function igual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return resp({ erro: "Use POST" }, 405);
  const { senha } = await req.json().catch(() => ({ senha: "" }));
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  const adm = createClient(URL, SR, { auth: { persistSession: false, autoRefreshToken: false } });

  const agora = Date.now();
  const { count: doIp } = await adm.from("login_tentativas").select("id", { count: "exact", head: true })
    .eq("ip", ip).eq("ok", false).gte("quando", new Date(agora - 15 * 60e3).toISOString());
  if ((doIp ?? 0) >= 5) return resp({ erro: "Muitas tentativas erradas. Espere 15 minutos e tente de novo." }, 429);
  const { count: total } = await adm.from("login_tentativas").select("id", { count: "exact", head: true })
    .eq("ok", false).gte("quando", new Date(agora - 24 * 3600e3).toISOString());
  if ((total ?? 0) >= 20) return resp({ erro: "Acesso bloqueado por segurança depois de muitas tentativas erradas. Libera sozinho em até 24 horas." }, 429);

  const { data: cfg, error: e1 } = await adm.from("comandas_config").select("sal,hash,conta_senha").eq("id", 1).single();
  if (e1 || !cfg) return resp({ erro: "Configuração não encontrada." }, 500);
  const ok = igual(await sha256hex(cfg.sal + String(senha ?? "")), cfg.hash);
  await adm.from("login_tentativas").insert({ ip, ok });
  if (!ok) return resp({ erro: "Senha errada." }, 401);

  const pub = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  let r = await pub.auth.signInWithPassword({ email: EMAIL, password: cfg.conta_senha });
  if (r.error) {
    // primeira vez (ou conta desajustada): cria/acerta a conta da equipe com a senha interna
    const { data: lista } = await adm.auth.admin.listUsers({ page: 1, perPage: 200 });
    const u = lista?.users.find((x) => x.email === EMAIL);
    if (u) await adm.auth.admin.updateUserById(u.id, { password: cfg.conta_senha, email_confirm: true });
    else await adm.auth.admin.createUser({ email: EMAIL, password: cfg.conta_senha, email_confirm: true });
    r = await pub.auth.signInWithPassword({ email: EMAIL, password: cfg.conta_senha });
  }
  if (r.error || !r.data.session) return resp({ erro: "Não deu para abrir a sessão.", detalhe: r.error?.message }, 500);
  const s = r.data.session;
  return resp({ access_token: s.access_token, refresh_token: s.refresh_token, expires_in: s.expires_in });
});
