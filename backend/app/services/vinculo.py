"""Vínculo de aulas entre eventos (turmas que assistem juntas à mesma aula).

Escopo do que se vincula/desvincula, a partir de uma aula de referência do evento de origem:
- "aula": só ela;  "uc": todas as aulas da UC dela;  "modulo": as UCs do mesmo módulo/etapa do curso;
- "evento": todas as aulas do evento.
"a_partir" limita às aulas na data da referência ou depois: o que vem antes não é tocado.

O par no outro evento é a aula na mesma data e horário de início. Sem par, a aula só é criada no outro evento
se "criar_faltantes" for pedido; as criadas ficam marcadas (criada_por_vinculo) para poderem ser apagadas
ao desvincular.
"""
from __future__ import annotations

import unicodedata
from collections import defaultdict
from datetime import date

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.aula import Aula
from app.models.diario import DiarioAula
from app.models.evento import Evento
from app.models.grupo_aula import GrupoAula
from app.models.unidade_curricular import UnidadeCurricular

ESCOPOS = ("aula", "uc", "modulo", "evento")
STATUS_IGNORADOS = {"Cancelada", "Remarcada", "Substituída"}
MAX_EVENTOS_GRUPO = 3


class ErroVinculo(Exception):
    pass


def _norm(t: str | None) -> str:
    """Compara módulos sem diferença de caixa, acento ou espaços."""
    t = unicodedata.normalize("NFKD", (t or "").strip().upper())
    return " ".join("".join(ch for ch in t if not unicodedata.combining(ch)).split())


def _br(d: date) -> str:
    return d.strftime("%d/%m/%Y")


def _hora(a: Aula) -> str:
    return a.horario_inicio.strftime("%H:%M") if a.horario_inicio else ""


async def selecionar(db: AsyncSession, ref: Aula, escopo: str, a_partir: bool) -> list[Aula]:
    """Aulas do evento de origem cobertas pelo escopo (a referência sempre entra, se não for cancelada)."""
    if escopo not in ESCOPOS:
        raise ErroVinculo("Escopo inválido.")
    if escopo == "aula":
        return [ref]
    q = select(Aula).where(Aula.evento_id == ref.evento_id)
    if escopo == "uc":
        if ref.unidade_curricular_id:
            q = q.where(Aula.unidade_curricular_id == ref.unidade_curricular_id)
        elif ref.uc_nome_original:
            q = q.where(Aula.uc_nome_original == ref.uc_nome_original)
        else:
            raise ErroVinculo("Esta aula não tem UC: escolha outra abrangência.")
    elif escopo == "modulo":
        uc = await db.get(UnidadeCurricular, ref.unidade_curricular_id) if ref.unidade_curricular_id else None
        if not uc or not (uc.modulo_etapa or "").strip():
            raise ErroVinculo("A UC desta aula não tem módulo/etapa cadastrado: vincule pela UC ou cadastre o módulo.")
        alvo = _norm(uc.modulo_etapa)
        ids = [i for i, m in (await db.execute(select(UnidadeCurricular.id, UnidadeCurricular.modulo_etapa).where(
            UnidadeCurricular.curso_id == uc.curso_id))).all() if _norm(m) == alvo]
        q = q.where(Aula.unidade_curricular_id.in_(ids))
    if a_partir:
        q = q.where(Aula.data >= ref.data)
    aulas = (await db.execute(q.order_by(Aula.data, Aula.horario_inicio, Aula.id))).scalars().all()
    return [a for a in aulas if a.status not in STATUS_IGNORADOS]


async def _descricao_escopo(db: AsyncSession, ref: Aula, escopo: str, a_partir: bool) -> str:
    if escopo == "aula":
        return f"a aula de {_br(ref.data)}"
    if escopo == "evento":
        txt = "todo o evento"
    elif escopo == "uc":
        uc = await db.get(UnidadeCurricular, ref.unidade_curricular_id) if ref.unidade_curricular_id else None
        txt = f"a UC {uc.nome if uc else ref.uc_nome_original}"
    else:
        uc = await db.get(UnidadeCurricular, ref.unidade_curricular_id)
        txt = f"o módulo {uc.modulo_etapa}"
    return txt + (f", a partir de {_br(ref.data)}" if a_partir else "")


async def _tamanhos_grupos(db: AsyncSession, grupo_ids: set[int]) -> dict[int, set[int]]:
    """grupo → eventos que já estão nele."""
    if not grupo_ids:
        return {}
    rows = (await db.execute(select(Aula.grupo_aula_id, Aula.evento_id).where(Aula.grupo_aula_id.in_(grupo_ids)))).all()
    out: dict[int, set[int]] = defaultdict(set)
    for g, e in rows:
        out[g].add(e)
    return out


