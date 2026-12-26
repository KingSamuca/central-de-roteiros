// kgd-youtube-sync — liga cada canal da Central de Roteiros ao YouTube (OAuth oficial do Google)
// e traz sozinho: views, CTR, % assistido, receita, RPM, views de 48h, horário de postagem e curva de retenção.
// Segredos necessários (Supabase › Edge Functions › Secrets): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET.
// O refresh token fica na tabela kgd_roteiros_youtube, que nenhum cliente lê (só esta função, com a service role).
import { createClient } from "jsr:@supabase/supabase-js@2";
import { acharPlanejado, addD, estadoDe, mudancaNaoPublico, mudancaPublico, quandoPosta, spLocal, type Video } from "./estado.ts";
import { assinar, CID, conferir, configurado, token, trocarCodigo } from "./google.ts";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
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
async function g(url: string, at: string) {
  const r = await fetch(url, { headers: { Authorization: "Bearer " + at } });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || "Erro " + r.status);
  return j;
}
const hojeSP = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
function dur(iso: string) { const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(iso || "") || []; return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0); }
async function report(at: string, p: Record<string, string>) {
  const q = new URLSearchParams({ ids: "channel==MINE", currency: "BRL", ...p }); // receita em reais (sem isso a API devolve em dólar)
  return g("https://youtubeanalytics.googleapis.com/v2/reports?" + q, at);
}
// as respostas de um comentário com discussão (até 3), para a IA entender a briga
const respostas = (x: any) => (+x.snippet?.totalReplyCount || 0) >= 2 ? (x.replies?.comments || []).slice(0, 3).map((c: any) => String(c.snippet?.textDisplay || "").slice(0, 240)).filter(Boolean) : [];
const linhas = (r: { columnHeaders?: { name: string }[]; rows?: unknown[][] }) => {
  const cols = (r.columnHeaders || []).map((c) => c.name);
  return (r.rows || []).map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
};

