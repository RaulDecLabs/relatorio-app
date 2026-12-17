"""
Dossiê do parecer executivo (porte em Python do antigo src/lib/parecer/dossie.ts).

Todos os números que a IA recebe são calculados aqui, a partir das tabelas do relatório.
A IA só interpreta; ela nunca soma, divide ou estima.

Cuidados com as fontes:
 - GA4: uma linha de TOTAL por dia + quebras por origem/cidade/dispositivo/página (coluna scope).
   Formato antigo (n8n, Multiperfil): total = linha sem página/origem/cidade; detalhes combinados.
   Usuários do período vêm do GA4 ao vivo: não se somam dias.
 - O Supabase devolve no máximo 1000 linhas por consulta: tudo é paginado (supa.selecionar).
 - CRM DecLabs: cada linha de produto tem um funil com etapas próprias; nomes e tipos
   (aberta/ganho/perdido) vêm de reports_config.crm_pipelines.
"""
from __future__ import annotations

import math
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone

from . import supa
from .ga4_vivo import usuarios_do_periodo

DOSSIE_VERSAO = 2
BRT = timezone(timedelta(hours=-3))

# ───────────────────────────── utilidades ─────────────────────────────


def _round(v: float, casas: int) -> float:
    if not isinstance(v, (int, float)) or not math.isfinite(v):
        return 0
    f = 10 ** casas
    x = math.floor(v * f + 0.5) / f  # igual ao Math.round do JavaScript
    return int(x) if x == int(x) else x


def r2(v): return _round(v, 2)
def r1(v): return _round(v, 1)
def div(a, b): return a / b if b > 0 else 0
def pct(a, b): return r1(div(a, b) * 100)


def n(v) -> float:
    try:
        x = float(v)
        return x if math.isfinite(x) else 0
    except (TypeError, ValueError):
        return 0


def variacao(atual, anterior):
    if not anterior:
        return None if atual else 0
    return r1((atual - anterior) / anterior * 100)


def add_dias(iso: str, dias: int) -> str:
    return (date.fromisoformat(iso) + timedelta(days=dias)).isoformat()


def dias_entre(ini: str, fim: str) -> int:
    return (date.fromisoformat(fim) - date.fromisoformat(ini)).days + 1


def dia_br(iso: str | None) -> str:
    """Dia (AAAA-MM-DD) no horário de Brasília."""
    if not iso:
        return ""
    try:
        d = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except ValueError:
        return str(iso)[:10]
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.astimezone(BRT).date().isoformat()


def top_n(lista, chave, qtd):
    return sorted(lista, key=chave, reverse=True)[:qtd]


def fmt_br(v) -> str:
    """Número no formato pt-BR (1.234,5), como toLocaleString('pt-BR')."""
    v = float(v)
    s = f"{v:,.3f}".rstrip("0").rstrip(".")
    return s.replace(",", "X").replace(".", ",").replace("X", ".")


def _ultima_data(tabela: str, coluna: str, filtros: dict | None = None) -> str | None:
    try:
        lin = supa.um(tabela, {"select": coluna, **(filtros or {}), "order": f"{coluna}.desc.nullslast"})
    except supa.ErroSupabase:
        return None
    v = (lin or {}).get(coluna)
    return str(v)[:10] if v else None


# ───────────────────────────── GA4: total x quebras ─────────────────────────────

QUEBRAS = ("origem", "cidade", "dispositivo", "navegador", "pagina")


def _eh_total(l: dict) -> bool:
    if l.get("scope") == "total":
        return True
    if l.get("scope") and l.get("scope") != "detail":
        return False
    return not any(l.get(k) for k in ("page_path", "session_source", "city", "device_category", "browser"))


def separar_ga4(linhas: list[dict]) -> dict:
    totais = [l for l in linhas if _eh_total(l)]
    if any(l.get("scope") in QUEBRAS for l in linhas):
        return {"totais": totais, **{q: [l for l in linhas if l.get("scope") == q] for q in QUEBRAS}, "formato_novo": True}
    det = [l for l in linhas if not _eh_total(l)] or linhas
    return {"totais": totais or linhas, **{q: det for q in QUEBRAS}, "formato_novo": False}


# ───────────────────────────── leitura ─────────────────────────────

def _por_data(ini: str, fim: str) -> dict:
    return {"and": f"(metric_date.gte.{ini},metric_date.lte.{fim})"}


