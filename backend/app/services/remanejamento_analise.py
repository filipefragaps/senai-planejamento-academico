"""
Otimizar regência — análise e simulação (não altera nenhum dado oficial).

Universo: todas as aulas ativas no período (todas as turmas/eventos), para que compromissos
fora do recorte também bloqueiem horários. Só UCs NÃO iniciadas, dentro do recorte e não
fixadas podem mudar; o resto entra no cálculo de ocupação e de regência.

Alterações possíveis:
  - docente de cada UC não iniciada (redistribuição entre UCs, turmas e eventos);
  - datas: reordenar UCs não iniciadas da mesma turma usando os MESMOS encontros já previstos
    (mesmos dias, horários e ambientes) — troca de posição entre duas UCs, respeitando
    pré-requisitos. A carga horária de cada UC nunca muda.

Restrições duras para toda atribuição nova: habilitação (UC cadastrada no docente), disponibilidade
cadastrada cobrindo todos os encontros, sem afastamento, sem choque com qualquer compromisso,
teto semanal do Mensalista (CH contratada − não regência), calendário e pré-requisitos.
Docente sem disponibilidade cadastrada não recebe UC nova (ausência de dado ≠ disponível).
Conflitos e excessos que JÁ existem são tolerados até o nível atual (nunca aumentam).
"""
from __future__ import annotations

import hashlib
import json
import math
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Optional

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.atuacao import Atuacao
from app.models.aula import Aula
from app.models.calendario import CalendarioAcademico
from app.models.curso import Curso
from app.models.disponibilidade import DisponibilidadeDetalhada
from app.models.evento import Evento
from app.models.nao_regencia import NrAfastamento, NrOutraAlocacao, NrVinculo
from app.models.professor import Professor
from app.models.unidade_curricular import UnidadeCurricular
from app.services.otimizacao_global_service import _norm_uc
from app.services.prerequisitos import mapa_prerequisitos, violacoes
from app.services.regencia import ALERTA_SUPERIOR, META_REGENCIA_MENSALISTA, _TIPOS_MENSALISTA

STATUS_INATIVOS = ("Cancelada", "Remarcada", "Substituída")
TIPOS_QUADRO = {"Mensalista", "Horista", "Inclusão em Folha"}
NAO_LETIVOS = {"feriado", "recesso", "ferias", "férias", "folga", "compensacao", "compensação", "sem aula"}
MAX_VARIANTES_EVENTO = 6
DIAS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"]

# Pesos do objetivo (inteiros para o CP-SAT)
P_DESVIO = 100_000      # desvio da meta normalizado pela base do docente (≈ 1.000 por ponto percentual)
P_TROCA_DOCENTE = 300   # cada UC que muda de docente
P_TROCA_DATAS = 600     # cada turma com UCs reordenadas
P_SEM_DOCENTE = 5_000_000
P_CONFLITO = 50_000     # cada ponto de choque que continua existindo
P_TIPO = {"Mensalista": 0, "Inclusão em Folha": 0, "Horista": 50}
P_TIPO_OUTROS = 400


def _min(t: time | None) -> int:
    return t.hour * 60 + t.minute if t else 0


def _hhmm(m: int) -> str:
    return f"{m // 60:02d}:{m % 60:02d}"


def _semanas_uteis(ini: date, fim: date) -> float:
    dias, d = 0, ini
    while d <= fim:
        if d.weekday() < 5:
            dias += 1
        d += timedelta(days=1)
    return max(1, dias) / 5


def _semana(d: date) -> tuple[int, int]:
    iso = d.isocalendar()
    return iso[0], iso[1]


def _segunda(d: date) -> date:
    return d - timedelta(days=d.weekday())


@dataclass
class Slot:
    aula_id: int
    data: date
    hi: int
    hf: int
    ambiente: str | None = None

    @property
    def minutos(self) -> int:
        return max(0, self.hf - self.hi)


@dataclass
class Grupo:
    key: tuple[int, int]
    evento: Evento
    uc: UnidadeCurricular
    aulas: list[Aula]
    prof_atual: int | None = None
    estado: str = "livre"            # livre | iniciada | concluida | fixa | fora_recorte
    motivo: str = ""
    slots: list[Slot] = field(default_factory=list)

    @property
    def ev_id(self) -> int:
        return self.key[0]

    @property
    def uc_id(self) -> int:
        return self.key[1]


def _resumo_datas(slots: list[Slot]) -> dict:
    if not slots:
        return {"inicio": None, "fim": None, "aulas": 0, "dias": "", "horario": "", "horas": 0}
    ss = sorted(slots, key=lambda s: (s.data, s.hi))
    dias = sorted({s.data.weekday() for s in ss})
    horarios = sorted({(s.hi, s.hf) for s in ss})
    return {
        "inicio": ss[0].data.isoformat(), "fim": ss[-1].data.isoformat(), "aulas": len(ss),
        "dias": "+".join(DIAS[d] for d in dias),
        "horario": ", ".join(f"{_hhmm(a)}–{_hhmm(b)}" for a, b in horarios[:3]),
        "horas": round(sum(s.minutos for s in ss) / 60, 1),
    }


# ── Carga do universo ─────────────────────────────────────────────────────────

@dataclass
class Universo:
    hoje: date
    ini: date
    fim: date
    grupos: dict[tuple[int, int], Grupo]
    eventos: dict[int, Evento]
    cursos: dict[int, Curso]
    profs: dict[int, Professor]
    aulas_periodo: list[Aula]                # todas as aulas ativas do período (todas as turmas) → regência
    aulas_todas: list[Aula]                  # período + até o fim das UCs alteráveis → compromissos/choques
    aulas_por_id: dict[int, Aula]
    habil: dict[int, dict[str, int]]         # prof → {uc normalizada: nível}
    disp: dict[int, list[tuple[int, int, int]]]       # prof → [(dia, ini, fim)] Disponível/Preferencial
    indisp: dict[int, list[tuple[int, int, int]]]
    afast: dict[int, list[tuple[date, date, str]]]
    nr_semana: dict[int, dict[tuple[int, int], float]]   # prof → semana → horas de não regência
    nr_itens: list[dict]
    nao_letivos: set[date]
    pre: dict[int, set[int]]


