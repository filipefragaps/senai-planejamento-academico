"""Deslocar o planejamento já gravado de um evento (ou de uma UC e das seguintes) para uma nova data de início.

Regras:
- Desloca por ENCONTROS (todas as aulas de uma mesma data andam juntas: divisão de turma, várias aulas no dia),
  pulando feriados/recessos:
  · padrão: mantendo o DIA DA SEMANA — o k-ésimo encontro de cada dia vai para a k-ésima data letiva livre
    daquele dia (segunda com segunda, terça com terça), pois cada dia pode ter UC/professor/horário próprios.
  · em SEQUÊNCIA só quando o dia não faz diferença: na maioria das semanas todos os dias têm a mesma UC, os mesmos
    professores e o mesmo horário (ex.: FIC com a mesma UC de segunda a sexta). O k-ésimo encontro vai para a
    k-ésima data letiva da turma a partir da nova data; um feriado no meio não deixa buracos.
- Mantém professor, horário, ambiente, UC e ordem. A carga horária não muda.
- Não mexe em aula Realizada, Cancelada, Substituída, Remarcada nem com diário lançado.
- UC: a UC escolhida e as que começam depois dela (no mesmo evento) andam juntas. UCs que já estavam em
  andamento antes ficam onde estão; as datas que elas ocupam são puladas.
- A partir de uma aula: essa aula e TODAS as aulas do evento na mesma data ou depois (de qualquer UC) andam
  juntas; as anteriores ficam onde estão.
- Choques (docente em outra turma, indisponibilidade, ambiente ocupado, pré-requisito) são AVISADOS; a
  aplicação é permitida mesmo assim.
- Antes de aplicar grava um snapshot (datas antes/depois) que o "Reverter" do planejamento desfaz.
"""
from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from datetime import date, timedelta

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.algorithms.constraint_solver import get_datas_letivas
from app.models.aula import Aula
from app.models.diario import DiarioAula
from app.models.evento import Evento
from app.models.planejamento_snapshot import PlanejamentoSnapshot
from app.models.professor import Professor
from app.models.unidade_curricular import UnidadeCurricular
from app.services import indisponibilidade as indisp_svc
from app.services.prerequisitos import carregar_prerequisitos, violacoes

STATUS_FIXOS = {"Realizada", "Cancelada", "Substituída", "Remarcada"}
STATUS_IGNORADOS = {"Cancelada", "Remarcada", "Substituída"}  # não ocupam horário
DIAS = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"]
MARCA_SNAPSHOT = "deslocamento"


class ErroDeslocamento(Exception):
    pass


def _dias_intercambiaveis(aulas: list[Aula]) -> bool:
    """True se o dia da semana não importa: na maioria (≥70%) das semanas com 2+ datas, todas as datas têm
    exatamente as mesmas UC, professores e horários. Semanas de troca de UC são a minoria e não pesam."""
    por_data: dict[date, set] = defaultdict(set)
    for a in aulas:
        por_data[a.data].add((a.unidade_curricular_id, a.professor_id, a.professor2_id, a.horario_inicio, a.horario_fim))
    semanas: dict[tuple, list[frozenset]] = defaultdict(list)
    for d, assin in por_data.items():
        semanas[d.isocalendar()[:2]].append(frozenset(assin))
    multi = [v for v in semanas.values() if len(v) >= 2]
    if not multi:
        return False
    uniformes = sum(1 for v in multi if len(set(v)) == 1)
    return uniformes / len(multi) >= 0.7


def _br(d: date) -> str:
    return d.strftime("%d/%m/%Y")


def _sobrepoe(a_ini, a_fim, b_ini, b_fim) -> bool:
    return bool(a_ini and a_fim and b_ini and b_fim and a_ini < b_fim and b_ini < a_fim)