def ler_fontes(cfg: dict, ini: str, fim: str, com_detalhes: bool) -> dict:
    pd = _por_data(ini, fim)
    tarefas = {}
    with ThreadPoolExecutor(max_workers=8) as ex:
        if cfg.get("ads_table_name"):
            tarefas["ads"] = ex.submit(supa.selecionar, cfg["ads_table_name"], {
                "select": "id,metric_date,campaign_name,impressions,clicks,cost,conversions,conversions_value", **pd})
        if cfg.get("fb_ads_table_name"):
            tarefas["meta"] = ex.submit(supa.selecionar, cfg["fb_ads_table_name"], {
                "select": "id,metric_date,campaign_name,impressions,clicks,spend,conversions,conversions_value", **pd})
        if cfg.get("table_name"):
            p = {"select": "id,metric_date,scope,page_path,session_source,session_medium,city,device_category,browser,"
                           "sessions,total_users,page_views,engaged_sessions,engagement_rate,average_session_duration", **pd}
            if not com_detalhes:
                p["page_path"] = "eq."
            tarefas["ga4"] = ex.submit(supa.selecionar, cfg["table_name"], p)
            tarefas["unicos"] = ex.submit(usuarios_do_periodo, cfg.get("ga4_property_id"), ini, fim)
        if cfg.get("gsc_table_name"):
            tarefas["gsc"] = ex.submit(supa.selecionar, cfg["gsc_table_name"], {
                "select": "id,metric_date,query,page,clicks,impressions,position" if com_detalhes else "id,metric_date,clicks,impressions,position", **pd})

        # CRM: filtro de data no dia de Brasília, então busca com folga.
        ini_ts, fim_ts = add_dias(ini, -1), add_dias(fim, 2)
        if cfg.get("crm_workspace_suffix"):
            rid = f"eq.{cfg['id']}"
            tarefas["leads"] = ex.submit(supa.selecionar, "crm_declabs_leads", {
                "select": "lead_id,data_criacao,origem,estagio_funil,status,valor_estimado", "report_id": rid,
                "and": f"(data_criacao.gte.{ini_ts},data_criacao.lt.{fim_ts})"}, "lead_id")
            tarefas["pedidos"] = ex.submit(supa.selecionar, "crm_declabs_ml_pedidos", {
                "select": "pedido_id,data_venda,produto,valor_venda,valor_liquido,situacao", "report_id": rid,
                "and": f"(data_venda.gte.{ini_ts},data_venda.lt.{fim_ts})"}, "pedido_id")
        else:
            col = "id,deal_id,status,value,created_at,closed_at,origin_name,stage_name,loss_reason"
            rid = f"eq.{cfg['id']}"
            tarefas["criados"] = ex.submit(supa.selecionar, "nectar_deals", {
                "select": col, "report_id": rid, "and": f"(created_at.gte.{ini_ts},created_at.lt.{fim_ts})"})
            tarefas["fechados"] = ex.submit(supa.selecionar, "nectar_deals", {
                "select": col, "report_id": rid, "and": f"(closed_at.gte.{ini_ts},closed_at.lt.{fim_ts})"})
        res = {k: f.result() for k, f in tarefas.items()}

    leads = [l for l in res.get("leads", []) if ini <= dia_br(l.get("data_criacao")) <= fim]
    pedidos = [p for p in res.get("pedidos", []) if ini <= dia_br(p.get("data_venda")) <= fim]
    nectar = {d["id"]: d for d in [*res.get("criados", []), *res.get("fechados", [])]}
    ga4 = separar_ga4(res.get("ga4", []))
    if not com_detalhes:
        for q in QUEBRAS:
            ga4[q] = []
    return {"ads": res.get("ads", []), "meta": res.get("meta", []), "ga4": ga4, "gsc": res.get("gsc", []),
            "unicos": res.get("unicos"), "leads": leads, "pedidos": pedidos, "nectar": list(nectar.values())}


# ───────────────────────────── cálculo ─────────────────────────────

def _campanhas(linhas: list[dict], custo: str) -> list[dict]:
    mapa: dict[str, dict] = {}
    for l in linhas:
        nome = l.get("campaign_name") or "Sem nome"
        c = mapa.setdefault(nome, {"nome": nome, "investimento": 0, "impressoes": 0, "cliques": 0,
                                   "conversoes": 0, "valor_conversoes": 0, "dias": set()})
        c["investimento"] += n(l.get(custo))
        c["impressoes"] += n(l.get("impressions"))
        c["cliques"] += n(l.get("clicks"))
        c["conversoes"] += n(l.get("conversions"))
        c["valor_conversoes"] += n(l.get("conversions_value"))
        if n(l.get(custo)) > 0:
            c["dias"].add(l.get("metric_date"))
    return list(mapa.values())


def _int(v):
    return int(v) if float(v) == int(v) else v


