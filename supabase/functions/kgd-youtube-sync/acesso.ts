// Acesso ao banco, ao Google e à conta de quem pediu. Os segredos vêm do ambiente da função.
import { createClient } from "jsr:@supabase/supabase-js@2";
export const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
export const admin = createClient(SB_URL, SERVICE, { auth: { persistSession: false } });

// ---------- quem está pedindo ----------
export async function quem(req: Request) {
  const auth = req.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  const u = createClient(SB_URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: user } = await u.auth.getUser(auth.slice(7));
  if (!user?.user) return null;
  const { data } = await u.rpc("kgd_roteiros_eu");
  return data && data.membro ? { id: user.user.id, aprovador: !!data.aprovador } : null;
}

// ---------- Google ----------
export async function g(url: string, at: string) {
  const r = await fetch(url, { headers: { Authorization: "Bearer " + at } });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || "Erro " + r.status);
  return j;
}
