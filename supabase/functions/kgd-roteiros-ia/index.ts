// kgd-roteiros-ia — gera ângulos, fusões, reformulações, testes e ideias a partir dos comentários para a Central de Roteiros.
// Provedores: Claude (ANTHROPIC_API_KEY), GPT (OPENAI_API_KEY), Gemini (GEMINI_API_KEY).
// As chaves ficam só nos segredos do Supabase. Só membros aprovados da Central podem chamar.
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const PROV = {
  claude: { chave: 'ANTHROPIC_API_KEY', modelo: Deno.env.get('ANTHROPIC_MODEL') || 'claude-sonnet-5-5', nome: 'Claude' },
  gpt: { chave: 'OPENAI_API_KEY', modelo: Deno.env.get('OPENAI_MODEL') || 'gpt-5.1', nome: 'GPT' },
  gemini: { chave: 'GEMINI_API_KEY', modelo: Deno.env.get('GEMINI_MODEL') || 'gemini-flash-latest', nome: 'Gemini' },
} as const;
type Prov = keyof typeof PROV;
const disponiveis = () => (Object.keys(PROV) as Prov[]).filter((p) => !!Deno.env.get(PROV[p].chave));

const MODOS: Record<string, string> = {
  angulo: `MUDAR O ÂNGULO de um tema que FUNCIONA. Mesmo tema, pergunta central nova com desenvolvimento próprio. Trocar só verbo, adjetivo ou autoridade NÃO é ângulo novo. Use técnicas diferentes em cada sugestão, por exemplo:
- ESCADA: o próximo degrau de consequência depois do último vídeo (o público quer a continuação).
- NOVA PROVA: outro objeto concreto (documento, foto, mensagem, registro, testemunha) que leva à mesma história.
- TROCA DE PROTAGONISTA: a mesma história contada pela reação de outra pessoa (Harry, Meghan, William, um familiar).
- QUEM DESCOBRE: muda quem descobre/revela e o que isso custa.
- LINHA DO TEMPO: liga o tema a um momento passado conhecido (casamento, saída da realeza, entrevista).
- CONSEQUÊNCIA: foca no que acontece agora (divórcio, custódia, títulos, dinheiro).`,
  reformular: `REFORMULAR: contar uma história que já deu certo com OUTRO NOME/CONCEITO, para parecer novidade ao público. Exemplo real do canal: "barriga de aluguel" virou "meio-irmãos (half-siblings)" — tecnicamente a mesma história, rótulo novo e mais concreto. Encontre rótulos novos, palavras-chave novas e uma porta de entrada nova para a mesma premissa. Diga qual era o rótulo antigo e qual é o novo.`,
  fusao: `FUSÃO de dois temas A e B que funcionam. Decomponha cada um (premissa, personagens, objeto concreto, tensão, consequência). Proponha uma história comum com pergunta central nova que só existe juntando os dois. Juntar com "AND" não conta como fusão. Diga o papel de A e o de B.`,
  voltar: `VOLTAR COM UM TEMA que descansou e já foi forte. Traga o tema de volta com um gancho novo que faça parecer notícia: o que mudou desde o último vídeo, qual é o próximo capítulo. Diga por que agora.`,
  comentarios: `IDEIAS A PARTIR DOS COMENTÁRIOS do público. Leia os comentários (com curtidas) dos vídeos recentes e ache: (1) DÚVIDAS FORTES que muita gente faz e que um vídeo pode responder; (2) PEDIDOS do público ("faz um vídeo sobre...", nomes e assuntos que repetem); (3) REMODELAGENS: o que o público mais reagiu num vídeo que pode virar outro ângulo. Priorize o que tem mais curtidas e mais repetição. Em cada ideia, diga no campo "origem" qual comentário ou padrão gerou a ideia e no campo "tipo" se é resposta, pedido ou remodelagem.`,
  teste: `TESTE vindo do NICHO: um vídeo de outro canal está performando agora. Adapte a premissa para o formato e a linguagem do nosso canal, cruzando com o que já funciona no canal quando fizer sentido. Não copie o título; reconstrua.`,
};

