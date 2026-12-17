"""
Serviço Python do Parecer Executivo (parecer-agente).

Rotas (o Traefik manda relatorios.decsigner.com.br/agente-api/* para cá):
  GET    /agente-api/saude
  POST   /agente-api/parecer/gerar            gera e salva o parecer (só agência)
  GET    /agente-api/chat/conversas           conversas do usuário com este cliente
  GET    /agente-api/chat/conversas/{id}      mensagens de uma conversa
  DELETE /agente-api/chat/conversas/{id}      apaga uma conversa do próprio usuário
  POST   /agente-api/chat/enviar              pergunta ao agente (resposta em streaming SSE)
  POST   /agente-api/chat/avaliar             👍/👎 numa resposta

Toda rota exige o token da sessão do Supabase (Authorization: Bearer ...) e confere se a pessoa
é da agência ou é o cliente dono do relatório.
"""
from __future__ import annotations

import json
import re
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timezone

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from . import agente, parecer, supa

app = FastAPI(title="Parecer Agente", docs_url=None, redoc_url=None, openapi_url=None)
P = "/agente-api"
DATA_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
UUID_RE = re.compile(r"^[0-9a-f-]{36}$")


# ───────────────────────────── utilidades ─────────────────────────────

def _usuario(authorization: str | None) -> supa.Usuario:
    u = supa.usuario_do_token(authorization)
    if not u:
        raise HTTPException(401, "Sessão expirada. Entre de novo.")
    return u


def _cfg(u: supa.Usuario, report_id: str) -> dict:
    if not UUID_RE.match(report_id or "") or not supa.pode_ver(u, report_id):
        raise HTTPException(403, "Sem acesso a este cliente.")
    cfg = supa.config_cliente(report_id)
    if not cfg:
        raise HTTPException(404, "Cliente não encontrado.")
    return cfg


def _datas(inicio: str, fim: str) -> None:
    if not (DATA_RE.match(inicio or "") and DATA_RE.match(fim or "")) or inicio > fim:
        raise HTTPException(400, "Período inválido (AAAA-MM-DD).")


_uso: dict[str, deque] = defaultdict(deque)
_trava = threading.Lock()


def _limite(chave: str, maximo: int, janela_s: int) -> None:
    agora = time.time()
    with _trava:
        q = _uso[chave]
        while q and q[0] < agora - janela_s:
            q.popleft()
        if len(q) >= maximo:
            raise HTTPException(429, "Muitas mensagens em pouco tempo. Aguarde alguns minutos.")
        q.append(agora)


def _conversa_do_usuario(u: supa.Usuario, conversa_id: str) -> dict:
    if not UUID_RE.match(conversa_id or ""):
        raise HTTPException(404, "Conversa não encontrada.")
    c = supa.um("parecer_chat_conversas", {"select": "*", "id": f"eq.{conversa_id}", "user_id": f"eq.{u.id}"})
    if not c:
        raise HTTPException(404, "Conversa não encontrada.")
    return c


@app.exception_handler(supa.ErroSupabase)
def _erro_supa(_: Request, e: supa.ErroSupabase):
    print("[supabase]", e, flush=True)
    return JSONResponse({"detail": "Erro ao acessar o banco de dados."}, status_code=500)


# ───────────────────────────── rotas ─────────────────────────────

@app.get(f"{P}/saude")
def saude():
    return {"ok": True}


class GerarParecer(BaseModel):
    reportId: str
    inicio: str
    fim: str
    periodoTipo: str = "custom"


@app.post(f"{P}/parecer/gerar")
def gerar_parecer(body: GerarParecer, authorization: str | None = Header(None)):
    u = _usuario(authorization)
    if not u.staff:
        raise HTTPException(403, "Só a agência pode gerar o parecer.")
    cfg = _cfg(u, body.reportId)
    _datas(body.inicio, body.fim)
    _limite(f"parecer:{u.id}", 10, 600)
    try:
        linha = parecer.gerar(cfg, body.inicio, body.fim, body.periodoTipo, u.id)
    except Exception as e:  # noqa: BLE001
        print("[parecer] erro:", repr(e), flush=True)
        return JSONResponse({"success": False, "error": f"Falha ao gerar o parecer: {str(e)[:200]}"}, status_code=500)
    return {"success": True, "id": linha["id"]}


@app.get(f"{P}/chat/conversas")
def listar_conversas(reportId: str, authorization: str | None = Header(None)):
    u = _usuario(authorization)
    _cfg(u, reportId)
    convs = supa.selecionar("parecer_chat_conversas", {
        "select": "id,titulo,created_at,updated_at", "user_id": f"eq.{u.id}", "report_id": f"eq.{reportId}"},
        ordem="updated_at.desc", limite=30)
    return {"conversas": convs}


