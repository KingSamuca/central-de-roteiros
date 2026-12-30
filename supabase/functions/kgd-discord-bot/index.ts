// kgd-discord-bot — entrega roteiros aos editores no Discord e acompanha a produção pelos botões.
// Pedidos do Discord são conferidos pela assinatura Ed25519; os internos, por uma chave que fica só no banco.
import { API, config, db, discord, quemPede } from './acesso.ts';
import { anexos, avisoEquipe, cartao, idYoutube, linksDoItem, montaRoteiro, MOTIVOS, nome, NOMES, quando, resumo } from './telas.ts';
type E = any;
const json = (o: any, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

// Pessoas e foto mudam raramente: ficam na memória por 5 minutos para o clique responder rápido.
type Base = { ate: number; pessoas: any[]; foto?: string };
let guarda: Base = { ate: 0, pessoas: [] };
async function base(): Promise<Base> {
  if (Date.now() < guarda.ate) return guarda;
  const [pessoas, eu] = await Promise.all([db('kgd_bot_pessoas?select=*'), discord('GET', '/users/@me')]);
  return guarda = { ate: Date.now() + 300000, pessoas, foto: eu.avatar ? `https://cdn.discordapp.com/avatars/${eu.id}/${eu.avatar}.png?size=256` : undefined };
}
// Uma pessoa pode ter duas contas (discord2): as duas recebem tudo e valem como a mesma pessoa.
const principal = (ps: any[], id: string): string => ps.find((p) => p.discord2 && p.discord2 === id)?.discord_id || id;
const com = (ps: any[], papel: string) => ps.filter((p) => p.papeis.includes(papel)).map((p) => p.discord_id);

const apaga = async (canal: string, id: string | null) => {
  if (id) try { await discord('DELETE', `/channels/${canal}/messages/${id}`); } catch (x) { if (!String(x).includes('discord 404')) console.error('apagar:', String(x)); }
};
// Publica a mensagem nova e só então apaga a anterior. Se dois cliques chegarem juntos, sobra uma só.
async function troca(e: E, campo: 'msg_id' | 'msg2_id' | 'geral_msg', canal: string, corpo: any, arquivos: any[] = []) {
  const antiga = e[campo];
  const m = await discord('POST', `/channels/${canal}/messages`, corpo, arquivos);
  const [ok] = await Promise.all([
    db(`kgd_bot_entregas?id=eq.${e.id}&${campo}=${antiga ? 'eq.' + antiga : 'is.null'}&select=id`, { method: 'PATCH', body: JSON.stringify({ [campo]: m.id }) }),
    apaga(canal, antiga),
  ]);
  if (!ok.length) return await apaga(canal, m.id);
  e[campo] = m.id;
}
// Segunda conta do editor: o privado é aberto uma vez só, porque o Discord recusa abrir de novo em seguida.
async function segunda(e: E, recado: string, b: Base) {
  const p = b.pessoas.find((x) => x.discord_id === e.editor), outra = p?.discord2;
  if (!outra || e.msg_canal === (await config()).canal_teste) return;
  if (!e.msg2_canal) {
    if (!p.dm2) {
      p.dm2 = (await discord('POST', '/users/@me/channels', { recipient_id: outra })).id;
      await db(`kgd_bot_pessoas?discord_id=eq.${p.discord_id}`, { method: 'PATCH', body: JSON.stringify({ dm2: p.dm2 }) });
    }
    e.msg2_canal = p.dm2;
    await db(`kgd_bot_entregas?id=eq.${e.id}`, { method: 'PATCH', body: JSON.stringify({ msg2_canal: e.msg2_canal }) });
  }
  await troca(e, 'msg2_id', e.msg2_canal, cartao({ ...e, editor: outra }, { recado, foto: b.foto }), anexos(e));
}
// As duas contas recebem juntas. Se só a segunda falhar, a principal continua valendo.
async function renova(e: E, recado = '') {
  const b = await base();
  const [um, dois] = await Promise.allSettled([troca(e, 'msg_id', e.msg_canal, cartao(e, { recado, foto: b.foto }), anexos(e)), segunda(e, recado, b)]);
  if (dois.status === 'rejected') console.error('segunda conta:', e.id, String(dois.reason));
  if (um.status === 'rejected') throw um.reason;
  return dois.status === 'fulfilled';
}
async function equipe(e: E, frase: string, pedido = '') {
  const [b, c, ev] = await Promise.all([base(), config(), db(`kgd_bot_eventos?entrega_id=eq.${e.id}&order=id`)]);
  const ed = b.pessoas.find((p) => p.discord_id === e.editor);
  await troca(e, 'geral_msg', e.geral_canal, avisoEquipe(e, ed?.nome || '?', ev, frase, pedido ? { cargo: c.cargo_gerencia, pessoas: com(b.pessoas, 'gerente'), pedido, avisar: !e.teste } : {}, b.foto));
}

async function entregar(b: any) {
  const [c, g] = await Promise.all([config(), base()]);
  if (!NOMES[b.canal]) throw new Error('canal inválido');
  if (!b.titulo || !b.roteiro) throw new Error('faltam título ou roteiro');
  const ed = g.pessoas.find((p) => p.discord_id === b.editor && p.papeis.includes('editor'));
  if (!ed) throw new Error('editor não cadastrado');
  if (b.teste !== true) throw new Error('por enquanto só entregas de teste');
  const privado = b.no_canal ? null : (await discord('POST', '/users/@me/channels', { recipient_id: ed.discord_id })).id;
  const [e] = await db('kgd_bot_entregas', { method: 'POST', body: JSON.stringify({ canal: b.canal, numero: +b.numero, teste: true, titulo: b.titulo, descricao: b.descricao || '', creditos: b.creditos || [], observacoes: b.observacoes || '', roteiro: b.roteiro, entrega_em: b.entrega_em || null, editor: ed.discord_id, msg_canal: privado || c.canal_teste, geral_canal: c.canal_teste }) });
  await db('kgd_bot_eventos', { method: 'POST', body: JSON.stringify({ entrega_id: e.id, para: 'entregue' }) });
  let onde = privado ? 'privado' : 'canal';
  try { await renova(e, 'chegou um roteiro novo para você.'); }
  catch (x) { // privado fechado: cai para o canal de testes
    if (!privado) { await db(`kgd_bot_entregas?id=eq.${e.id}`, { method: 'DELETE' }); throw x; }
    console.error('privado recusado:', String(x)); onde = 'canal (privado recusado)'; e.msg_canal = c.canal_teste;
    await db(`kgd_bot_entregas?id=eq.${e.id}`, { method: 'PATCH', body: JSON.stringify({ msg_canal: c.canal_teste }) });
    await renova(e, 'chegou um roteiro novo para você.');
  }
  await equipe(e, `📨 Entregue a **${ed.nome}** às ${quando(e.criado_em)}`);
  return { id: e.id, onde };
}

// Pedidos da Central: quem pede é a conta logada, conferida no Supabase.
async function central(b: any, quem: string | null) {
  const g = await base();
  if (b.acao === 'editores') return { editores: g.pessoas.filter((p) => p.papeis.includes('editor')).map((p) => ({ id: p.discord_id, nome: p.nome, canais: p.canais || [] })) };
  if (b.acao === 'enviar') {
    const ed = g.pessoas.find((p) => p.discord_id === b.editor && p.papeis.includes('editor')); if (!ed) throw new Error('Escolha o editor.');
    const [it] = await db(`kgd_roteiros_itens?id=eq.${encodeURIComponent(String(b.item))}`); if (!it) throw new Error('Este roteiro não existe mais.');
    const d = it.data, roteiro = String(d.roteiro || '');
    if (roteiro.trim().length < 200) throw new Error('O texto do roteiro não está na Central. Cole o roteiro antes de enviar.');
    const prazo = b.entrega_em ? new Date(b.entrega_em) : null; if (prazo && isNaN(+prazo)) throw new Error('A data de entrega não é válida.');
    const privado = (await discord('POST', '/users/@me/channels', { recipient_id: ed.discord_id })).id;
    const links = linksDoItem(d), titulo = String(d.titulo || '').trim();
    const [e] = await db('rpc/kgd_bot_criar', { method: 'POST', body: JSON.stringify({ p_item: it.id, p_editor: ed.discord_id, p_titulo: titulo, p_roteiro: montaRoteiro(titulo, links, roteiro), p_creditos: links, p_descricao: String(b.descricao || '').slice(0, 5000), p_obs: String(b.observacoes || '').slice(0, 2000), p_entrega: prazo?.toISOString() || null, p_por: quem }) });
    try {
      await db('kgd_bot_eventos', { method: 'POST', body: JSON.stringify({ entrega_id: e.id, para: 'entregue' }) });
      await db(`kgd_bot_entregas?id=eq.${e.id}`, { method: 'PATCH', body: JSON.stringify({ msg_canal: privado }) }); e.msg_canal = privado;
      await renova(e, 'chegou um roteiro novo para você.');
    } catch (x) {
      console.error('envio:', String(x)); if (e.msg2_id) await apaga(e.msg2_canal, e.msg2_id); await db('rpc/kgd_bot_desfazer', { method: 'POST', body: JSON.stringify({ p_id: e.id, p_etapa: Math.min(+d.etapa || 3, 4) }) });
      throw new Error(String(x).includes('50007') ? `O Discord não deixou o bot falar com ${ed.nome}. Peça para ele liberar as mensagens diretas do servidor.` : 'O Discord não aceitou a mensagem. Tente de novo em alguns segundos.');
    }
    // O editor já recebeu: se só o aviso da equipe falhar, o envio continua valendo.
    let aviso = ''; try { await equipe(e, `📨 Entregue a **${ed.nome}** às ${quando(e.criado_em)}`); } catch (x) { console.error('aviso da equipe:', String(x)); aviso = 'O editor recebeu, mas o aviso no canal da equipe não saiu.'; }
    return { ok: true, numero: e.numero, canal: e.canal, editor: ed.nome, aviso };
  }
  if (b.acao === 'cancelar') {
    const [e] = await db(`kgd_bot_entregas?item_id=eq.${encodeURIComponent(String(b.item))}&teste=is.false`); if (!e) throw new Error('Não há envio para cancelar.');
    const [ok] = await db('rpc/kgd_bot_desfazer', { method: 'POST', body: JSON.stringify({ p_id: e.id, p_etapa: 3 }) });
    if (!ok) throw new Error('O editor já começou este roteiro, então não dá mais para cancelar.');
    await Promise.all([apaga(ok.msg_canal, ok.msg_id), apaga(ok.msg2_canal, ok.msg2_id), apaga(ok.geral_canal, ok.geral_msg)]);
    return { ok: true };
  }
  throw new Error('Pedido desconhecido.');
}
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type', 'access-control-allow-methods': 'POST, OPTIONS' };
const dito = (x: unknown) => { const t = String((x as any)?.message || x); const m = t.match(/^banco 400: .*?"message":"((?:[^"\\]|\\.)*)"/); return m ? JSON.parse(`"${m[1]}"`) : /^(banco|discord) /.test(t) ? 'Algo falhou aqui. Tente de novo.' : t; };

