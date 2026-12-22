// Acesso ao banco e ao Discord. Os segredos vêm do ambiente da função.
export const API = 'https://discord.com/api/v10';
export const SB = Deno.env.get('SUPABASE_URL')!;
const SK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
let cfg: any = null, cfgAte = 0;

export async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { apikey: SK, authorization: `Bearer ${SK}`, 'content-type': 'application/json', prefer: 'return=representation', ...(init.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(`banco ${r.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
// Relê a configuração a cada 5 minutos.
export async function config() {
  if (!cfg || Date.now() > cfgAte) { cfg = (await db('kgd_bot_config?select=*'))[0]; cfgAte = Date.now() + 300000; }
  return cfg;
}
// Conta aprovada da Central que fez o pedido; null se a sessão não vale.
export async function quemPede(sessao: string): Promise<string | null> {
  const r = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SK, authorization: sessao } });
  if (!r.ok) return null;
  const { id } = await r.json(); if (!id) return null;
  const [p] = await db(`kgd_profiles?id=eq.${id}&status=eq.approved&select=id`);
  return p ? id : null;
}

export async function discord(method: string, path: string, body?: any, arquivos: { nome: string; texto?: string; dados?: Uint8Array }[] = []) {
  for (let i = 0; ; i++) {
    const headers: Record<string, string> = { authorization: `Bot ${Deno.env.get('DISCORD_BOT_TOKEN')}` };
    let b: BodyInit | undefined;
    if (arquivos.length) {
      const f = new FormData();
      f.append('payload_json', JSON.stringify({ ...body, attachments: arquivos.map((a, id) => ({ id, filename: a.nome })) }));
      arquivos.forEach((a, n) => f.append(`files[${n}]`, new Blob([(a.dados ?? a.texto) as BlobPart], { type: a.dados ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'text/plain; charset=utf-8' }), a.nome));
      b = f;
    } else if (body !== undefined) { headers['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(API + path, { method, headers, body: b });
    const t = await r.text();
    if (r.status === 429 && i < 3) { await new Promise((s) => setTimeout(s, (JSON.parse(t).retry_after || 1) * 1000 + 100)); continue; }
    if (!r.ok) throw new Error(`discord ${r.status} ${method} ${path.replace(/\/webhooks\/.*/, '/webhooks/…')}: ${t.slice(0, 300)}`);
    return t ? JSON.parse(t) : null;
  }
}