// vídeos do canal com o estado real (no ar, agendado, não listado). paginas: 1 = 50 mais recentes
async function lerVideos(at: string, paginas: number) {
  const ch = await g("https://www.googleapis.com/youtube/v3/channels?part=contentDetails,snippet&mine=true", at);
  const uploads = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) throw new Error("Não achei os uploads do canal.");
  const ids: string[] = []; let page = "";
  for (let k = 0; k < paginas; k++) {
    const pl = await g(`https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&maxResults=50&playlistId=${uploads}${page ? "&pageToken=" + page : ""}`, at);
    ids.push(...(pl.items || []).map((i: { contentDetails: { videoId: string } }) => i.contentDetails.videoId));
    page = pl.nextPageToken; if (!page) break;
  }
  const vids: Record<string, Video> = {};
  for (let k = 0; k < ids.length; k += 50) {
    const v = await g("https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,statistics,status&id=" + ids.slice(k, k + 50).join(","), at);
    for (const it of v.items || []) vids[it.id] = { titulo: it.snippet.title, pub: it.snippet.publishedAt, dur: dur(it.contentDetails.duration), views: +(it.statistics?.viewCount || 0), ...estadoDe(it.status) };
  }
  return { ids, vids };
}
// grava só os campos que mudaram, sem passar por cima do que alguém editou nesse meio tempo
async function gravar(id: string, campos: Record<string, unknown>, tirar: string[] = []) {
  const { error } = await admin.rpc("kgd_rot_mesclar", { p_id: id, p_campos: campos, p_tirar: tirar });
  if (error) throw new Error(error.message);
}
type Item = { id: string; data: Record<string, any> };
// roteiros livres para receber um vídeo: sem vídeo, ou ligados a um arquivo que não foi ao ar (subiu de novo) ou foi apagado
function livres(itens: Item[], vids: Record<string, Video>) {
  return itens.filter((r) => r.data.fase === "producao" && r.data.titulo && (!r.data.ytId || (r.data.ytEstado && r.data.ytEstado !== "publico" && !r.data.ytFoiPublico && vids[r.data.ytId]?.estado !== "publico" && vids[r.data.ytId]?.estado !== "agendado")));
}
// confere só o estado (rápido, sem métricas): agendado, não listado ou no ar
async function conferirEstados(canal: string, at: string, lido?: { ids: string[]; vids: Record<string, Video> }) {
  const { ids, vids } = lido || await lerVideos(at, 1);
  const { data } = await admin.from("kgd_roteiros_itens").select("id,data").eq("data->>canal", canal);
  const itens = (data || []) as Item[]; const porYt: Record<string, Item> = {}; for (const r of itens) if (r.data.ytId) porYt[r.data.ytId] = r;
  const soltos = livres(itens, vids); const mudou: Record<string, unknown>[] = [];
  // no ar primeiro, depois agendados, depois o resto: quem está mais adiante escolhe o roteiro antes
  const peso = { publico: 0, agendado: 1, nao_listado: 2, privado: 2 };
  for (const id of ids.filter((x) => vids[x] && !(vids[x].dur > 0 && vids[x].dur <= 70)).sort((a, b) => peso[vids[a].estado] - peso[vids[b].estado])) {
    const v = vids[id]; let ex: Item | null = porYt[id] || null;
    if (ex && ex.data.ytId !== id) continue; // arquivo antigo: o roteiro já passou para a versão que foi ao ar
    if (!ex) { ex = acharPlanejado(soltos, v); if (ex && ex.data.ytId && v.estado !== "publico" && v.estado !== "agendado") ex = null; }
    if (!ex) {
      if (v.estado !== "agendado") continue; // no ar sem roteiro: a sincronização completa cria com as métricas
      const q = quandoPosta(v.agendadoPara!);
      await admin.from("kgd_roteiros_itens").upsert({ id: "yt" + id, data: { fase: "producao", etapa: 5, canal, titulo: v.titulo, tituloYT: v.titulo, dataPost: q.diaPost, horaPost: q.hora, agendadoPara: v.agendadoPara, ytEstado: "agendado", ytId: id, aprovacao: "aprovado", criado: Date.now(), criadoPor: "YouTube" } });
      mudou.push({ id: "yt" + id, titulo: v.titulo, estado: v.estado, novo: true }); continue;
    }
    if (soltos.includes(ex)) soltos.splice(soltos.indexOf(ex), 1);
    // vídeo antigo que já estava como postado não precisa de nada
    if (v.estado === "publico" && ex.data.ytId === id && (+ex.data.etapa || 0) >= 6 && ex.data.publicadoEm === v.pub && ex.data.ytEstado === "publico") continue;
    const m = v.estado === "publico" ? mudancaPublico(id, v, ex.data) : mudancaNaoPublico(id, v, ex.data);
    if (!m) continue;
    await gravar(ex.id, m.campos, m.tirar); Object.assign(ex.data, m.campos);
    mudou.push({ id: ex.id, titulo: ex.data.titulo, de: ex.data.etapa, estado: v.estado, campos: Object.keys(m.campos) });
  }
  return { canal, conferidos: ids.length, mudou };
}

