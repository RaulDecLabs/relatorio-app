/**
 * Dossiê do parecer executivo.
 *
 * Todos os números que a IA recebe são calculados aqui, no servidor, a partir das tabelas do
 * relatório. A IA só interpreta; ela nunca soma, divide ou estima. O mesmo dossiê é salvo junto
 * com o parecer, e a tela mostra exatamente os números que a IA leu.
 *
 * Cuidados com as fontes:
 *  - GA4: uma linha de TOTAL por dia + quebras por origem/cidade/dispositivo/página
 *    (src/lib/ga4/linhas.ts). Usuários do período vêm do GA4 ao vivo: não se somam dias.
 *  - O Supabase devolve no máximo 1000 linhas por consulta: tudo aqui é paginado.
 *  - CRM DecLabs: cada linha de produto tem um funil com etapas próprias (ex.: funil_xxx__3);
 *    o nome e o tipo (aberta/ganho/perdido) vêm de reports_config.crm_pipelines.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { separarGa4, type Ga4Separado } from "../ga4/linhas";
import { usuariosDoPeriodo, type UsuariosPeriodo } from "../ga4/ao-vivo";

export const DOSSIE_VERSAO = 2;

// ───────────────────────────── utilidades ─────────────────────────────

const r2 = (v: number) => Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;
const r1 = (v: number) => Math.round((Number.isFinite(v) ? v : 0) * 10) / 10;
const div = (a: number, b: number) => (b > 0 ? a / b : 0);
const pct = (a: number, b: number) => r1(div(a, b) * 100);
const n = (v: any) => Number(v) || 0;

/** Variação percentual atual x anterior (null quando não há base de comparação). */
export function variacao(atual: number, anterior: number): number | null {
  if (!anterior) return atual ? null : 0;
  return r1(((atual - anterior) / anterior) * 100);
}

