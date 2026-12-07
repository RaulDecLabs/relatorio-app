import { Link, useRouterState } from "@tanstack/react-router";
import {
  FileText,
  LayoutTemplate,
  Settings,
  UserCog,
  TrendingUp,
  ListChecks,
  Bell,
} from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { useRoles } from "@/hooks/use-role";
import { UserPanel } from "./app-topbar";

// Dashboard, Clientes, Integrações, Automações e Custos saíram do menu:
// dependem de tabelas/dados que não existem em produção ou são só placeholder.
// O código continua no repo pra quando forem retomados.
const mainItems = [
  { title: "Relatórios de Canais", url: "/reports", icon: FileText, staffOnly: false },
  { title: "Parecer Executivo", url: "/templates", icon: LayoutTemplate, staffOnly: false },
];

const adminItems = [
  { title: "Gestão de Usuários", url: "/users", icon: UserCog },
  { title: "Roadmap", url: "/roadmap", icon: ListChecks },
  { title: "Configurações", url: "/settings", icon: Settings },
];

export function AppSidebar() {
  const { state } = useSidebar();
  const collapsed = state === "collapsed";
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const { isAdmin, isStaff } = useRoles();

  const isActive = (url: string) =>
    pathname === url || pathname.startsWith(url + "/");

  const renderItem = (item: { title: string; url: string; icon: any }) => (
    <SidebarMenuItem key={item.url}>
      <SidebarMenuButton
        asChild
        isActive={isActive(item.url)}
        className="h-10 text-[12.5px] font-medium text-sidebar-foreground hover:bg-transparent hover:text-foreground data-[active=true]:bg-transparent data-[active=true]:font-semibold data-[active=true]:text-foreground [&[data-active=true]>svg]:text-primary"
      >
        <Link to={item.url} className="flex items-center gap-4">
          <item.icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />
          {!collapsed && <span>{item.title}</span>}
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );

  return (
    <Sidebar collapsible="icon" className="border-r border-sidebar-border">
      <SidebarHeader>
        <div className="flex items-center justify-between px-3 pt-7 pb-8">
          <div className="flex items-center gap-2.5">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground shadow-[0_6px_16px_rgb(11_92_255/0.35)]">
              <TrendingUp className="h-4.5 w-4.5" strokeWidth={2.25} />
            </div>
            {!collapsed && <div className="text-[15px] font-extrabold text-foreground">InsightOS</div>}
          </div>
          {!collapsed && (
            <div className="relative text-primary">
              <Bell className="h-4.5 w-4.5" strokeWidth={1.75} />
              <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-primary" />
            </div>
          )}
        </div>
      </SidebarHeader>
      <SidebarContent className="px-3">
        <SidebarGroup>
          {!collapsed && (isStaff || isAdmin) && (
            <SidebarGroupLabel className="label-caps">Principal</SidebarGroupLabel>
          )}
          <SidebarGroupContent>
            <SidebarMenu className="gap-1">{mainItems.map(renderItem)}</SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {isAdmin && (
          <SidebarGroup className="mt-2">
            {!collapsed && <SidebarGroupLabel className="label-caps">Administração</SidebarGroupLabel>}
            <SidebarGroupContent>
              <SidebarMenu className="gap-1">{adminItems.map(renderItem)}</SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter className="p-0">
        <UserPanel collapsed={collapsed} />
      </SidebarFooter>
    </Sidebar>
  );
}