const DO_EDITOR = ['iniciar', 'continuar', 'pausar', 'problema', 'voltar', 'motivo', 'concluir', 'hd', 'link'];
const REGRA: Record<string, [string[], string]> = {
  iniciar: [['entregue'], 'producao'], continuar: [['pausado'], 'producao'], pausar: [['producao'], 'pausado'],
  motivo: [['producao'], 'problema'], concluir: [['producao'], 'upload'], hd: [['upload'], 'hd'], link: [['upload', 'hd'], 'nao_listado'],
  resolvido: [['problema'], 'producao'], ajuste: [['nao_listado'], 'producao'], publicado: [['nao_listado'], 'publicado'], agendado: [['nao_listado'], 'agendado'],
};

// Devolve um texto quando a ação é recusada; null quando deu certo.
async function agir(acao: string, id: string, conta: string, valor = '', cargos: string[] = []): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return 'Este botão não é mais válido.';
  const [[e], g, c] = await Promise.all([db(`kgd_bot_entregas?id=eq.${id}`), base(), config()]);
  if (!e) return 'Este roteiro não existe mais.';
  const ator = principal(g.pessoas, conta);
  const papeis: string[] = g.pessoas.find((p) => p.discord_id === ator)?.papeis || [];
  // Capa, publicação e ajuste são da Gerência (cargo do Discord); um problema o roteirista também resolve.
  const gerencia = papeis.includes('gerente') || (!!c.cargo_gerencia && cargos.includes(c.cargo_gerencia));
  // Vídeo no HD externo: quem sobe pelo Mac pode ser o editor ou a Gerência.
  const pode = DO_EDITOR.includes(acao) ? ator === e.editor || (acao === 'link' && e.status === 'hd' && gerencia) : gerencia || (acao === 'resolvido' && papeis.includes('roteirista')) || (e.teste && ator === e.editor);
  if (!pode) return DO_EDITOR.includes(acao) ? 'Só o editor deste roteiro pode usar este botão.' : acao === 'resolvido' ? 'Só a Gerência ou um roteirista pode usar este botão.' : 'Só a Gerência pode usar este botão.';
  if (acao === 'problema' || acao === 'voltar') {
    if (e.status !== 'producao') return 'Este roteiro já mudou de etapa.';
    const t = cartao(e, { foto: g.foto, escolhendo: acao === 'problema' }); const na2 = conta !== ator && e.msg2_id; // abre a lista na conta em que clicou
    await discord('PATCH', `/channels/${na2 ? e.msg2_canal : e.msg_canal}/messages/${na2 || e.msg_id}`, { flags: 32768, components: t.components });
    return null;
  }
  const regra = REGRA[acao]; if (!regra) return 'Botão desconhecido.';
  let link: string | null = null;
  if (acao === 'link') { const y = idYoutube(valor); if (!y) return 'Esse link não parece ser de um vídeo do YouTube. Clique em **Já subi, enviar link** e tente de novo.'; link = 'https://youtu.be/' + y; }
  if (acao === 'motivo' && !MOTIVOS.some(([m]) => m === valor)) return 'Motivo inválido.';
  const [n] = await db('rpc/kgd_bot_transicao', { method: 'POST', body: JSON.stringify({ p_id: id, p_de: regra[0], p_para: regra[1], p_ator: ator, p_detalhe: acao === 'motivo' ? valor : acao, p_link: link }) });
  if (!n) return 'Este roteiro já mudou de etapa. Use a mensagem mais recente.';
  const quem = g.pessoas.find((p) => p.discord_id === n.editor)?.nome || '?';
  const recado = acao === 'resolvido' ? `problema do **${nome(n)}** resolvido, pode continuar.` : acao === 'ajuste' ? `pediram um ajuste no **${nome(n)}**. O tempo voltou a contar.` : '';
  const FRASE: Record<string, [string, string?]> = {
    iniciar: [`🎬 **${quem}** começou a produzir às ${quando(n.iniciado_em || Date.now())}`],
    motivo: [`⚠️ **${valor}**. ${quem} está esperando.`, `tem um problema para resolver no **${nome(n)}**.`],
    resolvido: [`🔧 Problema resolvido, **${quem}** voltou a produzir`],
    concluir: [`✅ **${quem}** terminou a edição e vai subir o vídeo`],
    hd: [`💾 **${quem}** guardou o vídeo no HD externo. Falta subir pelo Mac`],
    link: ['🔒 Está no YouTube como não listado', `o **${nome(n)}** está pronto. Falta pôr a capa e agendar.`],
    ajuste: [`✏️ Ajuste pedido, voltou para **${quem}**`], publicado: ['🚀 Publicado'], agendado: ['📅 Agendado'],
  };
  // As duas trocas correm juntas para parecer instantâneo; uma falha não impede a outra.
  const r = await Promise.allSettled([renova(n, recado), FRASE[acao] ? equipe({ ...n }, ...FRASE[acao]) : null]);
  const falhas = r.filter((x) => x.status === 'rejected') as PromiseRejectedResult[];
  for (const f of falhas) console.error(acao, id, String(f.reason));
  return falhas.length ? 'A etapa foi salva, mas uma das mensagens não atualizou.' : null;
}