async def carregar_universo(db: AsyncSession, ini: date, fim: date, hoje: date, params: dict) -> Universo:
    res = await db.execute(select(Aula).where(and_(
        Aula.data >= ini, Aula.data <= fim, Aula.status.notin_(STATUS_INATIVOS))))
    aulas_periodo = list(res.scalars().all())
    chaves = {(a.evento_id, a.unidade_curricular_id) for a in aulas_periodo if a.unidade_curricular_id}
    ev_ids = {a.evento_id for a in aulas_periodo}

    eventos: dict[int, Evento] = {}
    if ev_ids:
        eventos = {e.id: e for e in (await db.execute(select(Evento).where(Evento.id.in_(ev_ids)))).scalars().all()}
    curso_ids = {e.curso_id for e in eventos.values() if e.curso_id}
    cursos = {c.id: c for c in (await db.execute(select(Curso).where(Curso.id.in_(curso_ids or {0})))).scalars().all()}

    # Todas as aulas (qualquer data) dos grupos com aula no período, para saber se a UC já começou
    aulas_grupo: dict[tuple[int, int], list[Aula]] = defaultdict(list)
    if chaves:
        uc_ids = {k[1] for k in chaves}
        res = await db.execute(select(Aula).where(and_(
            Aula.evento_id.in_(ev_ids), Aula.unidade_curricular_id.in_(uc_ids),
            Aula.status.notin_(STATUS_INATIVOS))))
        for a in res.scalars().all():
            k = (a.evento_id, a.unidade_curricular_id)
            if k in chaves:
                aulas_grupo[k].append(a)
    ucs = {}
    if chaves:
        ucs = {u.id: u for u in (await db.execute(select(UnidadeCurricular).where(
            UnidadeCurricular.id.in_({k[1] for k in chaves})))).scalars().all()}
        # pré-requisitos consideram todas as UCs dos cursos envolvidos
        cursos_uc = {u.curso_id for u in ucs.values()}
        todas_ucs = (await db.execute(select(UnidadeCurricular).where(
            UnidadeCurricular.curso_id.in_(cursos_uc)))).scalars().all()
        pre = mapa_prerequisitos(todas_ucs)
    else:
        pre = {}

    profs = {p.id: p for p in (await db.execute(select(Professor))).scalars().all()}

    # Horizonte de compromissos: até a última aula das UCs com aula no período
    horizonte = max([fim] + [a.data for aa in aulas_grupo.values() for a in aa])
    aulas_todas = list(aulas_periodo)
    if horizonte > fim:
        res = await db.execute(select(Aula).where(and_(
            Aula.data > fim, Aula.data <= horizonte, Aula.status.notin_(STATUS_INATIVOS))))
        aulas_todas += list(res.scalars().all())
    por_id = {a.id: a for a in aulas_todas}
    for aa in aulas_grupo.values():
        for a in aa:
            por_id.setdefault(a.id, a)

    habil: dict[int, dict[str, int]] = defaultdict(dict)
    for at in (await db.execute(select(Atuacao))).scalars().all():
        n = _norm_uc(at.disciplina)
        if n:
            habil[at.professor_id][n] = max(habil[at.professor_id].get(n, 0), at.nivel_competencia or 3)

    disp: dict[int, list] = defaultdict(list)
    indisp: dict[int, list] = defaultdict(list)
    for d in (await db.execute(select(DisponibilidadeDetalhada))).scalars().all():
        alvo = indisp if (d.tipo_disponibilidade or "").lower().startswith("indispon") else disp
        alvo[d.professor_id].append((d.dia_semana, _min(d.horario_inicio), _min(d.horario_fim)))

    afast: dict[int, list] = defaultdict(list)
    for a in (await db.execute(select(NrAfastamento).where(and_(
            NrAfastamento.data_fim >= ini, NrAfastamento.data_inicio <= horizonte)))).scalars().all():
        afast[a.professor_id].append((a.data_inicio, a.data_fim, a.tipo,
                                      _min(a.horario_inicio) if a.horario_inicio else None,
                                      _min(a.horario_fim) if a.horario_fim else None))

    # Não regência: vínculos oficiais (aprovada/encerrada) + outras alocações institucionais
    from app.services.nao_regencia import VINCULO_OFICIAL, fim_efetivo_vinculo, horas_semanais_em, vigente
    nr_semana: dict[int, dict] = defaultdict(lambda: defaultdict(float))
    nr_itens: list[dict] = []
    semanas = []
    d = _segunda(ini)
    while d <= horizonte:
        semanas.append(d)
        d += timedelta(days=7)
    vincs = (await db.execute(select(NrVinculo).options(
        selectinload(NrVinculo.periodos), selectinload(NrVinculo.projeto)).where(
        NrVinculo.situacao.in_(list(VINCULO_OFICIAL))))).scalars().all()
    for v in vincs:
        fim_v = fim_efetivo_vinculo(v)
        usado = False
        for seg in semanas:
            if vigente(v.data_inicio, fim_v, seg) or vigente(v.data_inicio, fim_v, seg + timedelta(days=4)):
                h = horas_semanais_em(v, max(seg, v.data_inicio))
                if h:
                    nr_semana[v.professor_id][_semana(seg)] += h
                    usado = True
        if usado:
            nr_itens.append({"professor_id": v.professor_id, "descricao": v.projeto.nome if v.projeto else "Projeto",
                             "horas_semanais": v.horas_semanais, "inicio": v.data_inicio.isoformat(),
                             "fim": fim_v.isoformat() if fim_v else None, "origem": "Projeto de não regência"})
    for o in (await db.execute(select(NrOutraAlocacao))).scalars().all():
        usado = False
        for seg in semanas:
            if vigente(o.data_inicio, o.data_fim, seg) or vigente(o.data_inicio, o.data_fim, seg + timedelta(days=4)):
                nr_semana[o.professor_id][_semana(seg)] += o.horas_semanais
                usado = True
        if usado:
            nr_itens.append({"professor_id": o.professor_id, "descricao": o.descricao, "horas_semanais": o.horas_semanais,
                             "inicio": o.data_inicio.isoformat(), "fim": o.data_fim.isoformat() if o.data_fim else None,
                             "origem": "Outra alocação institucional"})

    res_cal = await db.execute(select(CalendarioAcademico).where(and_(
        CalendarioAcademico.data >= ini, CalendarioAcademico.data <= fim + timedelta(days=400))))
    nao_letivos = {c.data for c in res_cal.scalars().all()
                   if c.letivo is False or (c.tipo or "").lower() in NAO_LETIVOS}

    # ── Classificação dos grupos (evento, UC) ──
    fixos = {(int(f["evento_id"]), int(f["uc_id"])) for f in params.get("fixos") or []}
    f_cursos = set(params.get("curso_ids") or [])
    f_eventos = set(params.get("evento_ids") or [])
    f_profs = set(params.get("professor_ids") or [])
    manual = params.get("respeitar_ajustes_manuais", True)

    grupos: dict[tuple[int, int], Grupo] = {}
    for k, aulas in aulas_grupo.items():
        ev, uc = eventos.get(k[0]), ucs.get(k[1])
        if not ev or not uc:
            continue
        aulas.sort(key=lambda a: (a.data, a.horario_inicio))
        futuras = [a for a in aulas if a.data >= hoje and a.status != "Realizada"]
        profs_fut = [a.professor_id for a in futuras if a.professor_id]
        g = Grupo(key=k, evento=ev, uc=uc, aulas=aulas,
                  prof_atual=max(set(profs_fut), key=profs_fut.count) if profs_fut else None,
                  slots=[Slot(a.id, a.data, _min(a.horario_inicio), _min(a.horario_fim), a.ambiente or a.sala)
                         for a in aulas])
        if not futuras:
            g.estado, g.motivo = "concluida", "UC concluída"
        elif any(a.data < hoje or a.status == "Realizada" for a in aulas):
            g.estado, g.motivo = "iniciada", "UC em andamento"
        elif k in fixos:
            g.estado, g.motivo = "fixa", "Marcada como fixa pelo usuário"
        elif manual and any(a.alterada_manualmente for a in aulas):
            g.estado, g.motivo = "fixa", "Possui ajuste manual registrado"
        elif any(a.professor2_id for a in aulas):
            g.estado, g.motivo = "fixa", "Turma dividida (dois docentes)"
        elif len(set(profs_fut)) > 1:
            g.estado, g.motivo = "fixa", "Aulas com mais de um docente"
        elif (f_eventos and k[0] not in f_eventos) or (f_cursos and ev.curso_id not in f_cursos) or \
                (f_profs and g.prof_atual is not None and g.prof_atual not in f_profs):
            g.estado, g.motivo = "fora_recorte", "Fora do recorte escolhido"
        grupos[k] = g

    return Universo(hoje=hoje, ini=ini, fim=fim, grupos=grupos, eventos=eventos, cursos=cursos, profs=profs,
                    aulas_periodo=aulas_periodo, aulas_todas=aulas_todas, aulas_por_id=por_id, habil=habil, disp=disp, indisp=indisp, afast=afast,
                    nr_semana=nr_semana, nr_itens=nr_itens, nao_letivos=nao_letivos, pre=pre)


