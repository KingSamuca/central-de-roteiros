// Telas do bot: só montam mensagens, não acessam rede nem banco.
// Usa o formato novo do Discord (Components V2): painel, foto, separadores e arquivo na mesma mensagem.
export const V2 = 32768, SILENCIO = 4096, PRIVADA = 64;
export const NOMES: Record<string, string> = { TDS: 'The Daily Spill', TCW: 'The Crown Wire' };
export const MOTIVOS: [string, string][] = [['Falta recurso', '🎞️'], ['Erro no roteiro', '📝'], ['Problema no áudio', '🔊'], ['Outro motivo', '💬']];
export const ST: Record<string, [string, string, number, number]> = { // emoji, texto, cor, passo da barra
  entregue: ['📨', 'Aguardando iniciar', 0x80848e, 1], producao: ['🎬', 'Em produção', 0x8b5cf6, 2],
  pausado: ['⏸️', 'Pausado', 0xf0b232, 2], problema: ['⚠️', 'Com problema', 0xda373c, 2],
  upload: ['📦', 'Editado, falta o upload', 0x5865f2, 3], hd: ['💾', 'No HD externo, falta subir', 0x0ea5e9, 3], nao_listado: ['🔒', 'Não listado, falta a capa', 0xeb459e, 4],
  agendado: ['📅', 'Agendado', 0x23a55a, 5], publicado: ['🚀', 'Publicado', 0x23a55a, 5],
};
import { ehParte, paragrafos, word } from './word.ts';
type E = any; type Arq = { nome: string; texto?: string; dados?: Uint8Array };
export const nome = (e: E) => `${e.canal} ${e.numero}${e.teste ? ' (teste)' : ''}`;
export const quando = (d: string | number, f = 't') => `<t:${Math.floor((typeof d === 'number' ? d : Date.parse(d)) / 1000)}:${f}>`;
export const dura = (s: number) => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`; };
const bloco = (s: string) => '```\n' + s.replaceAll('```', "'''") + '\n```';
const corta = (s: string, n: number) => s.length > n ? s.slice(0, n - 1) + '…' : s;
// Texto digitado por pessoas não pode virar formatação nem menção.
const limpo = (s: string) => s.replace(/[\\*_~`|>#\[\]]/g, '\\$&').replace(/@/g, '@\u200b').replace(/</g, '‹');

const texto = (content: string) => ({ type: 10, content });
const risco = (spacing = 1) => ({ type: 14, divider: true, spacing });
const linha = (...components: any[]) => ({ type: 1, components });
export const botao = (acao: string, id: string, emoji: string, label: string, style = 2) => ({ type: 2, style, label, emoji: { name: emoji }, custom_id: `${acao}:${id}` });
const abre = (url: string, emoji: string, label: string) => ({ type: 2, style: 5, label, emoji: { name: emoji }, url });
const topo = (t: string, foto?: string) => foto ? { type: 9, components: [texto(t)], accessory: { type: 11, media: { url: foto }, description: 'Mini KGD' } } : texto(t);
const painel = (cor: number, components: any[]) => ({ type: 17, accent_color: cor, components });
const barra = (e: E) => { const p = ST[e.status][3]; return `${'▰'.repeat(p)}${'▱'.repeat(5 - p)}  ${p}/5`; };

// Link curto e legível: YouTube vira youtu.be/ID; nos sites saem https, www e rastreio.
export function encurta(url: string): string {
  try {
    const u = new URL(/^https?:\/\//i.test(url.trim()) ? url.trim() : 'https://' + url.trim());
    const h = u.hostname.replace(/^(www|m)\./, '');
    if (h === 'youtu.be') return 'youtu.be/' + u.pathname.split('/')[1];
    if (h === 'youtube.com') {
      const id = u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]+)/)?.[1];
      if (id) return 'youtu.be/' + id;
    }
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|igsh|si$|ref$)/i.test(k)) u.searchParams.delete(k);
    return (h + u.pathname.replace(/\/$/, '') + u.search).trim();
  } catch { return ''; }
}
export function creditos(links: string[]): string {
  const l = [...new Set(links.map(encurta).filter(Boolean))];
  return l.length ? `Credits and sources used in this video:\n\n${l.join('\n')}\n\nThank you to all the creators and sources featured here.` : '';
}
export function idYoutube(s: string): string | null {
  const m = s.trim().match(/^(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|live\/)|youtu\.be\/|studio\.youtube\.com\/video\/)([\w-]{11})(?![\w-])/);
  return m ? m[1] : null;
}

// Links dos recursos do roteiro da Central: os escolhidos na pesquisa; senão as fontes; senão os que estão no texto.
export function linksDoItem(d: any): string[] {
  const acha = (x: any) => (JSON.stringify(x ?? '').match(/https?:\/\/[^\s"'\\<>)\]]+/g) || []);
  const pesquisa = (Array.isArray(d.rec2) ? d.rec2 : []).map((r: any) => String(r?.url || '')).filter(Boolean);
  const l = pesquisa.length ? pesquisa : acha(d.fontes).length ? acha(d.fontes) : acha(d.roteiro);
  const visto = new Set<string>(); return l.filter((u: string) => { const k = encurta(u); if (!k || visto.has(k)) return false; visto.add(k); return true; });
}
// Arquivo do editor no padrão dos Google Docs da equipe: título, links e roteiro, sem as marcas internas do modelo.
export function montaRoteiro(titulo: string, links: string[], roteiro: string): string {
  const linhas = roteiro.replace(/\r/g, '').split('\n').filter((l) => !/^\s*\[?\s*(modelo utilizado\b.*|voiceover)\s*:?\s*\]?\s*$/i.test(l));
  // O nome de cada parte fica sempre igual: uma linha vazia antes e nenhuma depois.
  const junta = linhas.filter((l, i) => l.trim() || !ehParte(linhas.slice(0, i).reverse().find((x) => x.trim()) || '')).join('\n');
  const corpo = paragrafos(junta).replace(/\n{3,}/g, '\n\n').trim();
  const temTitulo = corpo.startsWith(titulo.trim()); const faltam = links.filter((u) => !corpo.includes(u) && !corpo.includes(encurta(u).replace('youtu.be/', 'watch?v=')));
  if (temTitulo) return faltam.length ? corpo.replace(titulo.trim(), () => titulo.trim() + '\n\n' + faltam.join('\n')) : corpo;
  return [titulo.trim(), faltam.join('\n'), corpo].filter(Boolean).join('\n\n');
}

const temRoteiro = (e: E) => !!e.iniciado_em && ['producao', 'pausado', 'problema', 'upload'].includes(e.status);
export function anexos(e: E): Arq[] {
  const a: Arq[] = [];
  if (temRoteiro(e)) a.push({ nome: `${e.canal}_${e.numero}_roteiro.docx`, dados: word(e.roteiro) }); // Word: o Auto Editor só lê .docx
  // Tudo do upload em um arquivo: serve no celular e quando o texto não cabe na mensagem.
  if (e.status === 'upload' || e.status === 'hd') a.push({ nome: `${e.canal}_${e.numero}_upload.txt`, texto: `\ufeffTÍTULO\n\n${e.titulo}\n\n\nDESCRIÇÃO\n\n${e.descricao || '(não preenchida)'}\n\n\nCOMENTÁRIO COM OS CRÉDITOS\n\n${creditos(e.creditos) || '(sem links)'}\n` });
  return a;
}

// Cartão do editor, no privado.
export function cartao(e: E, o: { foto?: string; recado?: string; escolhendo?: boolean } = {}) {
  const [em, tx, cor] = ST[e.status]; const c: any[] = [];
  c.push(topo(`### ${nome(e)}\n**${limpo(corta(e.titulo, 200))}**\n${em} ${tx}\n${barra(e)}`, o.foto), risco());
  const info = [`📺 ${NOMES[e.canal] || e.canal}`];
  if (e.entrega_em && ST[e.status][3] < 5) info.push(`⏰ Entrega ${quando(e.entrega_em, 'f')} (${quando(e.entrega_em, 'R')})`);
  // O Discord atualiza "há X minutos" sozinho: vira um cronômetro que já desconta as pausas.
  if (e.status === 'producao') info.push(`⏱️ Produzindo ${quando(Date.parse(e.correndo_desde) - e.segundos * 1000, 'R')}`);
  if (e.status === 'pausado' || e.status === 'problema') info.push(`⏱️ Tempo parado em ${dura(e.segundos)}`);
  if (ST[e.status][3] > 2) info.push(`⏱️ Produzido em **${dura(e.segundos)}**`);
  if (e.status === 'problema') info.push(`⚠️ **${e.motivo}**. A equipe foi avisada.`);
  c.push(texto(info.join('\n')));
  if (e.observacoes && ST[e.status][3] < 3) c.push(texto(`**Observações**\n${limpo(corta(e.observacoes, 900))}`));
  if (e.status === 'hd') c.push(texto('💾 O vídeo está guardado no HD externo. Quando subir pelo Mac, clique em **Já subi, enviar link**.'));
  if (e.status === 'upload' || e.status === 'hd') {
    const cr = creditos(e.creditos);
    c.push(risco(), texto(`Suba como **não listado** e copie na ordem:\n**1. Título**\n${bloco(e.titulo)}`));
    c.push(texto(e.descricao ? `**2. Descrição**\n${e.descricao.length > 1500 ? 'Está no arquivo de upload, porque é longa.' : bloco(e.descricao)}` : '**2. Descrição**\nO roteirista não preencheu.'));
    c.push(texto(cr ? `**3. Comentário com os créditos (fixar)**\n${cr.length > 1000 ? 'Está no arquivo de upload, porque são muitos links.' : bloco(cr)}` : '**3. Créditos**\nEste roteiro não tem links de recursos.'));
  }
  if (!e.iniciado_em) c.push(texto('🔐 O roteiro é liberado quando você clicar em **Iniciar roteiro**.'));
  for (const a of anexos(e)) c.push({ type: 13, file: { url: `attachment://${a.nome}` } });
  let b: any[] = [];
  if (o.escolhendo) b = [linha({ type: 3, custom_id: `motivo:${e.id}`, placeholder: 'O que aconteceu?', options: MOTIVOS.map(([m, x]) => ({ label: m, value: m, emoji: { name: x } })) }), linha(botao('voltar', e.id, '↩️', 'Voltar'))];
  else if (e.status === 'entregue') b = [linha(botao('iniciar', e.id, '▶️', 'Iniciar roteiro', 3))];
  else if (e.status === 'producao') b = [linha(botao('concluir', e.id, '✅', 'Concluir', 3), botao('pausar', e.id, '⏸️', 'Pausar'), botao('problema', e.id, '⚠️', 'Problema', 4))];
  else if (e.status === 'pausado') b = [linha(botao('continuar', e.id, '▶️', 'Continuar', 3))];
  else if (e.status === 'upload') b = [linha(abre('https://studio.youtube.com', '📤', 'Abrir o Studio'), botao('link', e.id, '🔒', 'Já subi, enviar link', 1), botao('hd', e.id, '💾', 'Está no HD externo'))];
  else if (e.status === 'hd') b = [linha(abre('https://studio.youtube.com', '📤', 'Abrir o Studio'), botao('link', e.id, '🔒', 'Já subi, enviar link', 1))];
  else if (e.link) b = [linha(abre(e.link, '▶️', 'Ver o vídeo'))];
  if (b.length) c.push(risco(), ...b);
  return { flags: V2 | (o.recado ? 0 : SILENCIO), allowed_mentions: { parse: [], users: o.recado ? [e.editor] : [] }, components: [...(o.recado ? [texto(`<@${e.editor}> ${o.recado}`)] : []), painel(cor, c)] };
}

const PASSOS: Record<string, string> = { iniciar: '🎬 Começou a produzir', resolvido: '🔧 Problema resolvido', concluir: '✅ Edição concluída', hd: '💾 Guardado no HD externo', link: '🔒 Não listado no YouTube', ajuste: '✏️ Ajuste pedido', publicado: '🚀 Publicado', agendado: '📅 Agendado' };
export function historico(ev: any[], editor: string) {
  return ev.filter((x) => !['pausar', 'continuar'].includes(x.detalhe)).slice(-12).map((x) => `${quando(x.criado_em)} ${x.para === 'entregue' ? `📨 Entregue a ${editor}` : x.para === 'problema' ? `⚠️ ${x.detalhe}` : PASSOS[x.detalhe] || x.para}`).join('\n');
}
// Em teste a menção aparece escrita, mas ninguém recebe notificação (avisar = false).
export type Marcar = { cargo?: string | null; pessoas?: string[]; pedido?: string; avisar?: boolean };
// Aviso no canal da equipe: uma mensagem por roteiro, com o histórico dentro.
export function avisoEquipe(e: E, editor: string, ev: any[], frase: string, marcar: Marcar = {}, foto?: string) {
  const quem = marcar.cargo ? `<@&${marcar.cargo}>` : (marcar.pessoas || []).map((i) => `<@${i}>`).join(' ');
  const c: any[] = [topo(`### ${nome(e)}\n${frase}\n${barra(e)}`, foto), texto(`-# ${limpo(corta(e.titulo, 200))}`), risco(), texto(historico(ev, editor))];
  if (e.status === 'problema') c.push(risco(), linha(botao('resolvido', e.id, '🔧', 'Resolvido', 3)));
  if (e.status === 'hd') c.push(risco(), texto('**Falta:** subir o vídeo do HD pelo Mac, como não listado.'), linha(botao('link', e.id, '🔒', 'Já subi, enviar link', 1)));
  if (e.status === 'nao_listado') {
    const falta = ['capa', e.descricao ? '' : 'descrição', e.creditos.length ? '' : 'créditos'].filter(Boolean).join(', ');
    c.push(risco(), texto(`**Falta:** ${falta} e publicar ou agendar.`),
      linha(abre(`https://studio.youtube.com/video/${e.link.split('/').pop()}/edit`, '🖼️', 'Pôr a capa no Studio'), abre(e.link, '▶️', 'Ver')),
      linha(botao('publicado', e.id, '🚀', 'Publicado', 3), botao('agendado', e.id, '📅', 'Agendado', 1), botao('ajuste', e.id, '✏️', 'Pedir ajuste')));
  } else if (e.link && ST[e.status][3] === 5) c.push(linha(abre(e.link, '▶️', 'Ver o vídeo')));
  return { flags: V2, allowed_mentions: { parse: [], roles: marcar.avisar && marcar.cargo ? [marcar.cargo] : [], users: marcar.avisar && !marcar.cargo ? marcar.pessoas || [] : [] }, components: [...(quem ? [texto(`${quem} ${marcar.pedido || ''}`.trim())] : []), painel(ST[e.status][2], c)] };
}

const tempo = (e: E) => e.status === 'producao' ? `há ${dura(e.segundos + (Date.now() - Date.parse(e.correndo_desde)) / 1000)}` : e.iniciado_em ? dura(e.segundos) : `entregue ${quando(e.criado_em, 'R')}`;
// /painel e /meus: resposta que só quem pediu vê.
export function resumo(titulo: string, es: E[], nomes: Record<string, string>, medias: [string, number, number][], foto?: string) {
  const c: any[] = [topo(`### ${titulo}\n${es.length ? `${es.length} roteiro${es.length > 1 ? 's' : ''} em andamento` : 'Nenhum roteiro em andamento.'}`, foto)];
  for (const s of ['problema', 'producao', 'pausado', 'upload', 'hd', 'nao_listado', 'entregue']) {
    const g = es.filter((e) => e.status === s); if (!g.length) continue;
    c.push(risco(), texto(`${ST[s][0]} **${ST[s][1]}**\n` + g.slice(0, 6).map((e) => `**${nome(e)}** · ${nomes[e.editor] || '?'} · ${tempo(e)}${e.motivo ? ` · ${e.motivo}` : ''}`).join('\n') + (g.length > 6 ? `\n-# e mais ${g.length - 6}` : '')));
  }
  if (medias.length) c.push(risco(), texto('⏱️ **Tempo médio de produção**\n' + medias.map(([n, s, q]) => `${n}: **${dura(s)}** em ${q} vídeo${q > 1 ? 's' : ''}`).join('\n')));
  return { flags: V2 | PRIVADA, allowed_mentions: { parse: [] }, components: [painel(0x8b5cf6, c)] };
}