const LEVE = 'select=id,canal,numero,teste,status,editor,motivo,segundos,correndo_desde,iniciado_em,criado_em';
async function medias(filtro = '') {
  const l: E[] = await db(`kgd_bot_entregas?select=editor,segundos&teste=is.false&concluido_em=not.is.null${filtro}&order=concluido_em.desc&limit=200`);
  const m: Record<string, number[]> = {}; for (const e of l) (m[e.editor] ??= []).push(e.segundos);
  return Object.entries(m).map(([k, v]) => [k, v.reduce((a, b) => a + b, 0) / v.length, v.length] as [string, number, number]);
}
async function comando(qual: string, conta: string) {
  const g = await base(); const ator = principal(g.pessoas, conta); const eu = g.pessoas.find((p) => p.discord_id === ator);
  if (!eu) return { flags: 64, content: 'Você ainda não está cadastrado na equipe do bot.' };
  const nomes = Object.fromEntries(g.pessoas.map((p) => [p.discord_id, p.nome]));
  const meus = qual === 'meus'; const f = meus ? `&editor=eq.${ator}` : '';
  // A média de todos só aparece para a gerência; cada editor vê a própria em /meus.
  const [es, md] = await Promise.all([db(`kgd_bot_entregas?${LEVE}&status=not.in.(publicado,agendado)${f}&order=criado_em`), meus || eu.papeis.includes('gerente') ? medias(f) : []]);
  return resumo(meus ? `Seus roteiros, ${eu.nome}` : 'Produção agora', es, nomes, md.map(([k, s, q]) => [nomes[k] || '?', s, q]), g.foto);
}