# ── Regras de elegibilidade ───────────────────────────────────────────────────

def _cobre(janelas: list[tuple[int, int, int]], s: Slot) -> bool:
    return any(d == s.data.weekday() and a <= s.hi and b >= s.hf for d, a, b in janelas)


def _sobrepoe(janelas: list[tuple[int, int, int]], s: Slot) -> bool:
    return any(d == s.data.weekday() and a < s.hf and s.hi < b for d, a, b in janelas)


def _afastado(u: Universo, pid: int, s: "Slot") -> bool:
    """Indisponível no encontro: dia inteiro, ou faixa de horário que se sobrepõe ao encontro."""
    return any(a <= s.data <= b and (hi is None or hf is None or (hi < s.hf and s.hi < hf))
               for a, b, _t, hi, hf in u.afast.get(pid, []))


def motivo_inelegivel(u: Universo, pid: int, uc: UnidadeCurricular, slots: list[Slot], params: dict,
                      atual: bool = False) -> str | None:
    """None = pode assumir. `atual`: docente que já tem a UC e só muda de datas (habilitação/recorte já valem)."""
    p = u.profs.get(pid)
    if not p or not p.ativo:
        return "inativo"
    if not atual:
        if p.tipo not in TIPOS_QUADRO and not params.get("incluir_rpa_pj"):
            return "RPA/PJ fora da otimização"
        f_profs = set(params.get("professor_ids") or [])
        if f_profs and pid not in f_profs:
            return "fora do recorte de docentes"
        if _norm_uc(uc.nome) not in u.habil.get(pid, {}):
            return "sem habilitação para a UC"
    if not u.disp.get(pid):
        return "sem disponibilidade cadastrada"
    for s in slots:
        if not _cobre(u.disp[pid], s) or _sobrepoe(u.indisp.get(pid, []), s):
            return "fora da disponibilidade cadastrada"
        if _afastado(u, pid, s):
            return "afastado no período"
    return None


# ── Variantes de datas (reordenar UCs da mesma turma nos mesmos encontros) ────

def variantes_evento(u: Universo, ev_id: int, livres: list[Grupo]) -> list[dict[tuple[int, int], list[Slot]]]:
    """Variante 0 = atual. As demais trocam a posição de duas UCs não iniciadas."""
    original = {g.key: list(g.slots) for g in livres}
    vars_ = [original]
    if len(livres) < 2:
        return vars_
    todos = sorted((s.data, s.hi, g.key) for g in livres for s in g.slots)
    pos = defaultdict(list)
    for i, (_, _, k) in enumerate(todos):
        pos[k].append(i)
    sequencial = all(p == list(range(p[0], p[0] + len(p))) for p in pos.values())
    ordem = sorted(livres, key=lambda g: (g.slots[0].data, g.slots[0].hi))

    # Datas das UCs da turma que não mudam (iniciadas/fixas) para checar pré-requisitos
    datas_fixas = {g.uc_id: [s.data for s in g.slots] for g in u.grupos.values()
                   if g.ev_id == ev_id and g.key not in original}

    def ok_pre(v: dict) -> bool:
        datas = dict(datas_fixas)
        datas.update({k[1]: [s.data for s in ss] for k, ss in v.items()})
        pre = {d: rs & set(datas) for d, rs in u.pre.items() if d in datas}
        return not violacoes(datas, pre)

    pares = []
    if sequencial:
        pares = [(ordem[i], ordem[i + 1]) for i in range(len(ordem) - 1)]
    else:
        for i, a in enumerate(ordem):
            for b in ordem[i + 1:]:
                if len(a.slots) == len(b.slots):
                    pares.append((a, b))
    for a, b in pares:
        if len(vars_) > MAX_VARIANTES_EVENTO:
            break
        v = dict(original)
        if sequencial:
            uniao = sorted(a.slots + b.slots, key=lambda s: (s.data, s.hi))
            v[b.key] = uniao[:len(b.slots)]
            v[a.key] = uniao[len(b.slots):]
        else:
            v[a.key], v[b.key] = list(b.slots), list(a.slots)
        if ok_pre(v):
            vars_.append(v)
    return vars_


# ── Modelo ────────────────────────────────────────────────────────────────────

def _intervalos_fixos(u: Universo, alteraveis: set[tuple[int, int]]) -> dict[int, dict[date, list[tuple[int, int, int]]]]:
    """prof → data → [(ini, fim, aula_id)] de tudo que NÃO é variável (inclui outras turmas)."""
    out: dict[int, dict[date, list]] = defaultdict(lambda: defaultdict(list))
    for a in u.aulas_todas:
        if (a.evento_id, a.unidade_curricular_id) in alteraveis:
            continue
        for pid in {a.professor_id, a.professor2_id} - {None}:
            out[pid][a.data].append((_min(a.horario_inicio), _min(a.horario_fim), a.id))
    return out


