"""Resumo do Dashboard: KPIs, pendências que pedem ação, semana, regência por coordenação e turmas.

Reaproveita os mesmos cálculos das outras telas (regência, indisponibilidades, resolução de salas)
para que os números do Dashboard batam com as páginas de detalhe.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.ambiente import Ambiente
from app.models.aula import Aula
from app.models.coordenacao import Coordenacao
from app.models.diario import DiarioAula
from app.models.evento import Evento
from app.models.professor import Professor
from app.services import indisponibilidade as indisp
from app.services.regencia import calcular_regencia_todos

# Mesmo conjunto do filtro padrão "Quadro" da página de Regência
TIPOS_QUADRO = {"Mensalista", "Horista", "Inclusão em Folha"}
STATUS_FORA = {"Cancelada", "Substituída", "Remarcada"}
EVENTO_VIVO = ("Planejado", "Ativo")
JANELA_DIAS = 14
LIMITE_ITENS = 8
_DIAS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"]


TIPOS_SO_QUADRO = {"Mensalista", "Horista"}


def _norm_nome(t: str | None) -> str:
    import unicodedata
    t = unicodedata.normalize("NFKD", t or "").encode("ascii", "ignore").decode()
    return " ".join(t.upper().split())


def _br(d: date) -> str:
    return d.strftime("%d/%m")


def _hm(t) -> str:
    return t.strftime("%H:%M") if t else ""


def _sobrepoe(a, b) -> bool:
    return a.horario_inicio < b.horario_fim and b.horario_inicio < a.horario_fim


def periodo(tipo: str, hoje: date) -> tuple[date, date, date, date]:
    """(início, fim, início anterior, fim anterior) da semana ou do mês corrente."""
    if tipo == "mes":
        ini = hoje.replace(day=1)
        prox = (ini + timedelta(days=32)).replace(day=1)
        fim = prox - timedelta(days=1)
        fim_ant = ini - timedelta(days=1)
        return ini, fim, fim_ant.replace(day=1), fim_ant
    ini = hoje - timedelta(days=hoje.weekday())
    return ini, ini + timedelta(days=6), ini - timedelta(days=7), ini - timedelta(days=1)


def _media(rows: list[dict]) -> float | None:
    return round(sum(r["percentual_regencia"] for r in rows) / len(rows), 1) if rows else None


async def montar_resumo(
    db: AsyncSession,
    tipo_periodo: str = "semana",
    coordenacao_id: int | None = None,
    excluidos: set[int] | None = None,
    hoje: date | None = None,
) -> dict:
    hoje = hoje or date.today()
    excluidos = excluidos or set()
    ini, fim, ini_ant, fim_ant = periodo(tipo_periodo, hoje)
    jan_fim = hoje + timedelta(days=JANELA_DIAS - 1)

    profs = {p.id: p for p in (await db.execute(select(Professor))).scalars().all()}
    coords = (await db.execute(
        select(Coordenacao).where(Coordenacao.ativo == True).order_by(Coordenacao.ordem, Coordenacao.nome)  # noqa: E712
    )).scalars().all()

    def na_coord(pid: int | None) -> bool:
        if coordenacao_id is None:
            return True
        p = profs.get(pid) if pid else None
        return bool(p) and p.coordenacao_id == coordenacao_id

    def nome(pid: int | None) -> str:
        p = profs.get(pid) if pid else None
        return p.nome if p else "—"

    # ── Regência (mesmas regras da página de Regência) ───────────────────────
    # Coordenações do Superior: só docentes do quadro (Mensalista/Horista), sem Inclusão em Folha
    # e sem coordenadores de curso.
    coord_superior = {c.id for c in coords if _norm_nome(c.nome).startswith("SUPERIOR")}

    def conta(r: dict) -> bool:
        if r["tipo"] not in TIPOS_QUADRO or r["professor_id"] in excluidos:
            return False
        p = profs.get(r["professor_id"])
        if p and p.coordenacao_id in coord_superior:
            return r["tipo"] in TIPOS_SO_QUADRO and not p.coordenador
        return True

    def quadro(rows: list[dict]) -> list[dict]:
        return [r for r in rows if conta(r)]

    reg_atual = quadro(await calcular_regencia_todos(db, ini, fim))
    reg_ant = quadro(await calcular_regencia_todos(db, ini_ant, fim_ant))
    reg_atual_f = [r for r in reg_atual if na_coord(r["professor_id"])]
    reg_ant_f = [r for r in reg_ant if na_coord(r["professor_id"])]

    por_coord = []
    for c in coords:
        rows = [r for r in reg_atual if r.get("coordenacao_id") == c.id]
        por_coord.append({"id": c.id, "nome": c.nome, "media": _media(rows), "n": len(rows)})
    ids_coord = {c.id for c in coords}
    sem = [r for r in reg_atual if r.get("coordenacao_id") not in ids_coord]
    if sem and coords:
        por_coord.append({"id": None, "nome": "Sem coordenação", "media": _media(sem), "n": len(sem)})

    def resumo_prof(r: dict) -> dict:
        return {"professor_id": r["professor_id"], "nome": r["nome"], "tipo": r["tipo"],
                "percentual": round(r["percentual_regencia"], 1), "status": r["status"],
                "horas_contratadas": r.get("horas_contratadas")}

    abaixo = sorted((r for r in reg_atual_f if r["status"] in ("Critico", "Alerta")),
                    key=lambda r: r["percentual_regencia"])
    acima = sorted((r for r in reg_atual_f if r["status"] == "Sobrecarga"),
                   key=lambda r: -r["percentual_regencia"])
    contagem = defaultdict(int)
    for r in reg_atual_f:
        contagem[r["status"]] += 1

    # ── Aulas do período e da janela de 14 dias ─────────────────────────────
    def aulas_q(a: date, b: date):
        return (
            select(Aula, Evento.nome_turma)
            .join(Evento, Aula.evento_id == Evento.id)
            .where(Aula.data >= a, Aula.data <= b, Aula.status.notin_(STATUS_FORA),
                   Evento.status.in_(EVENTO_VIVO + ("Concluído",)))
        )

    aulas_periodo = [a for a, _ in (await db.execute(aulas_q(ini, fim))).all()]
    prox_ini = fim + timedelta(days=1)
    prox_fim = prox_ini + (fim - ini)
    n_prox = (await db.execute(
        select(func.count(Aula.id)).where(Aula.data >= prox_ini, Aula.data <= prox_fim,
                                          Aula.status.notin_(STATUS_FORA))
    )).scalar() or 0

    janela = (await db.execute(
        aulas_q(hoje, jan_fim).where(Evento.status.in_(EVENTO_VIVO)).order_by(Aula.data, Aula.horario_inicio)
    )).all()
    turma_de = {a.id: t for a, t in janela}
    aulas_jan = [a for a, _ in janela]

    def item_aula(a: Aula, texto: str) -> dict:
        return {"texto": texto, "detalhe": f"{turma_de.get(a.id, '')} · {_br(a.data)} {_hm(a.horario_inicio)}–{_hm(a.horario_fim)}",
                "data": a.data.isoformat(), "evento_id": a.evento_id}

    # Aulas sem docente
    sem_docente = [a for a in aulas_jan if not a.professor_id]

    # Choques de docente (mesmo professor, mesma data, horários sobrepostos; ignora aulas agrupadas)
    por_prof_dia: dict[tuple[int, date], list[Aula]] = defaultdict(list)
    for a in aulas_jan:
        for pid in {a.professor_id, a.professor2_id} - {None}:
            por_prof_dia[(pid, a.data)].append(a)
    choques_doc = []
    for (pid, _d), lst in por_prof_dia.items():
        if not na_coord(pid):
            continue
        for i, x in enumerate(lst):
            for y in lst[i + 1:]:
                if x.grupo_aula_id and x.grupo_aula_id == y.grupo_aula_id:
                    continue
                if _sobrepoe(x, y):
                    choques_doc.append((pid, x, y))

    # Choques de ambiente (só ambientes cadastrados)
    from app.api.v1.ambientes import resolvedor_salas, turno_canonico
    ambientes = (await db.execute(select(Ambiente).where(Ambiente.ativo == True))).scalars().all()  # noqa: E712
    resolver = resolvedor_salas(ambientes)
    canon = {a.sigla or a.nome for a in ambientes}

    def salas_da(a: Aula) -> set[str]:
        out = set()
        for raw in (a.ambiente or a.sala, a.ambiente2):
            if raw:
                r = resolver(raw)
                if r in canon:
                    out.add(r)
        return out

    por_sala_dia: dict[tuple[str, date], list[Aula]] = defaultdict(list)
    for a in aulas_jan:
        for s in salas_da(a):
            por_sala_dia[(s, a.data)].append(a)
    choques_amb = []
    for (sala, _d), lst in por_sala_dia.items():
        for i, x in enumerate(lst):
            for y in lst[i + 1:]:
                if x.evento_id == y.evento_id or (x.grupo_aula_id and x.grupo_aula_id == y.grupo_aula_id):
                    continue
                if _sobrepoe(x, y):
                    choques_amb.append((sala, x, y))

    # Aulas em datas de indisponibilidade
    pids_jan = {pid for a in aulas_jan for pid in (a.professor_id, a.professor2_id) if pid}
    ind_jan = await indisp.carregar(db, pids_jan, hoje, jan_fim) if pids_jan else {}
    em_indisp = []
    for a in aulas_jan:
        for pid in (a.professor_id, a.professor2_id):
            if pid and na_coord(pid):
                c = indisp.conflito(ind_jan.get(pid), a.data, a.horario_inicio, a.horario_fim)
                if c:
                    em_indisp.append((pid, a, c))

    # Eventos que começam em até 30 dias sem nenhuma aula planejada
    eventos_vivos = (await db.execute(select(Evento).where(Evento.status.in_(EVENTO_VIVO)))).scalars().all()
    n_aulas_ev = dict((await db.execute(
        select(Aula.evento_id, func.count(Aula.id)).where(Aula.status.notin_(STATUS_FORA)).group_by(Aula.evento_id)
    )).all())
    ultima_aula = dict((await db.execute(
        select(Aula.evento_id, func.max(Aula.data)).where(Aula.status.notin_(STATUS_FORA)).group_by(Aula.evento_id)
    )).all())
    lim30 = hoje + timedelta(days=30)
    sem_plan = sorted((e for e in eventos_vivos if hoje <= e.data_inicio <= lim30 and not n_aulas_ev.get(e.id)),
                      key=lambda e: e.data_inicio)

    # Diários pendentes: aulas passadas (até 30 dias) sem diário, só até a data do último diário importado
    diarios_pend: list[Aula] = []
    ultimo_diario = (await db.execute(select(func.max(DiarioAula.data)))).scalar()
    if ultimo_diario:
        d_ini = hoje - timedelta(days=30)
        d_fim = min(hoje - timedelta(days=1), ultimo_diario)
        if d_fim >= d_ini:
            rows = (await db.execute(
                aulas_q(d_ini, d_fim)
                .where(Aula.professor_id.isnot(None),
                       ~select(DiarioAula.id).where(DiarioAula.aula_id == Aula.id).exists())
                .order_by(Aula.data.desc())
            )).all()
            for a, t in rows:
                if na_coord(a.professor_id):
                    turma_de[a.id] = t
                    diarios_pend.append(a)

    atencao = [
        {"chave": "sem_docente", "titulo": "Aulas sem docente", "severidade": "alta",
         "quantidade": len(sem_docente), "link": "/eventos",
         "itens": [item_aula(a, "Sem docente") for a in sem_docente[:LIMITE_ITENS]]},
        {"chave": "choque_docente", "titulo": "Choques de docente", "severidade": "alta",
         "quantidade": len(choques_doc), "link": "/eventos",
         "itens": [item_aula(x, f"{nome(pid)} também em {turma_de.get(y.id, '')} ({_hm(y.horario_inicio)})")
                   for pid, x, y in choques_doc[:LIMITE_ITENS]]},
        {"chave": "choque_ambiente", "titulo": "Choques de ambiente", "severidade": "media",
         "quantidade": len(choques_amb), "link": "/ambientes",
         "itens": [item_aula(x, f"{sala} também com {turma_de.get(y.id, '')} ({_hm(y.horario_inicio)})")
                   for sala, x, y in choques_amb[:LIMITE_ITENS]]},
        {"chave": "indisponibilidade", "titulo": "Aulas em datas de indisponibilidade", "severidade": "alta",
         "quantidade": len(em_indisp), "link": "/professores",
         "itens": [item_aula(a, f"{nome(pid)} · {c.tipo}") for pid, a, c in em_indisp[:LIMITE_ITENS]]},
        {"chave": "sem_planejamento", "titulo": "Eventos começando sem planejamento", "severidade": "media",
         "quantidade": len(sem_plan), "link": "/eventos",
         "itens": [{"texto": e.nome_turma, "detalhe": f"Início em {_br(e.data_inicio)} · {(e.data_inicio - hoje).days} dia(s)",
                    "data": e.data_inicio.isoformat(), "evento_id": e.id} for e in sem_plan[:LIMITE_ITENS]]},
        {"chave": "diarios", "titulo": "Diários pendentes", "severidade": "baixa",
         "quantidade": len(diarios_pend), "link": "/regencia",
         "itens": [item_aula(a, nome(a.professor_id)) for a in diarios_pend[:LIMITE_ITENS]]},
    ]

    # ── Quem está fora (hoje e nesta semana) ─────────────────────────────────
    sem_ini = hoje - timedelta(days=hoje.weekday())
    sem_fim = sem_ini + timedelta(days=6)
    ind_sem = await indisp.carregar(db, None, sem_ini, sem_fim)
    fora_semana, fora_hoje = [], set()
    for pid, lst in ind_sem.items():
        if not na_coord(pid) or pid not in profs or not profs[pid].ativo:
            continue
        for x in lst:
            if x.inicio <= hoje <= x.fim:
                fora_hoje.add(pid)
            horario = None if x.dia_inteiro else f"{x.h_ini // 60:02d}:{x.h_ini % 60:02d}–{x.h_fim // 60:02d}:{x.h_fim % 60:02d}"
            fora_semana.append({"professor_id": pid, "nome": nome(pid), "tipo": x.tipo,
                                "inicio": x.inicio.isoformat(), "fim": x.fim.isoformat(), "horario": horario,
                                "hoje": x.inicio <= hoje <= x.fim})
    fora_semana.sort(key=lambda f: (not f["hoje"], f["inicio"], f["nome"]))

    # ── Semana: aulas por dia e ocupação de salas por turno ──────────────────
    aulas_sem = [a for a, _ in (await db.execute(aulas_q(sem_ini, sem_fim))).all()]
    dias = []
    ocup: dict[tuple[date, str], set[str]] = defaultdict(set)
    for a in aulas_sem:
        for s in salas_da(a):
            ocup[(a.data, turno_canonico(a.turno, a.horario_inicio))].add(s)
    for i in range(6):
        d = sem_ini + timedelta(days=i)
        do_dia = [a for a in aulas_sem if a.data == d]
        dias.append({"data": d.isoformat(), "dia": _DIAS[i], "aulas": len(do_dia),
                     "sem_docente": sum(1 for a in do_dia if not a.professor_id), "hoje": d == hoje})
    total_salas = len(canon)
    pico, media_ocup = None, None
    if total_salas and ocup:
        taxas = {k: len(v) / total_salas * 100 for k, v in ocup.items()}
        (pd, pt), pv = max(taxas.items(), key=lambda kv: kv[1])
        pico = {"dia": _DIAS[pd.weekday()], "turno": pt, "pct": round(pv), "salas": len(ocup[(pd, pt)])}
        media_ocup = round(sum(taxas.values()) / len(taxas))

    # ── Turmas ───────────────────────────────────────────────────────────────
    def ev_resumo(e: Evento, extra: str) -> dict:
        return {"evento_id": e.id, "nome": e.nome_turma, "detalhe": extra,
                "data_inicio": e.data_inicio.isoformat(), "data_fim": e.data_fim.isoformat()}

    inicios = sorted((e for e in eventos_vivos if hoje <= e.data_inicio <= lim30), key=lambda e: e.data_inicio)
    terminos = sorted((e for e in eventos_vivos if hoje <= e.data_fim <= lim30), key=lambda e: e.data_fim)
    atrasadas = sorted(
        (e for e in eventos_vivos if ultima_aula.get(e.id) and ultima_aula[e.id] > e.data_fim),
        key=lambda e: (ultima_aula[e.id] - e.data_fim).days, reverse=True,
    )

    ocorridas = [a for a in aulas_periodo if a.data <= hoje]
    return {
        "periodo": {"tipo": tipo_periodo, "inicio": ini.isoformat(), "fim": fim.isoformat(),
                    "inicio_anterior": ini_ant.isoformat(), "fim_anterior": fim_ant.isoformat()},
        "kpis": {
            "regencia_media": _media(reg_atual_f),
            "regencia_anterior": _media(reg_ant_f),
            "regencia_n": len(reg_atual_f),
            "aulas_previstas": len(aulas_periodo),
            "aulas_ocorridas": len(ocorridas),
            "aulas_proximo_periodo": n_prox,
            "docentes_fora_hoje": len(fora_hoje),
            "aulas_sem_docente": len(sem_docente),
            "janela_dias": JANELA_DIAS,
        },
        "atencao": atencao,
        "semana": {"inicio": sem_ini.isoformat(), "dias": dias, "fora": fora_semana,
                   "salas_total": total_salas, "ocupacao_media": media_ocup, "pico": pico},
        "regencia": {
            "por_coordenacao": por_coord,
            "contagem": dict(contagem),
            "abaixo": [resumo_prof(r) for r in abaixo[:5]],
            "acima": [resumo_prof(r) for r in acima[:5]],
            "n_abaixo": len(abaixo),
            "n_acima": len(acima),
        },
        "turmas": {
            "inicios": [ev_resumo(e, f"Começa {_br(e.data_inicio)}" + ("" if n_aulas_ev.get(e.id) else " · sem planejamento"))
                        for e in inicios[:LIMITE_ITENS]],
            "terminos": [ev_resumo(e, f"Termina {_br(e.data_fim)}") for e in terminos[:LIMITE_ITENS]],
            "atrasadas": [ev_resumo(e, f"Última aula {_br(ultima_aula[e.id])} · fim previsto {_br(e.data_fim)} "
                                       f"(+{(ultima_aula[e.id] - e.data_fim).days} dias)") for e in atrasadas[:LIMITE_ITENS]],
            "n_inicios": len(inicios), "n_terminos": len(terminos), "n_atrasadas": len(atrasadas),
        },
        "coordenacoes": [{"id": c.id, "nome": c.nome} for c in coords],
    }