// Lembretes: cada um sai uma vez por roteiro, das 8h às 22h, nunca no domingo.
async function lembrar(agora = Date.now()) {
  const local = new Date(agora - 3 * 3600e3); if (local.getUTCDay() === 0 || local.getUTCHours() < 8 || local.getUTCHours() >= 22) return [];
  const [es, md, g] = await Promise.all([db('kgd_bot_entregas?status=in.(entregue,producao,pausado,hd,nao_listado)'), medias(), base()]);
  const feitos: string[] = [];
  for (const e of es as E[]) {
    const h = (d: string) => (agora - Date.parse(d)) / 3600e3; const media = md.find(([k, , q]) => k === e.editor && q >= 3)?.[1];
    const gasto = e.segundos + (e.correndo_desde ? (agora - Date.parse(e.correndo_desde)) / 1000 : 0);
    const falta = e.entrega_em ? -h(e.entrega_em) : 99;
    const tipo = e.status === 'nao_listado' ? (h(e.concluido_em) > 3 ? 'thumb' : '') : e.status === 'hd' ? (h(e.concluido_em) > 12 ? 'hd' : '') : falta < 3 ? 'prazo' : e.status === 'entregue' && h(e.criado_em) > 2 ? 'inicio' : e.status === 'producao' && media && gasto > media * 2 ? 'longo' : '';
    if (!tipo || e.lembretes.includes(tipo)) continue;
    const [ok] = await db(`kgd_bot_entregas?id=eq.${e.id}&status=eq.${e.status}&lembretes=not.cs.{${tipo}}`, { method: 'PATCH', body: JSON.stringify({ lembretes: [...e.lembretes, tipo] }) });
    if (!ok) continue;
    if (tipo === 'thumb') await equipe(ok, '⏰ O vídeo está pronto, esperando a capa', `o **${nome(e)}** ainda está sem capa e sem agendamento.`);
    else await renova(ok, tipo === 'hd' ? `💾 o **${nome(e)}** ainda está no HD externo. Falta subir e enviar o link.` : tipo === 'inicio' ? `⏰ o **${nome(e)}** ainda não foi iniciado.` : tipo === 'prazo' ? `⏰ a entrega do **${nome(e)}** ${falta < 0 ? 'venceu' : 'é'} ${quando(e.entrega_em, 'R')}. Está tudo certo?` : `⏰ você ainda está produzindo o **${nome(e)}**? Se já terminou, clique em **Concluir**; se parou, em **Pausar**.`);
    feitos.push(`${nome(e)}: ${tipo}`);
  }
  return feitos;
}

