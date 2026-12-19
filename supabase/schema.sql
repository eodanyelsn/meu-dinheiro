-- Meu dinheiro do dia: tabelas, cada usuário só vê os próprios dados
create table if not exists public.fin_config (
  user_id uuid primary key references auth.users(id) on delete cascade default auth.uid(),
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists public.fin_gastos (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  id text not null,
  d date not null,
  cat text not null,
  n text not null default '',
  v numeric(12,2) not null,
  ts bigint,
  primary key (user_id, id)
);
create table if not exists public.fin_push (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  sub jsonb not null,
  ua text,
  created_at timestamptz not null default now()
);
create index if not exists fin_gastos_user_d on public.fin_gastos(user_id, d);
create index if not exists fin_push_user on public.fin_push(user_id);
-- segredos lidos só pela função do servidor (sem nenhuma política = ninguém do app lê)
create table if not exists public.fin_secrets (k text primary key, v text not null);

alter table public.fin_config enable row level security;
alter table public.fin_gastos enable row level security;
alter table public.fin_push enable row level security;
alter table public.fin_secrets enable row level security;

create policy "fin_config dono" on public.fin_config for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "fin_gastos dono" on public.fin_gastos for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "fin_push dono" on public.fin_push for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
