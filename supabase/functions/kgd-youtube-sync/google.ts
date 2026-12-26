// Acesso ao Google: troca de permissões e retorno assinado. As chaves ficam só nos segredos do Supabase.
export const CID = Deno.env.get("GOOGLE_CLIENT_ID") || "";
const CSECRET = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
export const configurado = !!(CID && CSECRET);

// ---------- estado assinado (evita que alguém forje o retorno do Google) ----------
const enc = new TextEncoder();
const b64u = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function hmac(txt: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(CSECRET + "|kgd-yt"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, enc.encode(txt)));
}
export async function assinar(o: Record<string, unknown>) { const p = b64u(enc.encode(JSON.stringify(o))); return p + "." + (await hmac(p)); }
export async function conferir(s: string) {
  const [p, sig] = (s || "").split(".");
  if (!p || !sig || (await hmac(p)) !== sig) return null;
  const o = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(p.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
  return o.exp > Date.now() ? o : null;
}

export async function token(refresh: string) {
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CID, client_secret: CSECRET, refresh_token: refresh, grant_type: "refresh_token" }) });
  const j = await r.json();
  if (!j.access_token) throw new Error("O Google recusou o acesso (" + (j.error_description || j.error || r.status) + "). Conecte o canal de novo.");
  return j.access_token as string;
}
export async function trocarCodigo(code: string, redirect: string) {
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: CID, client_secret: CSECRET, redirect_uri: redirect, grant_type: "authorization_code" }) });
  return await r.json();
}