// Apaga só mensagens escritas pelo próprio bot, no canal de testes e nos privados dos testes, e os registros de teste.
async function limpar() {
  const c = await config(); const es: E[] = await db('kgd_bot_entregas?teste=is.true&select=id,msg_canal,msg_id,msg2_canal,msg2_id,geral_canal,geral_msg');
  const r: any = {};
  for (const canal of new Set([c.canal_teste, ...es.flatMap((e) => [e.msg_canal, e.msg2_canal]).filter(Boolean)])) {
    const onde = canal === c.canal_teste ? 'canal' : 'privado'; const ids = new Set<string>();
    try { for (const m of await discord('GET', `/channels/${canal}/messages?limit=100`)) if (m.author.id === c.app_id) ids.add(m.id); } catch (x) { r[onde + '_historico'] = String(x).slice(0, 120); }
    for (const e of es) { if (e.msg_canal === canal && e.msg_id) ids.add(e.msg_id); if (e.msg2_canal === canal && e.msg2_id) ids.add(e.msg2_id); if (e.geral_canal === canal && e.geral_msg) ids.add(e.geral_msg); }
    for (const i of ids) await apaga(canal, i);
    r[onde] = ids.size;
  }
  await db('kgd_bot_entregas?teste=is.true&select=id', { method: 'DELETE' });
  return r;
}

