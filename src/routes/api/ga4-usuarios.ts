import { createFileRoute } from '@tanstack/react-router'

/**
 * Usuários únicos do período, direto do GA4 (não dá para somar os dias: o mesmo
 * visitante apareceria uma vez por dia). Ver src/lib/ga4/ao-vivo.ts.
 */

const DATA_RE = /^\d{4}-\d{2}-\d{2}$/

export const Route = createFileRoute('/api/ga4-usuarios')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const { reportId, startDateStr, endDateStr } = await request.json()
          if (!reportId || !DATA_RE.test(startDateStr || '') || !DATA_RE.test(endDateStr || '') || startDateStr > endDateStr) {
            return Response.json({ erro: 'parâmetros inválidos' }, { status: 400 })
          }
          const { requireReportAccess } = await import('@/lib/require-report-access')
          if (!(await requireReportAccess(request, reportId))) return new Response('Unauthorized', { status: 401 })

          const { supabaseAdmin } = await import('@/integrations/supabase/client.server')
          const { data: cfg } = await supabaseAdmin.from('reports_config').select('ga4_property_id').eq('id', reportId).maybeSingle()
          const { usuariosDoPeriodo } = await import('@/lib/ga4/ao-vivo')
          const dados = await usuariosDoPeriodo((cfg as any)?.ga4_property_id, startDateStr, endDateStr)
          return Response.json(dados ? { disponivel: true, ...dados } : { disponivel: false })
        } catch (e) {
          console.error('[ga4-usuarios]', e)
          return Response.json({ disponivel: false })
        }
      },
    },
  },
})