def _minutos_unicos(itens: list[tuple[date, int, int]]) -> int:
    """Mesma regra da regência: o mesmo slot (data, início, fim) em turmas juntas conta uma vez."""
    return sum(b - a for d, a, b in set(itens))


async def simular(db: AsyncSession, params: dict, hoje: Optional[date] = None) -> dict:
    from ortools.sat.python import cp_model

    hoje = hoje or date.today()
    ini = date.fromisoformat(params["periodo_inicio"]) if params.get("periodo_inicio") else hoje
    fim = date.fromisoformat(params["periodo_fim"]) if params.get("periodo_fim") else ini + timedelta(days=182)
    if fim < ini:
        raise ValueError("O fim do período é anterior ao início.")
    ini_alteravel = max(ini, hoje)
    u = await carregar_universo(db, ini, fim, hoje, params)

    livres = [g for g in u.grupos.values() if g.estado == "livre"]
    alteraveis = {g.key for g in livres}
    travas = {(int(t["evento_id"]), int(t["uc_id"])): int(t["professor_id"]) for t in params.get("travas") or []}
    datas_fixas_ev = {int(e) for e in params.get("eventos_datas_fixas") or []}

    # Variantes por evento
    por_evento: dict[int, list[Grupo]] = defaultdict(list)
    for g in livres:
        por_evento[g.ev_id].append(g)
    variantes: dict[int, list[dict]] = {}
    for ev_id, gs in por_evento.items():
        if params.get("permitir_datas", True) and ev_id not in datas_fixas_ev:
            variantes[ev_id] = variantes_evento(u, ev_id, gs)
        else:
            variantes[ev_id] = [{g.key: list(g.slots) for g in gs}]

    fixos_prof = _intervalos_fixos(u, alteraveis)
    m = cp_model.CpModel()
    v_var: dict[tuple[int, int], object] = {}
    for ev_id, vs in variantes.items():
        if len(vs) > 1:
            lits = [m.NewBoolVar(f"v_{ev_id}_{k}") for k in range(len(vs))]
            m.AddExactlyOne(lits)
            for k, lit in enumerate(lits):
                v_var[(ev_id, k)] = lit

    z: dict[tuple, object] = {}             # (grupo, prof, variante) → bool
    sem: dict[tuple, object] = {}           # (grupo, variante) → bool (fica sem docente)
    candidatos_rel: dict[tuple[int, int], list[dict]] = {}
    pendencias: list[dict] = []
    trava_ok_0: dict[tuple[int, int], bool] = {}
    por_gk: dict[tuple, list] = {}
    for g in livres:
        vs = variantes[g.ev_id]
        cands_total: dict[int, str | None] = {}
        nome_norm = _norm_uc(g.uc.nome)
        habilitados = [pid for pid in u.profs if pid != g.prof_atual and nome_norm in u.habil.get(pid, {})]
        for k, v in enumerate(vs):
            slots = v[g.key]
            mesmas_datas = sorted(s.aula_id for s in slots) == sorted(s.aula_id for s in g.slots)

            def pode(pid: int) -> str | None:
                if pid == g.prof_atual:
                    return None if mesmas_datas else motivo_inelegivel(u, pid, g.uc, slots, params, atual=True)
                return motivo_inelegivel(u, pid, g.uc, slots, params)

            permitidos = []
            trava = travas.get(g.key)
            trava_ok = trava is not None and pode(trava) is None if k == 0 else trava_ok_0.get(g.key, False)
            if k == 0 and trava is not None:
                trava_ok_0[g.key] = trava_ok
                if not trava_ok:
                    pendencias.append({"tipo": "trava_invalida", "bloqueante": False,
                                       "texto": f"{g.uc.nome} ({g.evento.nome_turma}): o docente escolhido não pode "
                                                f"assumir ({pode(trava)}); mantido o cálculo automático."})
            motivos = {pid: motivo_inelegivel(u, pid, g.uc, slots, params) for pid in habilitados}
            if k == 0:  # docentes habilitados e o que os impede (para o relatório e ajustes manuais)
                cands_total.update(motivos)
            if trava_ok:
                if pode(trava) is None:
                    permitidos.append(trava)
            else:
                if g.prof_atual is not None and pode(g.prof_atual) is None:
                    permitidos.append(g.prof_atual)
                permitidos.extend(pid for pid, mot in motivos.items() if mot is None)
            por_gk[(g.key, k)] = []
            for pid in permitidos:
                lit = m.NewBoolVar(f"z_{g.ev_id}_{g.uc_id}_{pid}_{k}")
                z[(g.key, pid, k)] = lit
                por_gk[(g.key, k)].append(lit)
            if g.prof_atual is None and not trava_ok:
                sem[(g.key, k)] = m.NewBoolVar(f"sem_{g.ev_id}_{g.uc_id}_{k}")
                por_gk[(g.key, k)].append(sem[(g.key, k)])
        candidatos_rel[g.key] = [{"professor_id": pid, "nome": u.profs[pid].nome, "tipo": u.profs[pid].tipo,
                                  "impedimento": mot} for pid, mot in sorted(cands_total.items(), key=lambda kv: (kv[1] is not None, u.profs[kv[0]].nome))]
        for k in range(len(vs)):
            soma = por_gk[(g.key, k)]
            alvo = v_var.get((g.ev_id, k))
            if alvo is None:
                m.Add(sum(soma) == 1)
            else:
                m.Add(sum(soma) == alvo)
        if g.prof_atual is None and not any(len(por_gk[(g.key, k)]) > ((g.key, k) in sem) for k in range(len(vs))):
            pendencias.append({"tipo": "sem_docente", "bloqueante": False,
                               "texto": f"{g.uc.nome} ({g.evento.nome_turma}) está sem docente e não há docente "
                                        "habilitado com disponibilidade cadastrada e livre."})

    # ── Ocupação: nenhum choque novo (choques já existentes não podem aumentar) ──
    ocup: dict[tuple[int, date], list[tuple[int, int, object, bool]]] = defaultdict(list)
    for (gk, pid, k), lit in z.items():
        g = u.grupos[gk]
        for s in variantes[g.ev_id][k][gk]:
            ocup[(pid, s.data)].append((s.hi, s.hf, lit, pid == g.prof_atual and k == 0))
    excesso_lits = []
    for (pid, d), itens in ocup.items():
        fixos = fixos_prof.get(pid, {}).get(d, [])
        pontos = sorted({a for a, _, _, _ in itens} | {a for a, _, _ in fixos})
        for t in pontos:
            cobre = [(lit, atual) for a, b, lit, atual in itens if a <= t < b]
            if not cobre:
                continue
            n_fixo = sum(1 for a, b, _ in fixos if a <= t < b)
            atual_total = n_fixo + sum(1 for _, atual in cobre if atual)
            cap = max(1, atual_total)
            soma = sum(lit for lit, _ in cobre)
            m.Add(soma + n_fixo <= cap)
            if cap > 1:
                ex = m.NewIntVar(0, cap, f"ex_{pid}_{d.toordinal()}_{t}")
                m.Add(ex >= soma + n_fixo - 1)
                excesso_lits.append(ex)

    # ── Teto semanal do Mensalista: regência + não regência ≤ CH contratada ──
    min_semana_fixo: dict[int, dict] = defaultdict(lambda: defaultdict(list))
    for pid, por_data in fixos_prof.items():
        for d, itens in por_data.items():
            for a, b, _ in itens:
                min_semana_fixo[pid][_semana(d)].append((d, a, b))
    termos_semana: dict[tuple[int, tuple], list] = defaultdict(list)
    atual_semana: dict[tuple[int, tuple], int] = defaultdict(int)
    for (gk, pid, k), lit in z.items():
        g = u.grupos[gk]
        p = u.profs[pid]
        if p.tipo not in _TIPOS_MENSALISTA:
            continue
        por_sem = defaultdict(int)
        for s in variantes[g.ev_id][k][gk]:
            por_sem[_semana(s.data)] += s.minutos
        for w, mins in por_sem.items():
            termos_semana[(pid, w)].append(mins * lit)
            if pid == g.prof_atual and k == 0:
                atual_semana[(pid, w)] += mins
    for (pid, w), termos in termos_semana.items():
        p = u.profs[pid]
        fixo = _minutos_unicos(min_semana_fixo[pid][w])
        nr = round(u.nr_semana.get(pid, {}).get(w, 0) * 60)
        cap = round((p.horas_contratadas or 0) * 60)
        limite = max(cap, fixo + nr + atual_semana[(pid, w)])
        m.Add(sum(termos) + fixo + nr <= limite)

    # ── Objetivo: aproximar da meta, sem sobrecarga, com poucas mudanças ──
    semanas_periodo = _semanas_uteis(ini, fim)
    fixo_periodo: dict[int, list] = defaultdict(list)
    for pid, por_data in fixos_prof.items():
        for d, itens in por_data.items():
            if ini <= d <= fim:
                fixo_periodo[pid].extend((d, a, b) for a, b, _ in itens)
    termos_h: dict[int, list] = defaultdict(list)
    for (gk, pid, k), lit in z.items():
        g = u.grupos[gk]
        mins = sum(s.minutos for s in variantes[g.ev_id][k][gk] if ini <= s.data <= fim)
        if mins:
            termos_h[pid].append(mins * lit)
    obj = []
    envolvidos = {pid for (_, pid, _) in z} | {g.prof_atual for g in livres if g.prof_atual}
    for pid in envolvidos:
        p = u.profs[pid]
        if p.tipo not in TIPOS_QUADRO:
            continue
        base = (p.horas_contratadas or 0) * 60 * semanas_periodo
        if base <= 0:
            continue
        h = _minutos_unicos(fixo_periodo[pid]) + sum(termos_h[pid])
        peso = max(1, round(P_DESVIO / base))
        alvo = base * (META_REGENCIA_MENSALISTA if p.tipo in _TIPOS_MENSALISTA else 1.0)
        dvar = m.NewIntVar(0, int(base * 3) + 1, f"def_{pid}")
        m.Add(dvar >= round(alvo) - h)
        obj.append(peso * dvar)
        if p.tipo in _TIPOS_MENSALISTA:
            evar = m.NewIntVar(0, int(base * 3) + 1, f"exc_{pid}")
            m.Add(evar >= h - round(base * ALERTA_SUPERIOR))
            obj.append(peso * evar)
    for (gk, pid, k), lit in z.items():
        g = u.grupos[gk]
        if pid != g.prof_atual:
            p = u.profs[pid]
            nivel = u.habil.get(pid, {}).get(_norm_uc(g.uc.nome), 3)
            obj.append((P_TROCA_DOCENTE + P_TIPO.get(p.tipo, P_TIPO_OUTROS) + (5 - nivel) * 20) * lit)
    for (ev_id, k), lit in v_var.items():
        if k > 0:
            obj.append(P_TROCA_DATAS * lit)
    for (gk, k), lit in sem.items():
        obj.append(P_SEM_DOCENTE * lit)
    obj.extend(P_CONFLITO * ex for ex in excesso_lits)
    m.Minimize(sum(obj))

    # Dica: o planejamento atual (sempre viável)
    for (gk, pid, k), lit in z.items():
        m.AddHint(lit, 1 if (pid == u.grupos[gk].prof_atual and k == 0) else 0)
    for (ev_id, k), lit in v_var.items():
        m.AddHint(lit, 1 if k == 0 else 0)
    for (gk, k), lit in sem.items():
        m.AddHint(lit, 1 if k == 0 else 0)

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = float(params.get("tempo_limite", 60))
    solver.parameters.num_workers = 8
    solver.parameters.random_seed = 7
    status = solver.Solve(m)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        raise ValueError("O otimizador não encontrou solução viável no tempo limite.")
    status_nome = "ótima" if status == cp_model.OPTIMAL else "viável (melhor encontrada no tempo limite)"

    # ── Solução ──
    escolha_var = {ev_id: 0 for ev_id in variantes}
    for (ev_id, k), lit in v_var.items():
        if solver.Value(lit):
            escolha_var[ev_id] = k
    novo: dict[tuple[int, int], dict] = {}
    for g in livres:
        k = escolha_var[g.ev_id]
        pid = next((p for (gk, p, kk), lit in z.items() if gk == g.key and kk == k and solver.Value(lit)), None)
        novo[g.key] = {"prof": pid, "slots": variantes[g.ev_id][k][g.key], "variante": k}

    return montar_relatorio(u, params, novo, candidatos_rel, pendencias, status_nome, ini_alteravel)