async function sincronizar(canal: string, refresh: string) {
  const at = await token(refresh);
  const lido = await lerVideos(at, 2); const vids = lido.vids;
  await conferirEstados(canal, at, lido); // agendado e não listado ficam fora das métricas
  let ids = lido.ids.filter((id) => vids[id]?.estado === "publico");
  ids = ids.filter((id) => vids[id] && vids[id].dur > 70); // ignora Shorts
  if (!ids.length) return { canal, videos: 0 };
  // métricas por vídeo (tenta com CTR e receita; se a conta não liberar, tenta sem)
  const fim = hojeSP();
  const tentativas = [
    "views,estimatedRevenue,averageViewPercentage",
    "views,averageViewPercentage",
  ];
  let met: Record<string, Record<string, number>> = {}; let avisos: string[] = [];
  for (const m of tentativas) {
    try {
      const r = await report(at, { startDate: "2015-01-01", endDate: fim, metrics: m, dimensions: "video", filters: "video==" + ids.join(","), sort: "-views", maxResults: "200" });
      met = Object.fromEntries(linhas(r).map((l) => [l.video as string, l as Record<string, number>]));
      avisos = m !== tentativas[0] ? ["Receita não veio pela API (falta permissão de receita?)"] : [];
      break;
    } catch (e) { avisos = [String((e as Error).message)]; }
  }
  try {
    const r = await report(at, { startDate: addD(fim, -120), endDate: fim, metrics: "videoThumbnailImpressions,videoThumbnailImpressionsClickRate", dimensions: "video", filters: "video==" + ids.slice(0, 200).join(","), sort: "-videoThumbnailImpressions", maxResults: "200" });
    for (const l of linhas(r)) { const id = l.video as string; met[id] = { ...(met[id] || {}), ...(l as Record<string, number>) }; }
  } catch (_) { /* a API não entrega CTR por vídeo nessa conta: fica o CTR do CSV do Studio */ }
  const KEY = Deno.env.get("YOUTUBE_API_KEY") || "";
  // itens existentes do canal
  const { data: itens } = await admin.from("kgd_roteiros_itens").select("id,data").eq("data->>canal", canal);
  const porYt: Record<string, { id: string; data: Record<string, unknown> }> = {};
  for (const r of itens || []) { const y = (r.data as Record<string, unknown>).ytId as string; if (y) porYt[y] = r as never; }
  let novos = 0, atual = 0; const finLinhas: Record<string, unknown>[] = [];
  for (const id of ids) {
    const v = vids[id]; const m = met[id] || {}; const { dia, hora } = spLocal(v.pub);
    const { diaPost } = quandoPosta(v.pub);
    const idade = Math.round((Date.parse(fim) - Date.parse(dia)) / 864e5);
    const ex = porYt[id]; // a conferência de estado já juntou o vídeo ao roteiro planejado
    const antes = ((ex?.data?.metricas) || {}) as Record<string, unknown>;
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
    if (idade <= 21 && comVelho && KEY) {
      try {
        if (!KEY) throw new Error("sem chave");
        const rc = await fetch(`https://www.googleapis.com/youtube/v3/commentThreads?part=snippet,replies&order=relevance&maxResults=100&textFormat=plainText&videoId=${id}&key=${KEY}`); const c = await rc.json(); if (!rc.ok) throw new Error(c?.error?.message || "comentários");
        comentarios = (c.items || []).map((x: any) => ({ t: String(x.snippet.topLevelComment.snippet.textDisplay || '').slice(0, 400), l: +x.snippet.topLevelComment.snippet.likeCount || 0, r: +x.snippet.totalReplyCount || 0, ...(respostas(x).length ? { rp: respostas(x) } : {}) }))
          .sort((a: any, b: any) => (b.l + b.r * 6) - (a.l + a.r * 6)).slice(0, 40);
      } catch (_) { /* comentários desativados */ }
    }
    const itemId = ex ? ex.id : "yt" + id;
    if (fin) finLinhas.push({ chave: "v:" + itemId, tipo: "video", canal, ref: itemId, dia: diaPost, rev: fin.rev, rpm: fin.rpm, atualizado: new Date().toISOString() });
    if (ex) {
      const m2 = mudancaPublico(id, v, ex.data) || { campos: {}, tirar: [] };
      await gravar(ex.id, { ...m2.campos, metricas: nm, ...(comentarios ? { comentarios, comentariosEm: new Date().toISOString() } : {}) }, m2.tirar); atual++;
    } else if (idade <= 120) {
      await admin.from("kgd_roteiros_itens").upsert({ id: "yt" + id, data: { fase: "producao", etapa: 6, canal, titulo: v.titulo, dataPost: diaPost, horaPost: hora, publicadoEm: v.pub, ytId: id, ytEstado: "publico", metricas: nm, aprovacao: "aprovado", criado: Date.now(), criadoPor: "YouTube", ...(comentarios ? { comentarios, comentariosEm: new Date().toISOString() } : {}) } }); novos++;
    }
  }
  // views e receita do canal por dia (últimos 90 dias) para o relatório da semana
  try {
    let r: Record<string, unknown>[] = [];
    try { r = linhas(await report(at, { startDate: addD(fim, -90), endDate: fim, metrics: "views,estimatedRevenue", dimensions: "day" })); }
    catch (_) { r = linhas(await report(at, { startDate: addD(fim, -90), endDate: fim, metrics: "views", dimensions: "day" })); }
    for (const l of r) finLinhas.push({ chave: `d:${canal}:${l.day}`, tipo: "dia", canal, dia: l.day, views: +(l.views as number) || 0, rev: l.estimatedRevenue != null ? Math.round(+(l.estimatedRevenue as number) * 100) / 100 : null, extra: null, atualizado: new Date().toISOString() });
    // dias que o Analytics ainda não fechou (atrasa ~2-3 dias): estima pelo contador de views do canal, que é em tempo real
    const fechado = r.length ? String(r[r.length - 1].day) : "";
    if (fechado && fechado < addD(fim, -1)) {
      const st = await g("https://www.googleapis.com/youtube/v3/channels?part=statistics&mine=true", at);
      const agora = +(st.items?.[0]?.statistics?.viewCount || 0);
      const vida = linhas(await report(at, { startDate: "2015-01-01", endDate: fechado, metrics: "views" }));
      const ate = vida[0] ? +(vida[0].views as number) : 0;
      const fimFechado = Date.parse(addD(fechado, 1) + "T00:00:00-03:00"); const horas = (Date.now() - fimFechado) / 3600e3;
      const gap = agora - ate;
      const media7 = r.slice(-7).reduce((a, l) => a + (+(l.views as number) || 0), 0) / Math.max(1, Math.min(7, r.length));
      const porHora = gap / Math.max(1, horas);
      // só usa se fizer sentido perto da média real da última semana (o contador público e o Analytics às vezes não batem)
      if (agora && ate && gap > 0 && horas > 24 && porHora * 24 > media7 * 0.25 && porHora * 24 < media7 * 4) {
        for (let d = addD(fechado, 1); d < fim; d = addD(d, 1)) finLinhas.push({ chave: `d:${canal}:${d}`, tipo: "dia", canal, dia: d, views: Math.round(porHora * 24), rev: null, extra: { estimado: true, base: "contador do canal", em: new Date().toISOString() }, atualizado: new Date().toISOString() });
      }
    }
  } catch (_) { avisos.push("Views diárias do canal não vieram"); }
  for (let k = 0; k < finLinhas.length; k += 200) await admin.from("kgd_roteiros_financeiro").upsert(finLinhas.slice(k, k + 200));
  return { canal, videos: ids.length, atualizados: atual, novos, avisos };
}

