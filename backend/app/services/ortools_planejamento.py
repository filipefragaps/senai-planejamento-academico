"""
OR-Tools CP-SAT solver para alocação otimizada de professores.

Resolve o problema de alocação globalmente — em vez do algoritmo greedy
que processa uma UC por vez, o CP-SAT considera todas as UCs simultaneamente
e encontra a atribuição que melhor equilibra regência, habilitação e disponibilidade.

Restrições HARD (não violáveis):
  - Professor deve ter habilitação (atuação) para a UC e curso
  - Professor não pode ter aulas em outras turmas nas mesmas datas/horário
  - Professor com conflito em dia da semana (cross-evento) não pode pegar UC naquele dia

Restrições SOFT (via função objetivo):
  - Preferir professores abaixo da meta de regência (70%)
  - Preferir professores com disponibilidade cadastrada no horário
  - Preferir professores com maior nível de competência na UC
  - Respeitar preferências explícitas do coordenador
  - Preferir atribuições que minimizam sobreposição com compromisos em outros eventos

Fracionamento de dias:
  Quando o evento tem >= 2 dias na semana, o solver também decide quais dias
  cada UC recebe, permitindo que professores disponíveis apenas em certos dias
  sejam alocados a UCs que ficaram naqueles dias.
"""
import math
from datetime import date
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, and_, func, extract

from app.models.aula import Aula
from app.models.professor import Professor
from app.models.atuacao import Atuacao
from app.models.evento import Evento
from app.models.unidade_curricular import UnidadeCurricular
from app.algorithms.constraint_solver import verificar_disponibilidade_professor
from app.services.regencia import META_REGENCIA_MENSALISTA


# ---------------------------------------------------------------------------
# Ponto de entrada principal
# ---------------------------------------------------------------------------

