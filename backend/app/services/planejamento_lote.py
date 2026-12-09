"""
Planejamento em lote: vários eventos de uma vez (escolhidos pelo usuário).

1. Datas: cada evento gera suas datas pelo planejamento otimizado (OR-Tools) do evento —
   se falhar, pelo padrão (gerar_planejamento) — sem escolher professor.
2. Professores: um único modelo CP-SAT escolhe o professor de TODAS as UCs juntas, para
   que a escolha de uma turma não deixe outra sem docente no final.
3. Gravação: o frontend confirma evento por evento com o /planejamento/confirmar existente.

Regras do modelo:
  - um professor por UC (ou nenhum, se não houver quem possa);
  - só professores habilitados (atuação), ou o professor travado pelo usuário;
  - sem choque: mesmo professor, mesma data, horário sobreposto — entre as UCs do lote e
    com as aulas já gravadas de outras turmas;
  - carga semanal (só Mensalista): aulas do lote + já gravadas ≤ horas contratadas/semana.
    Horista: a CH contratada é o mínimo semanal, não um teto.
  - PJ nunca é sugerido automaticamente: só entra quando o usuário o escolhe (trava).
Objetivo (em ordem): cobrir o máximo de aulas → Mensalista antes de Horista, RPA por
último → professor disponível no horário → maior score (necessidade de regência,
preferência, competência).
"""
from __future__ import annotations

import math
from collections import defaultdict
from datetime import date, datetime, time

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.aula import Aula
from app.models.curso import Curso
from app.models.evento import Evento
from app.models.professor import Professor
from app.models.unidade_curricular import UnidadeCurricular
from app.services.planejamento_service import _candidatos_uc, _horas_aula, gerar_planejamento
from app.services.prerequisitos import mapa_prerequisitos, ordenar_topologico, violacoes
from app.services.regencia import _TIPOS_MENSALISTA, calcular_regencia_professor

_PESO_COBERTURA = 100_000   # por aula coberta: domina todo o resto
_CUSTO_TIPO = {"Mensalista": 0, "Horista": 300}
_CUSTO_RPA_PJ = 3_000
_CUSTO_INDISPONIVEL = 1_000


def _custo_tipo(tipo: str | None) -> int:
    return _CUSTO_TIPO.get(tipo or "", _CUSTO_RPA_PJ)


def _minutos(t: time | None) -> int:
    return t.hour * 60 + t.minute if t else 0


def _sobrepoe(a_ini: time | None, a_fim: time | None, b_ini: time | None, b_fim: time | None) -> bool:
    if not all([a_ini, a_fim, b_ini, b_fim]):
        return False
    return a_ini < b_fim and b_ini < a_fim


def _semana(d: date) -> tuple[int, int]:
    iso = d.isocalendar()
    return (iso[0], iso[1])


def ordenar_etapas(etapas: list[str]) -> list[str]:
    from app.api.v1.planejamento import _ordem_etapa
    return sorted(etapas, key=_ordem_etapa)


async def dias_do_evento(evento: Evento, db: AsyncSession) -> list[int]:
    """Dias da semana do evento; se não cadastrados, deduz das aulas já gravadas
    (mesma regra dos planejadores)."""
    if evento.dias_semana:
        return list(evento.dias_semana)
    res = await db.execute(select(Aula.data).where(Aula.evento_id == evento.id).limit(500))
    return sorted({row[0].weekday() for row in res.all() if row[0]})


def eh_modalidade_31(*tipos: str | None) -> bool:
    """31 - Habilitação Técnica (presencial)."""
    return any((t or "").strip().startswith("31") for t in tipos)


def eh_uc_ead(uc: UnidadeCurricular) -> bool:
    t = (uc.tipo or "").upper().replace("Ê", "E")
    return "EAD" in t or "DISTANCIA" in t or "DISTÂNCIA" in t