// ---------- garimpo de comentários: nossos vídeos, concorrentes faceless e autoridades ----------
// Usa YOUTUBE_API_KEY (chave simples do Google, só leitura de dados públicos) ou, se não houver, o acesso de um canal conectado.
async function garimparComentarios(forcar = false) {
  const KEY = Deno.env.get("YOUTUBE_API_KEY") || "";
  const at = "";
  if (!KEY) throw new Error("Falta a chave YOUTUBE_API_KEY nos segredos do Supabase (comentários públicos só vêm com ela).");
  const pegar = async (url: string) => {
    const r = await fetch(url + (KEY ? "&key=" + KEY : ""), { headers: at ? { Authorization: "Bearer " + at } : {} });
    const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || "Erro " + r.status); return j;
  };
  const desde = new Date(Date.now() - 7 * 864e5).toISOString();
  const { data: vids0 } = await admin.from("kgd_editorial_radar_videos").select("video_id,owner_id,data").gte("data->>published_at", desde).limit(1000);
  const { data: proprios } = await admin.from("kgd_roteiros_nicho_videos").select("video_id,channel_id,canal,kind,titulo,publicado,views,observado").gte("publicado", desde).limit(1000);
  const vids = [...(vids0 || []), ...(proprios || []).map((p: any) => ({ video_id: p.video_id, owner_id: "proprio", kind: p.kind, data: { channel_id: p.channel_id, channel_title: p.canal, title: p.titulo, published_at: p.publicado, views: p.views, observed_at: p.observado } }))];
  const { data: kinds } = await admin.from("kgd_editorial_channel_kinds").select("owner_id,channel_id,kind");
  const kindDe: Record<string, string> = {}; (kinds || []).forEach((k: any) => { kindDe[k.owner_id + "|" + k.channel_id] = k.kind; });
  const nossos = /daily spill|crown wire|royal column|palace gazette/i;
  const REALEZA = /meghan|markle|harry|sussex|royal|king charles|charles|william|kate|catherine|archie|lilibet|palace|montecito|prince|princess|queen|camilla|andrew|fergie|doria|windsor|monarch/i;
  const cand = (vids || []).map((v: any) => {
    const d = v.data || {}; const h = Math.max(1, (Date.parse(d.observed_at || new Date().toISOString()) - Date.parse(d.published_at)) / 3600e3);
    return { id: v.video_id, canal: d.channel_title || "", titulo: d.title || "", views: +d.views || 0, pub: d.published_at, vph: (+d.views || 0) / h, kind: v.kind || kindDe[v.owner_id + "|" + d.channel_id] || "" };
  }).filter((v: any) => v.id && !nossos.test(v.canal) && REALEZA.test(v.titulo)); // só vídeos sobre a realeza (autoridades também falam de crime, política, esporte)
  const uniq: Record<string, any> = {}; cand.forEach((v: any) => { if (!uniq[v.id] || uniq[v.id].vph < v.vph) uniq[v.id] = v; });
  const todos = Object.values(uniq).sort((a: any, b: any) => b.vph - a.vph);
  const alvo = [...todos.filter((v: any) => v.kind !== "authority").slice(0, 25).map((v: any) => ({ ...v, origem: "faceless" })), ...todos.filter((v: any) => v.kind === "authority").slice(0, 15).map((v: any) => ({ ...v, origem: "autoridade" }))];
  // nossos vídeos dos últimos 21 dias
  const { data: itens } = await admin.from("kgd_roteiros_itens").select("data").gte("data->>dataPost", new Date(Date.now() - 21 * 864e5).toISOString().slice(0, 10)).not("data->>ytId", "is", null);
  (itens || []).forEach((r: any) => alvo.push({ id: r.data.ytId, canal: r.data.canal, titulo: r.data.titulo, views: +(r.data.metricas?.viewsTotal || 0), pub: r.data.dataPost, origem: "nosso" }));
  const { data: ja } = await admin.from("kgd_roteiros_comentarios").select("video_id,coletado");
  const recente = new Set((ja || []).filter((x: any) => Date.now() - Date.parse(x.coletado) < 20 * 3600e3).map((x: any) => x.video_id));
  let n = 0, falhas = 0; let ultimoErro = "";
  for (const v of alvo) {
    if (!forcar && recente.has(v.id)) continue;
    try {
      const c = await pegar(`https://www.googleapis.com/youtube/v3/commentThreads?part=snippet,replies&order=relevance&maxResults=100&textFormat=plainText&videoId=${v.id}`);
      const coms = (c.items || []).map((x: any) => ({ t: String(x.snippet.topLevelComment.snippet.textDisplay || "").slice(0, 400), l: +x.snippet.topLevelComment.snippet.likeCount || 0, r: +x.snippet.totalReplyCount || 0, ...(respostas(x).length ? { rp: respostas(x) } : {}) }))
        .sort((a: any, b: any) => (b.l + b.r * 6) - (a.l + a.r * 6)).slice(0, 60);
      await admin.from("kgd_roteiros_comentarios").upsert({ video_id: v.id, canal_nome: v.canal, origem: v.origem, titulo: v.titulo, views: v.views, publicado: v.pub || null, comentarios: coms, coletado: new Date().toISOString() });
      n++;
    } catch (e) { falhas++; ultimoErro = (e as Error).message; }
  }
  return { coletados: n, falhas, alvo: alvo.length, erro: falhas && !n ? ultimoErro : undefined };
}

