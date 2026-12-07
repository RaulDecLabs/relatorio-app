-- Parecer executivo v2
-- perfil_negocio: contexto do cliente que a IA recebe (o que vende, o que é lead, o que é venda, objetivo).
-- crm_pipelines: funis e etapas do CRM DecLabs (copiados pelo importador), com nome e tipo de cada etapa.
alter table public.reports_config add column if not exists perfil_negocio text;
alter table public.reports_config add column if not exists crm_pipelines jsonb;

update public.reports_config set perfil_negocio = $$Alphaz Habitat (alphazhabitat.com.br): marca de revestimentos decorativos para piso e parede. Linhas de produto: cimento queimado (balde de 4,5 kg, rende até 18 m²), granilite (linha Granilite Fuget), tinta emborrachada, além de seladores e fundos preparadores.
Como vende: (1) orçamentos e pedidos que chegam pelo site e pelo WhatsApp e são acompanhados no CRM DecLabs, em um funil por linha de produto; (2) venda direta de produto no Mercado Livre.
Mídia paga atual: Google Ads, campanha de pesquisa de cimento queimado segmentada em raio de 10 km de Guarulhos. Sem Meta Ads no momento.
Lead = contato que entrou no CRM. Venda = negócio na etapa Fechamento do CRM ou pedido pago no Mercado Livre.
Objetivo: gerar mais orçamentos qualificados e vendas de produto.$$
where crm_workspace_suffix = 'alphaz' and perfil_negocio is null;

update public.reports_config set perfil_negocio = $$Multiperfil: empresa de perfis e sistemas para drywall.
Mídia paga: Google Ads (campanhas de pesquisa de fundo de funil para perfil drywall, Performance Max de sistemas drywall e campanha de branding) e Meta Ads.
Oportunidades e vendas são acompanhadas no CRM Nectar.
Lead = conversão registrada no Google Ads ou Meta Ads. Venda = negócio com status Ganho no Nectar.
Objetivo: gerar oportunidades comerciais qualificadas com custo por lead controlado.$$
where name = 'Multiperfil' and perfil_negocio is null;
