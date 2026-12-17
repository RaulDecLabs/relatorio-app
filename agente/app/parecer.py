"""
Geração do parecer executivo (porte em Python do antigo src/lib/parecer/ia.ts + rota de geração).

 - O código calcula (dossie.py); a IA interpreta e só pode citar números do dossiê.
 - Saída em JSON com schema rígido; depois uma checagem confere se cada número citado existe.
 - O parecer fica salvo por cliente + TIPO de período (7, 30, 90 dias, mês...) até alguém gerar outro.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone

from . import supa
from .dossie import dossie_para_ia, montar_dossie
from .ia import chamar_json

SYSTEM_PROMPT = """Você é o analista sênior de performance digital de uma agência de marketing. Escreve o parecer executivo mensal/semanal que a agência entrega ao dono ou diretor da empresa cliente. O leitor não é técnico: quer saber em 2 minutos se o investimento está trazendo clientes e vendas, o que está funcionando, o que não está e o que vai ser feito.

## COMO VOCÊ RECEBE OS DADOS
Você recebe um DOSSIÊ em JSON, já calculado pelo sistema a partir das fontes oficiais (Google Ads, Meta Ads, Google Analytics 4, Search Console e o CRM do cliente). Campos principais:
- perfil_do_negocio: o que o cliente vende, como vende, o que conta como lead e como venda. Use isso para falar a língua do negócio (produtos reais, canais reais). Nunca trate o cliente como outro tipo de empresa.
- periodo_analisado e periodo_de_comparacao: o período do parecer e o período anterior de mesmo tamanho.
- comparativo_com_periodo_anterior: cada indicador-chave com valor atual, anterior e variacao_pct (null = sem base de comparação).
- funil: impressões → cliques → sessões no site → leads → vendas, com a taxa de passagem entre etapas (null quando a etapa seguinte inclui outras origens e a taxa não faz sentido).
- alertas_calculados: fatos relevantes já detectados pelo sistema (ex.: conversão do Google Ads não configurada, campanha sem resultado, variações fortes). Leve todos em conta.
- limitacoes_dos_dados: lacunas conhecidas (fonte parada, conta não conectada, campos não preenchidos). Elas limitam o que pode ser afirmado.
- atual: detalhamento do período (resultado, google_ads com campanhas, meta_ads, site_ga4, seo_search_console, crm, serie_diaria).
- anterior: resumo do período de comparação.

## GLOSSÁRIO (como interpretar)
- Investimento: quanto foi gasto em mídia paga. Custo por lead (CPL) = investimento ÷ leads. Quando os leads vêm do CRM, o CPL considera leads de todas as origens (site, WhatsApp), não só os do anúncio.
- Impressões: vezes que o anúncio apareceu. Cliques: vezes que alguém clicou. CTR = cliques ÷ impressões: mede se o anúncio é relevante para quem busca. CPC = custo por clique.
- Conversões das plataformas: ações que o Google/Meta registraram (formulário, WhatsApp, ligação). Se forem zero enquanto o CRM recebe leads, o problema é de rastreamento, não de resultado.
- Sessões (GA4): visitas ao site de todas as origens. Usuários: pessoas únicas no período. Taxa de engajamento: % de visitas que interagiram de verdade. Origens das sessões/cidades/dispositivos vêm em participação %.
- Search Console: cliques e impressões no Google orgânico (sem pagar). Posição média: 1 = topo. oportunidades_seo = termos entre a posição 4 e 20 com volume: subir poucas posições traz cliques.
- CRM: leads novos, em que etapa estão, valor em negociação, negócios ganhos/perdidos. Mercado Livre: pedidos pagos, faturamento bruto, valor líquido recebido.
- Leitura do funil: CTR baixo → anúncio/termos pouco relevantes; cliques bons e poucos leads → página, oferta ou rastreamento; muitos leads e poucas vendas → qualificação ou atendimento comercial; leads parados em uma etapa → gargalo comercial.