async def _calcular(db: AsyncSession, evento_id: int, nova_data: date, uc_id: int | None,
                    aula_id: int | None = None) -> dict:
    ev = await db.get(Evento, evento_id)
    if not ev:
        raise ErroDeslocamento("Evento não encontrado")

    aulas = (await db.execute(
        select(Aula).where(Aula.evento_id == evento_id).order_by(Aula.data, Aula.horario_inicio, Aula.id)
    )).scalars().all()
    com_diario = set((await db.execute(
        select(DiarioAula.aula_id).where(DiarioAula.aula_id.in_([a.id for a in aulas] or [0]))
    )).scalars().all())
    moviveis = [a for a in aulas if a.status not in STATUS_FIXOS and a.id not in com_diario]
    if not moviveis:
        raise ErroDeslocamento("Não há aulas a deslocar: todas já foram realizadas, canceladas ou têm diário.")

    # Conjunto que se move
    ref: Aula | None = None
    if aula_id is not None:
        uc_id = None
        ref = next((a for a in aulas if a.id == aula_id), None)
        if ref is None:
            raise ErroDeslocamento("A aula escolhida não pertence a este evento.")
        if ref.status in STATUS_FIXOS or ref.id in com_diario:
            raise ErroDeslocamento("A aula escolhida já foi realizada, cancelada ou tem diário: escolha uma aula ainda não dada.")
        mover = [a for a in moviveis if a.data >= ref.data]
    elif uc_id is None:
        mover = moviveis
    else:
        da_uc = [a for a in moviveis if a.unidade_curricular_id == uc_id]
        if not da_uc:
            raise ErroDeslocamento("A UC não tem aulas a deslocar neste evento.")
        inicio_uc = min(a.data for a in da_uc)
        # 1ª aula móvel de cada UC: anda junto quem começa no mesmo dia ou depois da UC escolhida
        primeira: dict = {}
        for a in moviveis:
            k = a.unidade_curricular_id
            primeira[k] = min(primeira.get(k, a.data), a.data)
        ucs_mover = {k for k, d in primeira.items() if d >= inicio_uc} | {uc_id}
        mover = [a for a in moviveis if a.unidade_curricular_id in ucs_mover]
    ids_mover = {a.id for a in mover}

    # Datas da turma que continuam ocupadas por aulas que não se movem (puladas no deslocamento)
    ocupadas = {a.data for a in aulas if a.id not in ids_mover and a.status not in STATUS_IGNORADOS}

    datas_antigas = sorted({a.data for a in mover})
    horizonte = nova_data + timedelta(days=365 * 3)
    mapa: dict[date, date] = {}
    sequencia = _dias_intercambiaveis(mover)
    if sequencia:
        # Em sequência: k-ésimo encontro → k-ésima data letiva livre da turma ≥ nova_data
        dias_turma = sorted({d.weekday() for d in datas_antigas})
        candidatas = [d for d in await get_datas_letivas(nova_data, horizonte, dias_turma, db) if d not in ocupadas]
        if len(candidatas) < len(datas_antigas):
            raise ErroDeslocamento("O calendário letivo não tem datas suficientes a partir da nova data.")
        mapa = dict(zip(datas_antigas, candidatas))
    por_dia: dict[int, list[date]] = defaultdict(list)
    for d in ([] if mapa else datas_antigas):
        por_dia[d.weekday()].append(d)
    # Por dia da semana: cada dia anda o mesmo intervalo de calendário (preserva a distância entre UCs de dias diferentes)
    delta = nova_data - datas_antigas[0]
    for w, antigas in por_dia.items():
        inicio_w = max(nova_data, antigas[0] + delta)
        candidatas = [d for d in await get_datas_letivas(inicio_w, horizonte, [w], db) if d not in ocupadas]
        if len(candidatas) < len(antigas):
            raise ErroDeslocamento("O calendário letivo não tem datas suficientes a partir da nova data.")
        for velha, nova in zip(antigas, candidatas):
            mapa[velha] = nova

    primeira_antiga = datas_antigas[0]
    primeira_nova = min(mapa.values())
    if primeira_antiga == primeira_nova and all(k == v for k, v in mapa.items()):
        raise ErroDeslocamento("A nova data não muda nenhuma aula.")

    avisos: list[str] = []
    if primeira_nova != nova_data:
        dias_ev = sorted({d.weekday() for d in datas_antigas})
        avisos.append(
            f"{_br(nova_data)} é {DIAS[nova_data.weekday()]}"
            + (" e não é dia letivo" if nova_data.weekday() in dias_ev else
               f", e as aulas acontecem às {', '.join(DIAS[w] for w in dias_ev)}")
            + f": a primeira aula fica em {_br(primeira_nova)} ({DIAS[primeira_nova.weekday()]})."
        )
    if nova_data < date.today():
        avisos.append("A nova data é anterior a hoje.")
    if any(a.status not in STATUS_FIXOS and a.id in com_diario for a in aulas):
        avisos.append("Aulas com diário lançado não foram deslocadas.")
    fixas = [a for a in aulas if a.status in ("Realizada",)]
    if ref is not None:
        fixas = [a for a in fixas if a.data >= ref.data]
    if uc_id is None and fixas:
        avisos.append(f"{len(fixas)} aula(s) já realizada(s) permanecem nas datas originais.")

    # Nomes
    uc_ids = {a.unidade_curricular_id for a in aulas if a.unidade_curricular_id}
    ucs = {u.id: u for u in (await db.execute(
        select(UnidadeCurricular).where(UnidadeCurricular.id.in_(uc_ids or {0})))).scalars().all()}
    prof_ids = {p for a in mover for p in (a.professor_id, a.professor2_id) if p}
    profs = {p.id: p for p in (await db.execute(
        select(Professor).where(Professor.id.in_(prof_ids or {0})))).scalars().all()}

    def nome_uc(a: Aula) -> str:
        u = ucs.get(a.unidade_curricular_id)
        return u.nome if u else (a.uc_nome_original or "Sem UC")

    # Resumo por UC (antes → depois)
    resumo: dict = {}
    for a in mover:
        r = resumo.setdefault(a.unidade_curricular_id, {
            "uc_id": a.unidade_curricular_id, "uc_nome": nome_uc(a), "aulas": 0,
            "inicio_antes": a.data, "fim_antes": a.data, "inicio_depois": mapa[a.data], "fim_depois": mapa[a.data],
            "professores": set(),
        })
        r["aulas"] += 1
        r["inicio_antes"], r["fim_antes"] = min(r["inicio_antes"], a.data), max(r["fim_antes"], a.data)
        r["inicio_depois"], r["fim_depois"] = min(r["inicio_depois"], mapa[a.data]), max(r["fim_depois"], mapa[a.data])
        for p in (a.professor_id, a.professor2_id):
            if p and p in profs:
                r["professores"].add(profs[p].nome)
    ucs_out = sorted(resumo.values(), key=lambda r: (r["inicio_depois"], r["uc_nome"]))

    # ── Choques nas novas datas ────────────────────────────────────────────────────────────
    novas = sorted(set(mapa.values()))
    externas = (await db.execute(
        select(Aula, Evento.nome_turma)
        .join(Evento, Evento.id == Aula.evento_id)
        .where(Aula.data >= novas[0], Aula.data <= novas[-1],
               Aula.id.notin_(ids_mover), Aula.status.notin_(STATUS_IGNORADOS),
               Aula.evento_id != evento_id)
    )).all()
    ext_por_data: dict[date, list] = defaultdict(list)
    for x, turma in externas:
        ext_por_data[x.data].append((x, turma))
    indisp = await indisp_svc.carregar(db, prof_ids, novas[0], novas[-1])

    choques: list[dict] = []
    vistos: set = set()

    def add(tipo: str, aula: Aula, nova: date, docente: str | None, detalhe: str):
        k = (tipo, aula.unidade_curricular_id, nova, docente, detalhe)
        if k in vistos:
            return
        vistos.add(k)
        choques.append({"tipo": tipo, "docente": docente, "data": nova.isoformat(), "uc": nome_uc(aula),
                        "horario": f"{aula.horario_inicio.strftime('%H:%M')}–{aula.horario_fim.strftime('%H:%M')}",
                        "detalhe": detalhe, "aula_id": aula.id})

    for a in mover:
        nova = mapa[a.data]
        for pid in (a.professor_id, a.professor2_id):
            if not pid:
                continue
            nome = profs[pid].nome if pid in profs else f"#{pid}"
            for x, turma in ext_por_data.get(nova, []):
                if pid in (x.professor_id, x.professor2_id) and _sobrepoe(a.horario_inicio, a.horario_fim,
                                                                          x.horario_inicio, x.horario_fim):
                    add("docente", a, nova, nome,
                        f"já está em {turma}{' — ' + ucs[x.unidade_curricular_id].nome if x.unidade_curricular_id in ucs else ''}"
                        f" ({x.horario_inicio.strftime('%H:%M')}–{x.horario_fim.strftime('%H:%M')})")
            ci = indisp_svc.conflito(indisp.get(pid), nova, a.horario_inicio, a.horario_fim)
            if ci:
                add("indisponivel", a, nova, nome, f"indisponível ({ci.tipo})")
        for amb in {a.ambiente, a.ambiente2} - {None, ""}:
            for x, turma in ext_por_data.get(nova, []):
                if amb in (x.ambiente, x.ambiente2, x.sala) and _sobrepoe(a.horario_inicio, a.horario_fim,
                                                                          x.horario_inicio, x.horario_fim):
                    add("ambiente", a, nova, None, f"ambiente {amb} ocupado por {turma}")

    # Pré-requisitos com as datas finais da turma
    datas_uc: dict[int, list[date]] = defaultdict(list)
    for a in aulas:
        if a.unidade_curricular_id and a.status not in STATUS_IGNORADOS:
            datas_uc[a.unidade_curricular_id].append(mapa.get(a.data, a.data) if a.id in ids_mover else a.data)
    pre = await carregar_prerequisitos(db, list(datas_uc))
    for req, dep in violacoes(dict(datas_uc), pre):
        choques.append({"tipo": "pre_requisito", "docente": None, "data": min(datas_uc[dep]).isoformat(),
                        "uc": ucs[dep].nome if dep in ucs else str(dep), "horario": "",
                        "detalhe": f"começa antes de concluir o pré-requisito {ucs[req].nome if req in ucs else req}",
                        "aula_id": None})

    choques.sort(key=lambda c: (c["docente"] or "~", c["data"], c["uc"]))

    # Datas do evento
    todas_depois = [mapa.get(a.data, a.data) if a.id in ids_mover else a.data
                    for a in aulas if a.status not in STATUS_IGNORADOS]
    novo_inicio, novo_fim = min(todas_depois), max(todas_depois)
    if ev.data_fim and novo_fim > ev.data_fim:
        avisos.append(f"A última aula passa a ser em {_br(novo_fim)}, depois do fim do evento ({_br(ev.data_fim)}). "
                      "O fim do evento será atualizado.")

    plano = sorted((a.id, a.data.isoformat(), mapa[a.data].isoformat()) for a in mover)
    assinatura = hashlib.sha256(json.dumps([evento_id, uc_id, aula_id, nova_data.isoformat(), plano]).encode()).hexdigest()[:16]

    return {
        "evento": ev, "mover": mover, "mapa": mapa,
        "resposta": {
            "evento_id": evento_id, "uc_id": uc_id, "aula_id": aula_id, "nova_data": nova_data.isoformat(),
            "assinatura": assinatura,
            "aulas_deslocadas": len(mover),
            "modo": "sequencia" if sequencia else "dia_semana",
            "inicio_antes": primeira_antiga.isoformat(), "inicio_depois": primeira_nova.isoformat(),
            "evento_inicio_antes": ev.data_inicio.isoformat() if ev.data_inicio else None,
            "evento_fim_antes": ev.data_fim.isoformat() if ev.data_fim else None,
            "evento_inicio_depois": novo_inicio.isoformat(),
            "evento_fim_depois": max(novo_fim, ev.data_fim).isoformat() if (uc_id is not None and ev.data_fim) else novo_fim.isoformat(),
            "ucs": [{**{k: v for k, v in r.items() if k != "professores"},
                     "inicio_antes": r["inicio_antes"].isoformat(), "fim_antes": r["fim_antes"].isoformat(),
                     "inicio_depois": r["inicio_depois"].isoformat(), "fim_depois": r["fim_depois"].isoformat(),
                     "professores": sorted(r["professores"])} for r in ucs_out],
            "choques": choques,
            "docentes_com_choque": sorted({c["docente"] for c in choques if c["docente"]}),
            "avisos": avisos,
        },
    }


