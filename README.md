# Meu dinheiro do dia

App pessoal de organização financeira: teto de gasto diário que se ajusta sozinho
(o que sobra ou passa num dia é redistribuído pelos dias que faltam no mês).

- Instalável no iPhone pelo Safari → Compartilhar → Adicionar à Tela de Início
- Dados no Supabase (tabelas `fin_*`), cada usuário só vê os próprios dados (RLS)
- Notificações (Web Push) enviadas pela função `supabase/functions/fin-notify`, chamada de hora em hora pelo pg_cron