@app.get(f"{P}/chat/conversas/{{conversa_id}}")
def ler_conversa(conversa_id: str, authorization: str | None = Header(None)):
    u = _usuario(authorization)
    c = _conversa_do_usuario(u, conversa_id)
    msgs = supa.selecionar("parecer_chat_mensagens", {
        "select": "id,papel,conteudo,ferramentas,avaliacao,created_at", "conversa_id": f"eq.{c['id']}"}, limite=400)
    return {"conversa": c, "mensagens": msgs}


@app.delete(f"{P}/chat/conversas/{{conversa_id}}")
def apagar_conversa(conversa_id: str, authorization: str | None = Header(None)):
    u = _usuario(authorization)
    c = _conversa_do_usuario(u, conversa_id)
    supa.apagar("parecer_chat_conversas", {"id": f"eq.{c['id']}"})
    return {"ok": True}


class Avaliar(BaseModel):
    mensagemId: int
    nota: int = Field(ge=-1, le=1)


@app.post(f"{P}/chat/avaliar")
def avaliar(body: Avaliar, authorization: str | None = Header(None)):
    u = _usuario(authorization)
    m = supa.um("parecer_chat_mensagens", {"select": "id,conversa_id,papel", "id": f"eq.{body.mensagemId}"})
    if not m or m["papel"] != "assistant":
        raise HTTPException(404, "Mensagem não encontrada.")
    _conversa_do_usuario(u, m["conversa_id"])
    supa.atualizar("parecer_chat_mensagens", {"id": f"eq.{m['id']}"}, {"avaliacao": body.nota or None})
    return {"ok": True}


class Enviar(BaseModel):
    reportId: str
    texto: str = Field(min_length=1, max_length=2000)
    conversaId: str | None = None
    periodoTipo: str | None = None
    inicio: str | None = None
    fim: str | None = None


def _sse(evento: str, dados: dict) -> str:
    return f"event: {evento}\ndata: {json.dumps(dados, ensure_ascii=False)}\n\n"


@app.post(f"{P}/chat/enviar")
def enviar(body: Enviar, authorization: str | None = Header(None)):
    u = _usuario(authorization)
    cfg = _cfg(u, body.reportId)
    _limite(f"chat:{u.id}", 40, 600)
    texto = body.texto.strip()
    if not texto:
        raise HTTPException(400, "Mensagem vazia.")

    if body.conversaId:
        conv = _conversa_do_usuario(u, body.conversaId)
        if conv["report_id"] != cfg["id"]:
            raise HTTPException(400, "Conversa de outro cliente.")
        historico = supa.selecionar("parecer_chat_mensagens", {
            "select": "papel,conteudo", "conversa_id": f"eq.{conv['id']}"}, ordem="id.desc", limite=20)[::-1]
    else:
        titulo = texto if len(texto) <= 60 else texto[:57].rstrip() + "..."
        conv = supa.inserir("parecer_chat_conversas", {"report_id": cfg["id"], "user_id": u.id, "titulo": titulo})
        historico = []

    inicio = body.inicio if body.inicio and DATA_RE.match(body.inicio) else None
    fim = body.fim if body.fim and DATA_RE.match(body.fim) else None
    salvo = parecer.parecer_salvo(cfg["id"], body.periodoTipo, inicio, fim)
    msg_user = supa.inserir("parecer_chat_mensagens", {"conversa_id": conv["id"], "papel": "user", "conteudo": texto})

    def gerar():
        yield _sse("conversa", {"conversaId": conv["id"], "titulo": conv.get("titulo"), "mensagemUsuarioId": msg_user["id"]})
        final = None
        try:
            for ev in agente.responder(cfg, u, salvo, historico, texto):
                if ev["evento"] == "final":
                    final = ev
                else:
                    yield _sse(ev["evento"], {"texto": ev["texto"]})
        except Exception as e:  # noqa: BLE001
            print("[chat] erro:", repr(e), flush=True)
            yield _sse("erro", {"texto": "Tive um problema para responder agora. Tente de novo em instantes."})
            return
        resposta = (final or {}).get("texto") or "Não consegui gerar uma resposta."
        salva = supa.inserir("parecer_chat_mensagens", {
            "conversa_id": conv["id"], "papel": "assistant", "conteudo": resposta,
            "ferramentas": (final or {}).get("ferramentas") or None, "modelo": (final or {}).get("modelo")})
        supa.atualizar("parecer_chat_conversas", {"id": f"eq.{conv['id']}"}, {"updated_at": datetime.now(timezone.utc).isoformat()})
        yield _sse("final", {"mensagemId": salva["id"], "texto": resposta, "ferramentas": salva.get("ferramentas") or []})

    return StreamingResponse(gerar(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
