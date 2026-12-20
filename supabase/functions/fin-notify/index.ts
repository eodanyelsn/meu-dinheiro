// Envia as notificações do "Meu dinheiro do dia".
// Chamada de hora em hora pelo pg_cron (com x-cron-secret) ou pelo app (teste, com o login do usuário).
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const brl = (v: number) => (v < 0 ? "−" : "") + "R$ " + Math.abs(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pad = (n: number) => String(n).padStart(2, "0");

async function secrets() {
  const { data } = await sb.from("fin_secrets").select("k,v");
  return Object.fromEntries((data || []).map((r: any) => [r.k, r.v]));
}

// Mesma conta do app: teto do dia = (livre no mês − gasto até ontem) ÷ dias que faltam
function calc(cfg: any, gastos: any[], y: number, m: number, t: number) {
  const key = `${y}-${pad(m)}`, dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  // contas: se o teto usa só uma conta, conta só o que é dela
  const contas = Array.isArray(cfg.contas) && cfg.contas.length ? cfg.contas : [{ id: "bradesco" }, { id: "nubank" }];
  const contaOf = (x: any) => (contas.some((c: any) => c.id === x?.conta) ? x.conta : contas[0].id);
  const inSc = (x: any) => !cfg.tetoConta || contaOf(x) === cfg.tetoConta;
  const of = (arr: any[]) => (arr || []).filter((f) => (f.rec !== false || f.mes === key) && inSc(f));
  const renda = of(cfg.rendas).reduce((a, x) => a + (+x.v || 0), 0);
  const fixo = of(cfg.fixos).reduce((a, x) => a + (+x.v || 0), 0);
  const inv = cfg.inv || { v: 0, freq: "mes" };
  const invM = inSc(inv) ? (+inv.v || 0) * (inv.freq === "dia" ? dim : 1) : 0;
  const M = renda - fixo - invM;
  const byDay = Array(dim + 1).fill(0);
  for (const g of gastos) { if (String(g.d).startsWith(key) && inSc(g)) { const d = +String(g.d).slice(8, 10); if (d >= 1 && d <= dim) byDay[d] += +g.v; } }
  const allow = Array(dim + 1).fill(0); let acc = 0;
  for (let d = 1; d <= dim; d++) { allow[d] = (M - acc) / (dim - d + 1); acc += byDay[d]; }
  let before = 0; for (let d = 1; d < t; d++) before += byDay[d];
  return { key, dim, M, byDay, allow, before, allowT: (M - before) / (dim - t + 1), spentT: byDay[t], inv };
}

function localNow(tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz || "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour };
}

function messages(cfg: any, gastos: any[], mode: "manha" | "noite" | "test") {
  const n = localNow(cfg.notif?.tz);
  const r = calc(cfg, gastos, n.y, n.m, n.d);
  const out: any[] = [];
  const left = r.allowT - r.spentT, dl = r.dim - n.d;
  if (mode === "noite" || mode === "test") {
    if (!r.spentT) out.push({ title: "Anotou seus gastos de hoje?", body: `Você ainda tem ${brl(left)} pra hoje. Se não gastou nada, amanhã seu teto sobe.`, tag: "noite" });
    else if (left < 0) out.push({ title: `Fechando o dia ${brl(-left)} acima do teto`, body: dl ? `Isso tira ${brl(-left / dl)} de cada um dos ${dl} dias que faltam no mês.` : "Último dia do mês.", tag: "noite" });
    else out.push({ title: `Fechando o dia com ${brl(left)} sobrando`, body: dl ? `Se não gastar mais, amanhã seu teto vai para ${brl((r.M - r.before - r.spentT) / dl)}.` : "Último dia do mês — o que sobrar fica de saldo.", tag: "noite" });
  }
  if (mode === "manha") {
    if (n.d > 1) {
      const yd = n.d - 1, diff = r.allow[yd] - r.byDay[yd], rest = r.dim - yd;
      out.push(diff < 0
        ? { title: `Ontem você gastou ${brl(-diff)} a mais`, body: `Isso tirou ${brl(-diff / rest)} de cada dia que falta. Teto de hoje: ${brl(r.allowT)}.`, tag: "manha" }
        : { title: `Ontem sobrou ${brl(diff)}`, body: `Cada dia que falta ganhou ${brl(diff / rest)}. Teto de hoje: ${brl(r.allowT)}.`, tag: "manha" });
    } else out.push({ title: "Mês novo!", body: `Seu teto de hoje é ${brl(r.allowT)}.`, tag: "manha" });
    const iv = +r.inv.v || 0;
    if (iv > 0) {
      const daily = r.inv.freq === "dia", k = daily ? `${r.key}-${pad(n.d)}` : r.key, due = daily || n.d >= (+r.inv.dia || 1);
      if (due && !(r.inv.feito || {})[k]) out.push({ title: daily ? `Já investiu hoje seus ${brl(iv)}?` : `Dia de investir ${brl(iv)}`, body: "Abra o app e toque em \"Já investi\" quando fizer a aplicação.", tag: "inv" });
    }
  }
  return out;
}

async function sendTo(userId: string, msgs: any[]) {
  const { data: subs } = await sb.from("fin_push").select("endpoint,sub").eq("user_id", userId);
  let sent = 0;
  for (const s of subs || []) for (const msg of msgs) {
    try { await webpush.sendNotification(s.sub, JSON.stringify(msg), { TTL: 3600 }); sent++; }
    catch (e: any) { if (e?.statusCode === 404 || e?.statusCode === 410) await sb.from("fin_push").delete().eq("endpoint", s.endpoint); }
  }
  return sent;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const sec = await secrets();
  webpush.setVapidDetails("mailto:avisos@meu-dinheiro.app", sec.vapid_public, sec.vapid_private);
  const body = await req.json().catch(() => ({}));

  // teste pedido pelo app: só para o próprio usuário logado
  if (body.test) {
    const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: u } = await sb.auth.getUser(token);
    if (!u?.user) return json({ error: "não autorizado" }, 401);
    const [{ data: c }, { data: g }] = await Promise.all([
      sb.from("fin_config").select("data").eq("user_id", u.user.id).maybeSingle(),
      sb.from("fin_gastos").select("d,v,conta").eq("user_id", u.user.id),
    ]);
    const msgs = messages(c?.data || {}, g || [], "test").map((x) => ({ ...x, title: "Teste: " + x.title }));
    return json({ sent: await sendTo(u.user.id, msgs) });
  }

  // chamada do agendador (de hora em hora)
  if (req.headers.get("x-cron-secret") !== sec.cron) return json({ error: "não autorizado" }, 401);
  const { data: users } = await sb.from("fin_push").select("user_id");
  const ids = [...new Set((users || []).map((u: any) => u.user_id))];
  let total = 0;
  for (const id of ids) {
    const { data: c } = await sb.from("fin_config").select("data").eq("user_id", id).maybeSingle();
    const cfg = c?.data || {};
    const h = localNow(cfg.notif?.tz).h;
    const mode = h === (cfg.notif?.manha ?? 9) ? "manha" : h === (cfg.notif?.noite ?? 21) ? "noite" : null;
    if (!mode) continue;
    const { data: g } = await sb.from("fin_gastos").select("d,v,conta").eq("user_id", id);
    total += await sendTo(id as string, messages(cfg, g || [], mode));
  }
  return json({ ok: true, sent: total });
});