const COMANDOS = [{ name: 'painel', description: 'Mostra quem está produzindo o quê agora' }, { name: 'meus', description: 'Mostra os seus roteiros e o seu tempo médio' }].map((x) => ({ ...x, type: 1, contexts: [0, 1], integration_types: [0] }));
async function interno(b: any) {
  if (b.acao === 'entregar') return await entregar(b);
  if (b.acao === 'central') return await central(b.pedido, null);
  if (b.acao === 'reenviar') { // manda de novo o arquivo ao editor, trocando a mensagem anterior; a etapa e o tempo não mudam
    const [e] = await db(`kgd_bot_entregas?id=eq.${b.id}`); if (!e) throw new Error('entrega não encontrada');
    if (b.refazer) {
      e.roteiro = montaRoteiro(e.titulo, linksDoItem({ roteiro: e.roteiro }), e.roteiro);
      await db(`kgd_bot_entregas?id=eq.${e.id}`, { method: 'PATCH', body: JSON.stringify({ roteiro: e.roteiro }) });
    }
    const duas = await renova(e, String(b.recado)); return { msg: e.msg_id, msg2: e.msg2_id, duas, arquivos: anexos(e).map((x) => [x.nome, x.dados?.length ?? x.texto?.length]) };
  }
  if (b.acao === 'remover') { // cancela uma entrega em qualquer etapa: apaga as mensagens dela e o registro
    const [e] = await db(`kgd_bot_entregas?id=eq.${b.id}`, { method: 'DELETE' }); if (!e) throw new Error('entrega não encontrada');
    const r = await Promise.allSettled([[e.msg_canal, e.msg_id], [e.msg2_canal, e.msg2_id], [e.geral_canal, e.geral_msg]].filter(([, m]) => m).map(([c, m]) => discord('DELETE', `/channels/${c}/messages/${m}`)));
    return { roteiro: nome(e), apagadas: r.filter((x) => x.status === 'fulfilled').length, de: r.length, erros: r.flatMap((x) => x.status === 'rejected' ? [String(x.reason).slice(0, 160)] : []) };
  }
  if (b.acao === 'conta') { // confere de quem é uma conta e se ela está no servidor
    const guild = (await discord('GET', `/channels/${(await config()).canal_teste}`)).guild_id; const u = await discord('GET', `/users/${b.id}`);
    return { usuario: u.username, nome: u.global_name, bot: !!u.bot, no_servidor: await discord('GET', `/guilds/${guild}/members/${b.id}`).then(() => true, () => false) };
  }
  if (b.acao === 'lembrar') return await lembrar();
  if (b.acao === 'limpar_testes') return await limpar();
  if (b.acao === 'comandos') return (await discord('PUT', `/applications/${(await config()).app_id}/commands`, COMANDOS)).map((x: any) => x.name);
  if (b.acao === 'cargos') { // lista os cargos do servidor para achar o da Gerência
    const guild = (await discord('GET', `/channels/${(await config()).canal_teste}`)).guild_id;
    return (await discord('GET', `/guilds/${guild}/roles`)).map((x: any) => ({ id: x.id, nome: x.name, marcavel: x.mentionable, bot: x.managed }));
  }
  if (b.acao === 'ver_comando') return await comando(b.qual, b.ator);
  if (b.acao === 'simular') { // percorre os botões sem clicar; só vale para entregas de teste
    const [e] = await db(`kgd_bot_entregas?id=eq.${b.id}`); if (!e?.teste) throw new Error('só entregas de teste');
    const r = []; for (const [a, ator, v] of b.passos) { const t = Date.now(); r.push([a, await agir(a, b.id, ator, v || ''), Date.now() - t]); }
    return r;
  }
  throw new Error('ação desconhecida');
}