const REGRAS = `Regras dos títulos (em inglês) — são RASCUNHOS DE IDEIA; a equipe passa no corretor antes de publicar:
- Estrutura que dá certo no canal: [Harry ou Meghan] [EMOÇÃO EM CAPS: PANICS / IN TEARS / DEVASTATED / HUMILIATED / FURIOUS / IN SHOCK] As/After [quem revela: Lady C, Tom Bower, Piers Morgan, Thomas Markle etc.] [verbo forte: EXPOSES / LEAKS / REVEALS / DROPS BOMBSHELL] [objeto concreto] — [CONSEQUÊNCIA PESADA]. Pode abrir com a autoridade ("Lady C Drops BOMBSHELL: ...") ou com uma fala curta entre aspas.
- A CONSEQUÊNCIA é obrigatória e precisa doer: divórcio, casamento acabou, perder tudo, banida da família, cortado do testamento, despojado do título, foge do país, ultimato, abandonado no Natal, humilhada em público, traição descoberta. Exemplos reais do canal: "Meghan Just Lost CUSTODY Of Archie As Harry Signs The Secret Divorce Papers", "Harry FILES FOR DIVORCE After...", "Harry CUTS ALL TIES With Meghan...", "Meghan FLEES UK In Tears As Harry's Explosive Divorce Goes Public!".
- Ative gatilhos: choque, raiva, humilhação, traição, medo de perder, curiosidade ("what she hid", "who he is"). O leitor precisa SENTIR algo.
- PREMISSA FORA DA CAIXA: não repita a notícia como ela é ("o programa dela foi ruim" é fraco). Use a notícia quente só como gancho para uma revelação chocante, que o leitor nunca imaginou e que soa quase absurda, encaixada no que o canal valida: Meghan planejando a vida depois do Harry, de olho num bilionário, já escolhendo o substituto, usando os filhos por dinheiro ou imagem, vida dupla, sabotando a família real, traição descoberta pelo Harry, interesse por trás do casamento.
- Afirmação direta, tom sensacionalista. NUNCA use "allegedly", "reportedly", "rumors", "might", "could", "claims" nem ponto de interrogação para amaciar (no máximo um "?!" de impacto).
- 2 a 4 palavras em CAPS, até 100 caracteres. Objetos e números concretos (fotos, mensagens, documento, "6 years", "1974") prendem o clique.
- O escândalo "Half-Siblings" / barriga de aluguel pode aparecer como rótulo do escândalo, entre aspas, do jeito que o canal já usa ("The 'Half-Siblings' Truth", "'Half-Siblings' Scandal").
- Limites mesmo no rascunho: nada de crime, polícia, FBI, prisão, decisão de tribunal ou exame de laboratório apresentado como fato; nada sexual; nada de doença ou morte.
- Explicações em português.`;

const FORMATO = `Responda SÓ com JSON, sem texto fora dele:
{"ideias":[{"tipo":"resposta | pedido | remodelagem (só no modo comentários)","origem":"comentário ou padrão que gerou (só no modo comentários)","tema":"tema do canal mais próximo","tecnica":"nome curto da técnica","angulo":"o que é novo, em português","titulo":"...","alternativa":"outro título da MESMA ideia","thumb":"TEXTO DA THUMB até 4 palavras","cena":"cena da thumb em 1 frase, em português","gancho":"primeiros 15 segundos do roteiro, em português","porque":"1 frase ligando aos números"}]}`;