async def _planejar(db: AsyncSession, ref: Aula, evento_id: int, escopo: str, a_partir: bool) -> dict:
    if ref.evento_id == evento_id:
        raise ErroVinculo("Não é possível vincular um evento a ele mesmo.")
    alvo = await db.get(Evento, evento_id)
    if not alvo:
        raise ErroVinculo("Evento a vincular não encontrado.")
    origem = await selecionar(db, ref, escopo, a_partir)
    if not origem:
        raise ErroVinculo("Não há aulas nessa abrangência.")
    datas = {a.data for a in origem}
    pares_rows = (await db.execute(select(Aula).where(
        Aula.evento_id == evento_id, Aula.data.in_(datas), Aula.status.notin_(STATUS_IGNORADOS),
    ).order_by(Aula.id))).scalars().all()
    pares: dict[tuple, Aula] = {}
    for p in pares_rows:
        pares.setdefault((p.data, p.horario_inicio), p)
    grupos = await _tamanhos_grupos(db, {a.grupo_aula_id for a in origem if a.grupo_aula_id}
                                    | {p.grupo_aula_id for p in pares_rows if p.grupo_aula_id})
    itens = []
    for a in origem:
        par = pares.get((a.data, a.horario_inicio))
        if par and a.grupo_aula_id and par.grupo_aula_id == a.grupo_aula_id:
            estado = "ja_vinculada"
        elif par and a.grupo_aula_id and par.grupo_aula_id and par.grupo_aula_id != a.grupo_aula_id:
            estado = "conflito"
        elif a.grupo_aula_id and evento_id not in grupos.get(a.grupo_aula_id, set()) \
                and len(grupos.get(a.grupo_aula_id, set())) >= MAX_EVENTOS_GRUPO:
            estado = "conflito"
        else:
            estado = "com_par" if par else "sem_par"
        itens.append((a, par, estado))
    return {"alvo": alvo, "itens": itens}


async def previa_vincular(db: AsyncSession, ref: Aula, evento_id: int, escopo: str, a_partir: bool) -> dict:
    plano = await _planejar(db, ref, evento_id, escopo, a_partir)
    cont = defaultdict(int)
    for _, _, e in plano["itens"]:
        cont[e] += 1
    sem_par = [{"data": a.data.isoformat(), "horario": _hora(a)} for a, _, e in plano["itens"] if e == "sem_par"]
    conflitos = [{"data": a.data.isoformat(), "horario": _hora(a)} for a, _, e in plano["itens"] if e == "conflito"]
    datas = [a.data for a, _, _ in plano["itens"]]
    return {
        "abrangencia": await _descricao_escopo(db, ref, escopo, a_partir),
        "evento_alvo": plano["alvo"].nome_turma or str(plano["alvo"].id),
        "total": len(plano["itens"]),
        "com_par": cont["com_par"], "sem_par": cont["sem_par"],
        "ja_vinculadas": cont["ja_vinculada"], "conflitos": cont["conflito"],
        "periodo": [min(datas).isoformat(), max(datas).isoformat()],
        "sem_par_datas": sem_par[:40], "conflito_datas": conflitos[:20],
    }


async def aplicar_vincular(db: AsyncSession, ref: Aula, evento_id: int, escopo: str, a_partir: bool,
                           uc_alvo_id: int | None, criar_faltantes: bool) -> dict:
    plano = await _planejar(db, ref, evento_id, escopo, a_partir)
    vinculadas = criadas = ignoradas = 0
    for a, par, estado in plano["itens"]:
        if estado in ("ja_vinculada", "conflito") or (estado == "sem_par" and not criar_faltantes):
            ignoradas += estado != "ja_vinculada"
            continue
        if par is None:
            h = a.horario_inicio.hour if a.horario_inicio else 8
            par = Aula(
                evento_id=evento_id, data=a.data, horario_inicio=a.horario_inicio, horario_fim=a.horario_fim,
                professor_id=a.professor_id, ambiente=a.ambiente, sala=a.sala,
                turno="Tarde" if 12 <= h < 18 else ("Noite" if h >= 18 else "Manhã"),
                unidade_curricular_id=uc_alvo_id, tipo_contrato=a.tipo_contrato,
                status="Agendada", tipo="Regular", alterada_manualmente=True, criada_por_vinculo=True,
            )
            db.add(par)
            await db.flush()
            criadas += 1
        else:
            if a.professor_id and not par.professor_id:
                par.professor_id = a.professor_id
            if a.ambiente and not par.ambiente:
                par.ambiente = a.ambiente
        grupo_id = a.grupo_aula_id or par.grupo_aula_id
        if grupo_id is None:
            g = GrupoAula()
            db.add(g)
            await db.flush()
            grupo_id = g.id
        a.grupo_aula_id = par.grupo_aula_id = grupo_id
        vinculadas += 1
    await db.commit()
    return {"vinculadas": vinculadas, "criadas": criadas, "ignoradas": ignoradas}


# ── Desvincular ───────────────────────────────────────────────────────────────────────────

