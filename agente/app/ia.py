"""Chamadas à OpenAI com fallback de modelos. OPENAI_MODEL / OPENAI_CHAT_MODEL têm prioridade."""
from __future__ import annotations

import json
import os
from typing import Any, Iterator

from openai import BadRequestError, NotFoundError, OpenAI


def _limpa(v: str | None) -> str:
    return (v or "").strip().strip("'\"`").strip()


_cliente: OpenAI | None = None


def cliente() -> OpenAI:
    global _cliente
    if _cliente is None:
        chave = _limpa(os.getenv("OPENAI_API_KEY") or os.getenv("VITE_OPENAI_API_KEY"))
        if not chave:
            raise RuntimeError("OPENAI_API_KEY não configurada no servidor.")
        _cliente = OpenAI(api_key=chave, timeout=180, max_retries=1)
    return _cliente


def modelos(preferido: str | None = None) -> list[str]:
    lista = [preferido, _limpa(os.getenv("OPENAI_MODEL")), "gpt-5.6", "gpt-5", "gpt-4.1", "gpt-4o"]
    out: list[str] = []
    for m in lista:
        if m and m not in out:
            out.append(m)
    return out


def _sem_modelo(e: Exception) -> bool:
    if isinstance(e, NotFoundError):
        return True
    msg = str(e).lower()
    return isinstance(e, BadRequestError) and "model" in msg and ("not exist" in msg or "not found" in msg or "does not have access" in msg or "unsupported" in msg)


def _extras(modelo: str, esforco: str | None) -> dict:
    if modelo.startswith("gpt-4"):
        return {"temperature": 0.3}
    return {"reasoning_effort": esforco} if esforco else {}


def chamar_json(sistema: str, usuario: str, nome: str, schema: dict, modelo_fixo: str | None = None) -> tuple[dict, str]:
    """Resposta em JSON com schema rígido (structured outputs)."""
    ultimo: Exception | None = None
    for m in ([modelo_fixo] if modelo_fixo else modelos()):
        try:
            r = cliente().chat.completions.create(
                model=m,
                messages=[{"role": "system", "content": sistema}, {"role": "user", "content": usuario}],
                response_format={"type": "json_schema", "json_schema": {"name": nome, "strict": True, "schema": schema}},
                **_extras(m, None),
            )
            return json.loads(r.choices[0].message.content or "{}"), m
        except Exception as e:  # noqa: BLE001
            ultimo = e
            if not _sem_modelo(e):
                raise
            print(f"[ia] modelo {m} indisponível, tentando o próximo", flush=True)
    raise ultimo or RuntimeError("Nenhum modelo da OpenAI disponível.")


_modelo_chat: dict[str, Any] = {}


def stream_chat(mensagens: list[dict], ferramentas: list[dict]) -> Iterator[dict]:
    """
    Uma rodada do chat em streaming. Gera eventos:
      {"tipo": "texto", "delta": str}
      {"tipo": "ferramentas", "chamadas": [{"id", "nome", "argumentos"}]}
      {"tipo": "modelo", "nome": str}
    Escolhe o primeiro modelo disponível e lembra dele. No gpt-5.6, ferramentas no /chat/completions
    só funcionam com reasoning_effort='none' (responde rápido, o raciocínio fica nas ferramentas).
    """
    candidatos = [_modelo_chat["nome"]] if _modelo_chat.get("nome") else modelos(_limpa(os.getenv("OPENAI_CHAT_MODEL")))
    esforco = _limpa(os.getenv("OPENAI_CHAT_REASONING")) or "none"
    ultimo: Exception | None = None
    for m in candidatos:
        opcoes = [esforco, "none", None] if not m.startswith("gpt-4") else [None]
        for tentar_esforco in dict.fromkeys(opcoes):
            try:
                stream = cliente().chat.completions.create(
                    model=m, messages=mensagens, tools=ferramentas, stream=True,
                    **_extras(m, tentar_esforco))
            except Exception as e:  # noqa: BLE001
                ultimo = e
                if isinstance(e, BadRequestError) and "reasoning" in str(e).lower() and tentar_esforco:
                    continue  # modelo não aceita reasoning_effort: tenta sem
                if _sem_modelo(e):
                    break
                raise
            _modelo_chat["nome"] = m
            yield {"tipo": "modelo", "nome": m}
            chamadas: dict[int, dict] = {}
            for ch in stream:
                if not ch.choices:
                    continue
                d = ch.choices[0].delta
                if d.content:
                    yield {"tipo": "texto", "delta": d.content}
                for tc in d.tool_calls or []:
                    c = chamadas.setdefault(tc.index, {"id": "", "nome": "", "argumentos": ""})
                    if tc.id:
                        c["id"] = tc.id
                    if tc.function and tc.function.name:
                        c["nome"] += tc.function.name
                    if tc.function and tc.function.arguments:
                        c["argumentos"] += tc.function.arguments
            if chamadas:
                yield {"tipo": "ferramentas", "chamadas": [chamadas[i] for i in sorted(chamadas)]}
            return
    _modelo_chat.pop("nome", None)
    raise ultimo or RuntimeError("Nenhum modelo da OpenAI disponível.")
