/**
 * Separa as linhas das tabelas de GA4 em total diário e quebras.
 *
 * Formato novo (importador Python, coluna scope): uma linha "total" por dia e uma consulta
 * separada por dimensão (origem, cidade, dispositivo, navegador, página). Cada quebra pode ser
 * somada sem inflar, igual ao que o GA4 mostra.
 *
 * Formato antigo (n8n/Node, Multiperfil): total com page_path vazio e linhas de detalhe que
 * combinam página + origem + cidade + aparelho; as quebras saem dessas mesmas linhas.
 */

export const QUEBRAS_GA4 = ["origem", "cidade", "dispositivo", "navegador", "pagina"] as const;
export type QuebraGa4 = (typeof QUEBRAS_GA4)[number];

export interface Ga4Separado {
  totais: any[];
  origem: any[];
  cidade: any[];
  dispositivo: any[];
  navegador: any[];
  pagina: any[];
  /** true quando as quebras vêm do formato novo (somas batem com o GA4). */
  formatoNovo: boolean;
}

const vazio = (v: any) => !v;

function ehTotal(l: any): boolean {
  if (l.scope === "total") return true;
  if (l.scope && l.scope !== "detail") return false;
  return vazio(l.page_path) && vazio(l.session_source) && vazio(l.city) && vazio(l.device_category) && vazio(l.browser);
}

export function separarGa4(linhas: any[]): Ga4Separado {
  const totais = linhas.filter(ehTotal);
  const formatoNovo = linhas.some((l) => (QUEBRAS_GA4 as readonly string[]).includes(l.scope));
  if (formatoNovo) {
    const de = (s: QuebraGa4) => linhas.filter((l) => l.scope === s);
    return { totais, origem: de("origem"), cidade: de("cidade"), dispositivo: de("dispositivo"), navegador: de("navegador"), pagina: de("pagina"), formatoNovo };
  }
  const detalhes = linhas.filter((l) => !ehTotal(l));
  const det = detalhes.length ? detalhes : linhas;
  return {
    totais: totais.length ? totais : linhas,
    origem: det, cidade: det, dispositivo: det, navegador: det, pagina: det,
    formatoNovo,
  };
}
