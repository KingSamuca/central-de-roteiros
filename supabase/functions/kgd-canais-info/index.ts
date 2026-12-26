// kgd-canais-info — inscritos, número de vídeos e data de criação dos canais do nicho (faceless e autoridades).
// Serve para achar canal novo ou pequeno "furando a bolha" (vídeo com mais views que inscritos).
// Guarda em kgd_roteiros_docs, path "ia/canais_info". No máximo 1 busca a cada 20 h (1 unidade de cota a cada 50 canais).
import { createClient } from "jsr:@supabase/supabase-js@2";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
const admin = createClient(SB_URL, SERVICE, { auth: { persistSession: false } });

async function quem(req: Request) {
  const auth = req.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  const u = createClient(SB_URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: user } = await u.auth.getUser(auth.slice(7));
  if (!user?.user) return null;
  const { data } = await u.rpc("kgd_roteiros_eu");
  return data && data.membro ? { id: user.user.id } : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "Método não aceito." }, 405);
  if (!(await quem(req))) return json({ erro: "Entre com uma conta da equipe." }, 401);
  const body = await req.json().catch(() => ({}));
  const { data: ja } = await admin.from("kgd_roteiros_docs").select("data").eq("path", "ia/canais_info").maybeSingle();
  if (!body.forcar && ja?.data?.em && Date.now() - ja.data.em < 20 * 36e5) return json({ pulado: true, em: ja.data.em });
  const KEY = Deno.env.get("YOUTUBE_API_KEY") || "";
  if (!KEY) return json({ erro: "Falta a chave YOUTUBE_API_KEY nos segredos do Supabase." }, 400);
  const { data: kinds } = await admin.from("kgd_editorial_channel_kinds").select("channel_id,kind,label").in("kind", ["authority", "faceless"]);
  const ids = [...new Set((kinds || []).map((k: any) => k.channel_id).filter((x: string) => /^UC[\w-]{22}$/.test(x)))];
  const canais: Record<string, unknown> = {}; let falhas = 0;
  for (let i = 0; i < ids.length; i += 50) {
    try {
      const r = await fetch(`https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&maxResults=50&id=${ids.slice(i, i + 50).join(",")}&key=${KEY}`);
      const j = await r.json(); if (!r.ok) throw new Error(j?.error?.message || "Erro " + r.status);
      for (const c of j.items || []) {
        const k = (kinds || []).find((x: any) => x.channel_id === c.id);
        canais[c.id] = { nome: c.snippet?.title || k?.label || "", kind: k?.kind || "", criado: c.snippet?.publishedAt || null,
          subs: c.statistics?.hiddenSubscriberCount ? null : +c.statistics?.subscriberCount || 0, videos: +c.statistics?.videoCount || 0, views: +c.statistics?.viewCount || 0 };
      }
    } catch (_) { falhas++; }
  }
  const doc = { em: Date.now(), canais, falhas };
  await admin.from("kgd_roteiros_docs").upsert({ path: "ia/canais_info", data: doc });
  return json({ ok: true, canais: Object.keys(canais).length, falhas });
});