function addDias(iso: string, dias: number): string {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

function diasEntre(ini: string, fim: string): number {
  return Math.round((Date.parse(fim + "T12:00:00Z") - Date.parse(ini + "T12:00:00Z")) / 86400000) + 1;
}

/** Dia (YYYY-MM-DD) no fuso de Brasília. */
function diaBR(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

function topN<T>(lista: T[], chave: (t: T) => number, qtd: number): T[] {
  return [...lista].sort((a, b) => chave(b) - chave(a)).slice(0, qtd);
}

/** Lê todas as linhas de uma consulta, paginando de 1000 em 1000 (limite do Supabase). */
async function lerTudo(
  sb: SupabaseClient,
  tabela: string,
  colunas: string,
  filtro: (q: any) => any,
  ordem = "id",
): Promise<any[]> {
  const out: any[] = [];
  const pagina = 1000;
  for (let de = 0; ; de += pagina) {
    const q = filtro(sb.from(tabela as any).select(colunas)).order(ordem, { ascending: true }).range(de, de + pagina - 1);
    const { data, error } = await q;
    if (error) throw new Error(`${tabela}: ${error.message}`);
    out.push(...(data || []));
    if (!data || data.length < pagina) return out;
  }
}

async function ultimaData(sb: SupabaseClient, tabela: string, coluna: string, filtro?: (q: any) => any): Promise<string | null> {
  let q = sb.from(tabela as any).select(coluna);
  if (filtro) q = filtro(q);
  const { data, error } = await q.order(coluna, { ascending: false }).limit(1);
  if (error || !data?.length) return null;
  const v = (data[0] as any)[coluna];
  return v ? String(v).slice(0, 10) : null;
}

// ───────────────────────────── tipos ─────────────────────────────

export interface Periodo {
  inicio: string;
  fim: string;
  dias: number;
}

export interface ReportCfg {
  id: string;
  name: string;
  table_name?: string | null;
  ads_table_name?: string | null;
  fb_ads_table_name?: string | null;
  gsc_table_name?: string | null;
  google_ads_id?: string | null;
  meta_ads_id?: string | null;
  gsc_url?: string | null;
  ga4_property_id?: string | null;
  crm_workspace_suffix?: string | null;
  crm_pipelines?: { id: string; nome: string; etapas: { id: string; nome: string; tipo: string }[] }[] | null;
  perfil_negocio?: string | null;
}

interface Bruto {
  ads: any[];
  meta: any[];
  ga4: Ga4Separado;
  /** Usuários únicos do período direto do GA4 (null se indisponível). */
  unicos: UsuariosPeriodo | null;
  gsc: any[];
  leads: any[];
  pedidos: any[];
  nectar: any[];
}

// ───────────────────────────── leitura ─────────────────────────────

async function lerFontes(sb: SupabaseClient, cfg: ReportCfg, ini: string, fim: string, comDetalhes: boolean): Promise<Bruto> {
  const porData = (q: any) => q.gte("metric_date", ini).lte("metric_date", fim);
  const vazio = Promise.resolve([] as any[]);

  const [ads, meta, ga4Linhas, gsc, unicos] = await Promise.all([
    cfg.ads_table_name
      ? lerTudo(sb, cfg.ads_table_name, "id,metric_date,campaign_name,impressions,clicks,cost,conversions,conversions_value", porData)
      : vazio,
    cfg.fb_ads_table_name
      ? lerTudo(sb, cfg.fb_ads_table_name, "id,metric_date,campaign_name,impressions,clicks,spend,conversions,conversions_value", porData)
      : vazio,
    cfg.table_name
      ? lerTudo(sb, cfg.table_name,
          "id,metric_date,scope,page_path,session_source,session_medium,city,device_category,browser,sessions,total_users,page_views,engaged_sessions,engagement_rate,average_session_duration",
          (q) => (comDetalhes ? porData(q) : porData(q).eq("page_path", "")))
      : vazio,
    cfg.gsc_table_name
      ? lerTudo(sb, cfg.gsc_table_name, comDetalhes ? "id,metric_date,query,page,clicks,impressions,position" : "id,metric_date,clicks,impressions,position", porData)
      : vazio,
    cfg.table_name ? usuariosDoPeriodo(cfg.ga4_property_id, ini, fim) : Promise.resolve(null),
  ]);

  // CRM: o filtro de data é feito no dia de Brasília, então busca com folga de 1 dia.
  const iniTs = addDias(ini, -1);
  const fimTs = addDias(fim, 2);
  let leads: any[] = [];
  let pedidos: any[] = [];
  let nectar: any[] = [];
  if (cfg.crm_workspace_suffix) {
    [leads, pedidos] = await Promise.all([
      lerTudo(sb, "crm_declabs_leads", "lead_id,data_criacao,origem,estagio_funil,status,valor_estimado",
        (q) => q.eq("report_id", cfg.id).gte("data_criacao", iniTs).lt("data_criacao", fimTs), "lead_id"),
      lerTudo(sb, "crm_declabs_ml_pedidos", "pedido_id,data_venda,produto,valor_venda,valor_liquido,situacao",
        (q) => q.eq("report_id", cfg.id).gte("data_venda", iniTs).lt("data_venda", fimTs), "pedido_id"),
    ]);
    leads = leads.filter((l) => { const d = diaBR(l.data_criacao); return d >= ini && d <= fim; });
    pedidos = pedidos.filter((p) => { const d = diaBR(p.data_venda); return d >= ini && d <= fim; });
  } else {
    // Nectar: oportunidades criadas no período + negócios fechados (ganhos/perdidos) no período.
    const [criados, fechados] = await Promise.all([
      lerTudo(sb, "nectar_deals", "id,deal_id,status,value,created_at,closed_at,origin_name,stage_name,loss_reason",
        (q) => q.eq("report_id", cfg.id).gte("created_at", iniTs).lt("created_at", fimTs)),
      lerTudo(sb, "nectar_deals", "id,deal_id,status,value,created_at,closed_at,origin_name,stage_name,loss_reason",
        (q) => q.eq("report_id", cfg.id).gte("closed_at", iniTs).lt("closed_at", fimTs)),
    ]);
    const mapa = new Map<string, any>();
    for (const d of [...criados, ...fechados]) mapa.set(d.id, d);
    nectar = [...mapa.values()];
  }

  const ga4 = separarGa4(ga4Linhas as any[]);
  if (!comDetalhes) ga4.origem = ga4.cidade = ga4.dispositivo = ga4.navegador = ga4.pagina = [];
  return { ads, meta, ga4, gsc: gsc as any[], unicos: unicos as UsuariosPeriodo | null, leads, pedidos, nectar };
}

// ───────────────────────────── cálculo ─────────────────────────────

function campanhas(linhas: any[], custo: "cost" | "spend") {
  const mapa = new Map<string, any>();
  for (const l of linhas) {
    const nome = l.campaign_name || "Sem nome";
    const c = mapa.get(nome) || { nome, investimento: 0, impressoes: 0, cliques: 0, conversoes: 0, valor_conversoes: 0, dias: new Set<string>() };
    c.investimento += n(l[custo]);
    c.impressoes += n(l.impressions);
    c.cliques += n(l.clicks);
    c.conversoes += n(l.conversions);
    c.valor_conversoes += n(l.conversions_value);
    if (n(l[custo]) > 0) c.dias.add(l.metric_date);
    mapa.set(nome, c);
  }
  return [...mapa.values()];
}

function resumoMidia(linhas: any[], custo: "cost" | "spend", totalPeriodoDias: number) {
  const camps = campanhas(linhas, custo);
  const inv = camps.reduce((s, c) => s + c.investimento, 0);
  const imp = camps.reduce((s, c) => s + c.impressoes, 0);
  const cli = camps.reduce((s, c) => s + c.cliques, 0);
  const conv = camps.reduce((s, c) => s + c.conversoes, 0);
  const valor = camps.reduce((s, c) => s + c.valor_conversoes, 0);
  const diasAtivos = new Set(linhas.filter((l) => n(l[custo]) > 0).map((l) => l.metric_date)).size;
  return {
    investimento: r2(inv),
    impressoes: imp,
    cliques: cli,
    conversoes: r2(conv),
    valor_conversoes: r2(valor),
    ctr_pct: pct(cli, imp),
    cpc: r2(div(inv, cli)),
    custo_por_conversao: r2(div(inv, conv)),
    dias_com_investimento: diasAtivos,
    dias_no_periodo: totalPeriodoDias,
    campanhas: topN(camps, (c) => c.investimento, 15).map((c) => ({
      nome: c.nome,
      investimento: r2(c.investimento),
      participacao_no_investimento_pct: pct(c.investimento, inv),
      impressoes: c.impressoes,
      cliques: c.cliques,
      ctr_pct: pct(c.cliques, c.impressoes),
      cpc: r2(div(c.investimento, c.cliques)),
      conversoes: r2(c.conversoes),
      custo_por_conversao: r2(div(c.investimento, c.conversoes)),
      dias_com_investimento: c.dias.size,
    })),
  };
}

function participacao(linhas: any[], chave: (l: any) => string, valor: (l: any) => number, qtd: number) {
  const mapa = new Map<string, number>();
  let total = 0;
  for (const l of linhas) {
    const k = chave(l);
    if (!k) continue;
    const v = valor(l);
    mapa.set(k, (mapa.get(k) || 0) + v);
    total += v;
  }
  return topN([...mapa.entries()], (e) => e[1], qtd).map(([nome, v]) => ({ nome, participacao_pct: pct(v, total) }));
}

function nomeCanalGa4(src: string, med: string): string {
  const s = (src || "").toLowerCase();
  const m = (med || "").toLowerCase();
  if (s === "(direct)" || m === "(none)") return "Direto";
  if (m === "cpc" || m === "ppc" || m === "paid") return s.includes("google") ? "Google Ads" : `Pago (${src})`;
  if (m === "organic") return s.includes("google") ? "Busca orgânica Google" : `Busca orgânica (${src})`;
  if (m === "referral") return /instagram|facebook|fb|whatsapp|wa\.me|linkedin|tiktok|youtube/.test(s) ? `Social (${src})` : `Referência (${src})`;
  if (/social|instagram|facebook/.test(m + s)) return `Social (${src})`;
  if (!src || src === "(not set)") return "Não identificado";
  return `${src} / ${med}`;
}

function resumoGa4(g: Ga4Separado, unicos: UsuariosPeriodo | null) {
  const totais = g.totais;
  const sess = totais.reduce((s, l) => s + n(l.sessions), 0);
  // Usuários não se somam por dia (o mesmo visitante contaria várias vezes): usa o número do GA4.
  const usu = unicos ? unicos.usuarios : totais.reduce((s, l) => s + n(l.total_users), 0);
  const pv = totais.reduce((s, l) => s + n(l.page_views), 0);
  const eng = totais.reduce((s, l) => s + n(l.engaged_sessions), 0);
  const dur = div(totais.reduce((s, l) => s + n(l.average_session_duration) * n(l.sessions), 0), sess);
  const base = {
    sessoes: sess,
    usuarios: usu,
    visualizacoes_de_pagina: pv,
    sessoes_engajadas: eng,
    taxa_engajamento_pct: pct(eng, sess),
    duracao_media_sessao_seg: Math.round(dur),
    paginas_por_sessao: r2(div(pv, sess)),
  };
  if (!g.origem.length && !g.pagina.length) return base;
  const limpo = (v: string) => (v && v !== "(not set)" ? v : "");
  return {
    ...base,
    origens_das_sessoes: participacao(g.origem, (l) => nomeCanalGa4(l.session_source, l.session_medium), (l) => n(l.sessions), 8),
    cidades: participacao(g.cidade, (l) => limpo(l.city), (l) => n(l.sessions), 10),
    dispositivos: participacao(g.dispositivo, (l) => limpo(l.device_category), (l) => n(l.sessions), 4),
    paginas_mais_vistas: (() => {
      const mapa = new Map<string, number>();
      for (const l of g.pagina) if (l.page_path) mapa.set(l.page_path, (mapa.get(l.page_path) || 0) + n(l.page_views));
      return topN([...mapa.entries()], (e) => e[1], 8).map(([pagina, v]) => ({ pagina, visualizacoes: v }));
    })(),
  };
}

function resumoGsc(linhas: any[], comDetalhes: boolean) {
  const cli = linhas.reduce((s, l) => s + n(l.clicks), 0);
  const imp = linhas.reduce((s, l) => s + n(l.impressions), 0);
  const posPond = div(linhas.reduce((s, l) => s + n(l.position) * n(l.impressions), 0), imp);
  const base = { cliques: cli, impressoes: imp, ctr_pct: pct(cli, imp), posicao_media: r1(posPond) };
  if (!comDetalhes || !linhas.length) return base;

  const mapa = new Map<string, { termo: string; cliques: number; impressoes: number; posPeso: number }>();
  for (const l of linhas) {
    const termo = l.query && l.query !== "sem termo" ? l.query : "";
    if (!termo) continue;
    const c = mapa.get(termo) || { termo, cliques: 0, impressoes: 0, posPeso: 0 };
    c.cliques += n(l.clicks);
    c.impressoes += n(l.impressions);
    c.posPeso += n(l.position) * n(l.impressions);
    mapa.set(termo, c);
  }
  const termos = [...mapa.values()].map((t) => ({
    termo: t.termo,
    cliques: t.cliques,
    impressoes: t.impressoes,
    ctr_pct: pct(t.cliques, t.impressoes),
    posicao_media: r1(div(t.posPeso, t.impressoes)),
  }));
  const paginas = new Map<string, { cliques: number; impressoes: number }>();
  for (const l of linhas) {
    if (!l.page) continue;
    const p = paginas.get(l.page) || { cliques: 0, impressoes: 0 };
    p.cliques += n(l.clicks);
    p.impressoes += n(l.impressions);
    paginas.set(l.page, p);
  }
  return {
    ...base,
    termos_com_mais_cliques: topN(termos.filter((t) => t.cliques > 0), (t) => t.cliques, 10),
    termos_com_mais_impressoes: topN(termos, (t) => t.impressoes, 10),
    // Termos já na 1ª/2ª página do Google (posição 4 a 20) e com volume: subir poucas posições traz cliques.
    oportunidades_seo: topN(termos.filter((t) => t.posicao_media >= 4 && t.posicao_media <= 20 && t.impressoes >= 10), (t) => t.impressoes, 8),
    paginas_com_mais_cliques: topN([...paginas.entries()], (e) => e[1].cliques, 5)
      .filter(([, v]) => v.cliques > 0)
      .map(([pagina, v]) => ({ pagina, cliques: v.cliques, impressoes: v.impressoes })),
  };
}

const ETAPAS_PADRAO = [
  { id: "prospeccao", nome: "Prospecção", tipo: "aberta" },
  { id: "qualificacao", nome: "Qualificação", tipo: "aberta" },
  { id: "proposta", nome: "Proposta", tipo: "aberta" },
  { id: "fechamento", nome: "Fechamento", tipo: "ganho" },
  { id: "perdido", nome: "Perdido", tipo: "perdido" },
];

function mapaEtapas(cfg: ReportCfg) {
  const mapa = new Map<string, { funil: string; etapa: string; tipo: string }>();
  const funis = cfg.crm_pipelines?.length ? cfg.crm_pipelines : [{ id: "default", nome: "Funil principal", etapas: ETAPAS_PADRAO }];
  for (const f of funis) for (const e of f.etapas || []) mapa.set(e.id, { funil: f.nome, etapa: e.nome, tipo: e.tipo });
  return mapa;
}

function resumoCrmDeclabs(cfg: ReportCfg, leads: any[], pedidos: any[]) {
  const etapas = mapaEtapas(cfg);
  const info = (l: any) => {
    const e = etapas.get(l.estagio_funil || "prospeccao") || { funil: "Funil principal", etapa: l.estagio_funil || "Sem etapa", tipo: "aberta" };
    const tipo = l.status === "perdido" ? "perdido" : e.tipo;
    return { ...e, tipo };
  };
  const comInfo = leads.map((l) => ({ ...l, ...info(l), valor: n(l.valor_estimado) }));
  const abertos = comInfo.filter((l) => l.tipo === "aberta");
  const ganhos = comInfo.filter((l) => l.tipo === "ganho");
  const perdidos = comInfo.filter((l) => l.tipo === "perdido");

  const contagem = (lista: any[], chave: (l: any) => string) => {
    const m = new Map<string, { nome: string; leads: number; valor: number }>();
    for (const l of lista) {
      const k = chave(l) || "Não informado";
      const c = m.get(k) || { nome: k, leads: 0, valor: 0 };
      c.leads += 1;
      c.valor += l.valor;
      m.set(k, c);
    }
    return topN([...m.values()], (c) => c.leads, 10).map((c) => ({ ...c, valor: r2(c.valor) }));
  };

  const pagos = pedidos.filter((p) => p.situacao === "pago");
  const problemas = pedidos.filter((p) => ["cancelado", "devolvido", "estornado", "em_reclamacao"].includes(p.situacao));
  const bruto = pagos.reduce((s, p) => s + n(p.valor_venda), 0);
  const liquido = pagos.reduce((s, p) => s + n(p.valor_liquido), 0);
  const produtos = new Map<string, { produto: string; pedidos: number; faturamento: number }>();
  for (const p of pagos) {
    const k = p.produto || "Sem nome";
    const c = produtos.get(k) || { produto: k, pedidos: 0, faturamento: 0 };
    c.pedidos += 1;
    c.faturamento += n(p.valor_venda);
    produtos.set(k, c);
  }

  return {
    fonte: "CRM DecLabs",
    leads_novos: leads.length,
    leads_por_origem: contagem(comInfo, (l) => l.origem),
    leads_por_linha_de_produto: contagem(comInfo, (l) => l.funil),
    leads_por_etapa_atual: contagem(comInfo, (l) => `${l.funil} · ${l.tipo === "perdido" ? "Perdido" : l.etapa}`),
    negocios_em_aberto: abertos.length,
    valor_em_negociacao: r2(abertos.reduce((s, l) => s + l.valor, 0)),
    negocios_em_aberto_sem_valor_preenchido: abertos.filter((l) => !l.valor).length,
    negocios_ganhos: ganhos.length,
    valor_ganho_crm: r2(ganhos.reduce((s, l) => s + l.valor, 0)),
    negocios_perdidos: perdidos.length,
    mercado_livre: {
      pedidos_pagos: pagos.length,
      faturamento_bruto: r2(bruto),
      valor_liquido_recebido: r2(liquido),
      ticket_medio: r2(div(bruto, pagos.length)),
      pedidos_cancelados_devolvidos_ou_em_reclamacao: problemas.length,
      produtos_mais_vendidos: topN([...produtos.values()], (p) => p.pedidos, 6).map((p) => ({ ...p, faturamento: r2(p.faturamento) })),
    },
  };
}

function resumoNectar(deals: any[], ini: string, fim: string) {
  const noPer = (iso: string | null) => { const d = diaBR(iso); return !!d && d >= ini && d <= fim; };
  const st = (d: any) => String(d.status || "").toLowerCase();
  const criados = deals.filter((d) => noPer(d.created_at));
  const ganhos = deals.filter((d) => st(d).startsWith("ganh") && noPer(d.closed_at));
  const perdidos = deals.filter((d) => (st(d).startsWith("perd") || st(d).startsWith("descart")) && noPer(d.closed_at));
  const conta = (lista: any[], chave: (d: any) => string) => {
    const m = new Map<string, number>();
    for (const d of lista) { const k = chave(d) || "Não informado"; m.set(k, (m.get(k) || 0) + 1); }
    return topN([...m.entries()], (e) => e[1], 8).map(([nome, qtd]) => ({ nome, oportunidades: qtd }));
  };
  const receita = ganhos.reduce((s, d) => s + n(d.value), 0);
  return {
    fonte: "CRM Nectar",
    oportunidades_criadas: criados.length,
    oportunidades_por_origem: conta(criados, (d) => d.origin_name),
    oportunidades_em_aberto_criadas_no_periodo: criados.filter((d) => st(d).startsWith("abert")).length,
    negocios_ganhos: ganhos.length,
    receita_ganha: r2(receita),
    ticket_medio_ganho: r2(div(receita, ganhos.length)),
    negocios_perdidos_ou_descartados: perdidos.length,
    principais_motivos_de_perda: conta(perdidos, (d) => d.loss_reason),
  };
}

function serieDiaria(per: Periodo, b: Bruto, usaCrm: boolean) {
  const dias: Record<string, any> = {};
  for (let d = per.inicio; d <= per.fim; d = addDias(d, 1)) dias[d] = { data: d, investimento: 0, cliques: 0, sessoes: 0, leads: 0 };
  for (const l of b.ads) if (dias[l.metric_date]) { dias[l.metric_date].investimento += n(l.cost); dias[l.metric_date].cliques += n(l.clicks); if (!usaCrm) dias[l.metric_date].leads += n(l.conversions); }
  for (const l of b.meta) if (dias[l.metric_date]) { dias[l.metric_date].investimento += n(l.spend); dias[l.metric_date].cliques += n(l.clicks); if (!usaCrm) dias[l.metric_date].leads += n(l.conversions); }
  for (const l of b.ga4.totais) if (dias[l.metric_date]) dias[l.metric_date].sessoes += n(l.sessions);
  if (usaCrm) for (const l of b.leads) { const d = diaBR(l.data_criacao); if (dias[d]) dias[d].leads += 1; }
  return Object.values(dias).map((d: any) => ({ ...d, investimento: r2(d.investimento), leads: r2(d.leads) }));
}

function medir(cfg: ReportCfg, per: Periodo, b: Bruto, comDetalhes: boolean) {
  const google = resumoMidia(b.ads, "cost", per.dias);
  const meta = resumoMidia(b.meta, "spend", per.dias);
  const ga4 = resumoGa4(b.ga4, b.unicos);
  const gsc = resumoGsc(b.gsc, comDetalhes);
  const usaDeclabs = !!cfg.crm_workspace_suffix;
  const crm = usaDeclabs ? resumoCrmDeclabs(cfg, b.leads, b.pedidos) : resumoNectar(b.nectar, per.inicio, per.fim);

  const investimento = r2(google.investimento + meta.investimento);
  const conversoesMidia = r2(google.conversoes + meta.conversoes);
  const leads = usaDeclabs ? (crm as any).leads_novos : conversoesMidia;
  const vendas = usaDeclabs
    ? (crm as any).negocios_ganhos + (crm as any).mercado_livre.pedidos_pagos
    : (crm as any).negocios_ganhos;
  const receita = usaDeclabs
    ? r2((crm as any).valor_ganho_crm + (crm as any).mercado_livre.faturamento_bruto)
    : (crm as any).receita_ganha;

  return {
    periodo: per,
    resultado: {
      investimento_midia_total: investimento,
      leads,
      leads_fonte: usaDeclabs ? "CRM DecLabs (todas as origens: site, WhatsApp etc.)" : "Conversões registradas no Google Ads + Meta Ads",
      custo_por_lead: r2(div(investimento, leads)),
      conversoes_registradas_nas_plataformas_de_midia: conversoesMidia,
      vendas,
      vendas_fonte: usaDeclabs ? "Negócios em etapa de ganho no CRM + pedidos pagos no Mercado Livre" : "Negócios ganhos no Nectar (fechados no período)",
      receita,
      cliques_pagos: google.cliques + meta.cliques,
      sessoes_site: ga4.sessoes,
    },
    google_ads: google,
    meta_ads: meta,
    site_ga4: ga4,
    seo_search_console: gsc,
    crm,
    serie_diaria: serieDiaria(per, b, usaDeclabs),
  };
}

// ───────────────────────────── alertas e qualidade ─────────────────────────────

function gerarAlertas(cfg: ReportCfg, atual: any, anterior: any, frescor: Record<string, string | null>) {
  const alertas: string[] = [];
  const limitacoes: string[] = [];
  const g = atual.google_ads;
  const fimAtual = atual.periodo.fim;

  // Fontes paradas: última data bem antes do fim do período.
  const atraso = (d: string | null) => (d ? diasEntre(d, fimAtual) - 1 : null);
  const nomes: Record<string, string> = { google_ads: "Google Ads", meta_ads: "Meta Ads", ga4: "Google Analytics (GA4)", search_console: "Search Console", crm: cfg.crm_workspace_suffix ? "CRM DecLabs" : "CRM Nectar" };
  for (const [fonte, ultima] of Object.entries(frescor)) {
    const a = atraso(ultima);
    if (ultima && a !== null && a > 3) limitacoes.push(`${nomes[fonte]}: último dado recebido em ${ultima}; os dias seguintes do período estão sem dados dessa fonte (integração parada ou atrasada).`);
  }
  if (!cfg.meta_ads_id && atual.meta_ads.investimento === 0) limitacoes.push("Meta Ads: não há conta conectada para este cliente; o parecer considera só o Google Ads como mídia paga.");
  if (cfg.gsc_table_name && atual.seo_search_console.impressoes === 0) limitacoes.push("Search Console: sem dados no período; a leitura de SEO fica limitada.");
  if (atual.site_ga4.sessoes === 0) limitacoes.push("GA4: sem sessões registradas no período.");

  if (cfg.crm_workspace_suffix) {
    const crm = atual.crm;
    if (g.investimento > 0 && g.conversoes === 0 && crm.leads_novos > 0)
      alertas.push(`O Google Ads não registrou nenhuma conversão, mas o CRM recebeu ${crm.leads_novos} leads no período. A conversão do Google Ads provavelmente não está configurada ou não está sendo importada; por isso o custo por lead foi calculado com os leads do CRM, e não é possível afirmar quantos desses leads vieram do anúncio.`);
    if (crm.negocios_em_aberto_sem_valor_preenchido > 0)
      limitacoes.push(`${crm.negocios_em_aberto_sem_valor_preenchido} dos ${crm.negocios_em_aberto} negócios em aberto no CRM estão sem valor estimado preenchido; o valor em negociação está subestimado.`);
    limitacoes.push("O CRM registra a origem do lead (site, WhatsApp), mas não a campanha; não dá para atribuir cada lead a um anúncio específico.");
  }

  for (const c of g.campanhas) {
    if (c.participacao_no_investimento_pct >= 15 && c.conversoes === 0 && g.conversoes > 0)
      alertas.push(`A campanha "${c.nome}" recebeu ${c.participacao_no_investimento_pct}% do investimento do Google Ads e não registrou conversões.`);
  }
  if (g.investimento > 0 && g.dias_com_investimento < g.dias_no_periodo)
    alertas.push(`O Google Ads teve investimento em ${g.dias_com_investimento} dos ${g.dias_no_periodo} dias do período.`);

  const comparar = (rotulo: string, a: number, b: number) => {
    const v = variacao(a, b);
    if (v !== null && Math.abs(v) >= 30 && (a >= 5 || b >= 5))
      alertas.push(`${rotulo} ${v > 0 ? "subiu" : "caiu"} ${Math.abs(v).toLocaleString("pt-BR")}% em relação ao período anterior (de ${b.toLocaleString("pt-BR")} para ${a.toLocaleString("pt-BR")}).`);
  };
  comparar("O investimento em mídia", atual.resultado.investimento_midia_total, anterior.resultado.investimento_midia_total);
  comparar("O volume de leads", atual.resultado.leads, anterior.resultado.leads);
  comparar("O número de sessões no site", atual.resultado.sessoes_site, anterior.resultado.sessoes_site);
  comparar("O custo por lead", atual.resultado.custo_por_lead, anterior.resultado.custo_por_lead);
  comparar("O CPC do Google Ads", g.cpc, anterior.google_ads.cpc);

  return { alertas, limitacoes };
}

// ───────────────────────────── montagem ─────────────────────────────

export async function montarDossie(sb: SupabaseClient, cfg: ReportCfg, inicio: string, fim: string) {
  const dias = diasEntre(inicio, fim);
  const atualPer: Periodo = { inicio, fim, dias };
  const antPer: Periodo = { inicio: addDias(inicio, -dias), fim: addDias(inicio, -1), dias };

  const [brutoAtual, brutoAnt, frescorLista] = await Promise.all([
    lerFontes(sb, cfg, atualPer.inicio, atualPer.fim, true),
    lerFontes(sb, cfg, antPer.inicio, antPer.fim, false),
    Promise.all([
      cfg.ads_table_name ? ultimaData(sb, cfg.ads_table_name, "metric_date") : null,
      cfg.fb_ads_table_name && cfg.meta_ads_id ? ultimaData(sb, cfg.fb_ads_table_name, "metric_date") : null,
      cfg.table_name ? ultimaData(sb, cfg.table_name, "metric_date") : null,
      cfg.gsc_table_name ? ultimaData(sb, cfg.gsc_table_name, "metric_date") : null,
      cfg.crm_workspace_suffix
        ? ultimaData(sb, "crm_declabs_leads", "atualizado_em", (q) => q.eq("report_id", cfg.id)) // hora da última cópia do CRM
        : ultimaData(sb, "nectar_deals", "created_at", (q) => q.eq("report_id", cfg.id)),
    ]),
  ]);
  const frescor = {
    google_ads: frescorLista[0],
    meta_ads: frescorLista[1],
    ga4: frescorLista[2],
    search_console: frescorLista[3],
    crm: frescorLista[4],
  };

  const atual = medir(cfg, atualPer, brutoAtual, true);
  const anterior = medir(cfg, antPer, brutoAnt, false);
  const { alertas, limitacoes } = gerarAlertas(cfg, atual, anterior, frescor);

  const ra = atual.resultado;
  const rb = anterior.resultado;
  const crmParado = !!frescor.crm && diasEntre(frescor.crm, fim) - 1 > 3;
  const comparativo = {
    investimento_midia_total: { atual: ra.investimento_midia_total, anterior: rb.investimento_midia_total, variacao_pct: variacao(ra.investimento_midia_total, rb.investimento_midia_total) },
    leads: { atual: ra.leads, anterior: rb.leads, variacao_pct: variacao(ra.leads, rb.leads) },
    custo_por_lead: { atual: ra.custo_por_lead, anterior: rb.custo_por_lead, variacao_pct: variacao(ra.custo_por_lead, rb.custo_por_lead) },
    vendas: crmParado
      ? { atual: ra.vendas, anterior: rb.vendas, variacao_pct: null, observacao: `CRM sem dados novos desde ${frescor.crm}: vendas do período incompletas, comparação não confiável.` }
      : { atual: ra.vendas, anterior: rb.vendas, variacao_pct: variacao(ra.vendas, rb.vendas) },
    receita: crmParado
      ? { atual: ra.receita, anterior: rb.receita, variacao_pct: null, observacao: `CRM sem dados novos desde ${frescor.crm}: receita do período incompleta, comparação não confiável.` }
      : { atual: ra.receita, anterior: rb.receita, variacao_pct: variacao(ra.receita, rb.receita) },
    cliques_pagos: { atual: ra.cliques_pagos, anterior: rb.cliques_pagos, variacao_pct: variacao(ra.cliques_pagos, rb.cliques_pagos) },
    sessoes_site: { atual: ra.sessoes_site, anterior: rb.sessoes_site, variacao_pct: variacao(ra.sessoes_site, rb.sessoes_site) },
    ctr_google_ads_pct: { atual: atual.google_ads.ctr_pct, anterior: anterior.google_ads.ctr_pct, variacao_pct: variacao(atual.google_ads.ctr_pct, anterior.google_ads.ctr_pct) },
    cpc_google_ads: { atual: atual.google_ads.cpc, anterior: anterior.google_ads.cpc, variacao_pct: variacao(atual.google_ads.cpc, anterior.google_ads.cpc) },
    cliques_organicos: { atual: atual.seo_search_console.cliques, anterior: anterior.seo_search_console.cliques, variacao_pct: variacao(atual.seo_search_console.cliques, anterior.seo_search_console.cliques) },
  };

  // Funil de ponta a ponta (cada etapa com a taxa de passagem da anterior).
  const etapasFunil = [
    { etapa: "Impressões dos anúncios", valor: atual.google_ads.impressoes + atual.meta_ads.impressoes },
    { etapa: "Cliques nos anúncios", valor: ra.cliques_pagos },
    { etapa: "Sessões no site (todas as origens)", valor: ra.sessoes_site },
    { etapa: "Leads", valor: ra.leads },
    { etapa: "Vendas", valor: ra.vendas },
  ];
  const funil = etapasFunil.map((e, i) => {
    // Pedidos do Mercado Livre não passam pelo funil de leads: aí a taxa leads → vendas não faz sentido.
    const vendasMisturadas = e.etapa === "Vendas" && !!cfg.crm_workspace_suffix && (atual.crm as any).mercado_livre?.pedidos_pagos > 0;
    const anterior = etapasFunil[i - 1];
    return {
      ...e,
      taxa_sobre_etapa_anterior_pct: i > 0 && !vendasMisturadas && anterior.valor > 0 && e.valor <= anterior.valor ? pct(e.valor, anterior.valor) : null,
    };
  });

  return {
    versao: DOSSIE_VERSAO,
    cliente: cfg.name,
    perfil_do_negocio: cfg.perfil_negocio || "Perfil do negócio não cadastrado.",
    periodo_analisado: atualPer,
    periodo_de_comparacao: antPer,
    fontes_ativas: {
      google_ads: !!cfg.ads_table_name && !!cfg.google_ads_id,
      meta_ads: !!cfg.meta_ads_id,
      ga4: !!cfg.table_name,
      search_console: !!cfg.gsc_table_name && !!cfg.gsc_url,
      crm: cfg.crm_workspace_suffix ? "CRM DecLabs" : "CRM Nectar",
    },
    ultima_data_recebida_por_fonte: frescor,
    comparativo_com_periodo_anterior: comparativo,
    funil,
    alertas_calculados: alertas,
    limitacoes_dos_dados: limitacoes,
    atual,
    anterior: { resultado: anterior.resultado, google_ads: { ...anterior.google_ads, campanhas: undefined }, site_ga4: anterior.site_ga4, seo_search_console: anterior.seo_search_console },
  };
}

export type Dossie = Awaited<ReturnType<typeof montarDossie>>;

/** Versão do dossiê enviada à IA: sem a série diária longa (vira semanal acima de 31 dias). */
export function dossieParaIa(d: Dossie) {
  const serie = d.atual.serie_diaria;
  let serieIa: any = serie;
  if (serie.length > 31) {
    const semanas: any[] = [];
    for (let i = 0; i < serie.length; i += 7) {
      const bloco = serie.slice(i, i + 7);
      semanas.push({
        semana: `${bloco[0].data} a ${bloco[bloco.length - 1].data}`,
        investimento: r2(bloco.reduce((s: number, x: any) => s + x.investimento, 0)),
        cliques: bloco.reduce((s: number, x: any) => s + x.cliques, 0),
        sessoes: bloco.reduce((s: number, x: any) => s + x.sessoes, 0),
        leads: r2(bloco.reduce((s: number, x: any) => s + x.leads, 0)),
      });
    }
    serieIa = { por_semana: semanas };
  }
  return { ...d, atual: { ...d.atual, serie_diaria: serieIa } };
}
