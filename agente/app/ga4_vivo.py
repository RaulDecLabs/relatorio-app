"""Usuários únicos do período direto do GA4 (não se somam dias: o mesmo visitante contaria várias vezes)."""
from __future__ import annotations

import os
import re
import threading
import time

import requests

_trava = threading.Lock()
_token: dict = {}
_cache: dict[str, tuple[float, dict]] = {}


def _limpa(v: str | None) -> str:
    return (v or "").strip().strip("'\"`").strip()


def _token_google() -> str | None:
    with _trava:
        if _token.get("expira", 0) > time.time():
            return _token["valor"]
        cid, sec, ref = (_limpa(os.getenv(k)) for k in ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN"))
        if not (cid and sec and ref):
            return None
        r = requests.post("https://oauth2.googleapis.com/token", data={
            "client_id": cid, "client_secret": sec, "refresh_token": ref, "grant_type": "refresh_token"}, timeout=12)
        r.raise_for_status()
        j = r.json()
        _token.update(valor=j["access_token"], expira=time.time() + int(j.get("expires_in", 3600)) - 120)
        return _token["valor"]


def usuarios_do_periodo(property_id: str | None, inicio: str, fim: str) -> dict | None:
    prop = str(property_id or "").strip()
    if not re.fullmatch(r"\d+", prop):
        return None
    chave = f"{prop}|{inicio}|{fim}"
    c = _cache.get(chave)
    if c and c[0] > time.time():
        return c[1]
    try:
        token = _token_google()
        if not token:
            return None
        r = requests.post(f"https://analyticsdata.googleapis.com/v1beta/properties/{prop}:runReport",
                          headers={"Authorization": f"Bearer {token}"}, timeout=12, json={
                              "dateRanges": [{"startDate": inicio, "endDate": fim}],
                              "metrics": [{"name": n} for n in ("totalUsers", "activeUsers", "newUsers", "sessions")]})
        if r.status_code != 200:
            print("[ga4-vivo]", r.status_code, r.text[:200], flush=True)
            return None
        v = [float(m["value"]) for m in ((r.json().get("rows") or [{}])[0].get("metricValues") or [])] or [0, 0, 0, 0]
        valor = {"usuarios": int(v[0]), "usuarios_ativos": int(v[1]), "novos_usuarios": int(v[2]), "sessoes": int(v[3])}
        _cache[chave] = (time.time() + 1800, valor)
        if len(_cache) > 500:
            _cache.pop(next(iter(_cache)))
        return valor
    except Exception as e:  # noqa: BLE001
        print("[ga4-vivo]", e, flush=True)
        return None
