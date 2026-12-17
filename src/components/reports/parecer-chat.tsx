import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { toast } from "sonner";
import {
  ArrowUp, Check, ChevronLeft, Copy, History, Loader2, MessageSquarePlus, Sparkles, ThumbsDown, ThumbsUp, Trash2, X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { agenteApi } from "@/components/reports/executive-summary-tab";

/**
 * Mini-chat do Parecer: botão flutuante no canto inferior direito que abre o "Analista DecLabs".
 * O cérebro fica no serviço Python (agente/app/agente.py), que consulta os dados do cliente com
 * ferramentas e responde em streaming (SSE).
 */

interface Ferramenta { ferramenta: string; descricao: string }
interface Mensagem {
  id?: number;
  papel: "user" | "assistant";
  conteudo: string;
  ferramentas?: Ferramenta[] | null;
  avaliacao?: number | null;
  pendente?: boolean;
}
interface Conversa { id: string; titulo: string | null; updated_at: string }

interface Props {
  reportId: string;
  reportName: string;
  startDateStr: string;
  endDateStr: string;
  periodoTipo: string;
  isClient: boolean;
  nomeUsuario?: string;
}

const SUGESTOES_AGENCIA = [
  "Por que o parecer está com esse status?",
  "Qual campanha está pior e o que mudar nela?",
  "Compare o último mês com o mês anterior",
  "Quais negócios estão parados no CRM?",
  "Quais termos de SEO valem esforço agora?",
  "Escreva um WhatsApp para o cliente com o resumo",
];
const SUGESTOES_CLIENTE = [
  "Explique o parecer de um jeito simples",
  "O investimento está trazendo clientes?",
  "De onde estão vindo meus clientes?",
  "Como foi este mês comparado ao anterior?",
  "O que vocês vão fazer a seguir?",
];

function Markdown({ texto }: { texto: string }) {
  return (
    <div className="space-y-2 text-[13.5px] leading-relaxed [&_li]:ml-4 [&_ol]:list-decimal [&_strong]:font-bold [&_strong]:text-foreground [&_table]:w-full [&_table]:text-xs [&_td]:border-b [&_td]:border-border [&_td]:py-1 [&_td]:pr-2 [&_th]:border-b [&_th]:border-border [&_th]:py-1 [&_th]:pr-2 [&_th]:text-left [&_ul]:list-disc">
      <ReactMarkdown>{texto}</ReactMarkdown>
    </div>
  );
}

export function ParecerChat({ reportId, reportName, startDateStr, endDateStr, periodoTipo, isClient, nomeUsuario }: Props) {
  const [aberto, setAberto] = useState(false);
  const [tela, setTela] = useState<"chat" | "historico">("chat");
  const [mensagens, setMensagens] = useState<Mensagem[]>([]);
  const [conversaId, setConversaId] = useState<string | null>(null);
  const [conversas, setConversas] = useState<Conversa[]>([]);
  const [texto, setTexto] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [copiado, setCopiado] = useState<number | null>(null);
  const fimRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Trocou de cliente: começa conversa nova.
  useEffect(() => {
    abortRef.current?.abort();
    setMensagens([]);
    setConversaId(null);
    setTela("chat");
  }, [reportId]);

  useEffect(() => {
    fimRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [mensagens, status]);

  useEffect(() => {
    if (aberto && tela === "chat") setTimeout(() => inputRef.current?.focus(), 50);
  }, [aberto, tela]);

  useEffect(() => {
    if (!aberto) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setAberto(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [aberto]);

  const carregarConversas = async () => {
    const r = await agenteApi(`/chat/conversas?reportId=${encodeURIComponent(reportId)}`);
    if (r.ok) setConversas((await r.json()).conversas || []);
  };

  const abrirConversa = async (id: string) => {
    const r = await agenteApi(`/chat/conversas/${id}`);
    if (!r.ok) return toast.error("Não foi possível abrir a conversa.");
    const j = await r.json();
    setMensagens(j.mensagens || []);
    setConversaId(id);
    setTela("chat");
  };

  const apagarConversa = async (id: string) => {
    const r = await agenteApi(`/chat/conversas/${id}`, { method: "DELETE" });
    if (!r.ok) return toast.error("Não foi possível apagar.");
    setConversas((c) => c.filter((x) => x.id !== id));
    if (id === conversaId) novaConversa();
  };

  const novaConversa = () => {
    abortRef.current?.abort();
    setMensagens([]);
    setConversaId(null);
    setStatus(null);
    setEnviando(false);
    setTela("chat");
  };

  const avaliar = async (m: Mensagem, nota: number) => {
    if (!m.id) return;
    const nova = m.avaliacao === nota ? 0 : nota;
    setMensagens((ms) => ms.map((x) => (x.id === m.id ? { ...x, avaliacao: nova || null } : x)));
    await agenteApi("/chat/avaliar", { method: "POST", body: JSON.stringify({ mensagemId: m.id, nota: nova }) });
  };

  const copiar = async (m: Mensagem, i: number) => {
    await navigator.clipboard.writeText(m.conteudo);
    setCopiado(i);
    setTimeout(() => setCopiado(null), 1500);
  };

  const enviar = async (pergunta?: string) => {
    const t = (pergunta ?? texto).trim();
    if (!t || enviando) return;
    setTexto("");
    setEnviando(true);
    setStatus("Pensando...");
    setMensagens((ms) => [...ms, { papel: "user", conteudo: t }, { papel: "assistant", conteudo: "", pendente: true }]);
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    const atualizarUltima = (f: (m: Mensagem) => Mensagem) =>
      setMensagens((ms) => ms.map((m, i) => (i === ms.length - 1 ? f(m) : m)));

    try {
      const r = await agenteApi("/chat/enviar", {
        method: "POST",
        signal: ctrl.signal,
        body: JSON.stringify({ reportId, texto: t, conversaId, periodoTipo, inicio: startDateStr, fim: endDateStr }),
      });
      if (!r.ok || !r.body) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.detail || `Erro ${r.status}`);
      }
      const leitor = r.body.getReader();
      const dec = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await leitor.read();
        if (done) break;
        buffer += dec.decode(value, { stream: true });
        let corte: number;
        while ((corte = buffer.indexOf("\n\n")) >= 0) {
          const bloco = buffer.slice(0, corte);
          buffer = buffer.slice(corte + 2);
          const ev = /^event: (.*)$/m.exec(bloco)?.[1];
          const dado = /^data: (.*)$/m.exec(bloco)?.[1];
          if (!ev || !dado) continue;
          const d = JSON.parse(dado);
          if (ev === "conversa") setConversaId(d.conversaId);
          else if (ev === "status") setStatus(d.texto);
          else if (ev === "delta") {
            setStatus(null);
            atualizarUltima((m) => ({ ...m, conteudo: m.conteudo + d.texto }));
          } else if (ev === "final") {
            atualizarUltima((m) => ({ ...m, id: d.mensagemId, conteudo: d.texto, ferramentas: d.ferramentas, pendente: false }));
          } else if (ev === "erro") {
            atualizarUltima((m) => ({ ...m, conteudo: d.texto, pendente: false }));
          }
        }
      }
    } catch (e: any) {
      if (e?.name !== "AbortError") {
        atualizarUltima((m) => ({ ...m, conteudo: `Não consegui responder: ${e?.message || "erro de conexão"}.`, pendente: false }));
      }
    } finally {
      setEnviando(false);
      setStatus(null);
      setMensagens((ms) => ms.map((m) => (m.pendente ? { ...m, pendente: false, conteudo: m.conteudo || "Resposta interrompida." } : m)));
    }
  };

  const sugestoes = isClient ? SUGESTOES_CLIENTE : SUGESTOES_AGENCIA;
  const primeiroNome = (nomeUsuario || "").split(/[\s.@]/)[0];

  return (
    <div className="no-print">
      {/* Botão flutuante */}
      {!aberto && (
        <button
          onClick={() => setAberto(true)}
          aria-label="Abrir o Analista DecLabs"
          className="group fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-full bg-primary py-3 pl-3 pr-5 text-sm font-bold text-primary-foreground shadow-[0_12px_32px_-8px_rgba(11,92,255,0.6)] transition-all hover:-translate-y-0.5 hover:shadow-[0_16px_40px_-8px_rgba(11,92,255,0.7)]"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/20">
            <Sparkles className="h-4 w-4" />
          </span>
          Pergunte ao Analista
        </button>
      )}

      {/* Painel */}
      {aberto && (
        <div
          role="dialog"
          aria-label="Analista DecLabs"
          className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-card shadow-2xl animate-in fade-in slide-in-from-bottom-4 duration-200 sm:inset-auto sm:bottom-6 sm:right-6 sm:h-[min(640px,calc(100vh-3rem))] sm:w-[410px] sm:rounded-2xl sm:border sm:border-border"
        >
          {/* Cabeçalho */}
          <div className="flex items-center gap-3 bg-gradient-to-r from-blue-700 via-primary to-blue-500 px-4 py-3.5 text-white">
            {tela === "historico" ? (
              <button onClick={() => setTela("chat")} aria-label="Voltar" className="rounded-md p-1 hover:bg-white/15">
                <ChevronLeft className="h-5 w-5" />
              </button>
            ) : (
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/20">
                <Sparkles className="h-4.5 w-4.5" />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="text-sm font-bold leading-tight">{tela === "historico" ? "Conversas anteriores" : "Analista DecLabs"}</div>
              <div className="flex items-center gap-1.5 truncate text-[11px] text-white/75">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" /> Responde com os dados de {reportName}
              </div>
            </div>
            {tela === "chat" && (
              <>
                <button onClick={() => { setTela("historico"); carregarConversas(); }} aria-label="Conversas anteriores" title="Conversas anteriores" className="rounded-md p-1.5 hover:bg-white/15">
                  <History className="h-4 w-4" />
                </button>
                <button onClick={novaConversa} aria-label="Nova conversa" title="Nova conversa" className="rounded-md p-1.5 hover:bg-white/15">
                  <MessageSquarePlus className="h-4 w-4" />
                </button>
              </>
            )}
            <button onClick={() => setAberto(false)} aria-label="Fechar" title="Fechar (Esc)" className="rounded-md p-1.5 hover:bg-white/15">
              <X className="h-4 w-4" />
            </button>
          </div>

          {tela === "historico" ? (
            <div className="flex-1 overflow-y-auto p-3">
              {conversas.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">Nenhuma conversa ainda.</p>
              ) : (
                conversas.map((c) => (
                  <div key={c.id} className={cn("group flex items-center gap-2 rounded-lg px-3 py-2.5 hover:bg-secondary", c.id === conversaId && "bg-secondary")}>
                    <button onClick={() => abrirConversa(c.id)} className="min-w-0 flex-1 text-left">
                      <div className="truncate text-sm font-semibold text-foreground">{c.titulo || "Conversa"}</div>
                      <div className="text-[11px] text-muted-foreground">{new Date(c.updated_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</div>
                    </button>
                    <button onClick={() => apagarConversa(c.id)} aria-label="Apagar conversa" className="rounded p-1 text-muted-foreground opacity-0 hover:text-destructive group-hover:opacity-100">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          ) : (
            <>
              {/* Mensagens */}
              <div className="flex-1 space-y-4 overflow-y-auto bg-background/60 px-4 py-4">
                {mensagens.length === 0 && (
                  <div className="space-y-4 pt-2">
                    <div className="rounded-xl bg-card p-4 shadow-sm">
                      <p className="text-sm font-bold text-foreground">Olá{primeiroNome ? `, ${primeiroNome}` : ""}! 👋</p>
                      <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
                        Sou o analista do relatório da <b className="text-foreground">{reportName}</b>. Posso explicar o parecer,
                        buscar números de qualquer período (campanhas, site, Google orgânico, CRM e vendas), comparar meses
                        e sugerir próximos passos.
                      </p>
                      <p className="mt-2 text-[11px] text-muted-foreground">Uso só os dados do sistema. Se algum dado não existir, eu aviso.</p>
                    </div>
                    <div>
                      <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Sugestões</div>
                      <div className="flex flex-wrap gap-2">
                        {sugestoes.map((s) => (
                          <button key={s} onClick={() => enviar(s)} className="rounded-full border border-primary/30 bg-card px-3 py-1.5 text-left text-xs font-semibold text-primary transition-colors hover:bg-primary hover:text-primary-foreground">
                            {s}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {mensagens.map((m, i) =>
                  m.papel === "user" ? (
                    <div key={i} className="flex justify-end">
                      <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary px-3.5 py-2.5 text-[13.5px] text-primary-foreground">{m.conteudo}</div>
                    </div>
                  ) : (
                    <div key={i} className="flex gap-2">
                      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                        <Sparkles className="h-3.5 w-3.5" />
                      </div>
                      <div className="min-w-0 max-w-[88%]">
                        <div className="rounded-2xl rounded-tl-md bg-card px-3.5 py-2.5 text-foreground/90 shadow-sm">
                          {m.conteudo ? (
                            <Markdown texto={m.conteudo} />
                          ) : (
                            <div className="flex items-center gap-2 py-0.5 text-xs text-muted-foreground">
                              <span className="flex gap-1">
                                <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-primary/60 [animation-delay:-0.3s]" />
                                <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-primary/60 [animation-delay:-0.15s]" />
                                <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-primary/60" />
                              </span>
                              {status}
                            </div>
                          )}
                        </div>
                        {!m.pendente && m.conteudo && (
                          <div className="mt-1 flex flex-wrap items-center gap-1 pl-1">
                            {(m.ferramentas || []).length > 0 && (
                              <span className="mr-1 truncate text-[10.5px] text-muted-foreground" title={(m.ferramentas || []).map((f) => f.descricao).join(" · ")}>
                                Consultou: {[...new Set((m.ferramentas || []).filter((f) => f.ferramenta !== "calcular").map((f) => f.descricao))].join(" · ") || "cálculo"}
                              </span>
                            )}
                            <button onClick={() => copiar(m, i)} aria-label="Copiar resposta" title="Copiar" className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground">
                              {copiado === i ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
                            </button>
                            {m.id && (
                              <>
                                <button onClick={() => avaliar(m, 1)} aria-label="Resposta útil" title="Útil" className={cn("rounded p-1 hover:bg-secondary", m.avaliacao === 1 ? "text-success" : "text-muted-foreground")}>
                                  <ThumbsUp className="h-3 w-3" />
                                </button>
                                <button onClick={() => avaliar(m, -1)} aria-label="Resposta ruim" title="Não ajudou" className={cn("rounded p-1 hover:bg-secondary", m.avaliacao === -1 ? "text-destructive" : "text-muted-foreground")}>
                                  <ThumbsDown className="h-3 w-3" />
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  ),
                )}
                {status && mensagens[mensagens.length - 1]?.conteudo && (
                  <div className="flex items-center gap-2 pl-9 text-xs text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" /> {status}
                  </div>
                )}
                <div ref={fimRef} />
              </div>

              {/* Campo de texto */}
              <div className="border-t border-border bg-card p-3">
                <div className="flex items-end gap-2 rounded-xl border border-border bg-background px-3 py-2 focus-within:border-primary">
                  <textarea
                    ref={inputRef}
                    value={texto}
                    onChange={(e) => setTexto(e.target.value.slice(0, 2000))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); enviar(); }
                    }}
                    rows={1}
                    placeholder="Pergunte sobre os resultados..."
                    aria-label="Sua pergunta"
                    className="max-h-32 min-h-[24px] flex-1 resize-none bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                    style={{ height: "auto" }}
                    onInput={(e) => { const el = e.currentTarget; el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 128)}px`; }}
                  />
                  <button
                    onClick={() => enviar()}
                    disabled={!texto.trim() || enviando}
                    aria-label="Enviar"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-opacity disabled:opacity-40"
                  >
                    {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
                  </button>
                </div>
                <p className="mt-1.5 text-center text-[10px] text-muted-foreground">Respostas geradas com os dados do sistema. Confira antes de repassar.</p>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
