/**
 * Instruções, formato de resposta e validação do parecer executivo.
 *
 * Princípios (boas práticas de relatório executivo + uso de LLM com dados):
 *  - O código calcula; a IA interpreta. A IA recebe um dossiê pronto e só pode citar números dele.
 *  - Conclusão primeiro (resumo executivo), depois o que aconteceu, por quê, e o que fazer.
 *  - Todo número vem com o "e daí?": o que significa para o negócio do cliente.
 *  - Fato x hipótese: causas prováveis são apresentadas como hipótese.
 *  - Recomendações específicas, priorizadas e ligadas a uma evidência do dossiê.
 *  - Saída em JSON com schema rígido; depois uma checagem confere se cada número citado existe no dossiê.
 */

export const SYSTEM_PROMPT = `Você é o analista sênior de performance digital de uma agência de marketing. Escreve o parecer executivo mensal/semanal que a agência entrega ao dono ou diretor da empresa cliente. O leitor não é técnico: quer saber em 2 minutos se o investimento está trazendo clientes e vendas, o que está funcionando, o que não está e o que vai ser feito.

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
- Sessões (GA4): visitas ao site de todas as origens. Taxa de engajamento: % de visitas que interagiram de verdade. Origens das sessões/cidades/dispositivos vêm em participação %.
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
- Proibido conteúdo genérico que serviria para qualquer cliente ("otimizar campanhas", "melhorar a segmentação", "fazer testes A/B", "monitorar de perto") sem dizer exatamente o quê, onde e por quê, com o dado que motivou.`;

export const SCHEMA_PARECER = {
  type: "object",
  additionalProperties: false,
  required: [
    "manchete", "subtitulo", "status_geral", "resumo_executivo", "destaques", "leitura_funil",
    "leitura_canais", "leitura_campanhas", "ponto_de_atencao", "leitura_site_seo",
    "leitura_crm_vendas", "recomendacoes", "limitacoes",
  ],
  properties: {
    manchete: { type: "string", description: "A conclusão principal do período em até 14 palavras, específica deste cliente e período (ex.: cita o resultado de negócio mais importante)." },
    subtitulo: { type: "string", description: "Uma frase que complementa a manchete com o contexto ou o principal porquê." },
    status_geral: { type: "string", enum: ["bom", "atencao", "critico"], description: "bom = resultados no rumo; atencao = há pontos importantes a corrigir; critico = o investimento não está gerando resultado ou há falha grave de dados." },
    resumo_executivo: { type: "string", description: "3 a 5 frases: resultado de negócio (leads, vendas, receita) x período anterior, eficiência, principal causa e a principal ação. É o que o diretor lê se não ler mais nada." },
    destaques: {
      type: "array",
      description: "3 a 5 fatos mais importantes do período, cada um com o número e o significado.",
      items: {
        type: "object", additionalProperties: false, required: ["tipo", "titulo", "texto"],
        properties: {
          tipo: { type: "string", enum: ["positivo", "atencao", "negativo"] },
          titulo: { type: "string", description: "Até 8 palavras." },
          texto: { type: "string", description: "1 a 2 frases com o número e o que ele significa." },
        },
      },
    },
    leitura_funil: { type: "string", description: "2 a 4 frases: onde o funil (impressões → cliques → sessões → leads → vendas) perde mais e o que isso indica." },
    leitura_canais: {
      type: "array",
      description: "Uma leitura por canal que TEM dados no período (Google Ads, Meta Ads, Busca orgânica, CRM/vendas diretas, Mercado Livre). Não inclua canais sem dados.",
      items: {
        type: "object", additionalProperties: false, required: ["canal", "leitura"],
        properties: { canal: { type: "string" }, leitura: { type: "string", description: "2 a 3 frases com números do canal e o papel dele no resultado." } },
      },
    },
    leitura_campanhas: { type: "string", description: "2 a 4 frases sobre as campanhas: qual concentra o investimento, qual entrega melhor e pior, com CTR/CPC/conversões. Vazio se não houve campanhas." },
    ponto_de_atencao: {
      type: "object", additionalProperties: false, required: ["titulo", "texto"],
      description: "O problema mais importante do período (de mídia, de rastreamento, de site ou comercial), com a evidência e por que importa.",
      properties: { titulo: { type: "string" }, texto: { type: "string" } },
    },
    leitura_site_seo: { type: "string", description: "2 a 4 frases sobre o site (sessões, engajamento, origens, cidades) e a busca orgânica (termos, oportunidades_seo). Se não houver dados, diga em uma frase." },
    leitura_crm_vendas: { type: "string", description: "2 a 4 frases sobre leads no CRM (origem, linha de produto, etapa), negócios em aberto/ganhos/perdidos e vendas (Mercado Livre ou Nectar)." },
    recomendacoes: {
      type: "array",
      description: "3 a 5 ações em ordem de prioridade, cada uma específica (o quê, onde) e ligada a um dado do dossiê.",
      items: {
        type: "object", additionalProperties: false,
        required: ["prioridade", "acao", "motivo", "resultado_esperado", "responsavel"],
        properties: {
          prioridade: { type: "string", enum: ["alta", "media", "baixa"] },
          acao: { type: "string", description: "Verbo no infinitivo + o que exatamente fazer. Até 14 palavras." },
          motivo: { type: "string", description: "O dado do dossiê que motiva a ação." },
          resultado_esperado: { type: "string", description: "O que deve melhorar, sem prometer números." },
          responsavel: { type: "string", enum: ["agencia", "cliente", "agencia_e_cliente"] },
        },
      },
    },
    limitacoes: {
      type: "array",
      description: "As limitações dos dados que o leitor precisa saber, em linguagem simples (baseadas em limitacoes_dos_dados e alertas). Pode ser vazio.",
      items: { type: "string" },
    },
  },
} as const;

