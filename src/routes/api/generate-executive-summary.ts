import { createFileRoute } from '@tanstack/react-router'
import { createClient } from '@supabase/supabase-js'

/**
 * Gera o parecer executivo (v2).
 *
 * O navegador manda só o cliente e o período. O servidor:
 *  1. lê as tabelas e monta o dossiê com todos os números (src/lib/parecer/dossie.ts);
 *  2. envia o dossiê para a IA com as instruções e o formato rígido de resposta (src/lib/parecer/ia.ts);
 *  3. confere se todo número citado existe no dossiê (se não, pede para reescrever uma vez);
 *  4. salva parecer + dossiê em executive_summaries.
 */

function cleanUrl(val: any): string | undefined {
  if (!val || typeof val !== 'string') return undefined;
  const cleaned = val.trim().replace(/^['"\s`]+|['"\s`]+$/g, '');
  try {
    const url = new URL(cleaned);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

function cleanKey(val: any): string | undefined {
  if (!val || typeof val !== 'string') return undefined;
  const cleaned = val.trim().replace(/^['"\s`]+|['"\s`]+$/g, '');
  return cleaned.length > 10 ? cleaned : undefined;
}

const DATA_RE = /^\d{4}-\d{2}-\d{2}$/

/** Modelos tentados em ordem; o primeiro disponível para a chave é usado. OPENAI_MODEL tem prioridade. */
function modelos(): string[] {
  const lista = [process.env.OPENAI_MODEL, 'gpt-5.6', 'gpt-5', 'gpt-4.1', 'gpt-4o'].filter(Boolean) as string[]
  return [...new Set(lista)]
}

export const Route = createFileRoute('/api/generate-executive-summary')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const body = await request.json()
          const { reportId, startDateStr, endDateStr } = body
          if (!reportId || !DATA_RE.test(startDateStr || '') || !DATA_RE.test(endDateStr || '') || startDateStr > endDateStr) {
            return new Response('Informe reportId, startDateStr e endDateStr (AAAA-MM-DD).', { status: 400 })
          }

          const { requireReportAccess } = await import('@/lib/require-report-access')
          if (!(await requireReportAccess(request, reportId))) {
            return new Response('Unauthorized', { status: 401 })
          }

          const SUPABASE_URL = cleanUrl(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL)
            || 'https://btdgetidtawjtqrvzybh.supabase.co'
          const SUPABASE_KEY = cleanKey(
            process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
          ) || 'sb_publishable_ajCs5VZ3suNt9i1DJBtW5w_UNqtw4xm'
          const authHeader = request.headers.get('Authorization')
          const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
            auth: { persistSession: false },
            global: { headers: authHeader ? { Authorization: authHeader } : {} },
          })

          // Configuração do cliente lida no servidor (não confia no que o navegador manda).
          const { data: cfg, error: cfgErr } = await supabase.from('reports_config').select('*').eq('id', reportId).maybeSingle()
          if (cfgErr || !cfg) return new Response('Cliente não encontrado.', { status: 404 })

          const { montarDossie, dossieParaIa } = await import('@/lib/parecer/dossie')
          const { SYSTEM_PROMPT, SCHEMA_PARECER, montarPromptUsuario, numerosPermitidos, numerosInventados } = await import('@/lib/parecer/ia')

          const dossie = await montarDossie(supabase as any, cfg as any, startDateStr, endDateStr)
          const dossieIa = dossieParaIa(dossie)

          const openaiApiKey = (process.env.OPENAI_API_KEY || process.env.VITE_OPENAI_API_KEY || '').trim().replace(/^['"\s`]+|['"\s`]+$/g, '')
          if (!openaiApiKey) return new Response('OPENAI_API_KEY não configurada no servidor.', { status: 500 })
          const { default: OpenAI } = await import('openai')
          const openai = new OpenAI({ apiKey: openaiApiKey })

          let modeloUsado = ''
          const chamar = async (avisos?: string[]) => {
            let ultimoErro: any = null
            for (const modelo of modeloUsado ? [modeloUsado] : modelos()) {
              try {
                const resp = await openai.chat.completions.create({
                  model: modelo,
                  messages: [
                    { role: 'system', content: SYSTEM_PROMPT },
                    { role: 'user', content: montarPromptUsuario(dossieIa, avisos) },
                  ],
                  response_format: { type: 'json_schema', json_schema: { name: 'parecer_executivo', strict: true, schema: SCHEMA_PARECER as any } },
                  // Modelos de raciocínio (gpt-5*) não aceitam temperature.
                  ...(modelo.startsWith('gpt-4') ? { temperature: 0.3 } : {}),
                } as any)
                modeloUsado = modelo
                const content = resp.choices[0]?.message?.content || ''
                return JSON.parse(content)
              } catch (e: any) {
                ultimoErro = e
                const semModelo = e?.status === 404 || e?.code === 'model_not_found' || /model/i.test(e?.message || '') && e?.status === 400
                if (!semModelo) throw e
                console.warn(`[parecer] modelo ${modelo} indisponível, tentando o próximo`)
              }
            }
            throw ultimoErro || new Error('Nenhum modelo da OpenAI disponível.')
          }

          const permitidos = numerosPermitidos(dossie, cfg.perfil_negocio || '')
          let parecer = await chamar()
          let inventados = numerosInventados(parecer, permitidos)
          if (inventados.length) {
            console.warn('[parecer] números fora do dossiê, pedindo reescrita:', inventados)
            parecer = await chamar(inventados)
            inventados = numerosInventados(parecer, permitidos)
          }

          const summaryData = {
            versao: 2,
            parecer,
            dossie,
            modelo: modeloUsado,
            gerado_em: new Date().toISOString(),
            numeros_nao_conferidos: inventados,
          }

          const { data: existente } = await supabase
            .from('executive_summaries').select('id')
            .eq('report_id', reportId).eq('period_start', startDateStr).eq('period_end', endDateStr)
            .order('created_at', { ascending: false }).limit(1)
            .maybeSingle()
          const { error: dbError } = existente
            ? await supabase.from('executive_summaries').update({ summary_data: summaryData as any, created_at: new Date().toISOString() }).eq('id', existente.id)
            : await supabase.from('executive_summaries').insert({ report_id: reportId, period_start: startDateStr, period_end: endDateStr, summary_data: summaryData as any })
          if (dbError) return new Response(`Erro ao salvar o parecer: ${dbError.message}`, { status: 500 })

          return Response.json({ success: true, data: summaryData })
        } catch (error: any) {
          console.error('[Generate Executive Summary] Error:', error)
          return Response.json({ success: false, error: error?.message || String(error) }, { status: 500 })
        }
      },
    },
  },
})
