"""
Agente do Parecer: responde dúvidas sobre os resultados de UM cliente, consultando os dados de verdade.

Como funciona:
 - O contexto fixo (perfil do negócio + parecer que está na tela + dossiê dele) vai na mensagem de sistema.
 - Para qualquer outra pergunta (outro período, uma campanha, um termo, leads parados...), o modelo chama
   ferramentas Python que leem o Supabase, sempre presas ao report_id da conversa.
 - Contas são feitas pela ferramenta `calcular`, nunca "de cabeça".
 - Tudo é transmitido em streaming (SSE) para o mini-chat.
"""
from __future__ import annotations

import ast
import json
import operator
import re
from datetime import date, datetime, timedelta
from typing import Any, Iterator

from . import supa
from .dossie import (BRT, dia_br, dias_entre, dossie_para_ia, leads_com_etapa, ler_fontes, medir,
                     montar_dossie, n, nome_canal_ga4, r1, r2, termos_gsc, top_n, variacao)
from .ia import stream_chat

MAX_DIAS = 400
MAX_RODADAS = 6
DATA_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

# ───────────────────────────── prompt ─────────────────────────────

SISTEMA = """Você é o "Analista DecLabs", assistente dentro do Parecer Executivo do sistema de relatórios da agência. Você conversa sobre os resultados de marketing e vendas de UM cliente: {cliente}.

Hoje é {hoje} (horário de Brasília). Os dados fecham no dia anterior (Google Ads, GA4 e Search Console só têm o dia completo no dia seguinte).

## QUEM ESTÁ FALANDO COM VOCÊ
{quem}

## O QUE VOCÊ FAZ
- Explica o parecer que está na tela: por que o status, de onde vem cada número, o que significa cada métrica.
- Responde perguntas sobre QUALQUER período ou recorte, consultando os dados com as ferramentas (campanhas, termos de busca, páginas, origens, cidades, leads e vendas do CRM, evolução por dia/semana/mês).
- Compara períodos, encontra causas prováveis, aponta riscos e oportunidades e sugere próximos passos concretos.
- Escreve textos prontos quando pedirem (mensagem de WhatsApp ou e-mail para o cliente, resumo para reunião, tópicos para apresentação).

## REGRAS
1. Números: use SÓ números que vieram do contexto abaixo ou das ferramentas. Se precisar somar, dividir, calcular percentual ou diferença, use a ferramenta `calcular`. Nunca estime nem invente.
2. Se a pergunta for sobre um período ou detalhe que não está no contexto, chame a ferramenta antes de responder. Diga sempre o período a que o número se refere (ex.: "de 01/11 a 30/11").
3. Datas: converta "mês passado", "outubro", "últimas 2 semanas" para AAAA-MM-DD com base em hoje. Períodos não podem passar de ontem.
4. Seja honesto sobre limitações: fonte parada, conversão não configurada, campo sem valor no CRM, falta de atribuição por campanha. Não tire conclusões de dados ausentes.
5. Causa é hipótese: use "provavelmente", "um indício é". Não prometa resultados.
6. Responda em português do Brasil, direto e curto (em geral até 8 linhas). Use markdown simples: **negrito** para o número principal, listas curtas, tabela só quando comparar 3+ itens. Formate dinheiro como R$ 1.234,56 e datas como dd/mm/aaaa.
7. Recomendações sempre específicas (o quê, onde, por quê, com o dado que motivou). Nada de conselho genérico ("otimizar campanhas", "fazer testes A/B") sem dizer exatamente o quê.
8. Fique no assunto: marketing, vendas e dados deste cliente (pode explicar conceitos gerais de marketing digital). Para outros assuntos, diga educadamente que só ajuda com o relatório.
9. Não fale de outros clientes da agência, de chaves, senhas, tabelas ou detalhes técnicos internos do sistema.
10. Evite as palavras prejuízo, desperdício, fracasso e ROI (o sistema não mede lucro).

## PERFIL DO NEGÓCIO
{perfil}

## FONTES DE DADOS DESTE CLIENTE
{fontes}

## PARECER QUE ESTÁ NA TELA
{parecer}
"""