def montar_ucs_evento(evento: Evento, ucs: list[UnidadeCurricular], data_inicio: str | None,
                      modo_superior: bool, dias: list[int] | None = None) -> list[dict]:
    """Mesma montagem da tela de planejamento (ucsParaPlanejar)."""
    ucs = sorted(ucs, key=lambda u: (u.sequencia if u.sequencia is not None else 999, u.id))
    # Pré-requisito sempre antes da dependente
    por_id = {u.id: u for u in ucs}
    ucs = [por_id[i] for i in ordenar_topologico([u.id for u in ucs], mapa_prerequisitos(ucs))]
    if not modo_superior:
        return [
            {"uc_id": u.id, "ordem": i + 1, "data_inicio": data_inicio if i == 0 and data_inicio else None}
            for i, u in enumerate(ucs)
        ]
    # Ensino Superior: um dia fixo por UC; com mais UCs que dias, estende com sexta e sábado
    pool = list(dias if dias is not None else (evento.dias_semana or []))
    pool = [d for d in pool if d != 5] + ([5] if 5 in pool else [])  # sábado por último
    if len(ucs) > len(pool):
        for d in (4, 5):
            if d not in pool:
                pool.append(d)
            if len(pool) >= len(ucs):
                break
    itens = []
    for i, u in enumerate(ucs):
        itens.append({
            "uc_id": u.id, "ordem": i + 1, "data_inicio": data_inicio or None,
            "dias_semana": [pool[i % len(pool)]] if pool else None,
        })
    return itens


async def _datas_otimizadas(evento_id: int, ucs_ordenadas: list[dict], cfg: dict, db: AsyncSession) -> list:
    """Datas de cada UC pelo planejamento otimizado (CP-SAT) do evento."""
    from types import SimpleNamespace
    from app.api.v1.planejamento import GerarRequest, gerar_otimizado

    body = GerarRequest(
        ucs=ucs_ordenadas,
        modo_superior=cfg.get("modo_superior", False),
        clipar_semestre=cfg.get("clipar_semestre", False),
    )
    res = await gerar_otimizado(evento_id, body, db, None)
    return [
        SimpleNamespace(
            uc_id=a["uc_id"],
            datas_aulas=[date.fromisoformat(d) for d in a["datas_aulas"]],
            aulas_necessarias=a.get("aulas_necessarias") or len(a["datas_aulas"]),
        )
        for a in res["alocacoes"]
    ]


async def eventos_para_lote(db: AsyncSession, curso_id: int | None = None) -> dict:
    """Eventos ativos (de um curso ou de todos), com o curso resolvido, as etapas já
    planejadas e a próxima sugerida."""
    from sqlalchemy import func
    from app.api.v1.planejamento import _resolver_curso_id

    filtros = [or_(Evento.status.is_(None), Evento.status.notin_(["Concluído", "Cancelado"]))]
    if curso_id:
        filtros.append(or_(Evento.curso_id == curso_id, Evento.curso_id.is_(None)))
    res = await db.execute(select(Evento).where(and_(*filtros)))
    eventos: list[tuple[Evento, int | None]] = []
    for ev in res.scalars().all():
        cid = ev.curso_id or await _resolver_curso_id(ev, ev.id, db)
        if curso_id and cid != curso_id:
            continue
        eventos.append((ev, cid))

    curso_ids = {cid for _, cid in eventos if cid}
    cursos: dict[int, Curso] = {}
    etapa_de: dict[int, str] = {}
    etapas_curso: dict[int, list[str]] = defaultdict(list)
    if curso_ids:
        for c in (await db.execute(select(Curso).where(Curso.id.in_(curso_ids)))).scalars().all():
            cursos[c.id] = c
        res_ucs = await db.execute(
            select(UnidadeCurricular.id, UnidadeCurricular.curso_id, UnidadeCurricular.modulo_etapa)
            .where(UnidadeCurricular.curso_id.in_(curso_ids))
        )
        brutas: dict[int, set[str]] = defaultdict(set)
        for uc_id, cid, et in res_ucs.all():
            etapa_de[uc_id] = et or ""
            if et:
                brutas[cid].add(et)
        for cid, ets in brutas.items():
            etapas_curso[cid] = ordenar_etapas(sorted(ets))

    # Aulas já gravadas por evento/UC (uma consulta só)
    planejado: dict[int, dict[str, dict]] = defaultdict(dict)
    ids = [ev.id for ev, _ in eventos]
    if ids:
        res_a = await db.execute(
            select(Aula.evento_id, Aula.unidade_curricular_id, func.count(), func.max(Aula.data))
            .where(and_(Aula.evento_id.in_(ids), Aula.status != "Cancelada"))
            .group_by(Aula.evento_id, Aula.unidade_curricular_id)
        )
        for ev_id, uc_id, n, ultima in res_a.all():
            et = etapa_de.get(uc_id)
            if not et:
                continue
            info = planejado[ev_id].setdefault(et, {"aulas": 0, "ultima": None})
            info["aulas"] += n
            if ultima and (info["ultima"] is None or ultima > info["ultima"]):
                info["ultima"] = ultima

    saida = []
    for ev, cid in sorted(eventos, key=lambda t: (t[0].data_inicio or date.max, t[0].nome_turma or "")):
        etapas = etapas_curso.get(cid, []) if cid else []
        por_etapa = planejado.get(ev.id, {})
        planejadas = [
            {"etapa": et, "aulas": por_etapa[et]["aulas"],
             "ultima_aula": por_etapa[et]["ultima"].isoformat() if por_etapa[et]["ultima"] else None}
            for et in etapas if et in por_etapa
        ]
        proxima = next((et for et in etapas if et not in por_etapa), etapas[0] if etapas else None)
        curso = cursos.get(cid) if cid else None
        saida.append({
            "id": ev.id,
            "nome_turma": ev.nome_turma,
            "disciplina": ev.disciplina,
            "tipo_modalidade": ev.tipo_modalidade,
            "status": ev.status,
            "curso_id": cid,
            "curso_nome": curso.nome if curso else None,
            "curso_codigo": curso.codigo if curso else None,
            "etapas": etapas,
            "data_inicio": ev.data_inicio.isoformat() if ev.data_inicio else None,
            "data_fim": ev.data_fim.isoformat() if ev.data_fim else None,
            "dias_semana": await dias_do_evento(ev, db),
            "horario_inicio": str(ev.horario_inicio)[:5] if ev.horario_inicio else None,
            "horario_fim": str(ev.horario_fim)[:5] if ev.horario_fim else None,
            "etapas_planejadas": planejadas,
            "etapa_sugerida": proxima,
        })
    return {"etapas": etapas_curso.get(curso_id, []) if curso_id else [], "eventos": saida}


