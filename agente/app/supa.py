"""Acesso ao Supabase do relatório pela API REST, com a chave de serviço (só no servidor)."""
from __future__ import annotations

import os
from typing import Any, Callable

import requests

TIMEOUT = 30


def _limpa(v: str | None) -> str:
    return (v or "").strip().strip("'\"`").strip()


SUPABASE_URL = _limpa(os.getenv("SUPABASE_URL") or os.getenv("VITE_SUPABASE_URL")).rstrip("/") or "https://btdgetidtawjtqrvzybh.supabase.co"
SERVICE_KEY = _limpa(os.getenv("SUPABASE_SERVICE_ROLE_KEY"))
PUBLISHABLE_KEY = _limpa(os.getenv("SUPABASE_PUBLISHABLE_KEY") or os.getenv("VITE_SUPABASE_PUBLISHABLE_KEY")) or SERVICE_KEY

_sessao = requests.Session()
_sessao.headers.update({"apikey": SERVICE_KEY, "Authorization": f"Bearer {SERVICE_KEY}"})
REST = f"{SUPABASE_URL}/rest/v1"


class ErroSupabase(RuntimeError):
    pass


def _checa(r: requests.Response, oque: str) -> requests.Response:
    if r.status_code >= 300:
        raise ErroSupabase(f"{oque}: {r.status_code} {r.text[:300]}")
    return r


def selecionar(tabela: str, params: dict[str, Any], ordem: str = "id", limite: int | None = None) -> list[dict]:
    """SELECT paginado (o Supabase corta em 1000 linhas por resposta)."""
    out: list[dict] = []
    pagina = 1000
    inicio = 0
    while True:
        fim = inicio + pagina - 1
        if limite is not None:
            fim = min(fim, limite - 1)
        p = dict(params)
        p.setdefault("order", f"{ordem}.asc" if "." not in ordem else ordem)
        r = _checa(_sessao.get(f"{REST}/{tabela}", params=p, headers={"Range": f"{inicio}-{fim}"}, timeout=TIMEOUT), tabela)
        dados = r.json()
        out.extend(dados)
        if len(dados) < (fim - inicio + 1) or (limite is not None and len(out) >= limite):
            return out
        inicio += pagina


def um(tabela: str, params: dict[str, Any]) -> dict | None:
    r = _checa(_sessao.get(f"{REST}/{tabela}", params={**params, "limit": 1}, timeout=TIMEOUT), tabela)
    dados = r.json()
    return dados[0] if dados else None


def inserir(tabela: str, linha: dict, retornar: bool = True) -> dict | None:
    r = _checa(_sessao.post(f"{REST}/{tabela}", json=linha,
                            headers={"Prefer": "return=representation" if retornar else "return=minimal"}, timeout=TIMEOUT), tabela)
    return r.json()[0] if retornar else None


def atualizar(tabela: str, filtros: dict[str, str], dados: dict) -> None:
    _checa(_sessao.patch(f"{REST}/{tabela}", params=filtros, json=dados, headers={"Prefer": "return=minimal"}, timeout=TIMEOUT), tabela)


def apagar(tabela: str, filtros: dict[str, str]) -> None:
    _checa(_sessao.delete(f"{REST}/{tabela}", params=filtros, headers={"Prefer": "return=minimal"}, timeout=TIMEOUT), tabela)


# ───────────────────────────── autenticação ─────────────────────────────

class Usuario(dict):
    @property
    def id(self) -> str:
        return self["id"]

    @property
    def staff(self) -> bool:
        return bool(self.get("staff"))


def usuario_do_token(authorization: str | None) -> Usuario | None:
    """Valida o token da sessão do navegador no Supabase Auth e diz se é da agência (admin/agency)."""
    if not authorization or not authorization.startswith("Bearer "):
        return None
    token = authorization[7:].strip()
    if not token:
        return None
    r = requests.get(f"{SUPABASE_URL}/auth/v1/user",
                     headers={"apikey": PUBLISHABLE_KEY, "Authorization": f"Bearer {token}"}, timeout=TIMEOUT)
    if r.status_code != 200:
        return None
    u = r.json()
    papeis = selecionar("user_roles", {"select": "role", "user_id": f"eq.{u['id']}"}, ordem="role")
    staff = any(p.get("role") in ("admin", "agency") for p in papeis)
    meta = u.get("user_metadata") or {}
    nome = meta.get("full_name") or meta.get("name") or (u.get("email") or "").split("@")[0]
    return Usuario(id=u["id"], email=u.get("email"), nome=nome, staff=staff,
                   relatorio_vinculado=meta.get("assigned_report_id"))


def pode_ver(u: Usuario, report_id: str) -> bool:
    return u.staff or (u.get("relatorio_vinculado") == report_id)


def config_cliente(report_id: str) -> dict | None:
    return um("reports_config", {"select": "*", "id": f"eq.{report_id}"})


Filtro = Callable[[dict], dict]