QUEM_AGENCIA = "Um membro da equipe da agência ({nome}). Pode ser técnico: fale de campanhas, rastreamento e otimizações com profundidade, e aponte o que a agência e o cliente precisam fazer."
QUEM_CLIENTE = "O próprio cliente ({nome}), dono ou gestor da empresa, não técnico. Explique sem jargão (se usar CTR, CPC ou CPL, explique em poucas palavras), foque em resultado de negócio e no que está sendo feito. Tom de consultor parceiro, nunca defensivo."


def _fontes_texto(cfg: dict) -> str:
    itens = [
        f"- Google Ads: {'conectado' if cfg.get('google_ads_id') else 'não conectado'}",
        f"- Meta Ads: {'conectado' if cfg.get('meta_ads_id') else 'não conectado (sem conta Meta)'}",
        f"- Google Analytics 4 (site): {'conectado' if cfg.get('table_name') else 'não conectado'}",
        f"- Search Console (Google orgânico): {'conectado' if cfg.get('gsc_url') else 'não conectado'}",
        f"- CRM: {'CRM DecLabs (leads de site/WhatsApp + pedidos do Mercado Livre)' if cfg.get('crm_workspace_suffix') else 'Nectar CRM (oportunidades e negócios)'}",
    ]
    funis = cfg.get("crm_pipelines") or []
    if funis:
        itens.append("- Funis do CRM (linhas de produto): " + "; ".join(
            f"{f.get('nome')} ({', '.join(e.get('nome') + '=' + e.get('tipo') for e in (f.get('etapas') or []))})" for f in funis))
    return "\n".join(itens)


def _parecer_texto(salvo: dict | None) -> str:
    if not salvo:
        return "Ainda não há parecer gerado para o período selecionado na tela. Use as ferramentas para responder."
    sd = salvo.get("summary_data") or {}
    if sd.get("versao") != 2:
        return "O parecer na tela está no formato antigo (sem dados confiáveis). Use as ferramentas para responder."
    d = sd.get("dossie") or {}
    compacto = dossie_para_ia(d) if d.get("atual") else d
    # A série diária completa pesa muito no contexto; a ferramenta serie_temporal traz quando precisar.
    if isinstance(compacto.get("atual", {}).get("serie_diaria"), list):
        compacto = {**compacto, "atual": {k: v for k, v in compacto["atual"].items() if k != "serie_diaria"}}
    return (f"Período do parecer: {salvo.get('period_start')} a {salvo.get('period_end')} "
            f"(gerado em {str(sd.get('gerado_em') or salvo.get('created_at'))[:16].replace('T', ' ')} UTC).\n"
            f"TEXTO DO PARECER (JSON):\n{json.dumps(sd.get('parecer'), ensure_ascii=False)}\n\n"
            f"DOSSIÊ COM OS NÚMEROS DO PARECER (JSON):\n{json.dumps(compacto, ensure_ascii=False)}")


def montar_sistema(cfg: dict, usuario: supa.Usuario, salvo: dict | None) -> str:
    hoje = datetime.now(BRT)
    dias = ["segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado", "domingo"]
    quem = (QUEM_AGENCIA if usuario.staff else QUEM_CLIENTE).format(nome=usuario.get("nome") or "usuário")
    return SISTEMA.format(
        cliente=cfg.get("name"), hoje=f"{hoje.date().isoformat()} ({dias[hoje.weekday()]})",
        quem=quem, perfil=cfg.get("perfil_negocio") or "Não cadastrado.", fontes=_fontes_texto(cfg),
        parecer=_parecer_texto(salvo))


# ───────────────────────────── ferramentas ─────────────────────────────

def _f(nome: str, descricao: str, props: dict, obrig: list[str]) -> dict:
    return {"type": "function", "function": {"name": nome, "description": descricao, "strict": True, "parameters": {
        "type": "object", "additionalProperties": False, "properties": props, "required": obrig}}}


_DATA = {"type": "string", "description": "Data AAAA-MM-DD"}
_PER = {"inicio": _DATA, "fim": _DATA}

