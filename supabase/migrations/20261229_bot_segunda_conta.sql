-- Bot: segunda conta do Discord da mesma pessoa; a entrega guarda a mensagem de cada conta
alter table public.kgd_bot_pessoas add column if not exists discord2 text unique;
alter table public.kgd_bot_entregas add column if not exists msg2_canal text, add column if not exists msg2_id text;
-- O privado da segunda conta é aberto uma vez só (o Discord recusa abrir de novo em seguida)
alter table public.kgd_bot_pessoas add column if not exists dm2 text;