function montarPrompt(b: any) {
  const modo = MODOS[b.modo] ? b.modo : 'angulo';
  const n = Math.min(Math.max(+b.quantidade || 5, 1), 10);
  const lim = (s: unknown, max: number) => String(s ?? '').slice(0, max);
  const lista = (arr: any[], max: number) => (Array.isArray(arr) ? arr : []).slice(0, max).map((v: any) => `- ${lim(v.titulo, 200)}${v.views != null ? ` · ${lim(v.views, 20)} views` : ''}${v.ctr != null ? ` · CTR ${lim(v.ctr, 8)}%` : ''}${v.ret != null ? ` · ${lim(v.ret, 8)}% assistido` : ''}${v.angulo ? ` · ângulo: ${lim(v.angulo, 160)}` : ''}${v.canal ? ` · canal: ${lim(v.canal, 80)}` : ''}${v.vph != null ? ` · ${lim(v.vph, 12)} views/h` : ''}${v.validado === true ? ' · VALIDADO' : v.validado === false ? ' · FRACO (não usar como base)' : ''}`).join('\n') || '- (nenhum)';
  return `Você é o diretor editorial dos canais de YouTube do grupo (comentário sobre a família real britânica para público de língua inglesa, vídeos de ~30 min com cortes de comentaristas). Seu trabalho é achar ângulos que deem muitas views, sempre a partir das métricas reais.

Canal: ${lim(b.canal, 60)}
${b.analise ? `Leitura dos números do canal: ${lim(b.analise, 1400)}\n` : ''}Trabalhe como analista de dados: cada ideia precisa se apoiar no que os números mostram (o que validou, o que caiu, o que está em alta no nicho), e o "porque" deve citar esse dado.
Tarefa: ${MODOS[modo]}

Tema: ${lim(b.tema, 120)}
Situação do tema pelas métricas: ${lim(b.status, 60)} — ${lim(b.acao, 300)}
${b.referencia ? `Vídeo VALIDADO que volta agora (a base da remodelagem):\n${lista([b.referencia], 1)}\n\n` : ''}Vídeos deste tema (não repita os ângulos):
${lista(b.videosTema, 12)}
Use como base só os vídeos VALIDADOS. Vídeos FRACOS servem só para saber o que não repetir; se aproveitar algo de um fraco, tem que ser com ângulo novo e na estrutura de título que funciona no canal.
${modo === 'fusao' ? `\nTema B: ${lim(b.temaB, 120)}\nVídeos do tema B:\n${lista(b.videosTemaB, 6)}\n` : ''}${Array.isArray(b.nicho) && b.nicho.length ? `\nVídeos do nicho performando agora (outros canais${modo === 'teste' ? '' : '; nas fusões e reformulações use o vídeo do nicho como referência A'}):\n${lista(b.nicho, 12)}\n` : ''}
Maiores sucessos do canal (copie a ESTRUTURA, não o assunto):
${lista(b.topCanal, 8)}
${modo === 'comentarios' && Array.isArray(b.comentarios) ? `\nComentários do público (vídeo · curtidas · texto):\n${b.comentarios.slice(0, 120).map((c: any) => `- [${lim(c.video, 70)}] ${lim(c.likes, 8)} curtidas: ${lim(c.texto, 280)}`).join('\n')}\n` : ''}${b.instrucao ? `\nPedido da equipe: ${lim(b.instrucao, 6000)}\n` : ''}
Gere ${n} ideias, cada uma com técnica ou ponto de partida diferente. Nada aleatório: o campo "porque" cita a evidência (canal + título + números, ou o vídeo nosso que validou) e explica por que este público tende a clicar.
${REGRAS}
${FORMATO}`;
}