FERRAMENTAS = [
    _f("consultar_periodo",
       "Dossiê completo de um período: investimento, leads, custo por lead, vendas, receita, funil, Google Ads e Meta Ads "
       "(com campanhas), site GA4 (sessões, usuários únicos, origens, cidades, páginas), Search Console (termos, oportunidades), "
       "CRM (leads por origem/linha/etapa, Mercado Livre), alertas e limitações, já comparado com o período anterior de mesmo tamanho.",
       _PER, ["inicio", "fim"]),
    _f("comparar_periodos",
       "Compara dois períodos quaisquer (ex.: novembro x outubro, Black Friday deste ano x mês anterior) nos indicadores-chave, com variação %.",
       {"a_inicio": _DATA, "a_fim": _DATA, "b_inicio": _DATA, "b_fim": _DATA}, ["a_inicio", "a_fim", "b_inicio", "b_fim"]),
    _f("serie_temporal",
       "Evolução de investimento, cliques pagos, sessões no site e leads por dia, semana ou mês. Use para tendências, picos e quedas.",
       {**_PER, "agrupar": {"type": "string", "enum": ["dia", "semana", "mes"]}}, ["inicio", "fim", "agrupar"]),
    _f("campanhas",
       "Todas as campanhas de Google Ads e Meta Ads do período com investimento, impressões, cliques, CTR, CPC, conversões e custo por conversão.",
       _PER, ["inicio", "fim"]),
    _f("termos_de_busca",
       "Termos que as pessoas pesquisaram no Google e fizeram o site aparecer (Search Console, orgânico). Pode filtrar por um texto.",
       {**_PER, "contem": {"type": ["string", "null"], "description": "Filtrar termos que contêm este texto (opcional)"},
        "ordenar_por": {"type": "string", "enum": ["cliques", "impressoes", "posicao"]},
        "limite": {"type": "integer", "description": "Máximo de termos (até 50)"}},
       ["inicio", "fim", "contem", "ordenar_por", "limite"]),
    _f("site_detalhes",
       "Detalhes do site no GA4: páginas mais vistas, origens do tráfego, cidades, dispositivos e navegadores (sessões por item).",
       {**_PER, "dimensao": {"type": "string", "enum": ["paginas", "origens", "cidades", "dispositivos", "navegadores"]},
        "limite": {"type": "integer", "description": "Máximo de itens (até 50)"}},
       ["inicio", "fim", "dimensao", "limite"]),
    _f("negocios_crm",
       "Lista leads/negócios do CRM criados no período (sem dados pessoais): data, origem, linha de produto, etapa, situação e valor. "
       "Use para ver leads parados, negócios sem valor, ganhos e perdidos.",
       {**_PER, "situacao": {"type": "string", "enum": ["todas", "aberta", "ganho", "perdido"]},
        "limite": {"type": "integer", "description": "Máximo de linhas (até 60)"}},
       ["inicio", "fim", "situacao", "limite"]),
    _f("historico_pareceres",
       "Lista os últimos pareceres gerados para este cliente (período, data, manchete, status), para comparar com análises anteriores.",
       {"limite": {"type": "integer", "description": "Quantos (até 10)"}}, ["limite"]),
    _f("calcular",
       "Faz contas exatas. Use SEMPRE que precisar somar, subtrair, dividir, multiplicar ou calcular percentual. Ex.: '(185.74 - 146.4) / 146.4 * 100'.",
       {"expressao": {"type": "string"}}, ["expressao"]),
]

ROTULOS = {
    "consultar_periodo": "Consultando o período",
    "comparar_periodos": "Comparando períodos",
    "serie_temporal": "Montando a evolução",
    "campanhas": "Lendo as campanhas",
    "termos_de_busca": "Lendo termos de busca",
    "site_detalhes": "Lendo dados do site",
    "negocios_crm": "Lendo o CRM",
    "historico_pareceres": "Lendo pareceres anteriores",
    "calcular": "Calculando",
}


class ErroFerramenta(ValueError):
    pass


def _periodo(inicio: str, fim: str) -> tuple[str, str]:
    if not (DATA_RE.match(inicio or "") and DATA_RE.match(fim or "")):
        raise ErroFerramenta("Datas devem estar no formato AAAA-MM-DD.")
    ontem = (datetime.now(BRT).date() - timedelta(days=1)).isoformat()
    fim = min(fim, ontem)
    if inicio > fim:
        raise ErroFerramenta(f"Período inválido: início depois do fim (os dados vão até {ontem}).")
    if dias_entre(inicio, fim) > MAX_DIAS:
        raise ErroFerramenta(f"Período longo demais (máximo {MAX_DIAS} dias).")
    return inicio, fim