// ---------- nicho próprio: vídeos recentes dos canais de autoridade e faceless (chave pública do YouTube) ----------
// O radar do KGD Cloud parou de ser alimentado; a Central passa a buscar sozinha. Custa ~130 unidades da cota diária (10 mil).
async function atualizarNicho(forcar: boolean) {
  const KEY = Deno.env.get("YOUTUBE_API_KEY") || "";
  if (!KEY) throw new Error("Falta a chave YOUTUBE_API_KEY nos segredos do Supabase.");
  const { data: ult } = await admin.from("kgd_roteiros_nicho_videos").select("observado").order("observado", { ascending: false }).limit(1);
  const idade = ult && ult[0] ? Date.now() - Date.parse(ult[0].observado) : Infinity;
  if (!forcar && idade < 90 * 60e3) return { pulado: true, atualizado: ult![0].observado };
  const pegar = async (u: string) => { const r = await fetch(u + "&key=" + KEY); const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || "Erro " + r.status); return j; };
  const { data: kinds } = await admin.from("kgd_editorial_channel_kinds").select("channel_id,kind,label").in("kind", ["authority", "faceless"]);
  const canais: Record<string, { kind: string; label: string }> = {};
  (kinds || []).forEach((k: any) => { if (/^UC[\w-]{22}$/.test(k.channel_id) && !canais[k.channel_id]) canais[k.channel_id] = { kind: k.kind, label: k.label }; });
  const desde = Date.now() - 10 * 864e5; const ids: string[] = []; let falhas = 0; let ultimoErro = "";
  const lista = Object.keys(canais);
  for (let i = 0; i < lista.length; i += 10) {
    await Promise.all(lista.slice(i, i + 10).map(async (cid) => {
      try {
        const j = await pegar(`https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&maxResults=8&playlistId=UU${cid.slice(2)}`);
        (j.items || []).forEach((x: any) => { const p = Date.parse(x.contentDetails?.videoPublishedAt || ""); if (p > desde) ids.push(x.contentDetails.videoId); });
      } catch (e) { falhas++; ultimoErro = (e as Error).message; }
    }));
  }
  const { data: antes } = await admin.from("kgd_roteiros_nicho_videos").select("video_id,views,observado").in("video_id", ids.length ? ids : ["-"]);
  const ant: Record<string, any> = {}; (antes || []).forEach((a: any) => { ant[a.video_id] = a; });
  const linhas: any[] = []; const agora = new Date().toISOString();
  for (let i = 0; i < ids.length; i += 50) {
    try {
      const j = await pegar(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,contentDetails&id=${ids.slice(i, i + 50).join(",")}`);
      for (const v of j.items || []) {
        const dur = String(v.contentDetails?.duration || ""); const m = dur.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/) || [];
        const seg = (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
        if (seg && seg < 180) continue; // tira Shorts e cortes
        const a = ant[v.id]; const ch = canais[v.snippet.channelId] || { kind: "", label: "" };
        linhas.push({ video_id: v.id, channel_id: v.snippet.channelId, canal: v.snippet.channelTitle || ch.label, kind: ch.kind, titulo: String(v.snippet.title || "").slice(0, 300),
          publicado: v.snippet.publishedAt, views: +v.statistics?.viewCount || 0, views_ant: a ? a.views : null, obs_ant: a ? a.observado : null, observado: agora });
      }
    } catch (e) { falhas++; ultimoErro = (e as Error).message; }
  }
  for (let k = 0; k < linhas.length; k += 200) await admin.from("kgd_roteiros_nicho_videos").upsert(linhas.slice(k, k + 200));
  await admin.from("kgd_roteiros_nicho_videos").delete().lt("publicado", new Date(Date.now() - 30 * 864e5).toISOString());
  if (!linhas.length && falhas) throw new Error(ultimoErro);
  return { canais: lista.length, videos: linhas.length, falhas, atualizado: agora };
}

// ---------- Reddit: posts que mais geraram discussão hoje nos fóruns da realeza (dados públicos) ----------
const SUBS = ['SaintMeghanMarkle', 'RoyalsGossip', 'RoyalFamily', 'thesussexes', 'HarryandMeghan', 'royalfamilygossip'];
async function atualizarReddit(forcar: boolean) {
  const { data: ja } = await admin.from('kgd_roteiros_docs').select('data').eq('path', 'ia/reddit').maybeSingle();
  if (!forcar && ja?.data?.em && Date.now() - ja.data.em < 30 * 60e3) return { pulado: true, n: (ja.data.posts || []).length };
  const posts: any[] = []; const falhas: string[] = [];
  for (const sub of SUBS) {
    for (const t of ['day', 'week']) {
      try {
        const r = await fetch(`https://www.reddit.com/r/${sub}/top.json?t=${t}&limit=25&raw_json=1`, { headers: { 'User-Agent': 'web:central-de-roteiros:1.0 (by /u/kgd_central)' } });
        if (!r.ok) { /* o JSON costuma ser bloqueado para servidores: tenta o feed RSS público */
          const rr = await fetch(`https://www.reddit.com/r/${sub}/top/.rss?t=${t}&limit=25`, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; central-de-roteiros/1.0)' } });
          if (!rr.ok) { falhas.push(`${sub}:${r.status}/${rr.status}`); break; }
          const xml = await rr.text(); const ents = xml.split('<entry>').slice(1);
          const tira = (x: string, tag: string) => { const m = x.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`)); return m ? m[1] : ''; };
          const limpa = (x: string) => x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          ents.forEach((e, k) => { const link = (e.match(/<link href="([^"]+)"/) || [])[1] || ''; posts.push({ sub, id: link || sub + k, titulo: limpa(tira(e, 'title')).slice(0, 300), texto: limpa(tira(e, 'content')).slice(0, 400), score: 25 - k, coms: 0, url: link, criado: Date.parse(tira(e, 'updated')) || 0, periodo: t }); });
          break;
        }
        const j = await r.json();
        for (const c of j?.data?.children || []) { const d = c.data || {}; if (d.stickied || d.over_18) continue;
          posts.push({ sub, id: d.id, titulo: String(d.title || '').slice(0, 300), texto: String(d.selftext || '').slice(0, 400), score: d.score || 0, coms: d.num_comments || 0, url: 'https://www.reddit.com' + (d.permalink || ''), criado: (d.created_utc || 0) * 1000, periodo: t }); }
        if (t === 'day' && posts.filter((p) => p.sub === sub).length >= 8) break;
      } catch (e) { falhas.push(`${sub}:${(e as Error).message}`); break; }
    }
  }
  const uniq: Record<string, any> = {}; posts.forEach((p) => { if (!uniq[p.id]) uniq[p.id] = p; });
  const lista = Object.values(uniq).sort((a: any, b: any) => (b.coms * 3 + b.score) - (a.coms * 3 + a.score)).slice(0, 80);
  await admin.from('kgd_roteiros_docs').upsert({ path: 'ia/reddit', data: { em: Date.now(), posts: lista.length ? lista : (ja?.data?.posts || []), falhas } });
  return { n: lista.length, falhas };
}

// ---------- recursos do roteiro: vídeos REAIS de autoridades (canais com rosto da lista), pela busca oficial do YouTube ----------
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
  const ids = Object.keys(achados).slice(0, 50); const out: any[] = [];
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
  const url = new URL(req.url);
  // retorno do Google
  if (req.method === "GET" && (url.searchParams.get("code") || url.searchParams.get("error"))) {
    const volta = (msg: string) => Response.redirect(CENTRAL + "#metricas?yt=" + encodeURIComponent(msg), 302);
    const st = await conferir(url.searchParams.get("state") || "").catch(() => null);
    if (!st) return volta("O link de conexão expirou. Tente de novo.");
    if (url.searchParams.get("error")) return volta("Conexão cancelada.");
    const j = await trocarCodigo(url.searchParams.get("code")!, REDIRECT);
    if (!j.refresh_token) return volta("O Google não devolveu a permissão permanente. Tente de novo.");
    let cid = "", titulo = "";
    try { const ch = await g("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", j.access_token); cid = ch.items?.[0]?.id || ""; titulo = ch.items?.[0]?.snippet?.title || ""; } catch (_) { /* segue */ }
    await admin.from("kgd_roteiros_youtube").upsert({ canal: st.canal, channel_id: cid, channel_title: titulo, refresh_token: j.refresh_token, conectado_por: st.uid, conectado_em: new Date().toISOString(), erro: null });
    return volta("ok:" + st.canal + ":" + titulo);
  }
  if (req.method !== "POST") return json({ erro: "Método não aceito." }, 405);
  const corpo0 = await req.clone().json().catch(() => ({}));
  if (corpo0.acao === "reddit") { /* dados públicos, com cache de 30 min: não precisa de login */
    try { return json(await atualizarReddit(!!corpo0.forcar)); } catch (e) { return json({ erro: (e as Error).message }, 400); }
  }
  if (corpo0.acao === "estados") { /* o relógio do banco chama a cada 15 min, com a chave interna */
    const chave = req.headers.get("x-kgd-interno") || "";
    const { data: cfg } = await admin.from("kgd_bot_config").select("chave_interna").limit(1).maybeSingle();
    if (!chave || !cfg?.chave_interna || chave !== cfg.chave_interna) return json({ erro: "Não autorizado." }, 401);
    const { data } = await admin.from("kgd_roteiros_youtube").select("canal,refresh_token"); const res = [];
    for (const c of data || []) { try { res.push(await conferirEstados(c.canal, await token(c.refresh_token))); } catch (e) { res.push({ canal: c.canal, erro: (e as Error).message }); } }
    return json({ resultados: res });
  }
  const eu = await quem(req);
  if (!eu) return json({ erro: "Entre com uma conta da equipe." }, 401);
  const body = await req.json().catch(() => ({}));
  const acao = body.acao || "status";
  if (acao === "garimpar_comentarios") {
    try { return json(await garimparComentarios(!!body.forcar)); } catch (e) { return json({ erro: (e as Error).message }, 400); }
  }
  if (acao === "recursos") {
    try { return json(await buscarRecursos(Array.isArray(body.buscas) ? body.buscas.map(String) : [], +body.meses || 24)); } catch (e) { return json({ erro: (e as Error).message }, 400); }
  }
  if (acao === "nicho") {
    try { return json(await atualizarNicho(!!body.forcar)); } catch (e) { return json({ erro: (e as Error).message }, 400); }
  }
  if (acao === "status") {
    const { data } = await admin.from("kgd_roteiros_youtube").select("canal,channel_title,ultimo_sync,erro,conectado_em");
    return json({ configurado, comentarios: !!Deno.env.get("YOUTUBE_API_KEY"), canais: data || [] });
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