def resumo_midia(linhas: list[dict], custo: str, dias_periodo: int) -> dict:
    camps = _campanhas(linhas, custo)
    inv = sum(c["investimento"] for c in camps)
    imp = sum(c["impressoes"] for c in camps)
    cli = sum(c["cliques"] for c in camps)
    conv = sum(c["conversoes"] for c in camps)
    valor = sum(c["valor_conversoes"] for c in camps)
    dias_ativos = len({l.get("metric_date") for l in linhas if n(l.get(custo)) > 0})
    return {
        "investimento": r2(inv), "impressoes": _int(imp), "cliques": _int(cli), "conversoes": r2(conv),
        "valor_conversoes": r2(valor), "ctr_pct": pct(cli, imp), "cpc": r2(div(inv, cli)),
        "custo_por_conversao": r2(div(inv, conv)), "dias_com_investimento": dias_ativos, "dias_no_periodo": dias_periodo,
        "campanhas": [{
            "nome": c["nome"], "investimento": r2(c["investimento"]),
            "participacao_no_investimento_pct": pct(c["investimento"], inv),
            "impressoes": _int(c["impressoes"]), "cliques": _int(c["cliques"]), "ctr_pct": pct(c["cliques"], c["impressoes"]),
            "cpc": r2(div(c["investimento"], c["cliques"])), "conversoes": r2(c["conversoes"]),
            "custo_por_conversao": r2(div(c["investimento"], c["conversoes"])), "dias_com_investimento": len(c["dias"]),
        } for c in top_n(camps, lambda c: c["investimento"], 15)],
    }


def participacao(linhas, chave, valor, qtd):
    mapa: dict[str, float] = {}
    total = 0.0
    for l in linhas:
        k = chave(l)
        if not k:
            continue
        v = valor(l)
        mapa[k] = mapa.get(k, 0) + v
        total += v
    return [{"nome": k, "participacao_pct": pct(v, total)} for k, v in top_n(list(mapa.items()), lambda e: e[1], qtd)]


def nome_canal_ga4(src: str | None, med: str | None) -> str:
    s, m = (src or "").lower(), (med or "").lower()
    if s == "(direct)" or m == "(none)":
        return "Direto"
    if m in ("cpc", "ppc", "paid"):
        return "Google Ads" if "google" in s else f"Pago ({src})"
    if m == "organic":
        return "Busca orgânica Google" if "google" in s else f"Busca orgânica ({src})"
    import re
    if m == "referral":
        return f"Social ({src})" if re.search(r"instagram|facebook|fb|whatsapp|wa\.me|linkedin|tiktok|youtube", s) else f"Referência ({src})"
    if re.search(r"social|instagram|facebook", m + s):
        return f"Social ({src})"
    if not src or src == "(not set)":
        return "Não identificado"
    return f"{src} / {med}"


def resumo_ga4(g: dict, unicos: dict | None) -> dict:
    t = g["totais"]
    sess = sum(n(l.get("sessions")) for l in t)
    usu = unicos["usuarios"] if unicos else sum(n(l.get("total_users")) for l in t)
    pv = sum(n(l.get("page_views")) for l in t)
    eng = sum(n(l.get("engaged_sessions")) for l in t)
    dur = div(sum(n(l.get("average_session_duration")) * n(l.get("sessions")) for l in t), sess)
    base = {"sessoes": _int(sess), "usuarios": _int(usu), "visualizacoes_de_pagina": _int(pv), "sessoes_engajadas": _int(eng),
            "taxa_engajamento_pct": pct(eng, sess), "duracao_media_sessao_seg": int(_round(dur, 0)),
            "paginas_por_sessao": r2(div(pv, sess))}
    if not g["origem"] and not g["pagina"]:
        return base
    limpo = lambda v: v if v and v != "(not set)" else ""  # noqa: E731
    paginas: dict[str, float] = {}
    for l in g["pagina"]:
        if l.get("page_path"):
            paginas[l["page_path"]] = paginas.get(l["page_path"], 0) + n(l.get("page_views"))
    return {
        **base,
        "origens_das_sessoes": participacao(g["origem"], lambda l: nome_canal_ga4(l.get("session_source"), l.get("session_medium")), lambda l: n(l.get("sessions")), 8),
        "cidades": participacao(g["cidade"], lambda l: limpo(l.get("city")), lambda l: n(l.get("sessions")), 10),
        "dispositivos": participacao(g["dispositivo"], lambda l: limpo(l.get("device_category")), lambda l: n(l.get("sessions")), 4),
        "paginas_mais_vistas": [{"pagina": p, "visualizacoes": _int(v)} for p, v in top_n(list(paginas.items()), lambda e: e[1], 8)],
    }


