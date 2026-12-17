import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  Brain, RefreshCcw, Download, ArrowUp, ArrowDown, CheckCircle2, AlertTriangle, XCircle,
  Target, Filter, Megaphone, Globe, Users, ListChecks, Info, Minus,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip,
} from "recharts";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface ExecutiveSummaryTabProps {
  activeReport: { id: string; name: string };
  startDateStr: string;
  endDateStr: string;
  isClient: boolean;
  /** Tipo do período escolhido (7, 30, 90, this_month, last_month, yesterday, custom). */
  days: string;
}

/** Chamada autenticada ao serviço Python do parecer (agente/ no repositório). */
export async function agenteApi(caminho: string, init: RequestInit = {}) {
  const { data: s } = await supabase.auth.getSession();
  const token = s.session?.access_token;
  return fetch(`/agente-api${caminho}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
  });
}

const NOME_PERIODO: Record<string, string> = {
  yesterday: "Ontem", "7": "Últimos 7 dias", "30": "Últimos 30 dias", "90": "Últimos 90 dias",
  this_month: "Mês atual", last_month: "Mês anterior", custom: "Personalizado",
};

const brl = (v: number) => (v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const num = (v: number) => (v || 0).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
const dataBR = (iso: string) => iso ? iso.split("-").reverse().join("/") : "";

const STATUS = {
  bom: { rotulo: "No rumo", cls: "bg-highlight text-highlight-foreground", Icon: CheckCircle2 },
  atencao: { rotulo: "Pontos de atenção", cls: "bg-amber-100 text-amber-700", Icon: AlertTriangle },
  critico: { rotulo: "Ação urgente", cls: "bg-destructive/12 text-destructive", Icon: XCircle },
} as const;

const PRIORIDADE = {
  alta: "bg-destructive/12 text-destructive",
  media: "bg-amber-100 text-amber-700",
  baixa: "bg-muted text-muted-foreground",
} as const;

const RESPONSAVEL = { agencia: "Agência", cliente: "Cliente", agencia_e_cliente: "Agência + cliente" } as const;

function Variacao({ v, inverter = false }: { v: number | null | undefined; inverter?: boolean }) {
  if (v === null || v === undefined) return <span className="text-[11px] text-muted-foreground">sem comparação</span>;
  if (v === 0) return <span className="inline-flex items-center gap-0.5 text-[11px] font-bold text-muted-foreground"><Minus className="h-3 w-3" />0%</span>;
  const bom = inverter ? v < 0 : v > 0;
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-[11px] font-bold", bom ? "text-success" : "text-destructive")}>
      {v > 0 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
      {Math.abs(v).toLocaleString("pt-BR")}%
    </span>
  );
}

function Kpi({ rotulo, valor, comp, inverter, dica }: { rotulo: string; valor: string; comp?: any; inverter?: boolean; dica?: string }) {
  return (
    <Card className="transition-shadow hover:shadow-md">
      <CardContent className="p-5">
        <Variacao v={comp?.variacao_pct} inverter={inverter} />
        <div className="mt-1.5 text-[22px] font-medium leading-tight text-foreground">{valor}</div>
        <div className="mt-1 text-xs text-muted-foreground">{rotulo}</div>
        {dica && <div className="mt-1 text-[10px] text-muted-foreground/80">{dica}</div>}
      </CardContent>
    </Card>
  );
}

function Secao({ icon: Icon, titulo, descricao, children }: { icon: any; titulo: string; descricao?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4 break-inside-avoid">
      <div className="flex items-center gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-[0_6px_16px_rgb(11_92_255/0.3)]">
          <Icon className="h-4 w-4" />
        </div>
        <div>
          <h2 className="text-base font-bold text-foreground">{titulo}</h2>
          {descricao && <p className="text-xs text-muted-foreground">{descricao}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

function Leitura({ texto }: { texto?: string }) {
  if (!texto) return null;
  return <p className="text-sm leading-relaxed text-foreground/80">{texto}</p>;
}

function Barras({ itens, valor, rotulo }: { itens: any[]; valor: (i: any) => number; rotulo: (i: any) => string }) {
  const max = Math.max(1, ...itens.map(valor));
  return (
    <div className="space-y-2.5">
      {itens.map((i, k) => (
        <div key={k}>
          <div className="mb-1 flex items-center justify-between gap-3 text-xs">
            <span className="truncate font-medium text-foreground" title={i.nome}>{i.nome}</span>
            <span className="shrink-0 font-semibold text-foreground/80">{rotulo(i)}</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
            <div className="h-full rounded-full bg-primary" style={{ width: `${(valor(i) / max) * 100}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ExecutiveSummaryTab({ activeReport, startDateStr, endDateStr, isClient, days }: ExecutiveSummaryTabProps) {
  const queryClient = useQueryClient();
  const periodoTipo = days || "custom";
  const personalizado = periodoTipo === "custom";

  // O parecer fica salvo por cliente + TIPO de período ("Últimos 30 dias" muda de datas todo dia):
  // aparece para todos o último gerado, até alguém gerar outro. Personalizado continua por data.
  const { data: summary, isLoading } = useQuery({
    queryKey: ["executive-summary", activeReport?.id, periodoTipo, personalizado ? `${startDateStr}|${endDateStr}` : ""],
    enabled: !!activeReport?.id,
    queryFn: async () => {
      let q = supabase.from("executive_summaries").select("*").eq("report_id", activeReport.id);
      q = personalizado
        ? q.eq("period_start", startDateStr).eq("period_end", endDateStr)
        : q.eq("periodo_tipo" as any, periodoTipo);
      const { data, error } = await q.order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const gerar = useMutation({
    mutationFn: async () => {
      const res = await agenteApi("/parecer/gerar", {
        method: "POST",
        body: JSON.stringify({ reportId: activeReport.id, inicio: startDateStr, fim: endDateStr, periodoTipo }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) throw new Error(json.error || json.detail || `Falha ao gerar o parecer (${res.status})`);
      return json;
    },
    onSuccess: () => {
      toast.success("Parecer executivo gerado.");
      queryClient.invalidateQueries({ queryKey: ["executive-summary", activeReport?.id] });
    },
    onError: (e: any) => toast.error("Erro ao gerar parecer: " + e.message),
  });

  const gerando = gerar.isPending;
  const botaoGerar = (rotulo: string, grande = false) => !isClient && (
    <Button onClick={() => gerar.mutate()} disabled={gerando} size={grande ? "lg" : "sm"}>
      <RefreshCcw className={cn("h-4 w-4", gerando && "animate-spin")} />
      {gerando ? "Analisando os dados (até 1 min)..." : rotulo}
    </Button>
  );

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center">
        <div className="mb-4 h-10 w-10 animate-spin rounded-full border-b-2 border-primary" />
        <p className="text-sm text-muted-foreground">Buscando parecer executivo...</p>
      </div>
    );
  }

  const sd = (summary as any)?.summary_data;
  if (!sd || sd.versao !== 2) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center px-6 py-20 text-center">
          <Brain className="mb-4 h-12 w-12 text-primary/40" />
          <h3 className="mb-2 text-lg font-bold text-foreground">
            {sd ? "Parecer em formato antigo" : "Nenhum parecer para este período"}
          </h3>
          <p className="mb-8 max-w-md text-sm text-muted-foreground">
            {sd
              ? "Este parecer foi gerado pelo sistema anterior, que usava números incompletos. Gere de novo para ter a análise com os dados corrigidos."
              : isClient
                ? "O parecer deste período ainda não foi emitido pela agência."
                : "O parecer cruza mídia, site, busca orgânica e CRM do período e compara com o período anterior."}
          </p>
          {botaoGerar(sd ? "Gerar parecer atualizado" : "Gerar parecer", true)}
        </CardContent>
      </Card>
    );
  }

  const p = sd.parecer || {};
  const d = sd.dossie || {};
  const comp = d.comparativo_com_periodo_anterior || {};
  const at = d.atual || {};
  const usaDeclabs = at.crm?.fonte === "CRM DecLabs";
  const status = STATUS[(p.status_geral as keyof typeof STATUS) || "atencao"] || STATUS.atencao;
  const campanhas = [
    ...(at.google_ads?.campanhas || []).map((c: any) => ({ ...c, canal: "Google Ads" })),
    ...(at.meta_ads?.campanhas || []).map((c: any) => ({ ...c, canal: "Meta Ads" })),
  ];
  const serie = (at.serie_diaria || []).map((x: any) => ({ ...x, dia: dataBR(x.data).slice(0, 5) }));
  const funil = (d.funil || []).filter((e: any) => e.valor > 0);
  const ga4 = at.site_ga4 || {};
  const gsc = at.seo_search_console || {};
  const crm = at.crm || {};

  return (
    <div id="parecer-executivo-print-area" className="space-y-10 pb-16 animate-in fade-in duration-500">
      <style>{`
        @media print {
          body * { visibility: hidden; }
          #parecer-executivo-print-area, #parecer-executivo-print-area * { visibility: visible; }
          #parecer-executivo-print-area { position: absolute; left: 0; top: 0; width: 100%; padding: 0; }
          #parecer-executivo-print-area .no-print { display: none !important; }
          * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
      `}</style>

      {/* Capa */}
      <div className="relative overflow-hidden rounded-xl bg-gradient-to-br from-blue-700 via-primary to-blue-400 p-8 text-white shadow-xl md:p-12">
        <div className="absolute -right-20 -top-20 h-72 w-72 rounded-full bg-white/10 blur-3xl" />
        <div className="relative z-10">
          <div className="mb-8 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-sm border border-white/30 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.18em] text-white/85">Parecer executivo</span>
              <span className={cn("inline-flex items-center gap-1 rounded-sm px-2 py-1 text-[10px] font-bold uppercase tracking-[0.06em]", status.cls)}>
                <status.Icon className="h-3 w-3" /> {status.rotulo}
              </span>
            </div>
            <div className="no-print flex items-center gap-2">
              <Button onClick={() => window.print()} size="sm" variant="outline" className="border-white/30 bg-white/10 text-white hover:bg-white/20 hover:text-white">
                <Download className="h-3.5 w-3.5" /> Baixar PDF
              </Button>
              {!isClient && (
                <Button onClick={() => gerar.mutate()} disabled={gerando} size="sm" className="border border-white/30 bg-white/10 text-white shadow-none hover:bg-white/20">
                  <RefreshCcw className={cn("h-3.5 w-3.5", gerando && "animate-spin")} /> {gerando ? "Analisando..." : "Gerar novo parecer"}
                </Button>
              )}
            </div>
          </div>
          <h1 className="max-w-4xl text-3xl font-extrabold leading-tight md:text-5xl">{p.manchete}</h1>
          <p className="mt-4 max-w-3xl text-base text-white/80 md:text-lg">{p.subtitulo}</p>
          <div className="mt-8 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-white/70">
            <span className="font-bold text-white">{activeReport?.name}</span>
            <span>·</span>
            <span>{dataBR(d.periodo_analisado?.inicio)} a {dataBR(d.periodo_analisado?.fim)}</span>
            <span>·</span>
            <span>comparado com {dataBR(d.periodo_de_comparacao?.inicio)} a {dataBR(d.periodo_de_comparacao?.fim)}</span>
          </div>
        </div>
      </div>

      {/* Parecer salvo x período de hoje: o parecer fica até alguém gerar outro. */}
      {(d.periodo_analisado?.inicio !== startDateStr || d.periodo_analisado?.fim !== endDateStr) && (
        <div className="no-print -mt-6 flex flex-col gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2 text-muted-foreground">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span>
              Este é o último parecer de <b className="text-foreground">{NOME_PERIODO[periodoTipo] || "período"}</b>, emitido em{" "}
              {new Date(sd.gerado_em).toLocaleDateString("pt-BR")} e cobrindo {dataBR(d.periodo_analisado?.inicio)} a {dataBR(d.periodo_analisado?.fim)}.
              {" "}Hoje esse período vai de {dataBR(startDateStr)} a {dataBR(endDateStr)}.
            </span>
          </div>
          {!isClient && (
            <Button onClick={() => gerar.mutate()} disabled={gerando} size="sm" variant="outline" className="shrink-0">
              <RefreshCcw className={cn("h-3.5 w-3.5", gerando && "animate-spin")} /> {gerando ? "Analisando..." : "Atualizar para as datas de hoje"}
            </Button>
          )}
        </div>
      )}

      {/* Números do período (calculados pelo sistema, os mesmos que a IA leu) */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        <Kpi rotulo="Investimento em mídia" valor={brl(comp.investimento_midia_total?.atual)} comp={comp.investimento_midia_total} />
        <Kpi rotulo="Leads" valor={num(comp.leads?.atual)} comp={comp.leads} dica={usaDeclabs ? "CRM, todas as origens" : "conversões das plataformas"} />
        <Kpi rotulo="Custo por lead" valor={brl(comp.custo_por_lead?.atual)} comp={comp.custo_por_lead} inverter />
        <Kpi rotulo="Vendas" valor={num(comp.vendas?.atual)} comp={comp.vendas} dica={usaDeclabs ? "CRM + Mercado Livre" : "ganhas no Nectar"} />
        <Kpi rotulo="Receita" valor={brl(comp.receita?.atual)} comp={comp.receita} />
        <Kpi rotulo="Sessões no site" valor={num(comp.sessoes_site?.atual)} comp={comp.sessoes_site} />
      </div>

      {/* Resumo + destaques */}
      <Secao icon={Target} titulo="Resumo executivo">
        <Card>
          <CardContent className="p-6">
            <p className="text-[15px] leading-relaxed text-foreground">{p.resumo_executivo}</p>
          </CardContent>
        </Card>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {(p.destaques || []).map((x: any, i: number) => (
            <Card key={i} className={cn("border-l-4",
              x.tipo === "positivo" ? "border-l-success" : x.tipo === "negativo" ? "border-l-destructive" : "border-l-amber-400")}>
              <CardContent className="p-5">
                <div className="mb-1.5 text-sm font-bold text-foreground">{x.titulo}</div>
                <p className="text-[13px] leading-relaxed text-foreground/75">{x.texto}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </Secao>

      {/* Funil */}
      {funil.length > 0 && (
        <Secao icon={Filter} titulo="Funil do período" descricao="Do anúncio até a venda">
          <Card>
            <CardContent className="space-y-5 p-6">
              <div className="space-y-2">
                {funil.map((e: any, i: number) => (
                  <div key={i} className="flex items-center gap-3">
                    <div className="w-40 shrink-0 text-xs text-muted-foreground md:w-56">{e.etapa}</div>
                    <div className="flex-1">
                      <div className="flex h-9 items-center rounded-md bg-primary px-3 text-sm font-semibold text-primary-foreground"
                        style={{ width: `${100 - i * (60 / Math.max(1, funil.length - 1))}%`, opacity: 1 - i * 0.12 }}>
                        {num(e.valor)}
                      </div>
                    </div>
                    <div className="w-24 shrink-0 text-right text-[11px] text-muted-foreground">
                      {e.taxa_sobre_etapa_anterior_pct !== null && e.taxa_sobre_etapa_anterior_pct !== undefined
                        ? `${e.taxa_sobre_etapa_anterior_pct.toLocaleString("pt-BR")}% da etapa anterior` : ""}
                    </div>
                  </div>
                ))}
              </div>
              <Leitura texto={p.leitura_funil} />
            </CardContent>
          </Card>
        </Secao>
      )}

      {/* Mídia e campanhas */}
      <Secao icon={Megaphone} titulo="Canais e campanhas">
        {(p.leitura_canais || []).length > 0 && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {p.leitura_canais.map((c: any, i: number) => (
              <Card key={i}>
                <CardContent className="p-5">
                  <div className="mb-1.5 text-xs font-bold uppercase tracking-[0.06em] text-primary">{c.canal}</div>
                  <p className="text-[13px] leading-relaxed text-foreground/80">{c.leitura}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        {serie.some((x: any) => x.investimento > 0 || x.leads > 0) && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Investimento x leads por dia</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={serie} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e9eef7" />
                    <XAxis dataKey="dia" stroke="#a3aed0" fontSize={11} tickLine={false} axisLine={false} />
                    <YAxis yAxisId="r" stroke="#a3aed0" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v) => `R$${v}`} width={56} />
                    <YAxis yAxisId="l" orientation="right" stroke="#a3aed0" fontSize={11} tickLine={false} axisLine={false} allowDecimals={false} width={30} />
                    <Tooltip formatter={(v: number, nome: string) => [nome === "Investimento" ? brl(v) : num(v), nome]}
                      contentStyle={{ borderRadius: 6, border: "1px solid #e9eef7", fontSize: 12 }} />
                    <Bar yAxisId="r" dataKey="investimento" name="Investimento" fill="#bcd2ff" radius={[3, 3, 0, 0]} />
                    <Line yAxisId="l" type="monotone" dataKey="leads" name="Leads" stroke="#0b5cff" strokeWidth={3}
                      strokeDasharray="0.1 6" strokeLinecap="round" dot={false} activeDot={{ r: 5 }} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        )}

        {campanhas.length > 0 && (
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Campanha</TableHead>
                    <TableHead>Canal</TableHead>
                    <TableHead className="text-right">Investido</TableHead>
                    <TableHead className="text-right">Cliques</TableHead>
                    <TableHead className="text-right">CTR</TableHead>
                    <TableHead className="text-right">CPC</TableHead>
                    <TableHead className="text-right">Conversões</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {campanhas.map((c: any, i: number) => (
                    <TableRow key={i}>
                      <TableCell className="max-w-[280px] truncate text-xs font-medium" title={c.nome}>{c.nome}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{c.canal}</TableCell>
                      <TableCell className="text-right text-xs">{brl(c.investimento)}</TableCell>
                      <TableCell className="text-right text-xs">{num(c.cliques)}</TableCell>
                      <TableCell className="text-right text-xs">{num(c.ctr_pct)}%</TableCell>
                      <TableCell className="text-right text-xs">{brl(c.cpc)}</TableCell>
                      <TableCell className="text-right text-xs font-semibold">{num(c.conversoes)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )}
        <Leitura texto={p.leitura_campanhas} />

        {p.ponto_de_atencao?.texto && (
          <div className="rounded-md border-l-4 border-destructive bg-destructive/5 p-5">
            <div className="mb-1 flex items-center gap-2 text-sm font-bold text-destructive">
              <AlertTriangle className="h-4 w-4" /> {p.ponto_de_atencao.titulo}
            </div>
            <p className="text-[13px] leading-relaxed text-foreground/80">{p.ponto_de_atencao.texto}</p>
          </div>
        )}
      </Secao>

      {/* Site e SEO */}
      <Secao icon={Globe} titulo="Site e busca orgânica">
        <Leitura texto={p.leitura_site_seo} />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {(ga4.origens_das_sessoes || []).length > 0 && (
            <Card>
              <CardHeader className="pb-3"><CardTitle className="text-sm">De onde vêm as visitas</CardTitle><CardDescription className="text-xs">% das sessões</CardDescription></CardHeader>
              <CardContent><Barras itens={ga4.origens_das_sessoes} valor={(i) => i.participacao_pct} rotulo={(i) => `${num(i.participacao_pct)}%`} /></CardContent>
            </Card>
          )}
          {(ga4.cidades || []).length > 0 && (
            <Card>
              <CardHeader className="pb-3"><CardTitle className="text-sm">Cidades</CardTitle><CardDescription className="text-xs">% das sessões</CardDescription></CardHeader>
              <CardContent><Barras itens={ga4.cidades.slice(0, 8)} valor={(i) => i.participacao_pct} rotulo={(i) => `${num(i.participacao_pct)}%`} /></CardContent>
            </Card>
          )}
          {(gsc.termos_com_mais_impressoes || []).length > 0 && (
            <Card>
              <CardHeader className="pb-3"><CardTitle className="text-sm">Buscas no Google (orgânico)</CardTitle><CardDescription className="text-xs">{num(gsc.cliques)} cliques · {num(gsc.impressoes)} impressões · posição média {num(gsc.posicao_media)}</CardDescription></CardHeader>
              <CardContent className="space-y-2">
                {gsc.termos_com_mais_impressoes.slice(0, 7).map((t: any, i: number) => (
                  <div key={i} className="flex items-center justify-between gap-3 text-xs">
                    <span className="truncate font-medium" title={t.termo}>{t.termo}</span>
                    <span className="shrink-0 text-muted-foreground">{num(t.impressoes)} imp. · pos. {num(t.posicao_media)}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      </Secao>

      {/* CRM e vendas */}
      <Secao icon={Users} titulo="Leads e vendas" descricao={crm.fonte}>
        <Leitura texto={p.leitura_crm_vendas} />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {(crm.leads_por_origem || crm.oportunidades_por_origem || []).length > 0 && (
            <Card>
              <CardHeader className="pb-3"><CardTitle className="text-sm">Leads por origem</CardTitle></CardHeader>
              <CardContent>
                {crm.leads_por_origem
                  ? <Barras itens={crm.leads_por_origem} valor={(i) => i.leads} rotulo={(i) => `${num(i.leads)}`} />
                  : <Barras itens={crm.oportunidades_por_origem} valor={(i) => i.oportunidades} rotulo={(i) => `${num(i.oportunidades)}`} />}
              </CardContent>
            </Card>
          )}
          {(crm.leads_por_linha_de_produto || []).length > 0 && (
            <Card>
              <CardHeader className="pb-3"><CardTitle className="text-sm">Leads por linha de produto</CardTitle></CardHeader>
              <CardContent><Barras itens={crm.leads_por_linha_de_produto} valor={(i) => i.leads} rotulo={(i) => `${num(i.leads)}${i.valor ? ` · ${brl(i.valor)}` : ""}`} /></CardContent>
            </Card>
          )}
          {crm.mercado_livre?.pedidos_pagos > 0 && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm">Mercado Livre</CardTitle>
                <CardDescription className="text-xs">{num(crm.mercado_livre.pedidos_pagos)} pedidos pagos · {brl(crm.mercado_livre.faturamento_bruto)} bruto · {brl(crm.mercado_livre.valor_liquido_recebido)} líquido</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {crm.mercado_livre.produtos_mais_vendidos.map((x: any, i: number) => (
                  <div key={i} className="flex items-center justify-between gap-3 text-xs">
                    <span className="truncate font-medium" title={x.produto}>{x.produto}</span>
                    <span className="shrink-0 text-muted-foreground">{x.pedidos}× · {brl(x.faturamento)}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      </Secao>

      {/* Recomendações */}
      <Secao icon={ListChecks} titulo="Próximos passos" descricao="Em ordem de prioridade">
        <div className="space-y-3">
          {(p.recomendacoes || []).map((r: any, i: number) => (
            <Card key={i}>
              <CardContent className="flex gap-4 p-5">
                <div className="text-3xl font-extrabold leading-none text-primary/20">{String(i + 1).padStart(2, "0")}</div>
                <div className="flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn("rounded-sm px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.06em]", PRIORIDADE[r.prioridade as keyof typeof PRIORIDADE])}>Prioridade {r.prioridade === "media" ? "média" : r.prioridade}</span>
                    <span className="rounded-sm bg-accent px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.06em] text-accent-foreground">{RESPONSAVEL[r.responsavel as keyof typeof RESPONSAVEL]}</span>
                  </div>
                  <div className="text-sm font-bold text-foreground">{r.acao}</div>
                  <p className="text-[13px] text-foreground/75"><span className="font-semibold text-foreground/90">Por quê: </span>{r.motivo}</p>
                  <p className="text-[13px] text-foreground/75"><span className="font-semibold text-foreground/90">Resultado esperado: </span>{r.resultado_esperado}</p>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </Secao>

      {/* Limitações */}
      {(p.limitacoes || []).length > 0 && (
        <div className="rounded-md border border-border bg-card p-5">
          <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.06em] text-muted-foreground">
            <Info className="h-3.5 w-3.5" /> Sobre os dados
          </div>
          <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-muted-foreground">
            {p.limitacoes.map((l: string, i: number) => <li key={i}>{l}</li>)}
          </ul>
        </div>
      )}

      <div className="border-t border-border pt-5 text-center text-[11px] text-muted-foreground">
        {activeReport?.name} · parecer emitido em {new Date(sd.gerado_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })} · InsightOS
      </div>
    </div>
  );
}