export function montarPromptUsuario(dossieIa: unknown, avisoNumeros?: string[]): string {
  let txt = `Escreva o parecer executivo a partir do DOSSIÊ abaixo. Responda só com o JSON no formato pedido.\n\nDOSSIÊ:\n${JSON.stringify(dossieIa)}`;
  if (avisoNumeros?.length) {
    txt += `\n\nATENÇÃO: na versão anterior você citou números que NÃO existem no dossiê: ${avisoNumeros.join(", ")}. Reescreva usando apenas números presentes no dossiê (sem calcular nada novo).`;
  }
  return txt;
}

// ───────────────────────────── checagem de números ─────────────────────────────

/** Todos os números do dossiê (e do perfil do negócio), para conferir o que a IA citou. */
export function numerosPermitidos(dossie: unknown, perfil: string): number[] {
  const out: number[] = [];
  const visitar = (v: any) => {
    if (typeof v === "number" && Number.isFinite(v)) out.push(v, Math.abs(v));
    else if (typeof v === "string") for (const x of extrairNumeros(v)) out.push(x);
    else if (Array.isArray(v)) v.forEach(visitar);
    else if (v && typeof v === "object") Object.values(v).forEach(visitar);
  };
  visitar(dossie);
  for (const x of extrairNumeros(perfil)) out.push(x);
  return out;
}

/** Extrai números de um texto em português ("R$ 1.234,56", "12,5%", "1.702", "6.9%"). Ignora datas. */
export function extrairNumeros(texto: string): number[] {
  const semDatas = texto
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
    .replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, " ");
  const achados = semDatas.match(/\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?/g) || [];
  return achados.map((s) => {
    if (s.includes(",")) return Number(s.replace(/\./g, "").replace(",", "."));
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ""));
    return Number(s);
  }).filter((x) => Number.isFinite(x));
}

/** Números citados pela IA que não batem com nenhum número do dossiê (tolerância para arredondamento). */
export function numerosInventados(parecer: unknown, permitidos: number[]): string[] {
  const textos: string[] = [];
  const coletar = (v: any) => {
    if (typeof v === "string") textos.push(v);
    else if (Array.isArray(v)) v.forEach(coletar);
    else if (v && typeof v === "object") Object.values(v).forEach(coletar);
  };
  coletar(parecer);

  const bate = (x: number) =>
    x <= 12 || (x >= 2020 && x <= 2035) || // contagens pequenas e anos
    permitidos.some((p) => {
      const tol = Math.max(0.6, Math.abs(p) * 0.006); // arredondamento p/ inteiro ou 1 casa
      if (Math.abs(p - x) <= tol) return true;
      // "R$ 19 mil" / "19k" / "3,2 mil"
      if (Math.abs(p / 1000 - x) <= Math.max(0.06, Math.abs(p / 1000) * 0.03)) return true;
      return false;
    });

  const ruins = new Set<string>();
  for (const t of textos) for (const x of extrairNumeros(t)) if (!bate(x)) ruins.add(String(x).replace(".", ","));
  return [...ruins];
}