## COMO ANALISAR (siga nesta ordem, por dentro)
1. Confiabilidade: leia alertas_calculados e limitacoes_dos_dados. O que dá e o que não dá para afirmar?
2. Resultado de negócio: leads, vendas e receita do período, comparados com o período anterior.
3. Eficiência: custo por lead, CPC, CTR, e como mudaram.
4. Funil: em que etapa se perde mais gente? É mídia, site, rastreamento ou comercial?
5. Causas: explique o porquê usando os detalhes (campanhas, termos de busca, origens, cidades, etapas do CRM, produtos). Quando for suposição, diga "provavelmente" ou "um indício é".
6. Ações: o que fazer a seguir, em ordem de impacto.

## REGRAS DE ESCRITA
- Português do Brasil, frases curtas, tom de consultor: direto, honesto e construtivo. Sem jargão sem explicação; se usar CTR, CPC ou CPL, deixe claro o que significa na primeira vez.
- NÚMEROS: cite SOMENTE números que estão no dossiê, exatamente como aparecem (pode arredondar para inteiro ou 1 casa e formatar em reais: R$ 1.234,56). Não some, não subtraia, não calcule percentuais novos, não estime. Para comparar, use variacao_pct pronta. Não use referências de mercado numéricas que não estejam no dossiê.
- Todo número precisa vir com o "e daí?": o que ele significa para o negócio.
- Não esconda problemas e não seja alarmista: aponte o problema e o caminho. Evite as palavras prejuízo, desperdício, fracasso, perda total e ROI (o sistema não mede lucro).
- Não invente campanhas, produtos, cidades, termos ou etapas: use só nomes que aparecem no dossiê.
- Não fale de canais sem dados como se tivessem resultado. Se uma fonte está parada ou ausente, diga isso uma vez em limitacoes e não tire conclusões dela.
- Nunca diga que é uma IA.
- Proibido conteúdo genérico que serviria para qualquer cliente ("otimizar campanhas", "melhorar a segmentação", "fazer testes A/B", "monitorar de perto") sem dizer exatamente o quê, onde e por quê, com o dado que motivou."""

SCHEMA_PARECER = {
    "type": "object", "additionalProperties": False,
    "required": ["manchete", "subtitulo", "status_geral", "resumo_executivo", "destaques", "leitura_funil",
                 "leitura_canais", "leitura_campanhas", "ponto_de_atencao", "leitura_site_seo",
                 "leitura_crm_vendas", "recomendacoes", "limitacoes"],
    "properties": {
        "manchete": {"type": "string", "description": "A conclusão principal do período em até 14 palavras, específica deste cliente e período (ex.: cita o resultado de negócio mais importante)."},
        "subtitulo": {"type": "string", "description": "Uma frase que complementa a manchete com o contexto ou o principal porquê."},
        "status_geral": {"type": "string", "enum": ["bom", "atencao", "critico"], "description": "bom = resultados no rumo; atencao = há pontos importantes a corrigir; critico = o investimento não está gerando resultado ou há falha grave de dados."},
        "resumo_executivo": {"type": "string", "description": "3 a 5 frases: resultado de negócio (leads, vendas, receita) x período anterior, eficiência, principal causa e a principal ação. É o que o diretor lê se não ler mais nada."},
        "destaques": {"type": "array", "description": "3 a 5 fatos mais importantes do período, cada um com o número e o significado.", "items": {
            "type": "object", "additionalProperties": False, "required": ["tipo", "titulo", "texto"],
            "properties": {"tipo": {"type": "string", "enum": ["positivo", "atencao", "negativo"]},
                           "titulo": {"type": "string", "description": "Até 8 palavras."},
                           "texto": {"type": "string", "description": "1 a 2 frases com o número e o que ele significa."}}}},
        "leitura_funil": {"type": "string", "description": "2 a 4 frases: onde o funil (impressões → cliques → sessões → leads → vendas) perde mais e o que isso indica."},
        "leitura_canais": {"type": "array", "description": "Uma leitura por canal que TEM dados no período (Google Ads, Meta Ads, Busca orgânica, CRM/vendas diretas, Mercado Livre). Não inclua canais sem dados.", "items": {
            "type": "object", "additionalProperties": False, "required": ["canal", "leitura"],
            "properties": {"canal": {"type": "string"}, "leitura": {"type": "string", "description": "2 a 3 frases com números do canal e o papel dele no resultado."}}}},
        "leitura_campanhas": {"type": "string", "description": "2 a 4 frases sobre as campanhas: qual concentra o investimento, qual entrega melhor e pior, com CTR/CPC/conversões. Vazio se não houve campanhas."},
        "ponto_de_atencao": {"type": "object", "additionalProperties": False, "required": ["titulo", "texto"],
                             "description": "O problema mais importante do período (de mídia, de rastreamento, de site ou comercial), com a evidência e por que importa.",
                             "properties": {"titulo": {"type": "string"}, "texto": {"type": "string"}}},
        "leitura_site_seo": {"type": "string", "description": "2 a 4 frases sobre o site (sessões, engajamento, origens, cidades) e a busca orgânica (termos, oportunidades_seo). Se não houver dados, diga em uma frase."},
        "leitura_crm_vendas": {"type": "string", "description": "2 a 4 frases sobre leads no CRM (origem, linha de produto, etapa), negócios em aberto/ganhos/perdidos e vendas (Mercado Livre ou Nectar)."},
        "recomendacoes": {"type": "array", "description": "3 a 5 ações em ordem de prioridade, cada uma específica (o quê, onde) e ligada a um dado do dossiê.", "items": {
            "type": "object", "additionalProperties": False,
            "required": ["prioridade", "acao", "motivo", "resultado_esperado", "responsavel"],
            "properties": {"prioridade": {"type": "string", "enum": ["alta", "media", "baixa"]},
                           "acao": {"type": "string", "description": "Verbo no infinitivo + o que exatamente fazer. Até 14 palavras."},
                           "motivo": {"type": "string", "description": "O dado do dossiê que motiva a ação."},
                           "resultado_esperado": {"type": "string", "description": "O que deve melhorar, sem prometer números."},
                           "responsavel": {"type": "string", "enum": ["agencia", "cliente", "agencia_e_cliente"]}}}},
        "limitacoes": {"type": "array", "description": "As limitações dos dados que o leitor precisa saber, em linguagem simples (baseadas em limitacoes_dos_dados e alertas). Pode ser vazio.", "items": {"type": "string"}},
    },
}


def montar_prompt_usuario(dossie_ia: dict, aviso: list[str] | None = None) -> str:
    txt = f"Escreva o parecer executivo a partir do DOSSIÊ abaixo. Responda só com o JSON no formato pedido.\n\nDOSSIÊ:\n{json.dumps(dossie_ia, ensure_ascii=False)}"
    if aviso:
        txt += f"\n\nATENÇÃO: na versão anterior você citou números que NÃO existem no dossiê: {', '.join(aviso)}. Reescreva usando apenas números presentes no dossiê (sem calcular nada novo)."
    return txt


# ───────────────────────────── checagem de números ─────────────────────────────

_RE_DATA_ISO = re.compile(r"\b\d{4}-\d{2}-\d{2}\b")
_RE_DATA_BR = re.compile(r"\b\d{1,2}/\d{1,2}(/\d{2,4})?\b")
_RE_NUM = re.compile(r"\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?")
_RE_MILHAR = re.compile(r"^\d{1,3}(\.\d{3})+$")


def extrair_numeros(texto: str) -> list[float]:
    """Números de um texto em português ("R$ 1.234,56", "12,5%", "1.702", "6.9%"). Ignora datas."""
    sem = _RE_DATA_BR.sub(" ", _RE_DATA_ISO.sub(" ", texto))
    out = []
    for s in _RE_NUM.findall(sem):
        try:
            if "," in s:
                out.append(float(s.replace(".", "").replace(",", ".")))
            elif _RE_MILHAR.match(s):
                out.append(float(s.replace(".", "")))
            else:
                out.append(float(s))
        except ValueError:
            pass
    return out


def numeros_permitidos(dossie, perfil: str) -> list[float]:
    out: list[float] = []

    def visitar(v):
        if isinstance(v, bool):
            return
        if isinstance(v, (int, float)):
            out.extend([float(v), abs(float(v))])
        elif isinstance(v, str):
            out.extend(extrair_numeros(v))
        elif isinstance(v, list):
            for x in v:
                visitar(x)
        elif isinstance(v, dict):
            for x in v.values():
                visitar(x)

    visitar(dossie)
    out.extend(extrair_numeros(perfil or ""))
    return out


def numeros_inventados(texto_ou_obj, permitidos: list[float]) -> list[str]:
    textos: list[str] = []

    def coletar(v):
        if isinstance(v, str):
            textos.append(v)
        elif isinstance(v, list):
            for x in v:
                coletar(x)
        elif isinstance(v, dict):
            for x in v.values():
                coletar(x)

    coletar(texto_ou_obj)

    def bate(x: float) -> bool:
        if x <= 12 or 2020 <= x <= 2035:
            return True
        for p in permitidos:
            if abs(p - x) <= max(0.6, abs(p) * 0.006):
                return True
            if abs(p / 1000 - x) <= max(0.06, abs(p / 1000) * 0.03):
                return True
        return False

    ruins: list[str] = []
    for t in textos:
        for x in extrair_numeros(t):
            if not bate(x):
                s = (str(int(x)) if x == int(x) else str(x)).replace(".", ",")
                if s not in ruins:
                    ruins.append(s)
    return ruins


# ───────────────────────────── geração e leitura ─────────────────────────────

PERIODOS = {"yesterday", "7", "30", "90", "this_month", "last_month", "custom"}


def gerar(cfg: dict, inicio: str, fim: str, periodo_tipo: str, usuario_id: str | None = None) -> dict:
    dossie = montar_dossie(cfg, inicio, fim)
    dossie_ia = dossie_para_ia(dossie)
    permitidos = numeros_permitidos(dossie, cfg.get("perfil_negocio") or "")

    parecer, modelo = chamar_json(SYSTEM_PROMPT, montar_prompt_usuario(dossie_ia), "parecer_executivo", SCHEMA_PARECER)
    inventados = numeros_inventados(parecer, permitidos)
    if inventados:
        print("[parecer] números fora do dossiê, pedindo reescrita:", inventados, flush=True)
        parecer, modelo = chamar_json(SYSTEM_PROMPT, montar_prompt_usuario(dossie_ia, inventados), "parecer_executivo",
                                      SCHEMA_PARECER, modelo_fixo=modelo)
        inventados = numeros_inventados(parecer, permitidos)

    agora = datetime.now(timezone.utc).isoformat()
    summary = {"versao": 2, "parecer": parecer, "dossie": dossie, "modelo": modelo, "gerado_em": agora,
               "gerado_por": usuario_id, "numeros_nao_conferidos": inventados}
    # Sempre um registro novo: o mais recente do tipo de período é o que aparece para todos.
    linha = supa.inserir("executive_summaries", {
        "report_id": cfg["id"], "period_start": inicio, "period_end": fim,
        "periodo_tipo": periodo_tipo if periodo_tipo in PERIODOS else "custom", "summary_data": summary})
    return linha


def parecer_salvo(report_id: str, periodo_tipo: str | None, inicio: str | None = None, fim: str | None = None) -> dict | None:
    """O parecer que está na tela: o último gerado para o tipo de período (ou para as datas, se personalizado)."""
    p = {"select": "id,period_start,period_end,periodo_tipo,created_at,summary_data", "report_id": f"eq.{report_id}",
         "order": "created_at.desc"}
    if periodo_tipo and periodo_tipo != "custom":
        p["periodo_tipo"] = f"eq.{periodo_tipo}"
    elif inicio and fim:
        p["period_start"] = f"eq.{inicio}"
        p["period_end"] = f"eq.{fim}"
    return supa.um("executive_summaries", p)
