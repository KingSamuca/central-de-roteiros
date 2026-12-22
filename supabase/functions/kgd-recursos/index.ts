// kgd-recursos — busca resources reais (vídeos de canais de autoridade) para o esqueleto do roteiro.
// Junta a busca geral do YouTube com a leitura dos últimos vídeos de cada autoridade, para variar os comentaristas.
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
  return data && data.membro ? { id: user.user.id, aprovador: !!data.aprovador } : null;
}

async function buscarRecursos(buscas: string[], meses = 24) {
  const KEY = Deno.env.get("YOUTUBE_API_KEY") || "";
  if (!KEY) throw new Error("Falta a chave YOUTUBE_API_KEY nos segredos do Supabase.");
  const pegar = async (u: string) => { const r = await fetch(u + "&key=" + KEY); const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || "Erro " + r.status); return j; };
  const { data: kinds } = await admin.from("kgd_editorial_channel_kinds").select("channel_id,label").eq("kind", "authority");
  const aut = new Map((kinds || []).map((k: any) => [k.channel_id, k.label]));
  const desde = new Date(Date.now() - meses * 30 * 864e5).toISOString();
  const achados: Record<string, string> = {};
  for (const q of buscas.filter(Boolean).slice(0, 4)) {
    try {
      const j = await pegar(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=50&order=relevance&relevanceLanguage=en&publishedAfter=${desde}&q=${encodeURIComponent(q)}`);
      for (const it of j.items || []) if (aut.has(it.snippet?.channelId) && it.id?.videoId && !achados[it.id.videoId]) achados[it.id.videoId] = q;
    } catch (_) { /* segue com as outras buscas */ }
  }
  // 2) Lê os últimos vídeos de CADA autoridade (1 unidade de cota por página), para não depender do ranking geral,
  //    que costuma trazer só um canal. Comentaristas prioritários: 2 páginas (~100 vídeos).
  const GEN = new Set("harry meghan markle prince princess royal royals sussex duke duchess family king queen charles william catherine kate with from that this they their about after over just into have been will what when were your more than them news update".split(" "));
  const termos = [...new Set(buscas.join(" ").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !GEN.has(w)))];
  const PRIOR = /neil sean|mark dolan|paula m|kinsey|maureen|link lauren|lady colin|wootton|lauren the insider|tom sykes|royal grift|piers morgan|megyn kelly|rob shuter/i;
  const porCanal: Record<string, number> = {};
  const lerCanal = async (cid: string, label: string) => {
    let token = ""; const paginas = PRIOR.test(label) ? 2 : 1;
    for (let pg = 0; pg < paginas; pg++) {
      const j = await pegar(`https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=50&playlistId=UU${cid.slice(2)}${token ? "&pageToken=" + token : ""}`).catch(() => null);
      if (!j) return;
      for (const it of j.items || []) {
        const vid = it.snippet?.resourceId?.videoId; const pub = it.snippet?.publishedAt || "";
        if (!vid || achados[vid] || pub < desde) continue;
        const txt = (String(it.snippet?.title || "") + " " + String(it.snippet?.description || "").slice(0, 400)).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        const hits = termos.filter((t) => txt.includes(t));
        if (hits.length >= (termos.length > 3 ? 2 : 1) && (porCanal[cid] = (porCanal[cid] || 0) + 1) <= 8) achados[vid] = "canal: " + hits.slice(0, 3).join(", ");
      }
      token = j.nextPageToken || ""; if (!token) return;
    }
  };
  if (termos.length) {
    const lista = [...aut.entries()];
    for (let i = 0; i < lista.length; i += 10) await Promise.all(lista.slice(i, i + 10).map(([cid, lb]) => lerCanal(cid as string, String(lb))));
  }
  const ids = Object.keys(achados).slice(0, 150); const out: any[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const j = await pegar(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,contentDetails&id=${ids.slice(i, i + 50).join(",")}`);
    for (const v of j.items || []) {
      const m = String(v.contentDetails?.duration || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/) || [];
      const seg = (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
      if (seg && seg < 300) continue; // tira Shorts e cortes curtos
      out.push({ id: v.id, titulo: v.snippet.title, canal: v.snippet.channelTitle || aut.get(v.snippet.channelId), seg, views: +v.statistics?.viewCount || 0, data: v.snippet.publishedAt, desc: String(v.snippet.description || "").slice(0, 500), busca: achados[v.id], url: "https://www.youtube.com/watch?v=" + v.id });
    }
  }
  return { videos: out.sort((a, b) => b.views - a.views) };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "Método não aceito." }, 405);
  const eu = await quem(req);
  if (!eu) return json({ erro: "Entre com uma conta da equipe." }, 401);
  const body = await req.json().catch(() => ({}));
  try { return json(await buscarRecursos(Array.isArray(body.buscas) ? body.buscas.map(String) : [], +body.meses || 24)); } catch (e) { return json({ erro: (e as Error).message }, 400); }
});