def termos_gsc(linhas: list[dict]) -> list[dict]:
    mapa: dict[str, dict] = {}
    for l in linhas:
        termo = l.get("query") if l.get("query") and l.get("query") != "sem termo" else ""
        if not termo:
            continue
        c = mapa.setdefault(termo, {"termo": termo, "cliques": 0, "impressoes": 0, "pos": 0})
        c["cliques"] += n(l.get("clicks"))
        c["impressoes"] += n(l.get("impressions"))
        c["pos"] += n(l.get("position")) * n(l.get("impressions"))
    return [{"termo": t["termo"], "cliques": _int(t["cliques"]), "impressoes": _int(t["impressoes"]),
             "ctr_pct": pct(t["cliques"], t["impressoes"]), "posicao_media": r1(div(t["pos"], t["impressoes"]))}
            for t in mapa.values()]


def resumo_gsc(linhas: list[dict], com_detalhes: bool) -> dict:
    cli = sum(n(l.get("clicks")) for l in linhas)
    imp = sum(n(l.get("impressions")) for l in linhas)
    pos = div(sum(n(l.get("position")) * n(l.get("impressions")) for l in linhas), imp)
    base = {"cliques": _int(cli), "impressoes": _int(imp), "ctr_pct": pct(cli, imp), "posicao_media": r1(pos)}
    if not com_detalhes or not linhas:
        return base
    termos = termos_gsc(linhas)
    paginas: dict[str, list[float]] = {}
    for l in linhas:
        if l.get("page"):
            p = paginas.setdefault(l["page"], [0, 0])
            p[0] += n(l.get("clicks"))
            p[1] += n(l.get("impressions"))
    return {
        **base,
        "termos_com_mais_cliques": top_n([t for t in termos if t["cliques"] > 0], lambda t: t["cliques"], 10),
        "termos_com_mais_impressoes": top_n(termos, lambda t: t["impressoes"], 10),
        "oportunidades_seo": top_n([t for t in termos if 4 <= t["posicao_media"] <= 20 and t["impressoes"] >= 10], lambda t: t["impressoes"], 8),
        "paginas_com_mais_cliques": [{"pagina": p, "cliques": _int(v[0]), "impressoes": _int(v[1])}
                                     for p, v in top_n(list(paginas.items()), lambda e: e[1][0], 5) if v[0] > 0],
    }


ETAPAS_PADRAO = [
    {"id": "prospeccao", "nome": "Prospecção", "tipo": "aberta"},
    {"id": "qualificacao", "nome": "Qualificação", "tipo": "aberta"},
    {"id": "proposta", "nome": "Proposta", "tipo": "aberta"},
    {"id": "fechamento", "nome": "Fechamento", "tipo": "ganho"},
    {"id": "perdido", "nome": "Perdido", "tipo": "perdido"},
]


def mapa_etapas(cfg: dict) -> dict[str, dict]:
    funis = cfg.get("crm_pipelines") or [{"id": "default", "nome": "Funil principal", "etapas": ETAPAS_PADRAO}]
    return {e["id"]: {"funil": f.get("nome"), "etapa": e.get("nome"), "tipo": e.get("tipo")}
            for f in funis for e in (f.get("etapas") or [])}


def leads_com_etapa(cfg: dict, leads: list[dict]) -> list[dict]:
    etapas = mapa_etapas(cfg)
    out = []
    for l in leads:
        e = etapas.get(l.get("estagio_funil") or "prospeccao") or {"funil": "Funil principal", "etapa": l.get("estagio_funil") or "Sem etapa", "tipo": "aberta"}
        tipo = "perdido" if l.get("status") == "perdido" else e["tipo"]
        out.append({**l, **e, "tipo": tipo, "valor": n(l.get("valor_estimado"))})
    return out