async def resolver_com_ortools(
    evento: Evento,
    ucs_datas: list[dict],
    # Cada item: {uc: UC, datas: [date], preferidos: [int], nao_agendar: bool}
    todos_profs: list[Professor],
    regencias: dict[int, dict],
    db: AsyncSession,
) -> tuple[dict[int, int | None], str, dict[int, str | None], dict[int, list[int]]]:
    """
    Aloca professores a UCs usando CP-SAT com fracionamento de dias.

    Retorna:
      - dict  uc_id → prof_id        (None se UC ficou sem professor)
      - status string: "OPTIMAL" | "FEASIBLE" | "INFEASIBLE" | "TIMEOUT"
      - dict  uc_id → alerta         (None se sem alerta)
      - dict  uc_id → [dias_semana]  dias da semana atribuídos a cada UC
    """
    try:
        from ortools.sat.python import cp_model
    except ImportError:
        raise RuntimeError(
            "OR-Tools não está instalado. Adicione 'ortools' ao requirements.txt."
        )

    n_ucs  = len(ucs_datas)
    n_profs = len(todos_profs)
    dias_semana = list(evento.dias_semana or [])
    n_dias = len(dias_semana)

    # Fracionamento só faz sentido com >= 2 dias na semana e >= 2 UCs
    usar_fracionamento = (n_dias >= 2 and n_ucs >= 2)

    # Semanas disponíveis no período (para calcular dias mínimos por UC)
    # Período efetivamente planejado (ex.: 2º semestre), não o evento inteiro
    _todas = [d for ud in ucs_datas for d in ud.get("datas", [])]
    periodo_ini = min(_todas) if _todas else evento.data_inicio
    periodo_fim = max(_todas) if _todas else evento.data_fim

    weeks = 20
    if usar_fracionamento and periodo_fim and periodo_ini:
        weeks = max(1, (periodo_fim - periodo_ini).days // 7 + 1)

    # Dias mínimos que cada UC precisa no track para caber no período
    min_days_uc: list[int] = []
    for uc_data in ucs_datas:
        n_aulas = max(1, len(uc_data.get("datas", [])))
        min_days_uc.append(max(1, math.ceil(n_aulas / weeks)) if usar_fracionamento else n_dias)

    # ── Pré-computar dias ocupados cross-evento por professor ─────────────────
    # Para cada professor, quais dias da semana (Python weekday 0=seg) ele já tem
    # aulas em OUTROS eventos durante o período deste evento.
    prof_busy_weekdays: list[set[int]] = [set() for _ in range(n_profs)]

    if usar_fracionamento and evento.id and periodo_ini and periodo_fim:
        prof_ids = [p.id for p in todos_profs]
        busy_rows = await db.execute(
            select(
                Aula.professor_id,
                extract("dow", Aula.data).label("dow"),
            )
            .where(
                and_(
                    Aula.professor_id.in_(prof_ids),
                    Aula.evento_id != evento.id,
                    Aula.status != "Cancelada",
                    Aula.data >= periodo_ini,
                    Aula.data <= periodo_fim,
                )
            )
            .distinct()
        )
        prof_idx = {p.id: i for i, p in enumerate(todos_profs)}
        for row in busy_rows.all():
            idx = prof_idx.get(row.professor_id)
            if idx is not None:
                # PostgreSQL DOW: 0=Dom → Python weekday 6; 1=Seg → 0; …; 6=Sáb → 5
                pg_dow = int(row.dow)
                py_dow = (pg_dow - 1) % 7
                prof_busy_weekdays[idx].add(py_dow)

    # ── Pré-computar viabilidade ──────────────────────────────────────────────
    feasible   = [[False] * n_profs for _ in range(n_ucs)]
    disponivel = [[False] * n_profs for _ in range(n_ucs)]
    nivel      = [[3]     * n_profs for _ in range(n_ucs)]

    # Indisponibilidades em datas específicas (férias, viagem...): professor não pega UC com aula nesses dias
    from app.services import indisponibilidade as indisp_svc
    _todas_datas = [d for ud in ucs_datas for d in ud.get("datas", [])]
    indisp = (await indisp_svc.carregar(db, [p.id for p in todos_profs], min(_todas_datas), max(_todas_datas))
              if _todas_datas else {})

    for j, uc_data in enumerate(ucs_datas):
        uc: UnidadeCurricular = uc_data["uc"]
        datas: list[date] = uc_data.get("datas", [])

        for i, prof in enumerate(todos_profs):
            hab, niv = await _checa_habilitacao_e_nivel(prof, uc, db)
            if not hab:
                continue
            if datas and indisp_svc.datas_em_conflito(indisp.get(prof.id), datas,
                                                      evento.horario_inicio, evento.horario_fim):
                continue

            nivel[j][i] = niv

            disp = True
            for dia in (evento.dias_semana or []):
                ok = await verificar_disponibilidade_professor(
                    prof.id, dia, evento.horario_inicio, evento.horario_fim, db
                )
                if not ok:
                    disp = False
                    break
            disponivel[j][i] = disp

            if usar_fracionamento:
                # Com fracionamento: professor é viável se tem dias livres suficientes
                # no período do evento para cobrir a UC no seu track.
                busy_in_event = prof_busy_weekdays[i] & set(dias_semana)
                dias_livres = n_dias - len(busy_in_event)
                if dias_livres >= min_days_uc[j]:
                    feasible[j][i] = True
            else:
                # Sem fracionamento: conflito por datas pré-computadas (hard)
                conflito = False
                if datas:
                    res = await db.execute(
                        select(Aula.id).where(
                            and_(
                                Aula.professor_id == prof.id,
                                Aula.data.in_(datas),
                                Aula.status != "Cancelada",
                                Aula.horario_inicio < evento.horario_fim,
                                Aula.horario_fim > evento.horario_inicio,
                            )
                        ).limit(1)
                    )
                    conflito = res.scalar() is not None
                if not conflito:
                    feasible[j][i] = True

    # ── Modelo CP-SAT ─────────────────────────────────────────────────────────
    model = cp_model.CpModel()

    x: dict[tuple[int, int], cp_model.IntVar] = {}
    for j in range(n_ucs):
        for i in range(n_profs):
            if feasible[j][i]:
                x[(j, i)] = model.NewBoolVar(f"x_{j}_{i}")

    # Restrição 1: cada UC tem no máximo 1 professor
    for j in range(n_ucs):
        vars_j = [x[(j, i)] for i in range(n_profs) if (j, i) in x]
        if vars_j:
            model.AddAtMostOne(vars_j)

    # ── Fracionamento de dias ─────────────────────────────────────────────────
    # Só ativa quando há >= 2 dias na semana e >= 2 UCs para fracionar.
    # Calcula quantas semanas o evento tem e quantos dias mínimos cada UC precisa.
    usar_fracionamento = (n_dias >= 2 and n_ucs >= 2)
    d_var: dict[tuple[int, int], cp_model.IntVar] = {}

    if usar_fracionamento:
        for j in range(n_ucs):
            for k in range(n_dias):
                d_var[(j, k)] = model.NewBoolVar(f"d_{j}_{k}")

        # Cada dia da semana deve ir para pelo menos uma UC
        for k in range(n_dias):
            model.AddAtLeastOne([d_var[(j, k)] for j in range(n_ucs)])

        # Cada UC recebe dias suficientes para suas aulas caberem no período
        for j in range(n_ucs):
            model.Add(sum(d_var[(j, k)] for k in range(n_dias)) >= min_days_uc[j])

        # Incompatibilidade professor × dia: se prof está ocupado em dia W e UC
        # recebe dia W, então o prof não pode ser atribuído a essa UC.
        for j in range(n_ucs):
            for i in range(n_profs):
                if (j, i) not in x:
                    continue
                for k, dia in enumerate(dias_semana):
                    if dia in prof_busy_weekdays[i]:
                        # x[j,i]=1 e d_var[j,k]=1 simultaneamente → inviável
                        model.Add(x[(j, i)] + d_var[(j, k)] <= 1)

        # Nota: não restringimos "um UC por dia" porque múltiplas UCs podem
        # compartilhar o mesmo track sequencialmente (a pós-processamento usa
        # cursores por track para evitar sobreposição de datas).
        # A restrição de datas sobrepostas pré-computadas NÃO se aplica aqui
        # porque o pós-processamento re-gera as datas sem sobreposição.
    else:
        # Sem fracionamento: restrição original de datas sobrepostas
        for i in range(n_profs):
            for j1 in range(n_ucs):
                if not feasible[j1][i]:
                    continue
                for j2 in range(j1 + 1, n_ucs):
                    if not feasible[j2][i]:
                        continue
                    d1 = set(ucs_datas[j1].get("datas", []))
                    d2 = set(ucs_datas[j2].get("datas", []))
                    if d1 & d2 and (j1, i) in x and (j2, i) in x:
                        model.Add(x[(j1, i)] + x[(j2, i)] <= 1)

    # ── Função objetivo ───────────────────────────────────────────────────────
    # Pesos base: regência 40 | preferido 30 | competência 20 | disponibilidade 10
    # Bônus extra: baixa sobreposição de dias cross-evento (+5 por dia livre)
    obj_terms = []
    for (j, i), var in x.items():
        prof = todos_profs[i]
        reg  = regencias.get(prof.id, {})
        pct  = reg.get("percentual_regencia", 50) / 100
        meta = META_REGENCIA_MENSALISTA if prof.tipo == "Mensalista" else 1.0

        necessidade = max(0, int((1.0 - min(pct, meta) / meta) * 40)) if meta > 0 else 20
        preferidos  = ucs_datas[j].get("preferidos", [])
        bonus_pref  = 30 if prof.id in preferidos else 0
        bonus_comp  = int((nivel[j][i] / 5) * 20)
        bonus_disp  = 10 if disponivel[j][i] else 0
        # Quanto menos dias ocupados no período deste evento, melhor
        busy_overlap = len(prof_busy_weekdays[i] & set(dias_semana))
        bonus_livre  = (n_dias - busy_overlap) * 5

        score = necessidade + bonus_pref + bonus_comp + bonus_disp + bonus_livre
        obj_terms.append(score * var)

    # Penalidade por dias extras além do mínimo necessário.
    # Isso força o solver a fracionar UCs ao mínimo possível, em vez de atribuir
    # todos os dias a todas as UCs (o que eliminaria o efeito do fracionamento).
    if usar_fracionamento and d_var:
        for (j, k), dv in d_var.items():
            obj_terms.append(-5 * dv)

    if obj_terms:
        model.Maximize(sum(obj_terms))

    # ── Resolver ──────────────────────────────────────────────────────────────
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = 15.0
    solver.parameters.num_search_workers = 4
    code = solver.Solve(model)

    _STATUS = {
        cp_model.OPTIMAL:       "OPTIMAL",
        cp_model.FEASIBLE:      "FEASIBLE",
        cp_model.INFEASIBLE:    "INFEASIBLE",
        cp_model.MODEL_INVALID: "MODEL_INVALID",
        cp_model.UNKNOWN:       "TIMEOUT",
    }
    status = _STATUS.get(code, "UNKNOWN")

    # ── Extrair resultado ─────────────────────────────────────────────────────
    result:             dict[int, int | None]   = {}
    alertas:            dict[int, str | None]   = {}
    uc_dias_atribuidos: dict[int, list[int]]    = {}

    for j, uc_data in enumerate(ucs_datas):
        uc: UnidadeCurricular = uc_data["uc"]
        prof_id = None
        alerta  = None

        if code in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            for i in range(n_profs):
                if (j, i) in x and solver.Value(x[(j, i)]) == 1:
                    prof_id = todos_profs[i].id
                    if not disponivel[j][i]:
                        alerta = (
                            f"Prof. {todos_profs[i].nome} sem disponibilidade "
                            "cadastrada neste horário — verifique antes de confirmar."
                        )
                    break

        # Dias atribuídos a esta UC
        if usar_fracionamento and d_var and code in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            dias_uc = [
                dias_semana[k]
                for k in range(n_dias)
                if (j, k) in d_var and solver.Value(d_var[(j, k)]) == 1
            ]
            uc_dias_atribuidos[uc.id] = dias_uc if dias_uc else dias_semana
        else:
            uc_dias_atribuidos[uc.id] = dias_semana

        if prof_id is None:
            n_hab = sum(1 for i in range(n_profs) if feasible[j][i])
            if n_hab == 0:
                alerta = "Nenhum professor habilitado e sem conflito de agenda para esta UC."
            else:
                alerta = (
                    f"⚠ Solver não conseguiu alocar ({n_hab} candidato(s) habilitado(s) "
                    "com conflito de agenda) — atribua manualmente."
                )

        result[uc.id]  = prof_id
        alertas[uc.id] = alerta

    return result, status, alertas, uc_dias_atribuidos


# ---------------------------------------------------------------------------
# Análise de impacto: compara proposta com estado atual do banco
# ---------------------------------------------------------------------------

async def calcular_impacto(
    evento_id: int,
    proposta: dict[int, int | None],        # uc_id → prof_id proposto
    todos_profs: list[Professor],
    regencias_antes: dict[int, dict],
    horas_por_uc: dict[int, float],          # uc_id → horas totais
    db: AsyncSession,
) -> dict:
    """
    Compara a proposta OR-Tools com o estado atual do banco.

    Retorna:
      - mudancas: UCs onde o professor muda
      - mantidos: UCs que continuariam com o mesmo professor
      - novos: UCs sem professor hoje que receberiam um
      - sem_professor: UCs que ficariam sem professor
      - regencia_delta: por professor, projeção de ganho/perda de horas
    """
    prof_map = {p.id: p for p in todos_profs}

    # Estado atual do banco (professor atual por UC neste evento)
    res_atual = await db.execute(
        select(Aula.unidade_curricular_id, Aula.professor_id)
        .where(Aula.evento_id == evento_id, Aula.status != "Cancelada")
        .distinct()
    )
    atual: dict[int, int | None] = {}
    for uc_id, prof_id in res_atual.all():
        if uc_id not in atual:
            atual[uc_id] = prof_id

    mudancas      = []
    mantidos      = []
    novos         = []
    sem_professor = []

    horas_delta: dict[int, float] = {}  # prof_id → Δhoras

    for uc_id, novo_prof_id in proposta.items():
        prof_atual_id = atual.get(uc_id)
        horas = horas_por_uc.get(uc_id, 0.0)

        if novo_prof_id is None:
            sem_professor.append(uc_id)
            # Libera horas do professor atual
            if prof_atual_id:
                horas_delta[prof_atual_id] = horas_delta.get(prof_atual_id, 0.0) - horas
        elif prof_atual_id is None:
            novos.append({
                "uc_id": uc_id,
                "professor_proposto_id": novo_prof_id,
                "professor_proposto_nome": prof_map.get(novo_prof_id, {}).nome if novo_prof_id in prof_map else "?",
            })
            horas_delta[novo_prof_id] = horas_delta.get(novo_prof_id, 0.0) + horas
        elif prof_atual_id == novo_prof_id:
            mantidos.append({"uc_id": uc_id, "professor_id": prof_atual_id})
        else:
            mudancas.append({
                "uc_id": uc_id,
                "professor_atual_id":    prof_atual_id,
                "professor_atual_nome":  prof_map[prof_atual_id].nome if prof_atual_id in prof_map else "?",
                "professor_proposto_id": novo_prof_id,
                "professor_proposto_nome": prof_map[novo_prof_id].nome if novo_prof_id in prof_map else "?",
            })
            horas_delta[prof_atual_id] = horas_delta.get(prof_atual_id, 0.0) - horas
            horas_delta[novo_prof_id]  = horas_delta.get(novo_prof_id,  0.0) + horas

    # Projeção de regência após a proposta
    regencia_projecao = []
    for prof_id, delta in horas_delta.items():
        if abs(delta) < 0.01:
            continue
        prof = prof_map.get(prof_id)
        if not prof:
            continue
        reg_antes = regencias_antes.get(prof_id, {})
        pct_antes = reg_antes.get("percentual_regencia", 0.0)
        ch = prof.horas_contratadas or 1.0
        meta = META_REGENCIA_MENSALISTA if prof.tipo == "Mensalista" else 1.0
        # Conversão: delta em horas de aula → impacto percentual de regência
        # (regência = horas_aulas / horas_contratadas_semana; não é trivial sem período exato)
        # Usamos o delta como indicador qualitativo
        regencia_projecao.append({
            "professor_id":   prof_id,
            "professor_nome": prof.nome,
            "tipo":           prof.tipo,
            "regencia_antes": round(pct_antes, 1),
            "horas_delta":    round(delta, 1),
            "direcao":        "sobe" if delta > 0 else "desce",
        })

    # ── Carga global dos professores alocados (TODOS os eventos, não só este) ──
    prof_ids_alocados = [v for v in proposta.values() if v is not None]
    carga_global: list[dict] = []

    if prof_ids_alocados:
        # Aulas em OUTROS eventos agrupadas por professor → evento → UC
        res_cross = await db.execute(
            select(
                Aula.professor_id,
                Aula.evento_id,
                Evento.nome_turma,
                Aula.unidade_curricular_id,
                UnidadeCurricular.nome.label("uc_nome"),
                func.count(Aula.id).label("num_aulas"),
                func.min(Aula.data).label("data_inicio"),
                func.max(Aula.data).label("data_fim"),
            )
            .join(Evento, Aula.evento_id == Evento.id)
            .outerjoin(UnidadeCurricular, Aula.unidade_curricular_id == UnidadeCurricular.id)
            .where(
                and_(
                    Aula.professor_id.in_(prof_ids_alocados),
                    Aula.evento_id != evento_id,
                    Aula.status != "Cancelada",
                )
            )
            .group_by(
                Aula.professor_id,
                Aula.evento_id,
                Evento.nome_turma,
                Aula.unidade_curricular_id,
                UnidadeCurricular.nome,
            )
            .order_by(Aula.professor_id, func.min(Aula.data))
        )
        cross_rows = res_cross.all()

        # Datas individuais para o calendário (máx. 500 por professor para evitar payload gigante)
        res_datas = await db.execute(
            select(Aula.professor_id, Aula.data, Evento.nome_turma)
            .join(Evento, Aula.evento_id == Evento.id)
            .where(
                and_(
                    Aula.professor_id.in_(prof_ids_alocados),
                    Aula.evento_id != evento_id,
                    Aula.status != "Cancelada",
                )
            )
            .order_by(Aula.professor_id, Aula.data)
            .limit(2000)  # segurança: 188 eventos × max ~10 por prof
        )
        datas_por_prof: dict[int, list[dict]] = {}
        for prof_id, data_aula, evt_nome in res_datas.all():
            if prof_id not in datas_por_prof:
                datas_por_prof[prof_id] = []
            datas_por_prof[prof_id].append({
                "data": data_aula.isoformat() if data_aula else None,
                "evento_nome": evt_nome or "",
            })

        # Agrupa por professor
        from collections import defaultdict
        por_prof: dict[int, list] = defaultdict(list)
        for row in cross_rows:
            por_prof[row.professor_id].append({
                "evento_id":   row.evento_id,
                "evento_nome": row.nome_turma or f"Evento {row.evento_id}",
                "uc_nome":     row.uc_nome or "—",
                "num_aulas":   row.num_aulas,
                "data_inicio": row.data_inicio.isoformat() if row.data_inicio else None,
                "data_fim":    row.data_fim.isoformat() if row.data_fim else None,
            })

        for prof_id in prof_ids_alocados:
            prof = prof_map.get(prof_id)
            if not prof:
                continue
            carga_global.append({
                "professor_id":   prof_id,
                "professor_nome": prof.nome,
                "tipo":           prof.tipo,
                "outros_eventos": por_prof.get(prof_id, []),
                "total_aulas_outros_eventos": sum(
                    e["num_aulas"] for e in por_prof.get(prof_id, [])
                ),
                # Datas individuais para o calendário do relatório
                "datas_outros_eventos": datas_por_prof.get(prof_id, []),
            })

    return {
        "mudancas":         mudancas,
        "mantidos_count":   len(mantidos),
        "novos":            novos,
        "sem_professor":    sem_professor,
        "regencia_projecao": sorted(regencia_projecao, key=lambda x: abs(x["horas_delta"]), reverse=True),
        "carga_global":     carga_global,
        "resumo": {
            "total_ucs":     len(proposta),
            "com_professor": sum(1 for v in proposta.values() if v is not None),
            "sem_professor": len(sem_professor),
            "mudancas":      len(mudancas),
            "mantidos":      len(mantidos),
        }
    }


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

async def _checa_habilitacao_e_nivel(
    prof: Professor,
    uc: UnidadeCurricular,
    db: AsyncSession,
) -> tuple[bool, int]:
    """Retorna (habilitado, nivel_competencia)."""
    if uc.curso_id is not None:
        res = await db.execute(
            select(Atuacao).where(
                and_(
                    Atuacao.professor_id == prof.id,
                    Atuacao.curso_id == uc.curso_id,
                )
            )
        )
        atuacoes = res.scalars().all()
        uc_lower = uc.nome.lower()
        match = [
            a for a in atuacoes
            if uc_lower in a.disciplina.lower() or a.disciplina.lower() in uc_lower
        ]
        if not match:
            return False, 3
        return True, max(a.nivel_competencia for a in match)
    else:
        res = await db.execute(
            select(Atuacao).where(
                and_(
                    Atuacao.professor_id == prof.id,
                    Atuacao.disciplina.ilike(f"%{uc.nome[:30]}%"),
                )
            )
        )
        atuacoes = res.scalars().all()
        if not atuacoes:
            return False, 3
        return True, max(a.nivel_competencia for a in atuacoes)