const hex = (s: string) => Uint8Array.from(s.match(/../g) || [], (x) => parseInt(x, 16));
export async function assinado(chave: string, ts: string, corpo: string, sig: string) {
  if (!/^[0-9a-f]{128}$/i.test(sig) || !/^\d{1,12}$/.test(ts) || Math.abs(Date.now() / 1000 - +ts) > 300) return false;
  const k = await crypto.subtle.importKey('raw', hex(chave), { name: 'Ed25519' }, false, ['verify']);
  return await crypto.subtle.verify({ name: 'Ed25519' }, k, hex(sig), new TextEncoder().encode(ts + corpo));
}

if (import.meta.main) Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ erro: 'método' }, 405);
  const conta = req.headers.get('authorization');
  if (conta) {
    const sai = (o: any) => new Response(JSON.stringify(o), { headers: { ...CORS, 'content-type': 'application/json' } });
    try { const quem = await quemPede(conta); return sai(quem ? await central(await req.json(), quem) : { erro: 'Entre na sua conta para enviar.' }); }
    catch (x) { console.error('central:', String(x)); return sai({ erro: dito(x) }); }
  }
  const corpo = await req.text(); const c = await config();
  const chave = req.headers.get('x-kgd-interno');
  if (chave) {
    if (chave !== c.chave_interna) return json({ erro: 'não autorizado' }, 401);
    try { return json(await interno(JSON.parse(corpo))); } catch (x) { console.error(String(x)); return json({ erro: String(x) }, 500); }
  }
  if (!await assinado(c.public_key, req.headers.get('x-signature-timestamp') || '', corpo, req.headers.get('x-signature-ed25519') || '')) return json({ erro: 'assinatura' }, 401);
  const i = JSON.parse(corpo); if (i.type === 1) return json({ type: 1 });
  const ator = (i.member?.user || i.user).id;
  if (i.type === 2) {
    try { return json({ type: 4, data: await comando(i.data.name, ator) }); } catch (x) { console.error(String(x)); return json({ type: 4, data: { flags: 64, content: 'Não consegui abrir agora. Tente de novo.' } }); }
  }
  const [acao, id] = String(i.data.custom_id).split(':');
  if (i.type === 3 && acao === 'link') return json({ type: 9, data: { custom_id: `link:${id}`, title: 'Vídeo não listado', components: [{ type: 18, label: 'Link do vídeo no YouTube', description: 'Cole o link que o YouTube Studio mostra depois do upload.', component: { type: 4, custom_id: 'url', style: 1, placeholder: 'https://youtu.be/...', required: true, min_length: 11, max_length: 200 } }] } });
  const campo = i.data.components?.[0]; const valor = i.type === 5 ? (campo?.component || campo?.components?.[0])?.value || '' : i.data.values?.[0] || '';
  const inicio = Date.now();
  const fundo = (async () => {
    let r: string | null;
    try { r = await agir(acao, id, ator, valor, i.member?.roles || []); } catch (x) { console.error(acao, id, String(x)); r = 'Algo falhou aqui. Tente de novo em alguns segundos.'; }
    console.log('clique', acao, Date.now() - inicio, 'ms', r ? 'recusado' : 'ok');
    if (r) await fetch(`${API}/webhooks/${c.app_id}/${i.token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: r, flags: 64 }) });
  })();
  (globalThis as any).EdgeRuntime?.waitUntil?.(fundo);
  return json({ type: 6 });
});