let semBusca = false;
// limite do Gemini gratuito: por minuto (volta em segundos) ou por dia (volta à meia-noite do Pacífico = 05:00 em Recife)
let limite: { tipo: string; espera: number; modelo: string } | null = null;
async function chamar(p: Prov, prompt: string, comoJson = true, max = 4000, busca = false, forte = false): Promise<string> {
  const k = Deno.env.get(PROV[p].chave)!; const modelo = PROV[p].modelo; void modelo;
  if (p === 'claude') {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': k, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: modelo, max_tokens: max, messages: [{ role: 'user', content: prompt }] }) });
    const d = await r.json(); if (!r.ok) throw new Error(d?.error?.message || `Claude ${r.status}`);
    return (d.content || []).map((c: any) => c.text || '').join('');
  }
  if (p === 'gpt') {
    const r = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${k}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: modelo, ...(comoJson ? { response_format: { type: 'json_object' } } : {}), messages: [{ role: 'user', content: prompt }] }) });
    const d = await r.json(); if (!r.ok) throw new Error(d?.error?.message || `GPT ${r.status}`);
    return d.choices?.[0]?.message?.content || '';
  }
  // plano gratuito: tenta os Flash em ordem. Cada tentativa tem limite de tempo (a função toda morre em 150 s),
  // pensa pouco (resposta mais rápida) e, se o modelo estiver lotado ou lento, passa para o próximo.
  // Medido em 18/12: o Flash-Lite responde em ~4 s com a mesma qualidade de título; o Flash comum leva ~45-55 s ou vem lotado (503)
  // pesquisa (busca no Google): Flash comum primeiro, que pesquisa melhor; precisa do Gemini pago. Sem busca: Flash-Lite primeiro, mais rápido.
  const leve = ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite'];
  // forte: tarefas criativas (dossiê, caminhos indiretos) começam no modelo mais capaz e caem para os rápidos se estiver lotado ou sem cota
  const fila = [...new Set(forte ? ['gemini-pro-latest', 'gemini-flash-latest', ...leve] : busca ? [Deno.env.get('GEMINI_MODEL_BUSCA') || 'gemini-flash-latest', ...leve] : [Deno.env.get('GEMINI_MODEL') || leve[0], ...leve, 'gemini-flash-latest'])];
  let ultimo = ''; const t0 = Date.now(); semBusca = false; limite = null;
  for (const m of fila) {
    const resta = 135000 - (Date.now() - t0); if (resta < 8000) break;
    for (const pensar of [true, false, false]) {
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), Math.min(busca ? 90000 : 60000, resta - 3000));
      let r: Response, d: any;
      try {
        r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, { method: 'POST', signal: ctl.signal, headers: { 'x-goog-api-key': k, 'content-type': 'application/json' },
          // com busca no Google (recursos reais do YouTube) o Gemini não aceita resposta em JSON forçado: pede texto e a Central lê o JSON
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], ...(busca ? { tools: [{ google_search: {} }] } : {}),
            generationConfig: { ...(busca ? {} : { responseMimeType: comoJson ? 'application/json' : 'text/plain' }), maxOutputTokens: max, ...(pensar ? { thinkingConfig: { thinkingLevel: 'low' } } : {}) } }) });
        d = await r.json();
      } catch (_) { clearTimeout(timer); ultimo = `${m} demorou demais`; break; }
      clearTimeout(timer);
      if (r.ok) { const t = (d.candidates?.[0]?.content?.parts || []).filter((x: any) => !x.thought).map((x: any) => x.text || '').join(''); if (t.trim()) return t; ultimo = `${m} veio vazio`; break; }
      ultimo = d?.error?.message || `Gemini ${r.status}`;
      if (r.status === 429) {
        const det = Array.isArray(d?.error?.details) ? d.error.details : [];
        const ids = det.flatMap((x: any) => (x.violations || []).map((v: any) => String(v.quotaId || v.quotaMetric || ''))).join(' ');
        const rd = det.map((x: any) => x.retryDelay).find(Boolean); const espera = rd ? parseFloat(String(rd)) || 0 : 0;
        const tipo = /PerDay/i.test(ids) || /per day|daily/i.test(ultimo) ? 'dia' : 'minuto';
        if (!limite || tipo === 'minuto') limite = { tipo, espera: Math.ceil(espera), modelo: m };
      }
      if (pensar && r.status === 400 && /think/i.test(ultimo)) continue; // modelo não aceita o ajuste de raciocínio: tenta sem
      if (busca && r.status === 429) { busca = false; semBusca = true; break; } // sem faturamento a busca no Google é recusada: segue sem ela no modelo rápido
      if (![400, 403, 404, 429, 500, 503].includes(r.status)) return Promise.reject(new Error(ultimo));
      break;
    }
  }
  console.error('gemini falhou:', fila.join(','), '| prompt', prompt.length, 'chars | max', max, '|', ultimo.slice(0, 400));
  if (limite) throw new Error(limite.tipo === 'dia' ? 'Acabou o limite diário do Gemini gratuito.' : 'O Gemini gratuito pediu uma pausa (limite por minuto).');
  throw new Error(/quota|exhausted|rate/i.test(ultimo) ? 'Acabou o limite do Gemini gratuito.' : ultimo);
}

