-- Central: grava só os campos alterados (não passa por cima de edição feita ao mesmo tempo)
create or replace function public.kgd_rot_mesclar(p_id text, p_campos jsonb, p_tirar text[] default '{}')
returns void language sql security invoker set search_path to '' as $$
  update public.kgd_roteiros_itens set data = (data - p_tirar) || p_campos, updated_at = now() where id = p_id;
$$;
revoke all on function public.kgd_rot_mesclar(text, jsonb, text[]) from public, anon, authenticated;
grant execute on function public.kgd_rot_mesclar(text, jsonb, text[]) to service_role;
-- Confere o estado dos vídeos a cada 15 minutos (a chave interna é lida do banco, não fica aqui)
select cron.schedule('kgd-youtube-estados','*/15 * * * *',$c$select net.http_post(url:='https://vzpxlrypbiieuicbwtka.supabase.co/functions/v1/kgd-youtube-sync',body:='{"acao":"estados"}'::jsonb,headers:=jsonb_build_object('content-type','application/json','x-kgd-interno',(select chave_interna from public.kgd_bot_config limit 1)),timeout_milliseconds:=60000)$c$);