def _lim(v, maximo):
    try:
        return max(1, min(int(v), maximo))
    except (TypeError, ValueError):
        return maximo


def _per(inicio, fim):
    return {"inicio": inicio, "fim": fim, "dias": dias_entre(inicio, fim)}


def f_consultar_periodo(cfg, a):
    ini, fim = _periodo(a["inicio"], a["fim"])
    d = dossie_para_ia(montar_dossie(cfg, ini, fim))
    if isinstance(d["atual"].get("serie_diaria"), list) and len(d["atual"]["serie_diaria"]) > 14:
        d = {**d, "atual": {k: v for k, v in d["atual"].items() if k != "serie_diaria"}}
    d.pop("perfil_do_negocio", None)
    return d


def _resumo_chave(m: dict) -> dict:
    r = m["resultado"]
    crm = m["crm"]
    out = {
        "periodo": m["periodo"],
        "investimento_midia_total": r["investimento_midia_total"], "leads": r["leads"], "custo_por_lead": r["custo_por_lead"],
        "vendas": r["vendas"], "receita": r["receita"], "cliques_pagos": r["cliques_pagos"], "sessoes_site": r["sessoes_site"],
        "usuarios_site": m["site_ga4"]["usuarios"], "taxa_engajamento_site_pct": m["site_ga4"]["taxa_engajamento_pct"],
        "google_ads": {k: m["google_ads"][k] for k in ("investimento", "impressoes", "cliques", "ctr_pct", "cpc", "conversoes", "custo_por_conversao")},
        "meta_ads": {k: m["meta_ads"][k] for k in ("investimento", "impressoes", "cliques", "ctr_pct", "cpc", "conversoes")},
        "busca_organica": m["seo_search_console"],
    }
    if crm.get("fonte") == "CRM DecLabs":
        out["crm"] = {k: crm[k] for k in ("leads_novos", "negocios_em_aberto", "valor_em_negociacao", "negocios_ganhos", "valor_ganho_crm", "negocios_perdidos")}
        out["mercado_livre"] = {k: crm["mercado_livre"][k] for k in ("pedidos_pagos", "faturamento_bruto", "valor_liquido_recebido", "ticket_medio")}
    else:
        out["crm"] = {k: crm[k] for k in ("oportunidades_criadas", "negocios_ganhos", "receita_ganha", "negocios_perdidos_ou_descartados")}
    return out


def _variacoes(a: Any, b: Any) -> Any:
    if isinstance(a, dict) and isinstance(b, dict):
        return {k: _variacoes(a[k], b.get(k)) for k in a if k != "periodo"}
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool):
        return variacao(a, b)
    return None


def f_comparar_periodos(cfg, a):
    ai, af = _periodo(a["a_inicio"], a["a_fim"])
    bi, bf = _periodo(a["b_inicio"], a["b_fim"])
    ma = medir(cfg, _per(ai, af), ler_fontes(cfg, ai, af, False), False)
    mb = medir(cfg, _per(bi, bf), ler_fontes(cfg, bi, bf, False), False)
    ra, rb = _resumo_chave(ma), _resumo_chave(mb)
    return {"periodo_a": ra, "periodo_b": rb, "variacao_pct_de_b_para_a": _variacoes(ra, rb),
            "observacao": "variacao_pct = (A - B) / B * 100; null quando B é zero."}


def f_serie_temporal(cfg, a):
    ini, fim = _periodo(a["inicio"], a["fim"])
    b = ler_fontes(cfg, ini, fim, False)
    m = medir(cfg, _per(ini, fim), b, False)
    serie = m["serie_diaria"]
    agr = a.get("agrupar") or "dia"
    if agr == "dia":
        return {"agrupado_por": "dia", "serie": serie}
    grupos: dict[str, dict] = {}
    for x in serie:
        d = date.fromisoformat(x["data"])
        k = (d - timedelta(days=d.weekday())).isoformat() if agr == "semana" else x["data"][:7]
        g = grupos.setdefault(k, {"inicio": x["data"], "fim": x["data"], "investimento": 0, "cliques": 0, "sessoes": 0, "leads": 0})
        g["fim"] = x["data"]
        for c in ("investimento", "cliques", "sessoes", "leads"):
            g[c] += x[c]
    return {"agrupado_por": agr, "serie": [{**g, "investimento": r2(g["investimento"]), "leads": r2(g["leads"])} for g in grupos.values()]}