async def _planejar_desvinculo(db: AsyncSession, ref: Aula, escopo: str, a_partir: bool) -> dict:
    origem = [a for a in await selecionar(db, ref, escopo, a_partir) if a.grupo_aula_id]
    if escopo == "aula" and ref.grupo_aula_id and ref not in origem:
        origem = [ref]
    if not origem:
        raise ErroVinculo("Nenhuma aula vinculada nessa abrangência.")
    grupos = {a.grupo_aula_id for a in origem}
    ids_origem = {a.id for a in origem}
    membros = (await db.execute(select(Aula).where(Aula.grupo_aula_id.in_(grupos)))).scalars().all()
    parceiras = [m for m in membros if m.id not in ids_origem and m.evento_id != ref.evento_id]
    com_diario = set((await db.execute(select(DiarioAula.aula_id).where(
        DiarioAula.aula_id.in_([p.id for p in parceiras] or [0])))).scalars().all())
    # Professores/horários das aulas de origem em cada grupo (para reconhecer aulas criadas antes da marcação)
    origem_por_grupo: dict[int, list[Aula]] = defaultdict(list)
    for a in origem:
        origem_por_grupo[a.grupo_aula_id].append(a)
    criadas = []
    for p in parceiras:
        if p.status in ("Realizada",) or p.id in com_diario:
            continue
        marcada = bool(p.criada_por_vinculo)
        provavel = (not marcada and p.alterada_manualmente and p.status == "Agendada" and p.tipo == "Regular"
                    and any(o.professor_id == p.professor_id and o.horario_fim == p.horario_fim
                            for o in origem_por_grupo[p.grupo_aula_id]))
        if marcada or provavel:
            criadas.append((p, marcada))
    return {"origem": origem, "parceiras": parceiras, "criadas": criadas}


async def previa_desvincular(db: AsyncSession, ref: Aula, escopo: str, a_partir: bool) -> dict:
    plano = await _planejar_desvinculo(db, ref, escopo, a_partir)
    ev_ids = {p.evento_id for p in plano["parceiras"]}
    evs = {e.id: e for e in (await db.execute(select(Evento).where(Evento.id.in_(ev_ids or {0})))).scalars().all()}
    ucs_ids = {p.unidade_curricular_id for p, _ in plano["criadas"] if p.unidade_curricular_id}
    ucs = {u.id: u.nome for u in (await db.execute(
        select(UnidadeCurricular).where(UnidadeCurricular.id.in_(ucs_ids or {0})))).scalars().all()}
    datas = [a.data for a in plano["origem"]]
    return {
        "abrangencia": await _descricao_escopo(db, ref, escopo, a_partir),
        "aulas": len(plano["origem"]),
        "periodo": [min(datas).isoformat(), max(datas).isoformat()],
        "eventos_parceiros": sorted({evs[i].nome_turma or str(i) for i in ev_ids if i in evs}),
        "criadas": [{
            "aula_id": p.id, "evento": evs[p.evento_id].nome_turma if p.evento_id in evs else str(p.evento_id),
            "data": p.data.isoformat(), "horario": _hora(p), "uc": ucs.get(p.unidade_curricular_id),
            "marcada": marcada,
        } for p, marcada in sorted(plano["criadas"], key=lambda x: (x[0].data, x[0].horario_inicio))],
    }


async def aplicar_desvincular(db: AsyncSession, ref: Aula, escopo: str, a_partir: bool, apagar_ids: list[int]) -> dict:
    plano = await _planejar_desvinculo(db, ref, escopo, a_partir)
    permitidas = {p.id: p for p, _ in plano["criadas"]}
    invalidas = set(apagar_ids) - set(permitidas)
    if invalidas:
        raise ErroVinculo("Algumas aulas escolhidas para apagar não são aulas criadas pelo vínculo. Gere a prévia de novo.")
    grupos = {a.grupo_aula_id for a in plano["origem"]}
    for a in plano["origem"]:
        a.grupo_aula_id = None
    apagadas = 0
    for i in set(apagar_ids):
        await db.delete(permitidas[i])
        apagadas += 1
    await db.flush()
    # Grupos que ficaram com um membro só (ou nenhum) deixam de existir
    restantes = (await db.execute(select(Aula).where(Aula.grupo_aula_id.in_(grupos)))).scalars().all()
    por_grupo: dict[int, list[Aula]] = defaultdict(list)
    for r in restantes:
        por_grupo[r.grupo_aula_id].append(r)
    for g in grupos:
        membros = por_grupo.get(g, [])
        if len({m.evento_id for m in membros}) <= 1:
            for m in membros:
                m.grupo_aula_id = None
            grp = await db.get(GrupoAula, g)
            if grp:
                await db.delete(grp)
    await db.commit()
    return {"desvinculadas": len(plano["origem"]), "apagadas": apagadas}