def resumo_crm_declabs(cfg: dict, leads: list[dict], pedidos: list[dict]) -> dict:
    ci = leads_com_etapa(cfg, leads)
    abertos = [l for l in ci if l["tipo"] == "aberta"]
    ganhos = [l for l in ci if l["tipo"] == "ganho"]
    perdidos = [l for l in ci if l["tipo"] == "perdido"]

    def contagem(lista, chave):
        m: dict[str, dict] = {}
        for l in lista:
            k = chave(l) or "Não informado"
            c = m.setdefault(k, {"nome": k, "leads": 0, "valor": 0})
            c["leads"] += 1
            c["valor"] += l["valor"]
        return [{**c, "valor": r2(c["valor"])} for c in top_n(list(m.values()), lambda c: c["leads"], 10)]

    pagos = [p for p in pedidos if p.get("situacao") == "pago"]
    problemas = [p for p in pedidos if p.get("situacao") in ("cancelado", "devolvido", "estornado", "em_reclamacao")]
    bruto = sum(n(p.get("valor_venda")) for p in pagos)
    liquido = sum(n(p.get("valor_liquido")) for p in pagos)
    produtos: dict[str, dict] = {}
    for p in pagos:
        k = p.get("produto") or "Sem nome"
        c = produtos.setdefault(k, {"produto": k, "pedidos": 0, "faturamento": 0})
        c["pedidos"] += 1
        c["faturamento"] += n(p.get("valor_venda"))
    return {
        "fonte": "CRM DecLabs",
        "leads_novos": len(leads),
        "leads_por_origem": contagem(ci, lambda l: l.get("origem")),
        "leads_por_linha_de_produto": contagem(ci, lambda l: l["funil"]),
        "leads_por_etapa_atual": contagem(ci, lambda l: f"{l['funil']} · {'Perdido' if l['tipo'] == 'perdido' else l['etapa']}"),
        "negocios_em_aberto": len(abertos),
        "valor_em_negociacao": r2(sum(l["valor"] for l in abertos)),
        "negocios_em_aberto_sem_valor_preenchido": len([l for l in abertos if not l["valor"]]),
        "negocios_ganhos": len(ganhos),
        "valor_ganho_crm": r2(sum(l["valor"] for l in ganhos)),
        "negocios_perdidos": len(perdidos),
        "mercado_livre": {
            "pedidos_pagos": len(pagos), "faturamento_bruto": r2(bruto), "valor_liquido_recebido": r2(liquido),
            "ticket_medio": r2(div(bruto, len(pagos))), "pedidos_cancelados_devolvidos_ou_em_reclamacao": len(problemas),
            "produtos_mais_vendidos": [{**p, "faturamento": r2(p["faturamento"])} for p in top_n(list(produtos.values()), lambda p: p["pedidos"], 6)],
        },
    }


def resumo_nectar(deals: list[dict], ini: str, fim: str) -> dict:
    no_per = lambda iso: bool(iso) and ini <= dia_br(iso) <= fim  # noqa: E731
    st = lambda d: str(d.get("status") or "").lower()  # noqa: E731
    criados = [d for d in deals if no_per(d.get("created_at"))]
    ganhos = [d for d in deals if st(d).startswith("ganh") and no_per(d.get("closed_at"))]
    perdidos = [d for d in deals if (st(d).startswith("perd") or st(d).startswith("descart")) and no_per(d.get("closed_at"))]

    def conta(lista, chave):
        m: dict[str, int] = {}
        for d in lista:
            k = chave(d) or "Não informado"
            m[k] = m.get(k, 0) + 1
        return [{"nome": k, "oportunidades": q} for k, q in top_n(list(m.items()), lambda e: e[1], 8)]

    receita = sum(n(d.get("value")) for d in ganhos)
    return {
        "fonte": "CRM Nectar",
        "oportunidades_criadas": len(criados),
        "oportunidades_por_origem": conta(criados, lambda d: d.get("origin_name")),
        "oportunidades_em_aberto_criadas_no_periodo": len([d for d in criados if st(d).startswith("abert")]),
        "negocios_ganhos": len(ganhos),
        "receita_ganha": r2(receita),
        "ticket_medio_ganho": r2(div(receita, len(ganhos))),
        "negocios_perdidos_ou_descartados": len(perdidos),
        "principais_motivos_de_perda": conta(perdidos, lambda d: d.get("loss_reason")),
    }


def serie_diaria(per: dict, b: dict, usa_crm: bool) -> list[dict]:
    dias: dict[str, dict] = {}
    d = per["inicio"]
    while d <= per["fim"]:
        dias[d] = {"data": d, "investimento": 0, "cliques": 0, "sessoes": 0, "leads": 0}
        d = add_dias(d, 1)
    for l in b["ads"]:
        if l.get("metric_date") in dias:
            x = dias[l["metric_date"]]
            x["investimento"] += n(l.get("cost")); x["cliques"] += n(l.get("clicks"))
            if not usa_crm:
                x["leads"] += n(l.get("conversions"))
    for l in b["meta"]:
        if l.get("metric_date") in dias:
            x = dias[l["metric_date"]]
            x["investimento"] += n(l.get("spend")); x["cliques"] += n(l.get("clicks"))
            if not usa_crm:
                x["leads"] += n(l.get("conversions"))
    for l in b["ga4"]["totais"]:
        if l.get("metric_date") in dias:
            dias[l["metric_date"]]["sessoes"] += n(l.get("sessions"))
    if usa_crm:
        for l in b["leads"]:
            dd = dia_br(l.get("data_criacao"))
            if dd in dias:
                dias[dd]["leads"] += 1
    return [{**x, "investimento": r2(x["investimento"]), "cliques": _int(x["cliques"]), "sessoes": _int(x["sessoes"]), "leads": r2(x["leads"])}
            for x in dias.values()]


