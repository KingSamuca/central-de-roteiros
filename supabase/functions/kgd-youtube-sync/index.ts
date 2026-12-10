// kgd-youtube-sync — liga cada canal da Central de Roteiros ao YouTube (OAuth oficial do Google)
// e traz sozinho: views, CTR, % assistido, receita, RPM, views de 48h, horário de postagem e curva de retenção.
// Segredos necessários (Supabase › Edge Functions › Secrets): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET.
// O refresh token fica na tabela kgd_roteiros_youtube, que nenhum cliente lê (só esta função, com a service role).
import { createClient } from "jsr:@supabase/supabase-js@2";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const CID = Deno.env.get("GOOGLE_CLIENT_ID") || "";
const CSECRET = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
const CENTRAL = "https://kingsamuca.github.io/central-de-roteiros/";
const REDIRECT = SB_URL + "/functions/v1/kgd-youtube-sync";
const CANAIS = ["TDS", "TCW", "RC", "PG"];
const SCOPES = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
  "https://www.googleapis.com/auth/yt-analytics-monetary.readonly",
].join(" ");

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
const admin = createClient(SB_URL, SERVICE, { auth: { persistSession: false } });

// ---------- estado assinado (evita que alguém forje o retorno do Google) ----------
const enc = new TextEncoder();
const b64u = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function hmac(txt: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(CSECRET + "|kgd-yt"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, enc.encode(txt)));
}
async function assinar(o: Record<string, unknown>) { const p = b64u(enc.encode(JSON.stringify(o))); return p + "." + (await hmac(p)); }
async function conferir(s: string) {
  const [p, sig] = (s || "").split(".");
  if (!p || !sig || (await hmac(p)) !== sig) return null;
  const o = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(p.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
  return o.exp > Date.now() ? o : null;
}

// ---------- quem está pedindo ----------
async function quem(req: Request) {
  const auth = req.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  const u = createClient(SB_URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: user } = await u.auth.getUser(auth.slice(7));
  if (!user?.user) return null;
  const { data } = await u.rpc("kgd_roteiros_eu");
  return data && data.membro ? { id: user.user.id, aprovador: !!data.aprovador } : null;
}

// ---------- Google ----------
async function token(refresh: string) {
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CID, client_secret: CSECRET, refresh_token: refresh, grant_type: "refresh_token" }) });
  const j = await r.json();
  if (!j.access_token) throw new Error("O Google recusou o acesso (" + (j.error_description || j.error || r.status) + "). Conecte o canal de novo.");
  return j.access_token as string;
}
async function g(url: string, at: string) {
  const r = await fetch(url, { headers: { Authorization: "Bearer " + at } });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || "Erro " + r.status);
  return j;
}
const hojeSP = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const addD = (d: string, n: number) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
function dur(iso: string) { const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(iso || "") || []; return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0); }
function spLocal(iso: string) { const d = new Date(new Date(iso).getTime() - 3 * 3600e3).toISOString(); return { dia: d.slice(0, 10), hora: d.slice(11, 16) }; }
async function report(at: string, p: Record<string, string>) {
  const q = new URLSearchParams({ ids: "channel==MINE", ...p });
  return g("https://youtubeanalytics.googleapis.com/v2/reports?" + q, at);
}
const linhas = (r: { columnHeaders?: { name: string }[]; rows?: unknown[][] }) => {
  const cols = (r.columnHeaders || []).map((c) => c.name);
  return (r.rows || []).map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
};

