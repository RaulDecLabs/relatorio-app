-- 1) Parecer salvo por TIPO de período.
-- "Últimos 30 dias" termina sempre ontem: as datas mudam todo dia e a busca por data exata
-- deixava de achar o parecer no dia seguinte. Agora o parecer fica salvo por cliente + tipo de
-- período (7, 30, 90, mês atual...) até alguém gerar outro. Período personalizado continua por data.
ALTER TABLE public.executive_summaries ADD COLUMN IF NOT EXISTS periodo_tipo text;

UPDATE public.executive_summaries
SET periodo_tipo = CASE (period_end::date - period_start::date + 1)
  WHEN 1 THEN 'yesterday'
  WHEN 7 THEN '7'
  WHEN 30 THEN '30'
  WHEN 90 THEN '90'
  ELSE 'custom'
END
WHERE periodo_tipo IS NULL AND period_start IS NOT NULL AND period_end IS NOT NULL;

CREATE INDEX IF NOT EXISTS executive_summaries_tipo_idx
  ON public.executive_summaries (report_id, periodo_tipo, created_at DESC);

-- 2) Chat do parecer (agente Python). Acesso só pelo serviço parecer-agente (service_role);
-- o navegador nunca lê estas tabelas direto.
CREATE TABLE IF NOT EXISTS public.parecer_chat_conversas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.reports_config(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  titulo text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS parecer_chat_conversas_user_idx
  ON public.parecer_chat_conversas (user_id, report_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.parecer_chat_mensagens (
  id bigserial PRIMARY KEY,
  conversa_id uuid NOT NULL REFERENCES public.parecer_chat_conversas(id) ON DELETE CASCADE,
  papel text NOT NULL CHECK (papel IN ('user', 'assistant')),
  conteudo text NOT NULL,
  ferramentas jsonb,
  modelo text,
  avaliacao smallint CHECK (avaliacao IN (-1, 1)),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS parecer_chat_mensagens_conversa_idx
  ON public.parecer_chat_mensagens (conversa_id, id);

ALTER TABLE public.parecer_chat_conversas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parecer_chat_mensagens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.parecer_chat_conversas FROM anon, authenticated;
REVOKE ALL ON public.parecer_chat_mensagens FROM anon, authenticated;
GRANT ALL ON public.parecer_chat_conversas TO service_role;
GRANT ALL ON public.parecer_chat_mensagens TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.parecer_chat_mensagens_id_seq TO service_role;