async def prever(db: AsyncSession, evento_id: int, nova_data: date, uc_id: int | None = None,
                 aula_id: int | None = None) -> dict:
    return (await _calcular(db, evento_id, nova_data, uc_id, aula_id))["resposta"]


async def aplicar(db: AsyncSession, evento_id: int, nova_data: date, uc_id: int | None, assinatura: str,
                  usuario_nome: str | None = None, aula_id: int | None = None) -> dict:
    calc = await _calcular(db, evento_id, nova_data, uc_id, aula_id)
    resp = calc["resposta"]
    if resp["assinatura"] != assinatura:
        raise ErroDeslocamento("O planejamento mudou desde a prévia. Gere a prévia de novo antes de aplicar.")
    ev: Evento = calc["evento"]

    # Snapshot para o "Reverter": só as datas (antes/depois) de cada aula deslocada e as datas do evento
    snap = {
        "tipo": MARCA_SNAPSHOT,
        "evento": {"data_inicio": ev.data_inicio.isoformat() if ev.data_inicio else None,
                   "data_fim": ev.data_fim.isoformat() if ev.data_fim else None},
        "aulas": [{"aula_id": a.id, "antes": a.data.isoformat(), "depois": calc["mapa"][a.data].isoformat()}
                  for a in calc["mover"]],
    }
    antigos = (await db.execute(
        select(PlanejamentoSnapshot).where(PlanejamentoSnapshot.evento_id == evento_id)
        .order_by(PlanejamentoSnapshot.criado_em.desc())
    )).scalars().all()
    for s in antigos[1:]:  # mantém o mais recente + o novo
        await db.delete(s)
    if aula_id is not None:
        alvo = f"planejamento a partir de {_br(date.fromisoformat(resp['inicio_antes']))}"
    elif uc_id is None:
        alvo = "evento"
    else:
        alvo = f"UC {resp['ucs'][0]['uc_nome'] if resp['ucs'] else uc_id} e seguintes"
    db.add(PlanejamentoSnapshot(
        evento_id=evento_id, aulas_snapshot=[snap], total_aulas=len(calc["mover"]),
        descricao=(f"Deslocamento do {alvo}: início {_br(date.fromisoformat(resp['inicio_antes']))} → "
                   f"{_br(date.fromisoformat(resp['inicio_depois']))}"
                   + (f" por {usuario_nome}" if usuario_nome else ""))[:300],
    ))

    for a in calc["mover"]:
        a.data = calc["mapa"][a.data]
    ev.data_inicio = date.fromisoformat(resp["evento_inicio_depois"])
    ev.data_fim = date.fromisoformat(resp["evento_fim_depois"])
    await db.commit()
    return {**resp, "aplicado": True}


