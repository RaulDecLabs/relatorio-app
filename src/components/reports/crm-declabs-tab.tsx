import { useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  Users, Target, Handshake, CheckCircle2, ShoppingBag, DollarSign, Wallet, Receipt,
  Compass, Package, RotateCcw, Database,
} from "lucide-react";
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
} from "recharts";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  SectionTitle, CustomKpiCard, CustomChartTooltip, ProgressBreakdownRow, ReportConfig,
} from "@/components/reports/report-ui";

export interface CrmLead {
  lead_id: string;
  data_criacao: string | null;
  origem: string | null;
  estagio_funil: string | null;
  status: string | null;
  valor_estimado: number | null;
  atualizado_em?: string | null;
}

export interface CrmPedido {
  pedido_id: string;
  data_venda: string;
  produto: string | null;
  valor_venda: number | null;
  valor_liquido: number | null;
  situacao: string;
  atualizado_em?: string | null;
}

interface CrmDeclabsTabProps {
  activeReport: ReportConfig;
  startDateStr: string;
  endDateStr: string;
  leads?: CrmLead[];
  pedidos?: CrmPedido[];
}

// Mesmas etapas e nomes do CRM (src/lib/painel.ts do CRM DecLabs).
const ETAPAS: { id: string; nome: string }[] = [
  { id: "prospeccao", nome: "Prospecção" },
  { id: "qualificacao", nome: "Qualificação" },
  { id: "proposta", nome: "Proposta" },
  { id: "fechamento", nome: "Fechamento" },
];

const ETAPAS_ABERTAS = ["prospeccao", "qualificacao", "proposta"];

/** "R$ 19k", como os rótulos do painel do CRM. */
function valorCurto(v: number): string {
  const n = (x: number, casas: number) => x.toLocaleString("pt-BR", { maximumFractionDigits: casas });
  if (Math.abs(v) >= 1_000_000) return `R$ ${n(v / 1_000_000, 1)}M`;
  if (Math.abs(v) >= 1_000) return `R$ ${n(v / 1_000, 0)}k`;
  return `R$ ${n(v, 0)}`;
}

const SITUACAO: Record<string, string> = {
  pago: "Pago",
  em_reclamacao: "Em reclamação",
  pendente: "Pendente",
  estornado: "Estornado",
  devolvido: "Devolvido",
  cancelado: "Cancelado",
};

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const num = (v: number) => v.toLocaleString("pt-BR");