# ── Plano depois × antes ──────────────────────────────────────────────────────

def _plano(u: Universo, novo: dict | None) -> list[tuple]:
    """Lista (aula_id, evento_id, uc_id, prof_id, data, hi, hf) de todas as aulas do período."""
    slot_novo: dict[int, tuple[int, int, int | None]] = {}
    if novo:
        for gk, n in novo.items():
            for s in n["slots"]:
                slot_novo[s.aula_id] = (gk[0], gk[1], n["prof"])
    out = []
    for a in u.aulas_todas:
        if a.id in slot_novo:
            ev, uc, pid = slot_novo[a.id]
            out.append((a.id, ev, uc, pid, a.data, _min(a.horario_inicio), _min(a.horario_fim), a.professor2_id))
        else:
            out.append((a.id, a.evento_id, a.unidade_curricular_id, a.professor_id, a.data,
                        _min(a.horario_inicio), _min(a.horario_fim), a.professor2_id))
    return out


def _conflitos(plano: list[tuple]) -> list[tuple]:
    """Choques: mesmo docente, mesma data, horários sobrepostos em aulas diferentes
    (slot idêntico em outra turma = turmas juntas, não conta)."""
    por: dict[tuple[int, date], list] = defaultdict(list)
    for aid, ev, uc, pid, d, hi, hf, p2 in plano:
        for p in {pid, p2} - {None}:
            por[(p, d)].append((hi, hf, aid, ev, uc))
    out = []
    for (p, d), itens in por.items():
        itens.sort()
        for i, a in enumerate(itens):
            for b in itens[i + 1:]:
                if b[0] >= a[1]:
                    break
                if (a[0], a[1]) == (b[0], b[1]) and a[3] != b[3]:
                    continue
                out.append((p, d, a, b))
    return out