def eh_snapshot_deslocamento(snap: PlanejamentoSnapshot) -> bool:
    d = snap.aulas_snapshot
    return isinstance(d, list) and len(d) == 1 and isinstance(d[0], dict) and d[0].get("tipo") == MARCA_SNAPSHOT


async def reverter(db: AsyncSession, snap: PlanejamentoSnapshot) -> dict:
    """Volta as aulas deslocadas para as datas anteriores (só as que continuam onde o deslocamento as pôs)."""
    dados = snap.aulas_snapshot[0]
    itens = {i["aula_id"]: i for i in dados["aulas"]}
    aulas = (await db.execute(select(Aula).where(Aula.id.in_(list(itens) or [0])))).scalars().all()
    revertidas, mantidas = 0, 0
    for a in aulas:
        i = itens[a.id]
        if a.data.isoformat() == i["depois"] and a.status not in STATUS_FIXOS:
            a.data = date.fromisoformat(i["antes"])
            revertidas += 1
        else:
            mantidas += 1
    ev = await db.get(Evento, snap.evento_id)
    if ev:
        e = dados.get("evento") or {}
        if e.get("data_inicio"):
            ev.data_inicio = date.fromisoformat(e["data_inicio"])
        if e.get("data_fim"):
            ev.data_fim = date.fromisoformat(e["data_fim"])
    await db.delete(snap)
    await db.commit()
    return {"revertido": True, "evento_id": snap.evento_id, "aulas_restauradas": revertidas,
            "aulas_mantidas": mantidas + (len(itens) - len(aulas))}
