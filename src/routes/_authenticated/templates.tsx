import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState, useEffect } from "react";
import { Calendar } from "lucide-react";
import { ExecutiveSummaryTab } from "@/components/reports/executive-summary-tab";
import { ParecerChat } from "@/components/reports/parecer-chat";
import { ErrorBoundary } from "@/components/error-boundary";
import { AppShell } from "@/components/app-shell";
import { PageHeader } from "@/components/page-header";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/hooks/use-auth";
import { useRoles } from "@/hooks/use-role";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/_authenticated/templates")({
  component: TemplatesPage,
});

// O parecer e o chat rodam no serviço Python (agente/): esta página só escolhe cliente e período.

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function periodo(range: string, customStart?: string, customEnd?: string) {
  if (range === "custom" && customStart && customEnd) return { startDateStr: customStart, endDateStr: customEnd };
  // Períodos terminam ontem: Google Ads/GA4/Search Console só têm o dia fechado.
  const end = new Date();
  end.setDate(end.getDate() - 1);
  const start = new Date(end);
  switch (range) {
    case "yesterday": break;
    case "30": start.setDate(start.getDate() - 29); break;
    case "90": start.setDate(start.getDate() - 89); break;
    case "this_month": start.setDate(1); break;
    case "last_month": {
      const primeiro = new Date(); primeiro.setDate(1); primeiro.setMonth(primeiro.getMonth() - 1);
      const ultimo = new Date(); ultimo.setDate(0);
      return { startDateStr: iso(primeiro), endDateStr: iso(ultimo) };
    }
    default: start.setDate(start.getDate() - 6);
  }
  return { startDateStr: iso(start), endDateStr: iso(end) };
}

function TemplatesPage() {
  const { user } = useAuth();
  const { isClient } = useRoles();
  const [selectedReportId, setSelectedReportId] = useState<string>("");
  const [dateRange, setDateRange] = useState<string>("7");
  const [customStartDate, setCustomStartDate] = useState<string>("");
  const [customEndDate, setCustomEndDate] = useState<string>("");

  const { startDateStr, endDateStr } = periodo(dateRange, customStartDate, customEndDate);

  const { data: reports = [], isLoading } = useQuery<{ id: string; name: string }[]>({
    queryKey: ["reports-configs-parecer", user?.id, isClient],
    queryFn: async () => {
      const { data, error } = await supabase.from("reports_config").select("id,name").order("created_at", { ascending: true });
      if (error) throw error;
      const list = data || [];
      if (isClient) {
        const assigned = user?.user_metadata?.assigned_report_id;
        return assigned ? list.filter((r) => r.id === assigned) : [];
      }
      return list;
    },
    enabled: !!user,
  });

  useEffect(() => {
    if (reports.length > 0 && !selectedReportId) setSelectedReportId(reports[0].id);
  }, [reports, selectedReportId]);

  const activeReport = reports.find((r) => r.id === selectedReportId);

  return (
    <AppShell>
      <PageHeader
        title="Parecer Executivo"
        description="Leitura estratégica do período: resultado de negócio, funil, canais e próximos passos."
        actions={
          <div className="flex flex-col items-center gap-3 sm:flex-row">
            {isClient ? (
              <div className="flex h-9 items-center rounded-md border border-border bg-card px-4 text-xs font-semibold text-foreground">
                {activeReport?.name || "Empresa vinculada"}
              </div>
            ) : (
              <Select value={selectedReportId} onValueChange={setSelectedReportId}>
                <SelectTrigger className="w-[180px] bg-card">
                  <SelectValue placeholder="Selecione o cliente" />
                </SelectTrigger>
                <SelectContent>
                  {reports.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}
                </SelectContent>
              </Select>
            )}

            <Select value={dateRange} onValueChange={setDateRange}>
              <SelectTrigger className="w-[180px] bg-card">
                <Calendar className="mr-2 h-4 w-4 text-muted-foreground" />
                <SelectValue placeholder="Período" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="yesterday">Ontem</SelectItem>
                <SelectItem value="7">Últimos 7 dias</SelectItem>
                <SelectItem value="30">Últimos 30 dias</SelectItem>
                <SelectItem value="90">Últimos 90 dias</SelectItem>
                <SelectItem value="this_month">Mês atual</SelectItem>
                <SelectItem value="last_month">Mês anterior</SelectItem>
                <SelectItem value="custom">Personalizado</SelectItem>
              </SelectContent>
            </Select>

            {dateRange === "custom" && (
              <div className="flex items-center gap-1.5">
                <Input type="date" className="h-9 w-[140px] bg-card text-xs" value={customStartDate} onChange={(e) => setCustomStartDate(e.target.value)} />
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">até</span>
                <Input type="date" className="h-9 w-[140px] bg-card text-xs" value={customEndDate} onChange={(e) => setCustomEndDate(e.target.value)} />
              </div>
            )}
          </div>
        }
      />

      <div className="mx-auto w-full max-w-6xl">
        {isLoading ? (
          <div className="flex justify-center py-20">
            <div className="h-10 w-10 animate-spin rounded-full border-b-2 border-primary" />
          </div>
        ) : !activeReport ? (
          <div className="py-20 text-center text-sm text-muted-foreground">Selecione um cliente para ver o parecer.</div>
        ) : startDateStr > endDateStr ? (
          <div className="py-20 text-center text-sm text-muted-foreground">O período escolhido ainda não tem dias fechados.</div>
        ) : (
          <ErrorBoundary>
            <ExecutiveSummaryTab
              activeReport={activeReport}
              startDateStr={startDateStr}
              endDateStr={endDateStr}
              isClient={isClient}
              days={dateRange}
            />
          </ErrorBoundary>
        )}
      </div>

      {activeReport && startDateStr <= endDateStr && (
        <ParecerChat
          reportId={activeReport.id}
          reportName={activeReport.name}
          startDateStr={startDateStr}
          endDateStr={endDateStr}
          periodoTipo={dateRange}
          isClient={isClient}
          nomeUsuario={(user?.user_metadata?.full_name as string) || user?.email || ""}
        />
      )}
    </AppShell>
  );
}