def montar_relatorio(u: Universo, params: dict, novo: dict, candidatos_rel: dict, pendencias: list,
                     status_solver: str, ini_alteravel: date) -> dict:
    nome_p = lambda pid: u.profs[pid].nome if pid in u.profs else None  # noqa: E731
    antes = _plano(u, None)
    depois = _plano(u, novo)
    semanas = _semanas_uteis(u.ini, u.fim)

    # ── Alterações ──
    alteracoes = []
    plano_aulas = []
    for gk, n in novo.items():
        g = u.grupos[gk]
        mudou_prof = n["prof"] != g.prof_atual
        mudou_datas = sorted(s.aula_id for s in n["slots"]) != sorted(s.aula_id for s in g.slots)
        if not (mudou_prof or mudou_datas):
            continue
        p_novo = u.profs.get(n["prof"]) if n["prof"] else None
        ganho = ""
        alteracoes.append({
            "id": f"{gk[0]}-{gk[1]}",
            "tipo": "docente e datas" if mudou_prof and mudou_datas else ("docente" if mudou_prof else "datas"),
            "evento_id": gk[0], "turma": g.evento.nome_turma,
            "curso": (u.cursos.get(g.evento.curso_id).nome if g.evento.curso_id in u.cursos else g.evento.disciplina),
            "uc_id": gk[1], "uc": g.uc.nome, "carga_horaria": g.uc.carga_horaria or 0,
            "prof_atual": {"id": g.prof_atual, "nome": nome_p(g.prof_atual),
                           "tipo": u.profs[g.prof_atual].tipo if g.prof_atual in u.profs else None},
            "prof_novo": {"id": n["prof"], "nome": p_novo.nome if p_novo else None, "tipo": p_novo.tipo if p_novo else None},
            "antes": _resumo_datas(g.slots), "depois": _resumo_datas(n["slots"]),
            "candidatos": candidatos_rel.get(gk, []),
            "justificativa": ganho,
        })
        tipo_novo = p_novo.tipo if p_novo else None
        for s in n["slots"]:
            a = u.aulas_por_id[s.aula_id]
            plano_aulas.append({"aula_id": s.aula_id, "antes": {
                "unidade_curricular_id": a.unidade_curricular_id, "professor_id": a.professor_id,
                "tipo_contrato": a.tipo_contrato, "etapa": a.etapa, "evento_id": a.evento_id,
                "data": a.data.isoformat(), "horario_inicio": str(a.horario_inicio)[:5],
                "horario_fim": str(a.horario_fim)[:5], "status": a.status}, "depois": {
                "unidade_curricular_id": gk[1], "professor_id": n["prof"], "tipo_contrato": tipo_novo,
                "etapa": g.uc.modulo_etapa}})

    # ── Docentes: horas no período (mesma base antes e depois) ──
    def horas_por_prof(plano):
        itens: dict[int, list] = defaultdict(list)
        for aid, ev, uc, pid, d, hi, hf, p2 in plano:
            if u.ini <= d <= u.fim:
                for p in {pid, p2} - {None}:
                    itens[p].append((d, hi, hf))
        return itens

    h_antes, h_depois = horas_por_prof(antes), horas_por_prof(depois)
    afetados = {a["prof_atual"]["id"] for a in alteracoes if a["prof_atual"]["id"]} | \
               {a["prof_novo"]["id"] for a in alteracoes if a["prof_novo"]["id"]}
    docentes = []
    for pid in sorted(set(h_antes) | set(h_depois) | afetados):
        p = u.profs.get(pid)
        if not p or p.tipo not in TIPOS_QUADRO:
            continue
        base = (p.horas_contratadas or 0) * semanas
        ha = _minutos_unicos(h_antes.get(pid, [])) / 60
        hd = _minutos_unicos(h_depois.get(pid, [])) / 60
        mensal = defaultdict(lambda: [0.0, 0.0])
        for d, a, b in set(h_antes.get(pid, [])):
            mensal[d.strftime("%Y-%m")][0] += (b - a) / 60
        for d, a, b in set(h_depois.get(pid, [])):
            mensal[d.strftime("%Y-%m")][1] += (b - a) / 60
        mensal_ = {k: [round(v[0], 1), round(v[1], 1)] for k, v in sorted(mensal.items())}
        mensalista = p.tipo in _TIPOS_MENSALISTA
        meta = META_REGENCIA_MENSALISTA * 100 if mensalista else 100.0
        pa = ha / base * 100 if base else 0
        pd = hd / base * 100 if base else 0
        if not mensalista:
            pa, pd = min(pa, 100), min(pd, 100)
        situacao = ("acima do limite" if mensalista and pd > ALERTA_SUPERIOR * 100 else
                    "abaixo da meta" if pd < meta else "na meta")
        nr_med = (sum(u.nr_semana.get(pid, {}).values()) / max(1, len(u.nr_semana.get(pid, {})))) if u.nr_semana.get(pid) else 0
        docentes.append({
            "professor_id": pid, "nome": p.nome, "tipo": p.tipo, "horas_contratadas": p.horas_contratadas,
            "horas_base": round(base, 1), "horas_antes": round(ha, 1), "horas_depois": round(hd, 1),
            "pct_antes": round(pa, 1), "pct_depois": round(pd, 1), "variacao_pp": round(pd - pa, 1),
            "meta_pct": meta, "distancia_antes": round(pa - meta, 1), "distancia_depois": round(pd - meta, 1),
            "situacao_depois": situacao, "alterado": pid in afetados, "mensal": mensal_,
            "nr_semanal_media": round(nr_med, 1),
            "afastamentos": [{"inicio": a.isoformat(), "fim": b.isoformat(), "tipo": t} for a, b, t, *_ in u.afast.get(pid, [])],
            "sem_disponibilidade_cadastrada": not u.disp.get(pid),
        })
    docentes.sort(key=lambda d: (not d["alterado"], d["nome"]))

    # ── Conflitos antes × depois ──
    c_antes, c_depois = _conflitos(antes), _conflitos(depois)
    chave_c = lambda c: (c[0], c[1], tuple(sorted((c[2][2], c[3][2]))))  # noqa: E731
    ka, kd = {chave_c(c) for c in c_antes}, {chave_c(c) for c in c_depois}

    def desc_c(c):
        p, d, a, b = c
        ga, gb = u.grupos.get((a[3], a[4])), u.grupos.get((b[3], b[4]))
        return {"professor": nome_p(p), "data": d.isoformat(), "horario": f"{_hhmm(a[0])}–{_hhmm(a[1])}",
                "a": f"{u.eventos[a[3]].nome_turma} · {ga.uc.nome if ga else 'aula'}" if a[3] in u.eventos else "aula",
                "b": f"{u.eventos[b[3]].nome_turma} · {gb.uc.nome if gb else 'aula'}" if b[3] in u.eventos else "aula"}
    resolvidos = [desc_c(c) for c in c_antes if chave_c(c) not in kd]
    novos = [desc_c(c) for c in c_depois if chave_c(c) not in ka]
    remanescentes = [desc_c(c) for c in c_depois if chave_c(c) in ka]

    # ── Turmas afetadas: planejamento completo antes × depois ──
    ev_afetados = {a["evento_id"] for a in alteracoes}
    turmas = []
    for ev_id in sorted({g.ev_id for g in u.grupos.values()}):
        ev = u.eventos[ev_id]
        gs = sorted((g for g in u.grupos.values() if g.ev_id == ev_id), key=lambda g: (g.slots[0].data, g.slots[0].hi))
        linhas = []
        for g in gs:
            n = novo.get(g.key)
            linhas.append({
                "uc_id": g.uc_id, "uc": g.uc.nome, "estado": g.estado, "motivo": g.motivo,
                "carga_horaria": g.uc.carga_horaria or 0,
                "prof_antes": nome_p(g.prof_atual), "prof_depois": nome_p(n["prof"]) if n else nome_p(g.prof_atual),
                "antes": _resumo_datas(g.slots), "depois": _resumo_datas(n["slots"] if n else g.slots),
            })
        fim_antes = max((s.data for g in gs for s in g.slots), default=None)
        fim_depois = max((s.data for g in gs for s in (novo[g.key]["slots"] if g.key in novo else g.slots)), default=None)
        turmas.append({
            "evento_id": ev_id, "turma": ev.nome_turma,
            "curso": u.cursos[ev.curso_id].nome if ev.curso_id in u.cursos else ev.disciplina,
            "afetada": ev_id in ev_afetados, "ucs": linhas,
            "conclusao_antes": fim_antes.isoformat() if fim_antes else None,
            "conclusao_depois": fim_depois.isoformat() if fim_depois else None,
        })

    preservadas = [{"evento_id": g.ev_id, "turma": g.evento.nome_turma, "uc": g.uc.nome, "motivo": g.motivo,
                    "docente": nome_p(g.prof_atual)}
                   for g in u.grupos.values() if g.estado != "livre"]

    # ── Calendário comparativo (turmas e docentes afetados) ──
    uc_nome = {g.uc_id: g.uc.nome for g in u.grupos.values()}

    def entradas(plano, filtro):
        return sorted(
            [d.isoformat(), _hhmm(hi), _hhmm(hf), uc_nome.get(uc, "Aula"), nome_p(pid) or "—",
             u.eventos[ev].nome_turma if ev in u.eventos else ""]
            for aid, ev, uc, pid, d, hi, hf, p2 in plano if filtro(ev, pid, p2) and u.ini <= d <= u.fim)
    cal_turmas = {str(ev): {"antes": entradas(antes, lambda e, p, p2, ev=ev: e == ev),
                            "depois": entradas(depois, lambda e, p, p2, ev=ev: e == ev)} for ev in ev_afetados}
    cal_docentes = {str(pid): {"antes": entradas(antes, lambda e, p, p2, pid=pid: pid in (p, p2)),
                               "depois": entradas(depois, lambda e, p, p2, pid=pid: pid in (p, p2))} for pid in afetados}

    # ── Pendências, ressalvas e bloqueios ──
    pend = list(pendencias)
    sem_disp = sorted(u.profs[pid].nome for pid in u.profs
                      if u.profs[pid].ativo and u.profs[pid].tipo in TIPOS_QUADRO and not u.disp.get(pid)
                      and pid in {x for x in u.habil})
    if sem_disp:
        pend.append({"tipo": "sem_disponibilidade", "bloqueante": False,
                     "texto": f"{len(sem_disp)} docente(s) habilitado(s) sem disponibilidade cadastrada não receberam "
                              "UCs novas (ausência de dado não é tratada como disponibilidade): " + ", ".join(sem_disp[:15])
                              + ("…" if len(sem_disp) > 15 else "")})
    nl = sorted({s.data for g in u.grupos.values() if g.estado == "livre" for s in g.slots if s.data in u.nao_letivos})
    if nl:
        pend.append({"tipo": "nao_letivo", "bloqueante": False,
                     "texto": f"Há aulas já gravadas em {len(nl)} dia(s) não letivo(s) do calendário "
                              f"({', '.join(d.strftime('%d/%m/%Y') for d in nl[:6])}); revise no cronograma."})
    for gk, n in novo.items():
        g = u.grupos[gk]
        if n["prof"] and n["prof"] == g.prof_atual and _norm_uc(g.uc.nome) not in u.habil.get(n["prof"], {}):
            pend.append({"tipo": "habilitacao_existente", "bloqueante": False,
                         "texto": f"{g.uc.nome} ({g.evento.nome_turma}): o docente atual {nome_p(n['prof'])} não tem "
                                  "a UC cadastrada; mantido por não haver alternativa melhor."})
    if remanescentes:
        pend.append({"tipo": "conflitos_existentes", "bloqueante": False,
                     "texto": f"{len(remanescentes)} choque(s) de horário que já existiam continuam sem solução."})
    bloqueios = []
    if novos:
        bloqueios.append(f"A proposta criaria {len(novos)} choque(s) de horário novo(s).")
    if not alteracoes:
        bloqueios.append("Nenhuma alteração foi proposta — o planejamento atual já é o melhor encontrado dentro das regras.")
    limitacoes = [
        "Datas: só reordena UCs não iniciadas da mesma turma dentro dos encontros já previstos (mesmos dias, "
        "horários e ambientes); a turma não é estendida nem antecipada e nenhuma carga horária é alterada.",
        "Salas, laboratórios e equipamentos: cada encontro mantém o ambiente já reservado; o sistema não tem "
        "cadastro de requisito de ambiente por UC.",
        "Deslocamento entre locais, intervalo mínimo e limite de jornada diária: não há regra cadastrada no "
        "sistema, portanto não foram verificados.",
        "UCs iniciadas, concluídas, com ajuste manual, com turma dividida ou com mais de um docente não são alteradas.",
    ]
    ressalvas = [limitacoes[2]]
    validacao = "bloqueada" if bloqueios else ("ressalvas" if ressalvas or any(not p["bloqueante"] for p in pend) else "validada")

    na_meta = lambda campo: sum(1 for d in docentes if d["tipo"] in _TIPOS_MENSALISTA and  # noqa: E731
                                META_REGENCIA_MENSALISTA * 100 <= d[campo] <= ALERTA_SUPERIOR * 100)
    abaixo = [d["nome"] for d in docentes if d["situacao_depois"] == "abaixo da meta"]
    acima = [d["nome"] for d in docentes if d["situacao_depois"] == "acima do limite"]
    for a in alteracoes:
        partes = []
        for chave, rotulo in (("prof_atual", "sai"), ("prof_novo", "assume")):
            pid = a[chave]["id"]
            dd = next((d for d in docentes if d["professor_id"] == pid), None)
            if dd:
                partes.append(f"{dd['nome']} ({rotulo}): {dd['pct_antes']}% → {dd['pct_depois']}% (meta {dd['meta_pct']:.0f}%)")
        if a["tipo"] != "docente":
            partes.append("UC reordenada na turma para liberar o docente nos encontros sem choque")
        a["justificativa"] = "; ".join(partes) or "Ajuste de sequência"

    resultado = {
        "criterios": {
            "periodo": {"inicio": u.ini.isoformat(), "fim": u.fim.isoformat(), "semanas_uteis": round(semanas, 1),
                        "alteravel_a_partir_de": ini_alteravel.isoformat()},
            "regencia": "Horas de aula no período ÷ (CH contratada semanal × semanas úteis). Mesmo slot em turmas "
                        "juntas conta uma vez. Meta Mensalista 70% (alerta acima de 90%); Horista: 100% da CH mínima.",
            "teto_semanal": "Mensalista: aulas + não regência da semana ≤ CH contratada (excessos atuais não podem aumentar).",
            "solver": f"OR-Tools CP-SAT — solução {status_solver}",
            "parametros": {k: params.get(k) for k in ("curso_ids", "evento_ids", "professor_ids", "permitir_datas",
                                                       "incluir_rpa_pj", "respeitar_ajustes_manuais")},
        },
        "resumo": {
            "turmas": len({g.ev_id for g in u.grupos.values()}),
            "ucs_analisadas": len(u.grupos),
            "ucs_alteraveis": sum(1 for g in u.grupos.values() if g.estado == "livre"),
            "ucs_preservadas": len(preservadas),
            "alteracoes": len(alteracoes),
            "trocas_docente": sum(1 for a in alteracoes if a["tipo"] != "datas"),
            "reordenacoes": sum(1 for a in alteracoes if a["tipo"] != "docente"),
            "turmas_afetadas": len(ev_afetados),
            "docentes_afetados": len(afetados),
            "mensalistas_na_meta_antes": na_meta("pct_antes"),
            "mensalistas_na_meta_depois": na_meta("pct_depois"),
            "conflitos_antes": len(c_antes), "conflitos_depois": len(c_depois),
            "horas_movimentadas": round(sum(a["antes"]["horas"] for a in alteracoes if a["tipo"] != "datas"), 1),
            "abaixo_da_meta_depois": abaixo, "acima_do_limite_depois": acima,
        },
        "validacao": {"status": validacao, "bloqueios": bloqueios, "ressalvas": ressalvas},
        "alteracoes": alteracoes,
        "docentes": docentes,
        "turmas": turmas,
        "preservadas": preservadas,
        "nao_regencia": [dict(i, professor=nome_p(i["professor_id"])) for i in u.nr_itens
                         if i["professor_id"] in {d["professor_id"] for d in docentes}],
        "conflitos": {"resolvidos": resolvidos[:200], "novos": novos[:200], "remanescentes": remanescentes[:200]},
        "pendencias": pend,
        "limitacoes": limitacoes,
        "sem_alteracao": {
            "docentes": sorted(d["nome"] for d in docentes if not d["alterado"]),
            "turmas": sorted(t["turma"] for t in turmas if not t["afetada"]),
        },
        "calendario": {"turmas": cal_turmas, "docentes": cal_docentes},
    }
    return {"resultado": resultado, "plano_aulas": plano_aulas, "validacao": validacao,
            "professores_envolvidos": sorted(afetados)}