/** Data (YYYY-MM-DD) no fuso de Brasília, para comparar com o período do relatório. */
function diaBR(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

const noPeriodo = (dia: string, ini: string, fim: string) => !!dia && dia >= ini && dia <= fim;

export function CrmDeclabsTab({ activeReport, startDateStr, endDateStr: fimRelatorio, leads = [], pedidos = [] }: CrmDeclabsTabProps) {
  // Os períodos do relatório terminam ontem (Google/GA4 só têm o dia fechado). O CRM é copiado a
  // cada 15 min, então, como no painel do CRM, o dia de hoje entra quando o período acaba ontem.
  const endDateStr = useMemo(() => {
    const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
    const ontem = new Date(hoje + "T12:00:00");
    ontem.setDate(ontem.getDate() - 1);
    return fimRelatorio === ontem.toISOString().slice(0, 10) ? hoje : fimRelatorio;
  }, [fimRelatorio]);

  // Mesmas regras do painel do CRM (src/lib/painel.ts do CRM DecLabs):
  // - entram os leads/negócios que chegaram no período;
  // - "Em negociação" = soma dos negócios nas etapas abertas (Prospecção, Qualificação, Proposta);
  // - "Valor ganho" = negócios na etapa Fechamento + valor líquido dos pedidos pagos do Mercado Livre;
  // - o funil ganha a linha "Mercado Livre" depois do Fechamento.
  const crm = useMemo(() => {
    const soma = (lista: CrmLead[]) => lista.reduce((s, l) => s + Number(l.valor_estimado || 0), 0);
    const etapa = (l: CrmLead) => l.estagio_funil || "prospeccao";

    const leadsPeriodo = leads.filter((l) => noPeriodo(diaBR(l.data_criacao), startDateStr, endDateStr));
    const ativos = leadsPeriodo.filter((l) => l.status !== "perdido");
    const perdidos = leadsPeriodo.filter((l) => l.status === "perdido" || etapa(l) === "perdido");
    const fechados = leadsPeriodo.filter((l) => etapa(l) === "fechamento");
    const abertos = leadsPeriodo.filter((l) => ETAPAS_ABERTAS.includes(etapa(l)));

    const pagosMl = pedidos.filter((p) => p.situacao === "pago" && noPeriodo(diaBR(p.data_venda), startDateStr, endDateStr));
    const valorMl = pagosMl.reduce((s, p) => s + Number(p.valor_liquido || 0), 0);

    const funil = ETAPAS.map((e) => {
      const daEtapa = leadsPeriodo.filter((l) => etapa(l) === e.id);
      return { name: e.nome, qtd: daEtapa.length, valor: soma(daEtapa), ml: false };
    });
    if (pedidos.length) funil.push({ name: "Mercado Livre", qtd: pagosMl.length, valor: valorMl, ml: true });
    const valorFunil = funil.reduce((s, f) => s + f.valor, 0);

    // "Novos esta semana" não depende do período, como no CRM (semana começa no domingo).
    const hoje = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) + "T00:00:00");
    const inicioSemana = new Date(hoje);
    inicioSemana.setDate(hoje.getDate() - hoje.getDay());
    const inicioSemanaStr = inicioSemana.toISOString().slice(0, 10);
    const novosSemana = leads.filter((l) => diaBR(l.data_criacao) >= inicioSemanaStr).length;

    const origens: Record<string, number> = {};
    leadsPeriodo.forEach((l) => {
      const o = l.origem?.trim() || "Não informada";
      origens[o] = (origens[o] || 0) + 1;
    });
    const origemData = Object.entries(origens)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);

    return {
      totalLeads: leads.length,
      novos: leadsPeriodo.length,
      leadsAtivos: ativos.length,
      novosSemana,
      valorGanho: soma(fechados) + valorMl,
      fechados: fechados.length,
      pedidosMl: pagosMl.length,
      emNegociacao: soma(abertos),
      negociosAbertos: abertos.length,
      perdidos: perdidos.length,
      funil,
      valorFunil,
      origemData,
    };
  }, [leads, pedidos, startDateStr, endDateStr]);

  const ml = useMemo(() => {
    const doPeriodo = pedidos.filter((p) => noPeriodo(diaBR(p.data_venda), startDateStr, endDateStr));
    const pagos = doPeriodo.filter((p) => p.situacao === "pago");
    const bruto = pagos.reduce((s, p) => s + Number(p.valor_venda || 0), 0);
    const liquido = pagos.reduce((s, p) => s + Number(p.valor_liquido || 0), 0);
    const problemas = doPeriodo.filter((p) => ["devolvido", "estornado", "em_reclamacao", "cancelado"].includes(p.situacao));

    const porDia: Record<string, { date: string; pedidos: number; faturamento: number }> = {};
    pagos.forEach((p) => {
      const d = diaBR(p.data_venda);
      if (!porDia[d]) porDia[d] = { date: d, pedidos: 0, faturamento: 0 };
      porDia[d].pedidos += 1;
      porDia[d].faturamento += Number(p.valor_venda || 0);
    });
    const chart = Object.values(porDia)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => ({ ...d, faturamento: Math.round(d.faturamento * 100) / 100 }));

    const produtos: Record<string, { name: string; pedidos: number; bruto: number; liquido: number }> = {};
    pagos.forEach((p) => {
      const n = p.produto?.trim() || "Sem descrição";
      if (!produtos[n]) produtos[n] = { name: n, pedidos: 0, bruto: 0, liquido: 0 };
      produtos[n].pedidos += 1;
      produtos[n].bruto += Number(p.valor_venda || 0);
      produtos[n].liquido += Number(p.valor_liquido || 0);
    });
    const topProdutos = Object.values(produtos).sort((a, b) => b.bruto - a.bruto).slice(0, 10);

    const situacoes: Record<string, number> = {};
    doPeriodo.forEach((p) => { situacoes[p.situacao] = (situacoes[p.situacao] || 0) + 1; });

    return {
      totalPedidos: doPeriodo.length,
      pagos: pagos.length,
      bruto,
      liquido,
      ticket: pagos.length ? bruto / pagos.length : 0,
      taxa: bruto > 0 ? ((bruto - liquido) / bruto) * 100 : 0,
      problemas: problemas.length,
      chart,
      topProdutos,
      situacoes: Object.entries(situacoes).sort((a, b) => b[1] - a[1]),
    };
  }, [pedidos, startDateStr, endDateStr]);

  const ultimaSync = useMemo(() => {
    const datas = [...leads, ...pedidos].map((x) => x.atualizado_em).filter(Boolean) as string[];
    if (!datas.length) return null;
    const max = datas.reduce((a, b) => (a > b ? a : b));
    return new Date(max).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
  }, [leads, pedidos]);

  if (leads.length === 0 && pedidos.length === 0) {
    return (
      <Card className="p-12 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-sm bg-primary text-primary-foreground">
          <Database className="h-6 w-6" />
        </div>
        <h3 className="mt-4 text-lg font-semibold">Nenhum dado do CRM DecLabs ainda</h3>
        <p className="mt-2 text-sm text-muted-foreground max-w-md mx-auto">
          O importador copia os leads e os pedidos do Mercado Livre da {activeReport.name} uma vez por dia.
          Assim que a primeira cópia rodar, os números aparecem aqui.
        </p>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {/* ---------------- Funil de vendas ---------------- */}
      <SectionTitle
        title="Funil de Vendas (CRM DecLabs)"
        description={`Negócios que entraram de ${startDateStr.split("-").reverse().join("/")} a ${endDateStr.split("-").reverse().join("/")}, com as mesmas regras do painel do CRM.${ultimaSync ? ` Atualizado em ${ultimaSync}.` : ""}`}
        icon={Target}
      />

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <CustomKpiCard label="Leads ativos" value={num(crm.leadsAtivos)} icon={Users} hint={`${num(crm.novosSemana)} novos esta semana`} color="blue" />
        <CustomKpiCard label="Valor ganho" value={brl(crm.valorGanho)} icon={CheckCircle2}
          hint={`${num(crm.fechados)} ${crm.fechados === 1 ? "negócio" : "negócios"} · ${num(crm.pedidosMl)} pedidos ML`} color="green" />
        <CustomKpiCard label="Em negociação" value={brl(crm.emNegociacao)} icon={Handshake}
          hint={`${num(crm.negociosAbertos)} ${crm.negociosAbertos === 1 ? "negócio aberto" : "negócios abertos"}`} color="amber" />
        <CustomKpiCard label="Perdidos" value={num(crm.perdidos)} icon={RotateCcw} hint={`De ${num(crm.novos)} leads que entraram`} color="red" />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle className="text-base font-semibold">Funil por etapa</CardTitle>
              <CardDescription className="mt-1.5">Quantidade e valor de cada etapa no período.</CardDescription>
            </div>
            <span className="rounded-sm border border-foreground/15 px-2 py-1 text-xs font-semibold whitespace-nowrap">
              {valorCurto(crm.valorFunil)} no funil
            </span>
          </CardHeader>
          <CardContent className="space-y-1">
            {crm.funil.map((f) => {
              const pct = crm.valorFunil > 0 ? (f.valor / crm.valorFunil) * 100 : 0;
              return (
                <div key={f.name} className="py-2.5">
                  <div className="flex items-center justify-between text-sm mb-1.5">
                    <span className="font-medium text-foreground">
                      {f.name}
                      <span className="ml-2 rounded-sm bg-secondary px-1.5 py-0.5 text-[11px] font-semibold text-foreground/70">{num(f.qtd)}</span>
                    </span>
                    <span className="text-xs font-semibold text-foreground" title={brl(f.valor)}>
                      {valorCurto(f.valor)}
                      <span className="ml-2 font-normal text-muted-foreground">{pct.toFixed(0)}%</span>
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-secondary rounded-full overflow-hidden">
                    <div className={`h-full rounded-full transition-all duration-500 ${f.ml ? "bg-amber-300" : "bg-foreground"}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <Compass className="h-4 w-4" /> Origem dos novos leads
            </CardTitle>
            <CardDescription>Por onde chegaram os leads do período.</CardDescription>
          </CardHeader>
          <CardContent>
            {crm.origemData.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhum lead novo no período.</p>
            ) : (
              crm.origemData.map((o) => (
                <ProgressBreakdownRow key={o.name} label={o.name} sessions={o.count} total={crm.novos} color="green" />
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* ---------------- Mercado Livre ---------------- */}
      <SectionTitle
        title="Vendas no Mercado Livre"
        description="Pedidos do período, recebidos pelo Mercado Pago. Faturamento e líquido contam só os pedidos pagos."
        icon={ShoppingBag}
      />

      {pedidos.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Este CRM não tem pedidos do Mercado Livre.
        </Card>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <CustomKpiCard label="Pedidos pagos" value={num(ml.pagos)} icon={ShoppingBag} hint={`${num(ml.totalPedidos)} pedidos no período`} color="blue" />
            <CustomKpiCard label="Faturamento bruto" value={brl(ml.bruto)} icon={DollarSign} hint="Valor das vendas pagas" color="green" />
            <CustomKpiCard label="Valor líquido" value={brl(ml.liquido)} icon={Wallet} hint={`${ml.taxa.toFixed(1)}% ficaram em taxas e frete`} color="amber" />
            <CustomKpiCard label="Ticket médio" value={brl(ml.ticket)} icon={Receipt} hint={ml.problemas ? `${ml.problemas} devolução/reclamação` : "Sem devoluções no período"} color={ml.problemas ? "red" : "green"} />
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base font-semibold">Vendas pagas por dia</CardTitle>
              <CardDescription>Faturamento bruto de cada dia do período.</CardDescription>
            </CardHeader>
            <CardContent>
              {ml.chart.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhuma venda paga no período.</p>
              ) : (
                <div className="h-72 w-full pt-2">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={ml.chart} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e9eef7" strokeOpacity={0.5} />
                      <XAxis dataKey="date" stroke="#a3aed0" fontSize={11} tickLine={false} axisLine={false} dy={8}
                        tickFormatter={(v) => { const [, m, d] = String(v).split("-"); return `${d}/${m}`; }} />
                      <YAxis stroke="#a3aed0" fontSize={11} tickLine={false} axisLine={false} dx={-8} />
                      <Tooltip content={<CustomChartTooltip />} cursor={{ fill: "#0b5cff", fillOpacity: 0.04 }} />
                      <Bar dataKey="faturamento" name="Faturamento (R$)" fill="#0b5cff" stroke="#0b5cff" radius={[2, 2, 0, 0]} maxBarSize={36} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </CardContent>
          </Card>

          <div className="grid gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2 overflow-hidden">
              <CardHeader>
                <CardTitle className="text-base font-semibold flex items-center gap-2">
                  <Package className="h-4 w-4" /> Produtos mais vendidos
                </CardTitle>
                <CardDescription>Pedidos pagos no período, por faturamento.</CardDescription>
              </CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                {ml.topProdutos.length === 0 ? (
                  <p className="text-sm text-muted-foreground px-6 pb-6">Nenhuma venda paga no período.</p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="pl-6">Produto</TableHead>
                        <TableHead className="text-center">Pedidos</TableHead>
                        <TableHead className="text-right">Bruto</TableHead>
                        <TableHead className="text-right pr-6">Líquido</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {ml.topProdutos.map((p) => (
                        <TableRow key={p.name}>
                          <TableCell className="pl-6 py-3 text-sm max-w-[320px]">
                            <span className="line-clamp-2" title={p.name}>{p.name}</span>
                          </TableCell>
                          <TableCell className="text-center text-sm">{num(p.pedidos)}</TableCell>
                          <TableCell className="text-right text-sm font-semibold">{brl(p.bruto)}</TableCell>
                          <TableCell className="text-right pr-6 text-sm text-muted-foreground">{brl(p.liquido)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base font-semibold">Situação dos pedidos</CardTitle>
                <CardDescription>Todos os pedidos do período.</CardDescription>
              </CardHeader>
              <CardContent>
                {ml.situacoes.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nenhum pedido no período.</p>
                ) : (
                  ml.situacoes.map(([s, n]) => (
                    <ProgressBreakdownRow key={s} label={SITUACAO[s] || s} sessions={n} total={ml.totalPedidos}
                      color={s === "pago" ? "green" : s === "pendente" ? "amber" : "purple"} />
                  ))
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
