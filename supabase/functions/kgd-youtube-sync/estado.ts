// Estado real de cada vídeo no YouTube: subido não é postado.
// publico = no ar · agendado = privado com data marcada · nao_listado / privado = subiu, mas ninguém publicou.
export type Estado = "publico" | "agendado" | "nao_listado" | "privado";
export type Video = { titulo: string; pub: string; dur: number; views: number; estado: Estado; agendadoPara: string | null };
type Dados = Record<string, any>;

export const addD = (d: string, n: number) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export function spLocal(iso: string) { const d = new Date(new Date(iso).getTime() - 3 * 3600e3).toISOString(); return { dia: d.slice(0, 10), hora: d.slice(11, 16) }; }
// madrugada (antes das 6h) conta para o dia anterior: é a postagem daquele dia que atrasou
export function quandoPosta(iso: string) { const { dia, hora } = spLocal(iso); return { dia, hora, diaPost: hora < "06:00" ? addD(dia, -1) : dia }; }

export function estadoDe(status: Dados | undefined): { estado: Estado; agendadoPara: string | null } {
  const p = status?.privacyStatus;
  if (p === "public" || !p) return { estado: "publico", agendadoPara: null };
  if (p === "private" && status?.publishAt) return { estado: "agendado", agendadoPara: status.publishAt };
  return { estado: p === "unlisted" ? "nao_listado" : "privado", agendadoPara: null };
}
// vídeo que já esteve no ar e foi escondido depois continua no histórico como postado
export const jaFoiPublico = (d: Dados) => d.ytEstado === "publico" || !!d.ytFoiPublico || (!d.ytEstado && +(d.metricas?.viewsTotal || 0) >= 100);

// o que muda no roteiro quando o vídeo dele ainda NÃO está no ar (null = nada a gravar)
export function mudancaNaoPublico(id: string, v: Video, d: Dados, agora = Date.now()): { campos: Dados; tirar: string[] } | null {
  const campos: Dados = { ytId: id, tituloYT: v.titulo, ytEstado: v.estado }; const tirar: string[] = [];
  if (jaFoiPublico(d)) campos.ytFoiPublico = true;
  else {
    tirar.push("publicadoEm");
    const etapa = +d.etapa || 0;
    if (v.estado === "agendado") {
      const q = quandoPosta(v.agendadoPara!);
      campos.agendadoPara = v.agendadoPara; campos.horaPost = q.hora;
      if (!d.dataPostFixa) campos.dataPost = q.diaPost;
      if (d.fase === "producao" && etapa !== 5) campos.etapa = 5;
    } else {
      tirar.push("agendadoPara");
      // só volta de etapa o que é recente; vídeo antigo não listado (ex.: recurso ao YouTube) fica onde está
      if (d.fase === "producao" && etapa >= 5 && agora - Date.parse(v.pub) < 14 * 864e5) campos.etapa = 4;
    }
  }
  return difere(d, campos, tirar);
}
// quando o vídeo entra no ar
export function mudancaPublico(id: string, v: Video, d: Dados): { campos: Dados; tirar: string[] } | null {
  const q = quandoPosta(v.pub);
  const campos: Dados = { ytId: id, tituloYT: v.titulo, ytEstado: "publico", publicadoEm: v.pub, horaPost: q.hora };
  if (!d.dataPostFixa) campos.dataPost = q.diaPost;
  if (d.fase === "producao" && (+d.etapa || 0) < 6) campos.etapa = 6;
  return difere(d, campos, ["agendadoPara"]);
}
function difere(d: Dados, campos: Dados, tirar: string[]) {
  const c = Object.fromEntries(Object.entries(campos).filter(([k, x]) => d[k] !== x)); const t = tirar.filter((k) => k in d);
  return Object.keys(c).length || t.length ? { campos: c, tirar: t } : null;
}

const nt = (t: unknown) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
type Item = { id: string; data: Dados };
// mesmo título: igual, ou os 40 primeiros caracteres iguais em títulos longos
const mesmoTitulo = (x: unknown, y: unknown) => { const a = nt(x), b = nt(y); return a.length >= 12 && (a === b || (a.length >= 40 && b.length >= 40 && a.slice(0, 40) === b.slice(0, 40))); };
// vídeo que foi ao ar com outro link: o dono é o roteiro de mesmo título, mesmo que já tenha um arquivo que não foi ao ar
export function donoPeloTitulo(itens: Item[], id: string, v: Video): Item | null {
  if (v.estado !== "publico") return null;
  return itens.find((r) => r.data.fase === "producao" && r.data.ytId && r.data.ytId !== id && !jaFoiPublico(r.data) && mesmoTitulo(r.data.titulo, v.titulo)) || null;
}
// roteiro ainda com o editor não pode ser o vídeo que já subiu
const comEditor = (d: Dados) => ["entregue", "producao", "pausado", "problema"].includes(d.edicao?.status);
// acha o roteiro planejado para um vídeo que ainda não tem dono na Central
export function acharPlanejado(planejados: Item[], v: Video): Item | null {
  const dia = quandoPosta(v.agendadoPara || v.pub).diaPost;
  const r = planejados.find((r) => mesmoTitulo(r.data.titulo, v.titulo) && (!r.data.dataPost || Math.abs(Date.parse(r.data.dataPost) - Date.parse(dia)) <= 3 * 864e5));
  if (r) return r;
  // título diferente: se só existe um vídeo planejado para esse canal nesse dia, é ele (só para quem está no ar ou agendado)
  if (v.estado !== "publico" && v.estado !== "agendado") return null;
  const doDia = planejados.filter((r) => r.data.dataPost === dia && (+r.data.etapa || 0) >= 2 && !comEditor(r.data));
  return doDia.length === 1 ? doDia[0] : null;
}