async def eventos_do_curso(db: AsyncSession, curso_id: int) -> dict:
    return await eventos_para_lote(db, curso_id)


async def preview_lote(db: AsyncSession, curso_id: int | None, eventos_cfg: list[dict], travas: list[dict]) -> dict:
    try:
        from ortools.sat.python import cp_model
    except ImportError as e:  # pragma: no cover
        raise RuntimeError("OR-Tools não instalado no servidor.") from e

    res_profs = await db.execute(select(Professor).where(Professor.ativo == True))  # noqa: E712
    todos_profs = list(res_profs.scalars().all())
    prof_map = {p.id: p for p in todos_profs}
    regencias = {p.id: await calcular_regencia_professor(p, db) for p in todos_profs}

    from app.api.v1.planejamento import _resolver_curso_id

    ucs_por_curso: dict[int, list[UnidadeCurricular]] = {}
    tipo_curso: dict[int, str | None] = {}
    trava_de = {(t["evento_id"], t["uc_id"]): t["professor_id"] for t in travas if t.get("professor_id")}

    # ── 1. Datas de cada evento (mesma regra do planejamento por evento) ─────────
    itens: list[dict] = []   # uma entrada por (evento, UC) com aulas
    erros: list[dict] = []
    avisos: list[dict] = []
    eventos_out: dict[int, dict] = {}
    for cfg in eventos_cfg:
        ev = (await db.execute(select(Evento).where(Evento.id == cfg["evento_id"]))).scalar_one_or_none()
        if not ev:
            erros.append({"evento_id": cfg["evento_id"], "erro": "Evento não encontrado"})
            continue
        cid = ev.curso_id or await _resolver_curso_id(ev, ev.id, db) or curso_id
        if not cid:
            erros.append({"evento_id": ev.id, "erro": "Evento sem curso cadastrado"})
            continue
        if cid not in ucs_por_curso:
            res_ucs = await db.execute(select(UnidadeCurricular).where(UnidadeCurricular.curso_id == cid))
            ucs_por_curso[cid] = list(res_ucs.scalars().all())
        modulo = cfg.get("modulo")
        ucs_ev = [u for u in ucs_por_curso[cid] if not modulo or (u.modulo_etapa or "") == modulo]
        # Modalidade 31: UCs EaD não entram no planejamento (sem datas, sem professor)
        ucs_ead: list[UnidadeCurricular] = []
        if cid not in tipo_curso:
            tipo_curso[cid] = (await db.execute(select(Curso.tipo).where(Curso.id == cid))).scalar_one_or_none()
        if eh_modalidade_31(ev.tipo_modalidade, tipo_curso[cid]):
            ucs_ead = [u for u in ucs_ev if eh_uc_ead(u)]
            ucs_ev = [u for u in ucs_ev if not eh_uc_ead(u)]
        if not ucs_ev:
            erros.append({"evento_id": ev.id, "erro": f"Nenhuma UC na etapa {modulo or '(todas)'}"})
            continue
        dias_ev = await dias_do_evento(ev, db)
        ucs_ordenadas = montar_ucs_evento(ev, ucs_ev, cfg.get("data_inicio"), cfg.get("modo_superior", False), dias_ev)
        alocs = None
        motor = "otimizado"
        if cfg.get("motor", "otimizado") == "otimizado":
            # Datas pelo OR-Tools (mesmo "Gerar planejamento otimizado" da tela do evento);
            # o professor que ele sugere é descartado — quem escolhe é o modelo do lote.
            try:
                alocs = await _datas_otimizadas(ev.id, ucs_ordenadas, cfg, db)
            except Exception as e:  # noqa: BLE001 — cai para o padrão e avisa
                detalhe = getattr(e, "detail", None) or str(e)
                avisos.append({"evento_id": ev.id, "aviso": f"Otimizado indisponível ({detalhe}); datas pelo modo padrão."})
        if alocs is None:
            motor = "padrao"
            try:
                r = await gerar_planejamento(
                    evento_id=ev.id,
                    ucs_ordenadas=ucs_ordenadas,
                    db=db,
                    modo_superior=cfg.get("modo_superior", False),
                    clipar_semestre=cfg.get("clipar_semestre", False),
                    escolher_professor=False,
                    regencias_cache=regencias,
                )
            except ValueError as e:
                erros.append({"evento_id": ev.id, "erro": str(e)})
                continue
            alocs = r.alocacoes
        eventos_out[ev.id] = {"evento_id": ev.id, "nome_turma": ev.nome_turma, "modulo": modulo,
                              "motor": motor, "alocacoes": [],
                              "ead_fora": [{"uc_id": u.id, "uc_nome": u.nome, "carga_horaria": u.carga_horaria or 0}
                                           for u in ucs_ead]}
        uc_map = {u.id: u for u in ucs_ev}
        # Conferência: pré-requisito concluído antes da dependente (o gerador já ajusta;
        # no Ensino Superior, com dia fixo por UC, só avisa)
        _datas = {a.uc_id: list(a.datas_aulas) for a in alocs if a.uc_id in uc_map and a.datas_aulas}
        for r, dep in violacoes(_datas, {d: rs & set(_datas) for d, rs in mapa_prerequisitos(ucs_ev).items()}):
            avisos.append({"evento_id": ev.id, "aviso": f"{uc_map[dep].nome} começa antes de concluir o "
                                                       f"pré-requisito {uc_map[r].nome}."})
        for a in alocs:
            if a.uc_id not in uc_map:
                continue
            itens.append({
                "evento": ev, "uc": uc_map[a.uc_id], "aloc": a,
                "datas": list(a.datas_aulas), "horas_aula": _horas_aula(ev),
            })

    if not itens:
        return {"eventos": list(eventos_out.values()), "erros": erros, "avisos": avisos, "sem_professor": [],
                "professores": [], "resumo": {"ucs": 0, "cobertas": 0, "aulas": 0, "aulas_cobertas": 0},
                "status": "SEM_ITENS"}

    # ── 2. Candidatos (habilitação + disponibilidade), cacheados por UC e horário ─
    cache_cand: dict[tuple, list[dict]] = {}
    for it in itens:
        ev, uc = it["evento"], it["uc"]
        chave = (uc.id, tuple(sorted(ev.dias_semana or [])), ev.horario_inicio, ev.horario_fim,
                 tuple(sorted(ev.professores_preferidos or [])))
        if chave not in cache_cand:
            cache_cand[chave] = await _candidatos_uc(uc, ev, ev.professores_preferidos or [], regencias, db)
        it["candidatos"] = {c["professor"].id: c for c in cache_cand[chave]}
        travado = trava_de.get((ev.id, uc.id))
        it["travado"] = travado
        if travado and travado not in it["candidatos"] and travado in prof_map:
            p = prof_map[travado]
            it["candidatos"][travado] = {
                "professor": p, "nivel_competencia": 3, "is_preferido": False, "disponivel": True,
                "score": 0.0, "percentual_regencia": regencias.get(p.id, {}).get("percentual_regencia", 0),
                "status_regencia": regencias.get(p.id, {}).get("status", "N/A"), "manual": True,
            }

    # ── 3. Aulas já gravadas (outras turmas) que ocupam os candidatos ────────────
    todas_datas = [d for it in itens for d in it["datas"]]
    ids_cand = {pid for it in itens for pid in it["candidatos"]}
    substituidas = {(it["evento"].id, it["uc"].id) for it in itens}
    ocupado: dict[int, list[tuple[date, time, time]]] = defaultdict(list)
    horas_existentes: dict[tuple[int, tuple[int, int]], float] = defaultdict(float)
    if todas_datas and ids_cand:
        res_aulas = await db.execute(
            select(Aula).where(
                and_(
                    Aula.professor_id.in_(ids_cand),
                    Aula.status != "Cancelada",
                    Aula.data >= min(todas_datas),
                    Aula.data <= max(todas_datas),
                )
            )
        )
        for a in res_aulas.scalars().all():
            if (a.evento_id, a.unidade_curricular_id) in substituidas:
                continue  # será substituída por este planejamento
            ocupado[a.professor_id].append((a.data, a.horario_inicio, a.horario_fim))
            if a.horario_inicio and a.horario_fim:
                h = (_minutos(a.horario_fim) - _minutos(a.horario_inicio)) / 60
                horas_existentes[(a.professor_id, _semana(a.data))] += max(0.0, h)

    # Indisponibilidades em datas específicas (férias, viagem...) de todos os professores
    from app.services import indisponibilidade as indisp_svc
    indisp = (await indisp_svc.carregar(db, None, min(todas_datas), max(todas_datas))) if todas_datas else {}

    def indisp_em(pid: int, it: dict) -> list:
        ev = it["evento"]
        return indisp_svc.datas_em_conflito(indisp.get(pid), it["datas"], ev.horario_inicio, ev.horario_fim)

    def choca_com_gravadas(pid: int, it: dict) -> bool:
        ev = it["evento"]
        datas = set(it["datas"])
        return any(
            d in datas and _sobrepoe(hi, hf, ev.horario_inicio, ev.horario_fim)
            for d, hi, hf in ocupado.get(pid, [])
        )

    # ── 4. Modelo CP-SAT ─────────────────────────────────────────────────────────
    model = cp_model.CpModel()
    x: dict[tuple[int, int], object] = {}
    motivo_base: dict[int, str] = {}
    for i, it in enumerate(itens):
        if not it["datas"]:
            motivo_base[i] = "Sem datas letivas no período."
            continue
        if not it["candidatos"]:
            motivo_base[i] = "Nenhum professor habilitado para esta UC (cadastre a atuação do professor)."
            continue
        livres = [pid for pid in it["candidatos"]
                  if pid == it["travado"] or (not choca_com_gravadas(pid, it) and not indisp_em(pid, it)
                                              and prof_map[pid].tipo != "PJ")]  # PJ: só por escolha manual
        so_pj = [it["candidatos"][pid]["professor"].nome for pid in it["candidatos"]
                 if prof_map[pid].tipo == "PJ" and pid != it["travado"]]
        if not livres and so_pj and all(prof_map[pid].tipo == "PJ" for pid in it["candidatos"]):
            motivo_base[i] = (f"Só há professor(es) PJ habilitado(s) ({', '.join(so_pj[:4])}). "
                              "PJ não é sugerido automaticamente — escolha manualmente se for o caso.")
            continue
        if not livres:
            n_ind = sum(1 for pid in it["candidatos"] if indisp_em(pid, it))
            motivo_base[i] = (f"Os {len(it['candidatos'])} professor(es) habilitado(s) já têm aula neste "
                              "horário em outras turmas" + (f" ou estão indisponíveis em datas da UC ({n_ind})" if n_ind else "")
                              + "." + (f" PJ disponível só por escolha manual: {', '.join(so_pj[:4])}." if so_pj else ""))
            continue
        for pid in livres:
            x[(i, pid)] = model.NewBoolVar(f"x_{i}_{pid}")
        model.Add(sum(x[(i, pid)] for pid in livres) <= 1)
        if it["travado"] in livres:
            model.Add(x[(i, it["travado"])] == 1)

    # Sem choque entre UCs do lote (turmas diferentes, mesma data, horário sobreposto)
    por_data: dict[date, list[int]] = defaultdict(list)
    for i, it in enumerate(itens):
        for d in it["datas"]:
            por_data[d].append(i)
    pares: set[tuple[int, int]] = set()
    for idxs in por_data.values():
        for a_pos in range(len(idxs)):
            for b_pos in range(a_pos + 1, len(idxs)):
                a, b = idxs[a_pos], idxs[b_pos]
                ea, eb = itens[a]["evento"], itens[b]["evento"]
                if ea.id != eb.id and _sobrepoe(ea.horario_inicio, ea.horario_fim, eb.horario_inicio, eb.horario_fim):
                    pares.add((min(a, b), max(a, b)))
    for a, b in pares:
        for pid in itens[a]["candidatos"]:
            if (a, pid) in x and (b, pid) in x:
                model.Add(x[(a, pid)] + x[(b, pid)] <= 1)

    # Carga semanal contratada (em minutos, para ficar inteiro)
    por_prof_semana: dict[tuple[int, tuple[int, int]], list[tuple[int, int]]] = defaultdict(list)
    for (i, pid) in x:
        it = itens[i]
        cont: dict[tuple[int, int], int] = defaultdict(int)
        for d in it["datas"]:
            cont[_semana(d)] += 1
        for sem, n in cont.items():
            por_prof_semana[(pid, sem)].append((i, round(n * it["horas_aula"] * 60)))
    for (pid, sem), termos in por_prof_semana.items():
        # Só Mensalista tem teto: para Horista a CH contratada é o MÍNIMO semanal (regra da
        # regência) e RPA/PJ recebem por hora — o limite deles é só não ter choque de horário.
        if prof_map[pid].tipo not in _TIPOS_MENSALISTA:
            continue
        cap = prof_map[pid].horas_contratadas or 0
        if cap <= 0:
            continue
        livre = max(0, round((cap - horas_existentes.get((pid, sem), 0.0)) * 60))
        model.Add(sum(m * x[(i, pid)] for i, m in termos) <= livre)

    # Objetivo
    termos_obj = []
    for (i, pid), var in x.items():
        it = itens[i]
        c = it["candidatos"][pid]
        n = len(it["datas"])
        p = prof_map[pid]
        valor = (_PESO_COBERTURA
                 - _custo_tipo(p.tipo)
                 - (0 if c.get("disponivel", True) else _CUSTO_INDISPONIVEL)
                 + round(c["score"] * 100))
        termos_obj.append(n * valor * var)
    model.Maximize(sum(termos_obj))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = 30.0
    solver.parameters.num_workers = 8
    status = solver.Solve(model)
    status_nome = solver.StatusName(status)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        raise ValueError(
            "Não foi possível montar uma proposta com as travas escolhidas "
            "(algum professor travado não cabe na carga ou tem choque). Remova uma trava e tente de novo."
        )

    escolhido: dict[int, int] = {i: pid for (i, pid), var in x.items() if solver.Value(var)}

    # ── 5. Monta a resposta ──────────────────────────────────────────────────────
    sem_professor = []
    horas_prof: dict[int, float] = defaultdict(float)
    ucs_prof: dict[int, int] = defaultdict(int)
    semana_prof: dict[tuple[int, tuple[int, int]], float] = defaultdict(float)
    aulas_total = aulas_cobertas = 0
    for i, it in enumerate(itens):
        ev, uc, a = it["evento"], it["uc"], it["aloc"]
        pid = escolhido.get(i)
        p = prof_map.get(pid) if pid else None
        n = len(it["datas"])
        aulas_total += n
        if p:
            aulas_cobertas += n
            horas_prof[pid] += n * it["horas_aula"]
            ucs_prof[pid] += 1
            for d in it["datas"]:
                semana_prof[(pid, _semana(d))] += it["horas_aula"]
            c = it["candidatos"][pid]
            justificativa = (
                f"Planejamento em lote — Prof. {p.nome} ({p.tipo}), regência atual "
                f"{c['percentual_regencia']:.1f}%, competência {c['nivel_competencia']}/5."
            )
            alerta = None
            _ci = indisp_em(pid, it)
            if _ci:
                alerta = indisp_svc.aviso(p.nome, _ci)
            elif c.get("manual"):
                alerta = f"Prof. {p.nome} escolhido manualmente — habilitação não cadastrada para esta UC."
            elif not c.get("disponivel", True):
                alerta = f"Prof. {p.nome} sem disponibilidade cadastrada neste horário. Verificar."
        else:
            motivo = motivo_base.get(i) or (
                "Os habilitados já estão em outras turmas deste lote no mesmo horário ou "
                "sem carga semanal livre (Mensalista) (disputam com outras turmas)."
            )
            justificativa = motivo
            alerta = "⚠ Sem professor: " + motivo
            if n:
                sem_professor.append({
                    "evento_id": ev.id, "nome_turma": ev.nome_turma, "uc_id": uc.id, "uc_nome": uc.nome,
                    "aulas": n, "horas": round(n * it["horas_aula"], 1), "motivo": motivo,
                    "habilitados": [c["professor"].nome for c in it["candidatos"].values()][:8],
                })
        eventos_out[ev.id]["alocacoes"].append({
            "uc_id": uc.id,
            "uc_nome": uc.nome,
            "uc_codigo": uc.codigo_uc or "",
            "etapa": uc.modulo_etapa,
            "carga_horaria": uc.carga_horaria or 0,
            "professor_id": pid,
            "professor_nome": p.nome if p else None,
            "aulas_necessarias": a.aulas_necessarias,
            "datas_aulas": [d.isoformat() for d in sorted(it["datas"])],
            "justificativa": justificativa,
            "alerta": alerta,
            "score": float(it["candidatos"][pid]["score"]) if p else 0.0,
            "travado": bool(it["travado"]),
            "candidatos": [
                {"professor_id": c["professor"].id, "nome": c["professor"].nome, "tipo": c["professor"].tipo,
                 "disponivel": c.get("disponivel", True),
                 "conflito": choca_com_gravadas(c["professor"].id, it),
                 "indisponivel": indisp_svc.descrever(indisp_em(c["professor"].id, it)) or None}
                for c in sorted(it["candidatos"].values(), key=lambda c: -c["score"])
            ],
            "horas": round(n * it["horas_aula"], 1),
            # Qualquer professor (habilitado ou não) indisponível em datas desta UC → descrição
            "indisponiveis": {str(q): indisp_svc.descrever(indisp_em(q, it)) for q in indisp if indisp_em(q, it)},
            "pre_requisitos": [x.nome for x in ucs_por_curso.get(uc.curso_id, [])
                               if x.id in set(uc.pre_requisitos or [])],
            "primeira_aula": min(it["datas"]).isoformat() if it["datas"] else None,
            "ultima_aula": max(it["datas"]).isoformat() if it["datas"] else None,
        })

    professores = []
    for pid, horas in sorted(horas_prof.items(), key=lambda kv: -kv[1]):
        p = prof_map[pid]
        semanas = [k for k in semana_prof if k[0] == pid]
        pico = max(
            (semana_prof[k] + horas_existentes.get(k, 0.0) for k in semanas), default=0.0
        )
        professores.append({
            "professor_id": pid, "nome": p.nome, "tipo": p.tipo,
            "horas_contratadas": p.horas_contratadas,
            "horas_lote": round(horas, 1), "ucs": ucs_prof[pid],
            "pico_semanal": round(pico, 1),
            "regencia_atual": regencias.get(pid, {}).get("percentual_regencia", 0),
        })

    return {
        "status": status_nome,
        "eventos": list(eventos_out.values()),
        "erros": erros,
        "avisos": avisos,
        "sem_professor": sem_professor,
        "professores": professores,
        "resumo": {
            "eventos": len(eventos_out),
            "ucs": sum(1 for it in itens if it["datas"]),
            "cobertas": len(escolhido),
            "aulas": aulas_total,
            "aulas_cobertas": aulas_cobertas,
            "horas_sem_professor": round(sum(s["horas"] for s in sem_professor), 1),
        },
    }