def medir(cfg: dict, per: dict, b: dict, com_detalhes: bool) -> dict:
    google = resumo_midia(b["ads"], "cost", per["dias"])
    meta = resumo_midia(b["meta"], "spend", per["dias"])
    ga4 = resumo_ga4(b["ga4"], b["unicos"])
    gsc = resumo_gsc(b["gsc"], com_detalhes)
    usa_declabs = bool(cfg.get("crm_workspace_suffix"))
    crm = resumo_crm_declabs(cfg, b["leads"], b["pedidos"]) if usa_declabs else resumo_nectar(b["nectar"], per["inicio"], per["fim"])

    investimento = r2(google["investimento"] + meta["investimento"])
    conv_midia = r2(google["conversoes"] + meta["conversoes"])
    leads = crm["leads_novos"] if usa_declabs else conv_midia
    vendas = crm["negocios_ganhos"] + crm["mercado_livre"]["pedidos_pagos"] if usa_declabs else crm["negocios_ganhos"]
    receita = r2(crm["valor_ganho_crm"] + crm["mercado_livre"]["faturamento_bruto"]) if usa_declabs else crm["receita_ganha"]
    return {
        "periodo": per,
        "resultado": {
            "investimento_midia_total": investimento,
            "leads": leads,
            "leads_fonte": "CRM DecLabs (todas as origens: site, WhatsApp etc.)" if usa_declabs else "Conversões registradas no Google Ads + Meta Ads",
            "custo_por_lead": r2(div(investimento, leads)),
            "conversoes_registradas_nas_plataformas_de_midia": conv_midia,
            "vendas": vendas,
            "vendas_fonte": "Negócios em etapa de ganho no CRM + pedidos pagos no Mercado Livre" if usa_declabs else "Negócios ganhos no Nectar (fechados no período)",
            "receita": receita,
            "cliques_pagos": _int(google["cliques"] + meta["cliques"]),
            "sessoes_site": ga4["sessoes"],
        },
        "google_ads": google, "meta_ads": meta, "site_ga4": ga4, "seo_search_console": gsc, "crm": crm,
        "serie_diaria": serie_diaria(per, b, usa_declabs),
    }


# ───────────────────────────── alertas e qualidade ─────────────────────────────