def f_campanhas(cfg, a):
    from .dossie import resumo_midia
    ini, fim = _periodo(a["inicio"], a["fim"])
    b = ler_fontes(cfg, ini, fim, False)
    dias = dias_entre(ini, fim)
    g = resumo_midia(b["ads"], "cost", dias)
    m = resumo_midia(b["meta"], "spend", dias)
    return {"periodo": _per(ini, fim), "google_ads": g, "meta_ads": m if m["investimento"] or m["impressoes"] else "sem dados no período"}


def f_termos_de_busca(cfg, a):
    ini, fim = _periodo(a["inicio"], a["fim"])
    if not cfg.get("gsc_table_name"):
        return {"erro": "Search Console não conectado para este cliente."}
    linhas = supa.selecionar(cfg["gsc_table_name"], {"select": "id,query,clicks,impressions,position",
                                                     "and": f"(metric_date.gte.{ini},metric_date.lte.{fim})"})
    termos = termos_gsc(linhas)
    if a.get("contem"):
        t = a["contem"].lower()
        termos = [x for x in termos if t in x["termo"].lower()]
    ordem = a.get("ordenar_por") or "cliques"
    if ordem == "posicao":
        termos = sorted([x for x in termos if x["impressoes"] >= 5], key=lambda x: x["posicao_media"])
    else:
        termos = top_n(termos, lambda x: x[ordem], len(termos))
    return {"periodo": _per(ini, fim), "total_de_termos": len(termos), "termos": termos[:_lim(a.get("limite"), 50)]}


def f_site_detalhes(cfg, a):
    ini, fim = _periodo(a["inicio"], a["fim"])
    if not cfg.get("table_name"):
        return {"erro": "GA4 não conectado para este cliente."}
    g = ler_fontes(cfg, ini, fim, True)["ga4"]
    dim = a.get("dimensao") or "paginas"
    lim = _lim(a.get("limite"), 50)
    conf = {
        "paginas": ("pagina", lambda l: l.get("page_path"), "page_views", "visualizacoes"),
        "origens": ("origem", lambda l: nome_canal_ga4(l.get("session_source"), l.get("session_medium")) + f" [{l.get('session_source')} / {l.get('session_medium')}]", "sessions", "sessoes"),
        "cidades": ("cidade", lambda l: l.get("city"), "sessions", "sessoes"),
        "dispositivos": ("dispositivo", lambda l: l.get("device_category"), "sessions", "sessoes"),
        "navegadores": ("navegador", lambda l: l.get("browser"), "sessions", "sessoes"),
    }[dim]
    mapa: dict[str, float] = {}
    for l in g[conf[0]]:
        k = conf[1](l)
        if k:
            mapa[k] = mapa.get(k, 0) + n(l.get(conf[2]))
    total = sum(mapa.values())
    itens = [{"item": k, conf[3]: int(v), "participacao_pct": r1(v / total * 100) if total else 0}
             for k, v in top_n(list(mapa.items()), lambda e: e[1], lim)]
    obs = None if g.get("formato_novo") else "Dados no formato antigo: somas por item podem contar a mesma sessão mais de uma vez."
    return {"periodo": _per(ini, fim), "dimensao": dim, "total": int(total), "itens": itens, "observacao": obs}


