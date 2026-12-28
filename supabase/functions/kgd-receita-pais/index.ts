// kgd-receita-pais — receita e views do mês por país (YouTube Analytics), para descontar a retenção de imposto dos EUA.
// Só quem tem a permissão "receita" chama. O resultado vai para kgd_roteiros_financeiro (tipo "pais"), que só essas pessoas leem.
import { createClient } from "jsr:@supabase/supabase-js@2";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const CID = Deno.env.get("GOOGLE_CLIENT_ID") || "";
const CSEC = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
const admin = createClient(SB_URL, SERVICE, { auth: { persistSession: false } });

async function podeReceita(req: Request) {
  const auth = req.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  const u = createClient(SB_URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: user } = await u.auth.getUser(auth.slice(7));
  if (!user?.user) return false;
  const { data } = await u.rpc("kgd_roteiros_pode", { p: "receita" });
  return data === true;
}
async function acesso(refresh: string) {
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CID, client_secret: CSEC, refresh_token: refresh, grant_type: "refresh_token" }) });
  const j = await r.json(); if (!j.access_token) throw new Error("O Google recusou o acesso. Conecte o canal de novo.");
  return j.access_token as string;
}
async function relatorio(at: string, p: Record<string, string>) {
  const q = new URLSearchParams({ ids: "channel==MINE", currency: "BRL", ...p });
  const r = await fetch("https://youtubeanalytics.googleapis.com/v2/reports?" + q, { headers: { Authorization: "Bearer " + at } });
  const j = await r.json(); if (!r.ok) throw new Error(j?.error?.message || "Erro " + r.status);
  const cols = (j.columnHeaders || []).map((c: any) => c.name);
  return (j.rows || []).map((row: unknown[]) => Object.fromEntries(cols.map((c: string, i: number) => [c, row[i]])));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "Método não aceito." }, 405);
  if (!(await podeReceita(req))) return json({ erro: "Só quem vê a receita pode pedir isto." }, 403);
  const body = await req.json().catch(() => ({}));
  const hoje = new Date(Date.now() - 3 * 36e5).toISOString().slice(0, 10);
  const mes = /^\d{4}-\d{2}$/.test(body.mes || "") ? body.mes : hoje.slice(0, 7);
  const ini = mes + "-01"; const fimMes = new Date(Date.UTC(+mes.slice(0, 4), +mes.slice(5, 7), 0)).toISOString().slice(0, 10);
  const fim = fimMes < hoje ? fimMes : hoje;
  const { data: canais } = await admin.from("kgd_roteiros_youtube").select("canal,refresh_token");
  const out: any[] = [];
  for (const c of canais || []) {
    try {
      const at = await acesso(c.refresh_token);
      let linhas: any[] = []; let porReceita = true;
      try { linhas = await relatorio(at, { startDate: ini, endDate: fim, dimensions: "country", metrics: "views,estimatedRevenue", sort: "-views", maxResults: "50" }); }
      catch (_) { porReceita = false; linhas = await relatorio(at, { startDate: ini, endDate: fim, dimensions: "country", metrics: "views", sort: "-views", maxResults: "50" }); }
      const paises = linhas.map((l) => ({ pais: String(l.country || "?"), views: +l.views || 0, rev: l.estimatedRevenue != null ? Math.round(+l.estimatedRevenue * 100) / 100 : null }));
      const tv = paises.reduce((a, p) => a + p.views, 0); const tr = paises.reduce((a, p) => a + (p.rev || 0), 0);
      const us = paises.find((p) => p.pais === "US") || { views: 0, rev: 0 };
      const linha = { chave: `pais:${c.canal}:${mes}`, tipo: "pais", canal: c.canal, ref: mes, dia: fim, views: tv, rev: porReceita ? Math.round(tr * 100) / 100 : null,
        extra: { usViews: us.views, usRev: porReceita ? us.rev : null, usParteViews: tv ? us.views / tv : 0, usParteRev: porReceita && tr ? (us.rev || 0) / tr : null, porReceita, ate: fim, paises: paises.slice(0, 12) }, atualizado: new Date().toISOString() };
      await admin.from("kgd_roteiros_financeiro").upsert(linha);
      out.push({ canal: c.canal, ok: true, usParteRev: linha.extra.usParteRev, usParteViews: linha.extra.usParteViews });
    } catch (e) { out.push({ canal: c.canal, erro: (e as Error).message }); }
  }
  return json({ mes, canais: out });
});
