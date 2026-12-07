import type { LucideIcon } from "lucide-react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface KpiCardProps {
  label: string;
  value: string;
  change?: number;
  icon?: LucideIcon;
  hint?: string;
}

export function KpiCard({ label, value, change, icon: Icon, hint }: KpiCardProps) {
  const positive = (change ?? 0) >= 0;
  return (
    <Card className="relative overflow-hidden transition-shadow hover:shadow-md">
      <CardContent className="p-6">
        <div className="flex items-start justify-between">
          {typeof change === "number" ? (
            <span className={cn("inline-flex items-center gap-0.5 text-[11px] font-bold", positive ? "text-success" : "text-destructive")}>
              {positive ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
              {Math.abs(change).toFixed(1)}%
            </span>
          ) : (
            <span />
          )}
          {Icon && <Icon className="h-4.5 w-4.5 text-primary" strokeWidth={1.75} />}
        </div>
        <div className="mt-2 text-[26px] font-semibold leading-tight text-foreground">{value}</div>
        <div className="mt-1 text-xs text-muted-foreground">{label}</div>
        {hint && <div className="mt-2 text-[11px] text-muted-foreground">{hint}</div>}
      </CardContent>
    </Card>
  );
}