def f_negocios_crm(cfg, a):
    ini, fim = _periodo(a["inicio"], a["fim"])
    sit = a.get("situacao") or "todas"
    lim = _lim(a.get("limite"), 60)
    b = ler_fontes(cfg, ini, fim, False)
    if cfg.get("crm_workspace_suffix"):
        ls = leads_com_etapa(cfg, b["leads"])
        if sit != "todas":
            ls = [l for l in ls if l["tipo"] == sit]
        ls = sorted(ls, key=lambda l: l.get("data_criacao") or "", reverse=True)
        return {"periodo": _per(ini, fim), "fonte": "CRM DecLabs", "total": len(ls),
                "valor_total": r2(sum(l["valor"] for l in ls)),
                "sem_valor_preenchido": len([l for l in ls if not l["valor"]]),
                "negocios": [{"id": l.get("lead_id"), "criado_em": dia_br(l.get("data_criacao")), "origem": l.get("origem"),
                              "linha_de_produto": l["funil"], "etapa": l["etapa"], "situacao": l["tipo"], "valor": r2(l["valor"])}
                             for l in ls[:lim]]}
    st = lambda d: str(d.get("status") or "").lower()  # noqa: E731
    tipo = lambda d: "ganho" if st(d).startswith("ganh") else "perdido" if st(d).startswith(("perd", "descart")) else "aberta"  # noqa: E731
    ds = [d for d in b["nectar"] if sit == "todas" or tipo(d) == sit]
    ds = sorted(ds, key=lambda d: d.get("created_at") or "", reverse=True)
    return {"periodo": _per(ini, fim), "fonte": "Nectar CRM", "total": len(ds), "valor_total": r2(sum(n(d.get("value")) for d in ds)),
            "negocios": [{"id": d.get("deal_id"), "criado_em": dia_br(d.get("created_at")), "fechado_em": dia_br(d.get("closed_at")) or None,
                          "origem": d.get("origin_name"), "etapa": d.get("stage_name"), "status": d.get("status"),
                          "valor": r2(n(d.get("value"))), "motivo_perda": d.get("loss_reason")} for d in ds[:lim]]}


def f_historico_pareceres(cfg, a):
    lim = _lim(a.get("limite"), 10)
    linhas = supa.selecionar("executive_summaries", {
        "select": "id,period_start,period_end,periodo_tipo,created_at,summary_data->parecer->>manchete,summary_data->parecer->>status_geral,summary_data->parecer->>resumo_executivo",
        "report_id": f"eq.{cfg['id']}", "summary_data->>versao": "eq.2"}, ordem="created_at.desc", limite=lim)
    return {"pareceres": [{"periodo": f"{l['period_start']} a {l['period_end']}", "gerado_em": str(l["created_at"])[:10],
                           "manchete": l.get("manchete"), "status": l.get("status_geral"), "resumo": l.get("resumo_executivo")} for l in linhas]}


_OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv,
        ast.Pow: operator.pow, ast.USub: operator.neg, ast.UAdd: operator.pos, ast.Mod: operator.mod}


def _avaliar(no):
    if isinstance(no, ast.Expression):
        return _avaliar(no.body)
    if isinstance(no, ast.Constant) and isinstance(no.value, (int, float)) and not isinstance(no.value, bool):
        return no.value
    if isinstance(no, ast.BinOp) and type(no.op) in _OPS:
        a, b = _avaliar(no.left), _avaliar(no.right)
        if isinstance(no.op, ast.Pow) and abs(b) > 10:
            raise ErroFerramenta("Expoente grande demais.")
        return _OPS[type(no.op)](a, b)
    if isinstance(no, ast.UnaryOp) and type(no.op) in _OPS:
        return _OPS[type(no.op)](_avaliar(no.operand))
    if isinstance(no, ast.Call) and isinstance(no.func, ast.Name) and no.func.id in ("round", "abs", "min", "max", "sum") and not no.keywords:
        args = [_avaliar(x) for x in no.args]
        return {"round": round, "abs": abs, "min": min, "max": max, "sum": lambda *x: sum(x)}[no.func.id](*args)
    raise ErroFerramenta("Expressão não permitida: use só números e + - * / ( ).")


def f_calcular(cfg, a):
    expr = str(a.get("expressao") or "").strip()
    if not re.search(r"[a-z]", expr):  # sem funções: vírgula é decimal (185,74)
        expr = expr.replace(".", "").replace(",", ".") if re.search(r"\d,\d", expr) else expr
    if len(expr) > 300:
        raise ErroFerramenta("Expressão longa demais.")
    try:
        v = _avaliar(ast.parse(expr, mode="eval"))
    except ZeroDivisionError:
        raise ErroFerramenta("Divisão por zero.") from None
    except SyntaxError:
        raise ErroFerramenta("Expressão inválida.") from None
    return {"expressao": expr, "resultado": round(v, 6) if isinstance(v, float) else v}