def gerar_alertas(cfg: dict, atual: dict, anterior: dict, frescor: dict) -> tuple[list[str], list[str]]:
    alertas: list[str] = []
    limitacoes: list[str] = []
    g = atual["google_ads"]
    fim_atual = atual["periodo"]["fim"]
    nomes = {"google_ads": "Google Ads", "meta_ads": "Meta Ads", "ga4": "Google Analytics (GA4)",
             "search_console": "Search Console", "crm": "CRM DecLabs" if cfg.get("crm_workspace_suffix") else "CRM Nectar"}
    for fonte, ultima in frescor.items():
        if ultima and dias_entre(ultima, fim_atual) - 1 > 3:
            limitacoes.append(f"{nomes[fonte]}: último dado recebido em {ultima}; os dias seguintes do período estão sem dados dessa fonte (integração parada ou atrasada).")
    if not cfg.get("meta_ads_id") and atual["meta_ads"]["investimento"] == 0:
        limitacoes.append("Meta Ads: não há conta conectada para este cliente; o parecer considera só o Google Ads como mídia paga.")
    if cfg.get("gsc_table_name") and atual["seo_search_console"]["impressoes"] == 0:
        limitacoes.append("Search Console: sem dados no período; a leitura de SEO fica limitada.")
    if atual["site_ga4"]["sessoes"] == 0:
        limitacoes.append("GA4: sem sessões registradas no período.")

    if cfg.get("crm_workspace_suffix"):
        crm = atual["crm"]
        if g["investimento"] > 0 and g["conversoes"] == 0 and crm["leads_novos"] > 0:
            alertas.append(f"O Google Ads não registrou nenhuma conversão, mas o CRM recebeu {crm['leads_novos']} leads no período. A conversão do Google Ads provavelmente não está configurada ou não está sendo importada; por isso o custo por lead foi calculado com os leads do CRM, e não é possível afirmar quantos desses leads vieram do anúncio.")
        if crm["negocios_em_aberto_sem_valor_preenchido"] > 0:
            limitacoes.append(f"{crm['negocios_em_aberto_sem_valor_preenchido']} dos {crm['negocios_em_aberto']} negócios em aberto no CRM estão sem valor estimado preenchido; o valor em negociação está subestimado.")
        limitacoes.append("O CRM registra a origem do lead (site, WhatsApp), mas não a campanha; não dá para atribuir cada lead a um anúncio específico.")

    for c in g["campanhas"]:
        if c["participacao_no_investimento_pct"] >= 15 and c["conversoes"] == 0 and g["conversoes"] > 0:
            alertas.append(f"A campanha \"{c['nome']}\" recebeu {c['participacao_no_investimento_pct']}% do investimento do Google Ads e não registrou conversões.")
    if g["investimento"] > 0 and g["dias_com_investimento"] < g["dias_no_periodo"]:
        alertas.append(f"O Google Ads teve investimento em {g['dias_com_investimento']} dos {g['dias_no_periodo']} dias do período.")

    def comparar(rotulo, a, b):
        v = variacao(a, b)
        if v is not None and abs(v) >= 30 and (a >= 5 or b >= 5):
            alertas.append(f"{rotulo} {'subiu' if v > 0 else 'caiu'} {fmt_br(abs(v))}% em relação ao período anterior (de {fmt_br(b)} para {fmt_br(a)}).")

    ra, rb = atual["resultado"], anterior["resultado"]
    comparar("O investimento em mídia", ra["investimento_midia_total"], rb["investimento_midia_total"])
    comparar("O volume de leads", ra["leads"], rb["leads"])
    comparar("O número de sessões no site", ra["sessoes_site"], rb["sessoes_site"])
    comparar("O custo por lead", ra["custo_por_lead"], rb["custo_por_lead"])
    comparar("O CPC do Google Ads", g["cpc"], anterior["google_ads"]["cpc"])
    return alertas, limitacoes


# ───────────────────────────── montagem ─────────────────────────────

def frescor_fontes(cfg: dict) -> dict:
    rid = {"report_id": f"eq.{cfg['id']}"}
    with ThreadPoolExecutor(max_workers=5) as ex:
        f = {
            "google_ads": ex.submit(_ultima_data, cfg["ads_table_name"], "metric_date") if cfg.get("ads_table_name") else None,
            "meta_ads": ex.submit(_ultima_data, cfg["fb_ads_table_name"], "metric_date") if cfg.get("fb_ads_table_name") and cfg.get("meta_ads_id") else None,
            "ga4": ex.submit(_ultima_data, cfg["table_name"], "metric_date") if cfg.get("table_name") else None,
            "search_console": ex.submit(_ultima_data, cfg["gsc_table_name"], "metric_date") if cfg.get("gsc_table_name") else None,
            "crm": ex.submit(_ultima_data, "crm_declabs_leads", "atualizado_em", rid) if cfg.get("crm_workspace_suffix")
            else ex.submit(_ultima_data, "nectar_deals", "created_at", rid),
        }
        return {k: (v.result() if v else None) for k, v in f.items()}