function extrair(txt: string) {
  const ini = txt.indexOf('{'), fim = txt.lastIndexOf('}');
  if (ini < 0 || fim < ini) throw new Error('A IA não devolveu JSON.');
  const o = JSON.parse(txt.slice(ini, fim + 1));
  const s = (v: unknown, m: number) => String(v ?? '').slice(0, m);
  return (Array.isArray(o.ideias) ? o.ideias : []).filter((i: any) => i && i.titulo).slice(0, 10).map((i: any) => ({
    tecnica: s(i.tecnica, 60), angulo: s(i.angulo, 400), titulo: s(i.titulo, 160), alternativa: s(i.alternativa, 160),
    thumb: s(i.thumb, 40), cena: s(i.cena, 300), gancho: s(i.gancho, 600), porque: s(i.porque, 500),
    tipo: s(i.tipo, 20), origem: s(i.origem, 300), tema: s(i.tema, 80),
  }));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ erro: 'Use POST.' }, 405);
  const auth = req.headers.get('Authorization') || '';
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } });
  const { data: membro, error } = await sb.rpc('kgd_roteiros_membro');
  if (error || membro !== true) return json({ erro: 'Só membros aprovados da Central podem usar a IA.' }, 403);

  let b: any; try { b = await req.json(); } catch { return json({ erro: 'Pedido inválido.' }, 400); }
  if (b?.acao === 'provedores') return json({ provedores: disponiveis().map((p) => ({ id: p, nome: PROV[p].nome })) });
  if (b?.acao === 'doc') {
    // Só Google Docs: baixa o texto pelo export público (o doc precisa estar como "qualquer pessoa com o link pode ver").
    const m = String(b.url || '').match(/^https:\/\/docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,})/);
    if (!m) return json({ erro: 'Cole um link de Google Docs (docs.google.com/document/d/…).' }, 400);
    try {
      const r = await fetch(`https://docs.google.com/document/d/${m[1]}/export?format=txt`, { redirect: 'follow' });
      const tipo = r.headers.get('content-type') || '';
      if (!r.ok || !tipo.startsWith('text/plain')) return json({ erro: 'Não consegui abrir o doc. No Google Docs: Compartilhar → Acesso geral → "Qualquer pessoa com o link" (Leitor) e tente de novo.' }, 403);
      const texto = (await r.text()).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 200000);
      return json({ texto });
    } catch { return json({ erro: 'O Google não respondeu agora. Tente de novo em instantes.' }, 502); }
  }

  if (b?.acao === 'gemini') {
    // pedido livre montado pela Central (títulos, consequências, roteiro, recursos): vai direto para o Gemini
    const prompt = String(b.prompt || '').slice(0, 120000);
    if (!prompt) return json({ erro: 'Pedido vazio.' }, 400);
    const ls = disponiveis();
    if (!ls.length) return json({ erro: 'Falta a chave GEMINI_API_KEY nos segredos do Supabase.', semChave: true }, 503);
    const pv: Prov = ls.includes('gemini') ? 'gemini' : ls[0];
    try { return json({ provedor: pv, texto: await chamar(pv, prompt, b.json !== false, Math.min(Math.max(+b.max || 8192, 512), 32768), !!b.busca && pv === 'gemini'), semBusca: !!b.busca && semBusca }); }
    catch (e) { return json({ erro: `${PROV[pv].nome}: ${(e as Error).message}`.slice(0, 300), limite }, 502); }
  }

  if (b?.acao === 'livre') {
    // pedido livre num provedor escolhido (Claude ou GPT para tarefas que não precisam do Gemini; cai no próximo se faltar a chave)
    const prompt = String(b.prompt || '').slice(0, 120000);
    if (!prompt) return json({ erro: 'Pedido vazio.' }, 400);
    const ls = disponiveis(); const ordem = [...(Array.isArray(b.ordem) ? b.ordem : [b.provedor]), 'claude', 'gpt', 'gemini'].filter((p: any, i: number, a: any[]) => ls.includes(p) && a.indexOf(p) === i) as Prov[];
    if (!ordem.length) return json({ erro: 'Nenhuma chave de IA configurada no Supabase.' }, 503);
    let ultimoErro = '';
    for (const pv of ordem) {
      try { return json({ provedor: pv, texto: await chamar(pv, prompt, b.json !== false, Math.min(Math.max(+b.max || 8192, 512), 32768), false, !!b.forte) }); }
      catch (e) { ultimoErro = `${PROV[pv].nome}: ${(e as Error).message}`; }
    }
    return json({ erro: ultimoErro.slice(0, 300), limite }, 502);
  }

  const lista = disponiveis();
  if (!lista.length) return json({ erro: 'Nenhuma chave de IA configurada no Supabase (ANTHROPIC_API_KEY, OPENAI_API_KEY ou GEMINI_API_KEY).' }, 503);
  const p: Prov = lista.includes(b.provedor) ? b.provedor : lista[0];
  try {
    const ideias = extrair(await chamar(p, montarPrompt(b)));
    if (!ideias.length) return json({ erro: 'A IA não trouxe ideias. Tente de novo ou troque de IA.' }, 502);
    return json({ provedor: p, ideias });
  } catch (e) {
    return json({ erro: `${PROV[p].nome}: ${(e as Error).message}`.slice(0, 300) }, 502);
  }
});