async function sincronizar(canal: string, refresh: string) {
  const at = await token(refresh);
  const ch = await g("https://www.googleapis.com/youtube/v3/channels?part=contentDetails,snippet&mine=true", at);
  const uploads = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) throw new Error("Não achei os uploads do canal.");
  // últimos 100 vídeos
  let ids: string[] = []; let page = "";
  for (let k = 0; k < 2; k++) {
    const pl = await g(`https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&maxResults=50&playlistId=${uploads}${page ? "&pageToken=" + page : ""}`, at);
    ids.push(...(pl.items || []).map((i: { contentDetails: { videoId: string } }) => i.contentDetails.videoId));
    page = pl.nextPageToken; if (!page) break;
  }
  const vids: Record<string, { titulo: string; pub: string; dur: number; views: number }> = {};
  for (let k = 0; k < ids.length; k += 50) {
    const v = await g("https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,statistics&id=" + ids.slice(k, k + 50).join(","), at);
    for (const it of v.items || []) vids[it.id] = { titulo: it.snippet.title, pub: it.snippet.publishedAt, dur: dur(it.contentDetails.duration), views: +(it.statistics?.viewCount || 0) };
  }
  ids = ids.filter((id) => vids[id] && vids[id].dur > 70); // ignora Shorts
  if (!ids.length) return { canal, videos: 0 };
  // métricas por vídeo (tenta com CTR e receita; se a conta não liberar, tenta sem)
  const fim = hojeSP();
  const tentativas = [
    "views,estimatedRevenue,averageViewPercentage,videoThumbnailImpressions,videoThumbnailImpressionsClickRate",
    "views,estimatedRevenue,averageViewPercentage",
    "views,averageViewPercentage",
  ];
  let met: Record<string, Record<string, number>> = {}; let avisos: string[] = [];
  for (const m of tentativas) {
    try {
      const r = await report(at, { startDate: "2015-01-01", endDate: fim, metrics: m, dimensions: "video", filters: "video==" + ids.join(","), sort: "-views", maxResults: "200" });
      met = Object.fromEntries(linhas(r).map((l) => [l.video as string, l as Record<string, number>]));
      if (m !== tentativas[0]) avisos.push(m.includes("Revenue") ? "CTR não veio pela API" : "Receita e CTR não vieram pela API (falta permissão de receita?)");
      else avisos = [];
      break;
    } catch (e) { avisos = [String((e as Error).message)]; }
  }
  // itens existentes do canal
  const { data: itens } = await admin.from("kgd_roteiros_itens").select("id,data").eq("data->>canal", canal);
  const porYt: Record<string, { id: string; data: Record<string, unknown> }> = {};
  for (const r of itens || []) { const y = (r.data as Record<string, unknown>).ytId as string; if (y) porYt[y] = r as never; }
  let novos = 0, atual = 0; const finLinhas: Record<string, unknown>[] = [];
  for (const id of ids) {
    const v = vids[id]; const m = met[id] || {}; const { dia, hora } = spLocal(v.pub);
    const idade = Math.round((Date.parse(fim) - Date.parse(dia)) / 864e5);
    const ex = porYt[id]; const antes = ((ex?.data?.metricas) || {}) as Record<string, unknown>;
    const nm: Record<string, unknown> = { ...antes, viewsTotal: v.views, duracao: v.dur, sincronizadoEm: new Date().toISOString() };
    if (m.averageViewPercentage != null) nm.ret = Math.round(m.averageViewPercentage * 100) / 100;
    if (m.videoThumbnailImpressionsClickRate != null) nm.ctr = Math.round(m.videoThumbnailImpressionsClickRate * 100) / 100;
    delete nm.rev; delete nm.rpm; // receita fica só na tabela protegida
    const fin = m.estimatedRevenue != null ? { rev: Math.round(m.estimatedRevenue * 100) / 100, rpm: m.views ? Math.round(m.estimatedRevenue / m.views * 1000 * 100) / 100 : null } : null;
    // views das primeiras 48h (só vídeos novos e ainda sem o número exato)
    if (idade >= 2 && idade <= 21 && antes.v48fonte !== "exato") {
      try { const r = linhas(await report(at, { startDate: dia, endDate: addD(dia, 1), metrics: "views", filters: "video==" + id })); if (r[0]) { nm.views48 = +r[0].views; nm.v48fonte = "exato"; nm.v48dist = 0; } } catch (_) { /* segue sem 48h */ }
    }
    // curva de retenção (vídeos com 3+ dias, renovada a cada 7 dias)
    const velha = !antes.retEm || Date.now() - Date.parse(antes.retEm as string) > 7 * 864e5;
    if (idade >= 3 && idade <= 60 && velha) {
      try {
        const r = linhas(await report(at, { startDate: dia, endDate: fim, metrics: "audienceWatchRatio", dimensions: "elapsedVideoTimeRatio", filters: "video==" + id }));
        if (r.length >= 10) { const c: number[] = []; for (let k = 0; k <= 20; k++) { const alvo = k / 20; const p = r.reduce((a, b) => Math.abs(+b.elapsedVideoTimeRatio - alvo) < Math.abs(+a.elapsedVideoTimeRatio - alvo) ? b : a); c.push(Math.round(+p.audienceWatchRatio * 1000) / 1000); } nm.retCurva = c; nm.retEm = new Date().toISOString(); }
      } catch (_) { /* segue sem curva */ }
    }
    // comentários mais curtidos dos vídeos recentes (perguntas e pedidos do público)
    let comentarios: any[] | null = null;
    const comVelho = !ex?.data?.comentariosEm || Date.now() - Date.parse(ex.data.comentariosEm as string) > 24 * 3600e3;
    if (idade <= 21 && comVelho) {
      try {
        const c = await g(`https://www.googleapis.com/youtube/v3/commentThreads?part=snippet&order=relevance&maxResults=100&textFormat=plainText&videoId=${id}`, at);
        comentarios = (c.items || []).map((x: any) => ({ t: String(x.snippet.topLevelComment.snippet.textDisplay || '').slice(0, 400), l: +x.snippet.topLevelComment.snippet.likeCount || 0, r: +x.snippet.totalReplyCount || 0 }))
          .sort((a: any, b: any) => (b.l + b.r * 2) - (a.l + a.r * 2)).slice(0, 40);
      } catch (_) { /* comentários desativados */ }
    }
    const itemId = ex ? ex.id : "yt" + id;
    if (fin) finLinhas.push({ chave: "v:" + itemId, tipo: "video", canal, ref: itemId, dia, rev: fin.rev, rpm: fin.rpm, atualizado: new Date().toISOString() });
    if (ex) {
      const d = { ...ex.data, metricas: nm, horaPost: (ex.data.horaPost as string) || hora, dataPost: (ex.data.dataPost as string) || dia } as Record<string, unknown>;
      if (d.fase === "producao" && ((d.etapa as number) || 0) < 6) d.etapa = 6;
      if (comentarios) { d.comentarios = comentarios; d.comentariosEm = new Date().toISOString(); }
      await admin.from("kgd_roteiros_itens").update({ data: d }).eq("id", ex.id); atual++;
    } else if (idade <= 120) {
      await admin.from("kgd_roteiros_itens").upsert({ id: "yt" + id, data: { fase: "producao", etapa: 6, canal, titulo: v.titulo, dataPost: dia, horaPost: hora, ytId: id, metricas: nm, aprovacao: "aprovado", criado: Date.now(), criadoPor: "YouTube", ...(comentarios ? { comentarios, comentariosEm: new Date().toISOString() } : {}) } }); novos++;
    }
  }
  // views e receita do canal por dia (últimos 90 dias) para o relatório da semana
  try {
    let r: Record<string, unknown>[] = [];
    try { r = linhas(await report(at, { startDate: addD(fim, -90), endDate: fim, metrics: "views,estimatedRevenue", dimensions: "day" })); }
    catch (_) { r = linhas(await report(at, { startDate: addD(fim, -90), endDate: fim, metrics: "views", dimensions: "day" })); }
    for (const l of r) finLinhas.push({ chave: `d:${canal}:${l.day}`, tipo: "dia", canal, dia: l.day, views: +(l.views as number) || 0, rev: l.estimatedRevenue != null ? Math.round(+(l.estimatedRevenue as number) * 100) / 100 : null, atualizado: new Date().toISOString() });
  } catch (_) { avisos.push("Views diárias do canal não vieram"); }
  for (let k = 0; k < finLinhas.length; k += 200) await admin.from("kgd_roteiros_financeiro").upsert(finLinhas.slice(k, k + 200));
  return { canal, videos: ids.length, atualizados: atual, novos, avisos };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);
  // retorno do Google
  if (req.method === "GET" && (url.searchParams.get("code") || url.searchParams.get("error"))) {
    const volta = (msg: string) => Response.redirect(CENTRAL + "#metricas?yt=" + encodeURIComponent(msg), 302);
    const st = await conferir(url.searchParams.get("state") || "").catch(() => null);
    if (!st) return volta("O link de conexão expirou. Tente de novo.");
    if (url.searchParams.get("error")) return volta("Conexão cancelada.");
    const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: url.searchParams.get("code")!, client_id: CID, client_secret: CSECRET, redirect_uri: REDIRECT, grant_type: "authorization_code" }) });
    const j = await r.json();
    if (!j.refresh_token) return volta("O Google não devolveu a permissão permanente. Tente de novo.");
    let cid = "", titulo = "";
    try { const ch = await g("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", j.access_token); cid = ch.items?.[0]?.id || ""; titulo = ch.items?.[0]?.snippet?.title || ""; } catch (_) { /* segue */ }
    await admin.from("kgd_roteiros_youtube").upsert({ canal: st.canal, channel_id: cid, channel_title: titulo, refresh_token: j.refresh_token, conectado_por: st.uid, conectado_em: new Date().toISOString(), erro: null });
    return volta("ok:" + st.canal + ":" + titulo);
  }
  if (req.method !== "POST") return json({ erro: "Método não aceito." }, 405);
  const eu = await quem(req);
  if (!eu) return json({ erro: "Entre com uma conta da equipe." }, 401);
  const body = await req.json().catch(() => ({}));
  const acao = body.acao || "status";
  const configurado = !!(CID && CSECRET);
  if (acao === "status") {
    const { data } = await admin.from("kgd_roteiros_youtube").select("canal,channel_title,ultimo_sync,erro,conectado_em");
    return json({ configurado, canais: data || [] });
  }
  if (!configurado) return json({ erro: "Falta configurar GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET nos segredos do Supabase." }, 400);
  if (acao === "conectar") {
    if (!eu.aprovador) return json({ erro: "Só quem aprova roteiros pode conectar um canal." }, 403);
    if (!CANAIS.includes(body.canal)) return json({ erro: "Canal inválido." }, 400);
    const state = await assinar({ canal: body.canal, uid: eu.id, exp: Date.now() + 15 * 60e3 });
    const q = new URLSearchParams({ client_id: CID, redirect_uri: REDIRECT, response_type: "code", scope: SCOPES, access_type: "offline", prompt: "consent select_account", include_granted_scopes: "true", state });
    return json({ url: "https://accounts.google.com/o/oauth2/v2/auth?" + q });
  }
  if (acao === "desconectar") {
    if (!eu.aprovador) return json({ erro: "Só quem aprova roteiros pode desconectar." }, 403);
    await admin.from("kgd_roteiros_youtube").delete().eq("canal", body.canal);
    return json({ ok: true });
  }
  if (acao === "sincronizar") {
    const { data } = await admin.from("kgd_roteiros_youtube").select("canal,refresh_token");
    const alvo = (data || []).filter((c) => !body.canal || c.canal === body.canal);
    const res = [];
    for (const c of alvo) {
      try { const r = await sincronizar(c.canal, c.refresh_token); res.push(r); await admin.from("kgd_roteiros_youtube").update({ ultimo_sync: new Date().toISOString(), erro: (r.avisos || []).join(" · ") || null }).eq("canal", c.canal); }
      catch (e) { const m = (e as Error).message; res.push({ canal: c.canal, erro: m }); await admin.from("kgd_roteiros_youtube").update({ erro: m }).eq("canal", c.canal); }
    }
    return json({ resultados: res });
  }
  return json({ erro: "Ação desconhecida." }, 400);
});