EXECUTORES = {
    "consultar_periodo": f_consultar_periodo, "comparar_periodos": f_comparar_periodos, "serie_temporal": f_serie_temporal,
    "campanhas": f_campanhas, "termos_de_busca": f_termos_de_busca, "site_detalhes": f_site_detalhes,
    "negocios_crm": f_negocios_crm, "historico_pareceres": f_historico_pareceres, "calcular": f_calcular,
}


def _descricao_chamada(nome: str, args: dict) -> str:
    rot = ROTULOS.get(nome, nome)
    if args.get("inicio") and args.get("fim"):
        f = lambda d: f"{d[8:10]}/{d[5:7]}"  # noqa: E731
        rot += f" {f(args['inicio'])}–{f(args['fim'])}"
    elif args.get("a_inicio"):
        f = lambda d: f"{d[8:10]}/{d[5:7]}"  # noqa: E731
        rot += f" {f(args['a_inicio'])}–{f(args['a_fim'])} x {f(args['b_inicio'])}–{f(args['b_fim'])}"
    return rot


def executar(cfg: dict, nome: str, argumentos: str) -> tuple[str, dict]:
    try:
        args = json.loads(argumentos or "{}")
    except json.JSONDecodeError:
        return json.dumps({"erro": "argumentos inválidos"}), {}
    fn = EXECUTORES.get(nome)
    if not fn:
        return json.dumps({"erro": f"ferramenta desconhecida: {nome}"}), args
    try:
        res = fn(cfg, args)
    except ErroFerramenta as e:
        res = {"erro": str(e)}
    except Exception as e:  # noqa: BLE001
        print(f"[agente] erro em {nome}:", repr(e), flush=True)
        res = {"erro": "Não foi possível consultar esse dado agora."}
    texto = json.dumps(res, ensure_ascii=False, default=str)
    if len(texto) > 60000:
        texto = texto[:60000] + '..."(resposta cortada por tamanho; peça um recorte menor)"'
    return texto, args


# ───────────────────────────── conversa ─────────────────────────────

def responder(cfg: dict, usuario: supa.Usuario, salvo: dict | None, historico: list[dict], pergunta: str) -> Iterator[dict]:
    """
    Executa o agente e gera eventos para o navegador:
      status {texto}      → o que está consultando agora
      delta {texto}       → pedaço da resposta
      final {texto, ferramentas, modelo}
    """
    msgs: list[dict] = [{"role": "system", "content": montar_sistema(cfg, usuario, salvo)}]
    for h in historico[-20:]:
        msgs.append({"role": h["papel"], "content": h["conteudo"]})
    msgs.append({"role": "user", "content": pergunta})

    usadas: list[dict] = []
    modelo = ""
    completo = ""
    for rodada in range(MAX_RODADAS):
        texto = ""
        chamadas: list[dict] = []
        for ev in stream_chat(msgs, FERRAMENTAS if rodada < MAX_RODADAS - 1 else []):
            if ev["tipo"] == "modelo":
                modelo = ev["nome"]
            elif ev["tipo"] == "texto":
                texto += ev["delta"]
                completo += ev["delta"]
                yield {"evento": "delta", "texto": ev["delta"]}
            elif ev["tipo"] == "ferramentas":
                chamadas = ev["chamadas"]
        if not chamadas:
            yield {"evento": "final", "texto": completo, "ferramentas": usadas, "modelo": modelo}
            return
        msgs.append({"role": "assistant", "content": texto or None, "tool_calls": [
            {"id": c["id"], "type": "function", "function": {"name": c["nome"], "arguments": c["argumentos"]}} for c in chamadas]})
        for c in chamadas:
            try:
                previa = json.loads(c["argumentos"] or "{}")
            except json.JSONDecodeError:
                previa = {}
            desc = _descricao_chamada(c["nome"], previa)
            yield {"evento": "status", "texto": desc + "..."}
            resultado, args = executar(cfg, c["nome"], c["argumentos"])
            usadas.append({"ferramenta": c["nome"], "descricao": desc, "argumentos": args})
            msgs.append({"role": "tool", "tool_call_id": c["id"], "content": resultado})
        if texto:
            completo += "\n\n"
            yield {"evento": "delta", "texto": "\n\n"}
    yield {"evento": "final", "texto": "Não consegui concluir a análise agora. Pode reformular a pergunta com um período mais curto?",
           "ferramentas": usadas, "modelo": modelo}