# ── Versão dos dados (para detectar alterações entre simulação e aplicação) ───

async def hash_dados(db: AsyncSession, plano_aulas: list[dict], prof_ids: list[int], ini: date, fim: date) -> str:
    ids = [p["aula_id"] for p in plano_aulas]
    conds = []
    if ids:
        conds.append(Aula.id.in_(ids))
    if prof_ids:
        conds.append(and_(or_(Aula.professor_id.in_(prof_ids), Aula.professor2_id.in_(prof_ids)),
                          Aula.data >= ini, Aula.data <= fim))
    linhas = []
    if conds:
        res = await db.execute(select(Aula).where(or_(*conds)))
        for a in res.scalars().all():
            linhas.append([a.id, a.evento_id, a.unidade_curricular_id, a.professor_id, a.professor2_id,
                           a.data.isoformat(), str(a.horario_inicio), str(a.horario_fim), a.status, a.ambiente])
    if prof_ids:
        res = await db.execute(select(NrAfastamento).where(NrAfastamento.professor_id.in_(prof_ids)))
        for x in res.scalars().all():
            linhas.append(["af", x.id, x.professor_id, x.data_inicio.isoformat(), x.data_fim.isoformat(),
                           str(x.horario_inicio), str(x.horario_fim)])
    linhas.sort(key=lambda l: json.dumps(l, default=str))
    return hashlib.sha256(json.dumps(linhas, default=str).encode()).hexdigest()


def hash_proposta(proposta_id: int, versao: int, plano_aulas: list[dict]) -> str:
    base = json.dumps({"id": proposta_id, "versao": versao,
                       "plano": sorted(plano_aulas, key=lambda p: p["aula_id"])}, sort_keys=True, default=str)
    return hashlib.sha256(base.encode()).hexdigest()
