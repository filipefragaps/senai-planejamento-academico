"""
Pré-requisitos entre UCs do mesmo curso.

Regra: a UC dependente só pode ter aulas DEPOIS da última aula de cada pré-requisito
(pode começar no dia letivo seguinte). Pré-requisito fora do conjunto planejado
(outra etapa, já cursada) é ignorado.
"""
from __future__ import annotations

from datetime import date
from typing import Iterable


def mapa_prerequisitos(ucs: Iterable) -> dict[int, set[int]]:
    """{uc_id: {ids dos pré-requisitos}} a partir dos objetos UnidadeCurricular."""
    return {u.id: {int(p) for p in (getattr(u, "pre_requisitos", None) or [])} for u in ucs}


def ordenar_topologico(ids: list[int], pre: dict[int, set[int]]) -> list[int]:
    """Ordem estável: mantém a ordem dada, mas põe cada pré-requisito antes da dependente."""
    conjunto = set(ids)
    pos = {u: i for i, u in enumerate(ids)}
    pend = {u: {p for p in pre.get(u, ()) if p in conjunto and p != u} for u in ids}
    saida: list[int] = []
    feitos: set[int] = set()
    while len(saida) < len(ids):
        prontos = [u for u in ids if u not in feitos and pend[u] <= feitos]
        if not prontos:  # ciclo (não deveria existir): segue a ordem original
            prontos = [min((u for u in ids if u not in feitos), key=pos.get)]
        u = prontos[0]
        saida.append(u)
        feitos.add(u)
    return saida


def tem_ciclo(pre: dict[int, set[int]]) -> bool:
    visitando, ok = set(), set()

    def dfs(u: int) -> bool:
        if u in ok:
            return False
        if u in visitando:
            return True
        visitando.add(u)
        if any(dfs(p) for p in pre.get(u, ())):
            return True
        visitando.discard(u)
        ok.add(u)
        return False

    return any(dfs(u) for u in list(pre))


def violacoes(datas: dict[int, list[date]], pre: dict[int, set[int]]) -> list[tuple[int, int]]:
    """Pares (pré-requisito, dependente) em que a dependente tem aula antes/no fim do pré-requisito."""
    out = []
    for dep, reqs in pre.items():
        if not datas.get(dep):
            continue
        ini = min(datas[dep])
        for r in reqs:
            if datas.get(r) and max(datas[r]) >= ini:
                out.append((r, dep))
    return out


def aplicar_prerequisitos(datas: dict[int, list[date]], pre: dict[int, set[int]],
                          max_iter: int = 100_000) -> list[tuple[int, int]]:
    """Ajusta `datas` (in place) trocando datas entre pré-requisito e dependente:
    a dependente cede suas primeiras datas e recebe as últimas do pré-requisito.
    O conjunto de datas do evento não muda (nenhum dia fica vago) e cada UC mantém
    o seu nº de aulas. Retorna as violações que não puderam ser resolvidas."""
    pre = {d: {r for r in rs if r in datas and r != d} for d, rs in pre.items() if d in datas}
    for _ in range(max_iter):
        v = violacoes(datas, pre)
        if not v:
            break
        trocou = False
        for r, dep in v:
            dr, dd = datas[r], datas[dep]
            fim_r, ini_d = max(dr), min(dd)
            if ini_d < fim_r:
                dr.remove(fim_r)
                dd.remove(ini_d)
                dr.append(ini_d)
                dd.append(fim_r)
                trocou = True
            # ini_d == fim_r: mesma data nas duas (não acontece com 1 UC por dia)
        if not trocou:
            break
    for lst in datas.values():
        lst.sort()
    return violacoes(datas, pre)


async def carregar_prerequisitos(db, uc_ids: Iterable[int]) -> dict[int, set[int]]:
    """Pré-requisitos das UCs informadas, restritos ao próprio conjunto."""
    from sqlalchemy import select
    from app.models.unidade_curricular import UnidadeCurricular

    ids = list({int(i) for i in uc_ids})
    if not ids:
        return {}
    res = await db.execute(select(UnidadeCurricular).where(UnidadeCurricular.id.in_(ids)))
    conjunto = set(ids)
    return {d: {r for r in rs if r in conjunto}
            for d, rs in mapa_prerequisitos(res.scalars().all()).items() if rs & conjunto}


async def ajustar_datas_por_prerequisito(db, datas: dict[int, list[date]], modo_superior: bool,
                                         nomes: dict[int, str]) -> list[str]:
    """Aplica a regra nas datas de uma proposta. Retorna avisos legíveis.
    No Ensino Superior (um dia fixo por UC) não troca datas: só avisa."""
    pre = await carregar_prerequisitos(db, datas.keys())
    if not pre:
        return []
    pendentes = violacoes(datas, pre) if modo_superior else aplicar_prerequisitos(datas, pre)
    return [f"{nomes.get(dep, dep)} começa antes de concluir o pré-requisito {nomes.get(r, r)}."
            for r, dep in pendentes]
