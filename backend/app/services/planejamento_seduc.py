"""
Planejamento SEDUC (Técnico integrado ao Ensino Médio).

Regra (planilha da escola):
  - A turma tem 2 dias de aula por semana (Dia 1 e Dia 2).
  - Cada dia tem N aulas de M minutos (padrão 6 × 50 min = 5h), sem intervalo.
  - Cada UC pertence a um dos dias e tem um nº fixo de aulas por dia (ex.: 1, 2, 4).
  - A meta de cada UC é a CHR (carga cadastrada, em horas-relógio), em minutos:
    CHA (hora-aula) = CHR × 60 / M, só informativa.
  - Nenhum horário vago: quando as UCs de um dia terminam (ou a última aula é menor que
    o slot), o tempo livre vai para as UCs do outro dia que ainda têm carga — primeiro até
    o slot normal delas, depois em blocos de M minutos.
  - Pula feriados/recessos (datas não letivas do calendário acadêmico).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta

_MAX_DIAS = 800  # trava de segurança (~2 anos de calendário)


@dataclass
class UCSeduc:
    uc_id: int
    nome: str
    dia: int            # 1 ou 2
    aulas_dia: int
    minutos_total: int  # CHR em minutos
    restante: int = field(init=False)

    def __post_init__(self):
        self.restante = self.minutos_total


def _hhmm(t: time, minutos: int) -> time:
    return (datetime.combine(date(2000, 1, 1), t) + timedelta(minutes=minutos)).time()


def distribuir_seduc(
    datas_letivas: list[date],
    dia1: int,
    dia2: int,
    ucs: list[UCSeduc],
    aulas_por_dia: int = 6,
    minutos_aula: int = 50,
    horario_inicio: time = time(7, 0),
) -> list[dict]:
    """Retorna as sessões [{data, uc_id, inicio, fim, minutos}] em ordem cronológica.
    `datas_letivas` já vem filtrada pelo calendário e ordenada."""
    capacidade = aulas_por_dia * minutos_aula
    sessoes: list[dict] = []
    for d in datas_letivas:
        if all(u.restante <= 0 for u in ucs):
            break
        wd = d.weekday()
        if wd not in (dia1, dia2):
            continue
        n_dia = 1 if wd == dia1 else 2
        livre = capacidade
        dados: dict[int, int] = {}  # uc_id → minutos neste dia (ordem de inserção = ordem no dia)

        def dar(u: UCSeduc, limite: int) -> None:
            nonlocal livre
            m = min(limite, u.restante, livre)
            if m > 0:
                dados[u.uc_id] = dados.get(u.uc_id, 0) + m
                u.restante -= m
                livre -= m

        # 1. UCs do próprio dia, com o slot normal
        for u in ucs:
            if u.dia == n_dia:
                dar(u, u.aulas_dia * minutos_aula)
        # 2. Tempo livre → UCs do outro dia, até o slot normal delas
        if livre > 0:
            for u in ucs:
                if u.dia != n_dia and u.uc_id not in dados:
                    dar(u, u.aulas_dia * minutos_aula)
        # 3. Ainda livre → qualquer UC com carga, em blocos de uma aula
        while livre > 0 and any(u.restante > 0 for u in ucs):
            for u in ucs:
                if u.restante > 0:
                    dar(u, minutos_aula)
                if livre <= 0:
                    break

        cursor = 0
        for u in ucs:  # horários seguidos, na ordem da lista
            m = dados.get(u.uc_id)
            if not m:
                continue
            sessoes.append({
                "data": d, "uc_id": u.uc_id,
                "inicio": _hhmm(horario_inicio, cursor), "fim": _hhmm(horario_inicio, cursor + m),
                "minutos": m,
            })
            cursor += m
    return sessoes


async def gerar_planejamento_seduc(db, evento, params: dict) -> dict:
    """Monta a proposta (não grava). `params`: data_inicio, dia1, dia2, aulas_por_dia,
    minutos_aula, horario_inicio, professor_dia1, professor_dia2,
    ucs=[{uc_id, dia, aulas_dia}]."""
    from sqlalchemy import select

    from app.algorithms.constraint_solver import get_datas_letivas
    from app.models.professor import Professor
    from app.models.unidade_curricular import UnidadeCurricular

    dia1, dia2 = int(params["dia1"]), int(params["dia2"])
    if dia1 == dia2:
        raise ValueError("Dia 1 e Dia 2 precisam ser dias diferentes.")
    aulas_por_dia = int(params.get("aulas_por_dia") or 6)
    minutos_aula = int(params.get("minutos_aula") or 50)
    h = params.get("horario_inicio") or (str(evento.horario_inicio)[:5] if evento.horario_inicio else "07:00")
    horario_inicio = time.fromisoformat(h if len(h) > 5 else h + ":00") if isinstance(h, str) else h
    inicio = params.get("data_inicio") or evento.data_inicio
    inicio = date.fromisoformat(inicio) if isinstance(inicio, str) else inicio

    cfg_ucs = [c for c in params.get("ucs", []) if c.get("uc_id")]
    if not cfg_ucs:
        raise ValueError("Nenhuma UC para planejar.")
    res = await db.execute(select(UnidadeCurricular).where(
        UnidadeCurricular.id.in_([c["uc_id"] for c in cfg_ucs])))
    uc_map = {u.id: u for u in res.scalars().all()}

    ucs: list[UCSeduc] = []
    avisos: list[str] = []
    for c in cfg_ucs:
        uc = uc_map.get(c["uc_id"])
        if not uc:
            continue
        dia = 1 if int(c.get("dia") or 1) == 1 else 2
        aulas_dia = max(1, int(c.get("aulas_dia") or 1))
        ucs.append(UCSeduc(uc_id=uc.id, nome=uc.nome, dia=dia, aulas_dia=aulas_dia,
                           minutos_total=round((uc.carga_horaria or 0) * 60)))
    for n, nome_dia in ((1, "Dia 1"), (2, "Dia 2")):
        soma = sum(u.aulas_dia for u in ucs if u.dia == n)
        if soma != aulas_por_dia:
            avisos.append(f"{nome_dia}: {soma} aula(s) configurada(s) para {aulas_por_dia} por dia — "
                          "o tempo que faltar será completado com UCs do outro dia.")

    datas = await get_datas_letivas(inicio, inicio + timedelta(days=_MAX_DIAS), sorted({dia1, dia2}), db)
    sessoes = distribuir_seduc(datas, dia1, dia2, ucs, aulas_por_dia, minutos_aula, horario_inicio)
    pendentes = [u.nome for u in ucs if u.restante > 0]
    if pendentes:
        avisos.append("Carga não concluída no período do calendário: " + ", ".join(pendentes))

    prof_ids = [p for p in (params.get("professor_dia1"), params.get("professor_dia2")) if p]
    profs = {}
    if prof_ids:
        res_p = await db.execute(select(Professor).where(Professor.id.in_(prof_ids)))
        profs = {p.id: p for p in res_p.scalars().all()}
    prof_do_dia = {1: params.get("professor_dia1"), 2: params.get("professor_dia2")}

    from app.services import indisponibilidade as indisp_svc
    indisp = (await indisp_svc.carregar(db, prof_ids, min(s["data"] for s in sessoes), max(s["data"] for s in sessoes))
              if prof_ids and sessoes else {})

    alocacoes = []
    for u in ucs:
        uc = uc_map[u.uc_id]
        ss = [s for s in sessoes if s["uc_id"] == u.uc_id]
        pid = prof_do_dia.get(u.dia)
        p = profs.get(pid) if pid else None
        _ci = sorted({(s["data"], x.tipo) for s in ss
                      if p and (x := indisp_svc.conflito(indisp.get(p.id), s["data"], s["inicio"], s["fim"]))})
        alocacoes.append({
            "uc_id": u.uc_id,
            "uc_nome": uc.nome,
            "uc_codigo": uc.codigo_uc or "",
            "etapa": uc.modulo_etapa,
            "carga_horaria": uc.carga_horaria or 0,
            "professor_id": p.id if p else None,
            "professor_nome": p.nome if p else None,
            "aulas_necessarias": len(ss),
            "datas_aulas": sorted({s["data"].isoformat() for s in ss}),
            "sessoes": [{"data": s["data"].isoformat(), "inicio": s["inicio"].strftime("%H:%M"),
                         "fim": s["fim"].strftime("%H:%M"), "minutos": s["minutos"]} for s in ss],
            "justificativa": f"SEDUC — Dia {u.dia}, {u.aulas_dia} aula(s)/dia",
            "alerta": (indisp_svc.aviso(p.nome, _ci) if _ci else None) if p else "Sem docente definido para o dia.",
            "score": 0.0,
            "dia": u.dia,
            "aulas_dia": u.aulas_dia,
            "cha": math.ceil(u.minutos_total / minutos_aula - 1e-9) if minutos_aula else 0,
            "chr_minutos": u.minutos_total,
            "minutos_planejados": sum(s["minutos"] for s in ss),
        })

    return {
        "evento_id": evento.id,
        "parametros": {"dia1": dia1, "dia2": dia2, "aulas_por_dia": aulas_por_dia, "minutos_aula": minutos_aula,
                       "horario_inicio": horario_inicio.strftime("%H:%M"), "data_inicio": inicio.isoformat()},
        "alocacoes": alocacoes,
        "datas": sorted({s["data"].isoformat() for s in sessoes}),
        "avisos": avisos,
    }
