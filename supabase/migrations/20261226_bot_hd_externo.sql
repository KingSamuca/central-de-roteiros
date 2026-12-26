-- Bot: novo estado "hd" (vídeo pronto, guardado no HD externo, falta subir pelo Mac)
alter table public.kgd_bot_entregas drop constraint kgd_bot_entregas_status_check;
alter table public.kgd_bot_entregas add constraint kgd_bot_entregas_status_check
  check (status = any (array['entregue','producao','pausado','problema','upload','hd','nao_listado','agendado','publicado']));
-- O lembrete também roda quando só existe vídeo no HD
select cron.alter_job(jobid, command := replace(command, '''pausado'',''nao_listado''', '''pausado'',''hd'',''nao_listado''')) from cron.job where jobname='kgd-discord-lembretes';