def montar_dossie(cfg: dict, inicio: str, fim: str) -> dict:
    dias = dias_entre(inicio, fim)
    atual_per = {"inicio": inicio, "fim": fim, "dias": dias}
    ant_per = {"inicio": add_dias(inicio, -dias), "fim": add_dias(inicio, -1), "dias": dias}

    with ThreadPoolExecutor(max_workers=3) as ex:
        fa = ex.submit(ler_fontes, cfg, inicio, fim, True)
        fb = ex.submit(ler_fontes, cfg, ant_per["inicio"], ant_per["fim"], False)
        ff = ex.submit(frescor_fontes, cfg)
        bruto_atual, bruto_ant, frescor = fa.result(), fb.result(), ff.result()

    atual = medir(cfg, atual_per, bruto_atual, True)
    anterior = medir(cfg, ant_per, bruto_ant, False)
    alertas, limitacoes = gerar_alertas(cfg, atual, anterior, frescor)

    ra, rb = atual["resultado"], anterior["resultado"]
    crm_parado = bool(frescor["crm"]) and dias_entre(frescor["crm"], fim) - 1 > 3

    def comp(a, b):
        return {"atual": a, "anterior": b, "variacao_pct": variacao(a, b)}

    def comp_crm(a, b, oque):
        if crm_parado:
            return {"atual": a, "anterior": b, "variacao_pct": None,
                    "observacao": f"CRM sem dados novos desde {frescor['crm']}: {oque} do período incompletas, comparação não confiável."}
        return comp(a, b)

    comparativo = {
        "investimento_midia_total": comp(ra["investimento_midia_total"], rb["investimento_midia_total"]),
        "leads": comp(ra["leads"], rb["leads"]),
        "custo_por_lead": comp(ra["custo_por_lead"], rb["custo_por_lead"]),
        "vendas": comp_crm(ra["vendas"], rb["vendas"], "vendas"),
        "receita": comp_crm(ra["receita"], rb["receita"], "receita"),
        "cliques_pagos": comp(ra["cliques_pagos"], rb["cliques_pagos"]),
        "sessoes_site": comp(ra["sessoes_site"], rb["sessoes_site"]),
        "ctr_google_ads_pct": comp(atual["google_ads"]["ctr_pct"], anterior["google_ads"]["ctr_pct"]),
        "cpc_google_ads": comp(atual["google_ads"]["cpc"], anterior["google_ads"]["cpc"]),
        "cliques_organicos": comp(atual["seo_search_console"]["cliques"], anterior["seo_search_console"]["cliques"]),
    }
    if crm_parado:
        comparativo["receita"]["observacao"] = comparativo["receita"]["observacao"].replace("incompletas", "incompleta")

    etapas = [
        {"etapa": "Impressões dos anúncios", "valor": _int(atual["google_ads"]["impressoes"] + atual["meta_ads"]["impressoes"])},
        {"etapa": "Cliques nos anúncios", "valor": ra["cliques_pagos"]},
        {"etapa": "Sessões no site (todas as origens)", "valor": ra["sessoes_site"]},
        {"etapa": "Leads", "valor": ra["leads"]},
        {"etapa": "Vendas", "valor": ra["vendas"]},
    ]
    funil = []
    for i, e in enumerate(etapas):
        # Pedidos do Mercado Livre não passam pelo funil de leads: aí a taxa leads → vendas não faz sentido.
        misturadas = e["etapa"] == "Vendas" and bool(cfg.get("crm_workspace_suffix")) and atual["crm"]["mercado_livre"]["pedidos_pagos"] > 0
        ant = etapas[i - 1] if i else None
        taxa = pct(e["valor"], ant["valor"]) if (i > 0 and not misturadas and ant["valor"] > 0 and e["valor"] <= ant["valor"]) else None
        funil.append({**e, "taxa_sobre_etapa_anterior_pct": taxa})

    g_ant = {k: v for k, v in anterior["google_ads"].items() if k != "campanhas"}
    return {
        "versao": DOSSIE_VERSAO,
        "cliente": cfg.get("name"),
        "perfil_do_negocio": cfg.get("perfil_negocio") or "Perfil do negócio não cadastrado.",
        "periodo_analisado": atual_per,
        "periodo_de_comparacao": ant_per,
        "fontes_ativas": {
            "google_ads": bool(cfg.get("ads_table_name") and cfg.get("google_ads_id")),
            "meta_ads": bool(cfg.get("meta_ads_id")),
            "ga4": bool(cfg.get("table_name")),
            "search_console": bool(cfg.get("gsc_table_name") and cfg.get("gsc_url")),
            "crm": "CRM DecLabs" if cfg.get("crm_workspace_suffix") else "CRM Nectar",
        },
        "ultima_data_recebida_por_fonte": frescor,
        "comparativo_com_periodo_anterior": comparativo,
        "funil": funil,
        "alertas_calculados": alertas,
        "limitacoes_dos_dados": limitacoes,
        "atual": atual,
        "anterior": {"resultado": anterior["resultado"], "google_ads": g_ant, "site_ga4": anterior["site_ga4"],
                     "seo_search_console": anterior["seo_search_console"]},
    }


def dossie_para_ia(d: dict) -> dict:
    """Versão enviada à IA: série diária vira semanal acima de 31 dias."""
    serie = d["atual"]["serie_diaria"]
    if len(serie) <= 31:
        return d
    semanas = []
    for i in range(0, len(serie), 7):
        b = serie[i:i + 7]
        semanas.append({"semana": f"{b[0]['data']} a {b[-1]['data']}",
                        "investimento": r2(sum(x["investimento"] for x in b)),
                        "cliques": _int(sum(x["cliques"] for x in b)),
                        "sessoes": _int(sum(x["sessoes"] for x in b)),
                        "leads": r2(sum(x["leads"] for x in b))})
    return {**d, "atual": {**d["atual"], "serie_diaria": {"por_semana": semanas}}}
