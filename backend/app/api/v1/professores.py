from datetime import date
from pydantic import BaseModel
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, delete as sa_delete
from sqlalchemy.orm import selectinload
from app.database import get_db
from app.models.professor import Professor
from app.models.aula import Aula
from app.models.atuacao import Atuacao
from app.models.disponibilidade import DisponibilidadeDetalhada
from app.schemas.professor import (
    ProfessorCreate, ProfessorUpdate, ProfessorOut, ProfessorComDetalhes, RegenciaInfo
)
from app.services.regencia import calcular_regencia_professor, calcular_regencia_todos
from app.core.deps import get_current_user, require_admin

router = APIRouter(prefix="/professores", tags=["Professores"])


def _ids_excluidos(excluir: str | None) -> set[int]:
    """Converte "3,7,12" em {3, 7, 12}, ignorando valores inválidos."""
    if not isinstance(excluir, str):  # chamada direta como função: o padrão chega como Query(None)
        return set()
    return {int(x) for x in excluir.split(",") if x.strip().isdigit()}


@router.get("/", response_model=list[ProfessorOut])
async def listar_professores(
    ativo: bool | None = None,
    tipo: str | None = None,
    coordenador: bool | None = None,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    query = select(Professor)
    if ativo is not None:
        query = query.where(Professor.ativo == ativo)
    if coordenador is not None:
        query = query.where(Professor.coordenador == coordenador)
    if tipo:
        query = query.where(Professor.tipo == tipo)
    result = await db.execute(query.order_by(Professor.nome))
    return result.scalars().all()


@router.get("/coordenadores")
async def listar_coordenadores(
    incluir_ofertas: bool = True,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Coordenadores para as listas de seleção.

    Professores ativos marcados como coordenador (`cadastrado: true`) e, com `incluir_ofertas`,
    os nomes já usados nas ofertas que ainda não têm cadastro (`cadastrado: false`) — assim
    nenhum coordenador em uso some da lista enquanto não for cadastrado em Professores.
    """
    import unicodedata
    from app.models.oferta import OfertaCurso

    def norm(s: str) -> str:
        s = unicodedata.normalize("NFD", s or "")
        return " ".join("".join(c for c in s if unicodedata.category(c) != "Mn").upper().split())

    res = await db.execute(
        select(Professor.id, Professor.nome, Professor.area)
        .where(Professor.coordenador == True, Professor.ativo == True)  # noqa: E712
        .order_by(Professor.nome)
    )
    lista = [{"id": i, "nome": n, "area": a, "cadastrado": True} for i, n, a in res.all()]
    if incluir_ofertas:
        conhecidos = {norm(c["nome"]) for c in lista}
        from app.main import _COORDENADORES_LEGADO  # lista que ficava fixa nas telas de oferta

        usados = (await db.execute(
            select(OfertaCurso.coordenador).where(OfertaCurso.coordenador != None).distinct()  # noqa: E711
        )).scalars().all()
        candidatos = {u.strip() for u in [*usados, *_COORDENADORES_LEGADO] if u and u.strip()}
        for nome in sorted(candidatos, key=str.casefold):
            if norm(nome) not in conhecidos:
                conhecidos.add(norm(nome))
                lista.append({"id": None, "nome": nome, "area": None, "cadastrado": False})
    return sorted(lista, key=lambda c: c["nome"].casefold())


@router.post("/", response_model=ProfessorOut, status_code=201)
async def criar_professor(
    data: ProfessorCreate,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    if data.cpf:
        result = await db.execute(select(Professor).where(Professor.cpf == data.cpf))
        if result.scalar_one_or_none():
            raise HTTPException(status_code=400, detail="CPF já cadastrado")

    professor = Professor(**data.model_dump())
    db.add(professor)
    await db.commit()
    await db.refresh(professor)
    return professor


@router.get("/ocupacao")
async def ocupacao_professores(
    data_inicio: str,
    data_fim: str,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Grade de ocupação semanal por professor."""
    from datetime import date as _date
    from app.models.aula import Aula
    from app.models.evento import Evento
    from app.models.unidade_curricular import UnidadeCurricular
    from sqlalchemy import and_ as _and_, func as _func, or_ as _or_

    try:
        d_ini = _date.fromisoformat(data_inicio)
        d_fim = _date.fromisoformat(data_fim)
    except ValueError:
        raise HTTPException(status_code=422, detail="Datas inválidas — use YYYY-MM-DD")

    sala_col = _func.coalesce(
        _func.nullif(Aula.ambiente, ""),
        _func.nullif(Aula.sala, ""),
        _func.nullif(Evento.sala, ""),
    ).label("sala_efetiva")

    # professor_id efetivo: aula tem prioridade sobre evento
    prof_id_col = _func.coalesce(Aula.professor_id, Evento.professor_id).label("prof_id")

    res = await db.execute(
        select(
            prof_id_col,
            Aula.data,
            Aula.turno,
            Aula.horario_inicio,
            Aula.horario_fim,
            Evento.nome_turma,
            Evento.id.label("evento_id"),
            UnidadeCurricular.nome.label("uc_nome"),
            sala_col,
        )
        .select_from(Aula)
        .outerjoin(Evento, Aula.evento_id == Evento.id)
        .outerjoin(UnidadeCurricular, Aula.unidade_curricular_id == UnidadeCurricular.id)
        .where(
            _and_(
                Aula.data >= d_ini,
                Aula.data <= d_fim,
                Aula.status != "Cancelada",
                Aula.professor_id.isnot(None),
            )
        )
        .order_by(prof_id_col, Aula.data, Aula.horario_inicio)
    )
    rows = res.fetchall()

    # Carrega nomes dos professores em lote
    unique_ids = {r.prof_id for r in rows if r.prof_id is not None}
    profs_res = await db.execute(
        select(Professor).where(Professor.id.in_(list(unique_ids)))
    )
    profs_names: dict[int, str] = {p.id: p.nome for p in profs_res.scalars().all()}

    def _turno(h) -> str:
        if h is None:
            return "Manhã"
        return "Noite" if h.hour >= 18 else ("Tarde" if h.hour >= 12 else "Manhã")

    profs_ids: list[int] = []
    profs_seen: set[int] = set()
    ocupacoes: list[dict] = []
    for r in rows:
        pid = r.prof_id
        if pid is None or pid not in profs_names:
            continue
        if pid not in profs_seen:
            profs_ids.append(pid)
            profs_seen.add(pid)
        from app.api.v1.ambientes import turno_canonico
        turno = turno_canonico(r.turno, r.horario_inicio)  # planilhas gravam MATUTINO, NOTURNO...
        ocupacoes.append({
            "professor_id": pid,
            "professor_nome": profs_names[pid],
            "data": r.data.isoformat() if r.data else None,
            "turno": turno,
            "horario_inicio": str(r.horario_inicio)[:5] if r.horario_inicio else None,
            "horario_fim": str(r.horario_fim)[:5] if r.horario_fim else None,
            "evento_nome": r.nome_turma,
            "evento_id": r.evento_id,
            "uc_nome": r.uc_nome,
            "sala": r.sala_efetiva,
        })

    # Indisponibilidades em datas específicas (férias, viagem...) — um item por professor e dia
    from datetime import timedelta as _td
    from app.services import indisponibilidade as indisp_svc
    indisponibilidades: list[dict] = []
    ind = await indisp_svc.carregar(db, None, d_ini, d_fim)
    if ind:
        extra = (await db.execute(
            select(Professor).where(Professor.id.in_(list(ind)), Professor.ativo == True)  # noqa: E712
        )).scalars().all()
        for p in extra:
            profs_names.setdefault(p.id, p.nome)
            if p.id not in profs_seen:
                profs_ids.append(p.id)
                profs_seen.add(p.id)
        for pid, lista in ind.items():
            if pid not in profs_names:
                continue
            for x in lista:
                d = max(x.inicio, d_ini)
                while d <= min(x.fim, d_fim):
                    indisponibilidades.append({
                        "professor_id": pid, "data": d.isoformat(), "tipo": x.tipo,
                        "horario_inicio": f"{x.h_ini // 60:02d}:{x.h_ini % 60:02d}" if not x.dia_inteiro else None,
                        "horario_fim": f"{x.h_fim // 60:02d}:{x.h_fim % 60:02d}" if not x.dia_inteiro else None,
                        "observacao": x.observacao,
                    })
                    d += _td(days=1)

    # Ordena por nome de professor para exibição
    profs_ids.sort(key=lambda pid: profs_names.get(pid, ""))
    professores_lista = [{"id": pid, "nome": profs_names[pid]} for pid in profs_ids]
    return {"professores": professores_lista, "ocupacoes": ocupacoes, "indisponibilidades": indisponibilidades}


@router.get("/regencia", response_model=list[dict])
async def listar_regencias(
    data_inicio: date | None = None,
    data_fim: date | None = None,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    return await calcular_regencia_todos(db, data_inicio, data_fim)


@router.get("/regencia-mensal")
async def regencia_mensal_geral(
    data_inicio: date = Query(...),
    data_fim: date = Query(...),
    modalidade: str | None = Query(None),
    area: str | None = Query(None),
    apenas_realizadas: bool = Query(False),
    excluir: str | None = Query(None, description="IDs de professores fora da média, separados por vírgula"),
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Média de regência por mês para todos os professores do quadro."""
    import calendar as cal_mod
    from datetime import date as _date
    from app.services.regencia import _semanas_uteis, _horas_aula
    from collections import defaultdict

    hoje = _date.today()

    # Meses do período — descarta meses inteiramente no futuro, limita o mês atual a hoje
    meses = []
    y, m = data_inicio.year, data_inicio.month
    while (y, m) <= (data_fim.year, data_fim.month):
        last = cal_mod.monthrange(y, m)[1]
        m_ini = max(date(y, m, 1), data_inicio)
        m_fim = min(date(y, m, last), data_fim, hoje)
        if m_ini > hoje:
            m = m + 1 if m < 12 else 1
            if m == 1:
                y += 1
            continue
        meses.append((f"{y}-{str(m).zfill(2)}", m_ini, m_fim))
        m = m + 1 if m < 12 else 1
        if m == 1:
            y += 1

    # Professores ativos
    profs_result = await db.execute(
        select(Professor).where(Professor.ativo == True)
    )
    profs = {p.id: p for p in profs_result.scalars().all()}

    # Filtro por modalidade(s) — aceita comma-separated, ex: "FIC,Habilitação Técnica"
    if modalidade:
        mods = [m.strip() for m in modalidade.split(",") if m.strip()]
        at_result = await db.execute(
            select(Atuacao.professor_id).where(Atuacao.modalidade.in_(mods)).distinct()
        )
        ids_modalidade = set(at_result.scalars().all())
        profs = {pid: p for pid, p in profs.items() if pid in ids_modalidade}

    # Filtro por área
    if area:
        profs = {pid: p for pid, p in profs.items() if p.area == area}

    # Professores retirados da média na tela de Regência
    ids_fora = _ids_excluidos(excluir)
    profs = {pid: p for pid, p in profs.items() if pid not in ids_fora}

    # Aulas do período (uma só query)
    statuses = ["Realizada"] if apenas_realizadas else ["Realizada", "Agendada"]
    aulas_result = await db.execute(
        select(Aula).where(
            Aula.status.in_(statuses),
            Aula.data >= data_inicio,
            Aula.data <= data_fim,
            Aula.professor_id.isnot(None),
        )
    )
    aulas = aulas_result.scalars().all()

    # Agrupa horas por (professor_id, mes) — deduplica slots simultâneos
    slots_vistos: dict[tuple, set] = defaultdict(set)
    horas_por: dict[tuple, float] = defaultdict(float)
    for a in aulas:
        if a.professor_id not in profs:
            continue
        mes_key = f"{a.data.year}-{str(a.data.month).zfill(2)}"
        slot = (a.data, a.horario_inicio, a.horario_fim)
        pk = (a.professor_id, mes_key)
        if slot not in slots_vistos[pk]:
            slots_vistos[pk].add(slot)
            horas_por[pk] += _horas_aula(a)

    QUADRO = {"Mensalista", "Horista"}
    resultado = []
    for mes_key, m_ini, m_fim in meses:
        semanas = _semanas_uteis(m_ini, m_fim)
        percentuais = []
        for prof_id, prof in profs.items():
            if prof.tipo not in QUADRO or not (prof.horas_contratadas or 0):
                continue
            horas_min = horas_por.get((prof_id, mes_key), 0.0)
            horas_periodo = prof.horas_contratadas * semanas
            perc = min(100.0, horas_min / horas_periodo * 100) if horas_periodo > 0 else 0.0
            percentuais.append(perc)
        resultado.append({
            "mes": mes_key,
            "media_percentual": round(sum(percentuais) / len(percentuais), 1) if percentuais else 0.0,
            "n_professores": len(percentuais),
        })

    return resultado


@router.get("/regencia-mensal-real")
async def regencia_mensal_real(
    data_inicio: date = Query(...),
    data_fim: date = Query(...),
    modalidade: str | None = Query(None),
    area: str | None = Query(None),
    excluir: str | None = Query(None, description="IDs de professores fora da média, separados por vírgula"),
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Regência real mensal (diário ÷ ponto) — mesma fórmula do card Regência Real."""
    import calendar as cal_mod
    from datetime import date as _date
    from collections import defaultdict
    from app.models.diario import DiarioAula
    from app.api.v1.diario import horas_executadas
    from app.services import ponto_gestao

    hoje = _date.today()

    # Meses do período — descarta futuros, limita mês atual a hoje
    meses = []
    y, m = data_inicio.year, data_inicio.month
    while (y, m) <= (data_fim.year, data_fim.month):
        last = cal_mod.monthrange(y, m)[1]
        m_ini = max(date(y, m, 1), data_inicio)
        m_fim = min(date(y, m, last), data_fim, hoje)
        if m_ini > hoje:
            m = m + 1 if m < 12 else 1
            if m == 1:
                y += 1
            continue
        meses.append((f"{y}-{str(m).zfill(2)}", m_ini, m_fim))
        m = m + 1 if m < 12 else 1
        if m == 1:
            y += 1

    if not meses:
        return []

    # Professores do quadro ativos
    profs_result = await db.execute(
        select(Professor).where(Professor.ativo == True, Professor.tipo.in_(["Mensalista", "Horista"]))
    )
    profs_ids = {p.id for p in profs_result.scalars().all()}

    # Filtro por modalidade(s)
    if modalidade:
        mods = [x.strip() for x in modalidade.split(",") if x.strip()]
        at_result = await db.execute(
            select(Atuacao.professor_id).where(Atuacao.modalidade.in_(mods)).distinct()
        )
        profs_ids &= set(at_result.scalars().all())

    # Filtro por área
    if area:
        area_result = await db.execute(
            select(Professor.id).where(Professor.ativo == True, Professor.area == area)
        )
        profs_ids &= set(area_result.scalars().all())

    # Professores retirados da média na tela de Regência
    profs_ids -= _ids_excluidos(excluir)

    if not profs_ids:
        return []

    # Diário: horas executadas por (professor_id, mes_key) — turmas simultâneas contam uma vez
    diario_result = await db.execute(
        select(
            DiarioAula.professor_id,
            DiarioAula.data,
            DiarioAula.hora_inicio,
            DiarioAula.hora_termino,
            DiarioAula.qtde_horas,
        ).where(
            DiarioAula.professor_id.in_(profs_ids),
            DiarioAula.data >= data_inicio,
            DiarioAula.data <= min(data_fim, hoje),
        )
    )
    regs_diario: dict[tuple, list] = defaultdict(list)
    for row in diario_result.all():
        regs_diario[(row.professor_id, f"{row.data.year}-{str(row.data.month).zfill(2)}")].append(row)
    diario_horas = {pk: horas_executadas(regs) for pk, regs in regs_diario.items()}

    # Ponto: horas batidas por (professor_id, mes_key), direto da Gestão de Ponto
    ponto_horas: dict[tuple, float] = defaultdict(float)
    for r in await ponto_gestao.registros(db, data_inicio, min(data_fim, hoje), profs_ids):
        mes_key = f"{r.data_inicio.year}-{str(r.data_inicio.month).zfill(2)}"
        ponto_horas[(r.professor_id, mes_key)] += r.horas_total

    # Monta resultado por mês
    resultado = []
    for mes_key, m_ini, m_fim in meses:
        percentuais = []
        for prof_id in profs_ids:
            ponto_h = ponto_horas.get((prof_id, mes_key), 0.0)
            if ponto_h <= 0:
                continue
            diario_h = diario_horas.get((prof_id, mes_key), 0.0)
            perc = min(100.0, diario_h / ponto_h * 100)
            percentuais.append(perc)
        if percentuais:
            resultado.append({
                "mes": mes_key,
                "media_percentual": round(sum(percentuais) / len(percentuais), 1),
                "n_professores": len(percentuais),
            })

    return resultado


class AreaItem(BaseModel):
    nome: str
    area: str


@router.post("/importar-areas")
async def importar_areas(
    itens: list[AreaItem],
    db: AsyncSession = Depends(get_db),
    _=Depends(require_admin),
):
    """Recebe lista {nome, area} e vincula cada professor por match de nome normalizado."""
    import unicodedata, re

    def norm(s: str) -> str:
        s = unicodedata.normalize("NFD", s)
        s = "".join(c for c in s if unicodedata.category(c) != "Mn")
        return re.sub(r"\s+", " ", s.upper().strip())

    profs_result = await db.execute(select(Professor))
    profs = profs_result.scalars().all()
    # índice nome_normalizado → professor
    idx = {norm(p.nome): p for p in profs}

    vinculados, nao_encontrados = [], []

    for item in itens:
        n = norm(item.nome)
        prof = idx.get(n)

        # fallback: match parcial por tokens (todos os tokens do CSV presentes no nome do prof)
        if not prof:
            tokens = n.split()
            candidatos = [p for p in profs if all(t in norm(p.nome) for t in tokens)]
            if len(candidatos) == 1:
                prof = candidatos[0]

        if prof:
            prof.area = item.area
            vinculados.append({"id": prof.id, "nome": prof.nome, "area": item.area})
        else:
            nao_encontrados.append(item.nome)

    await db.commit()
    return {"vinculados": len(vinculados), "nao_encontrados": nao_encontrados, "detalhes": vinculados}


@router.get("/debug-grade")
async def debug_grade_professor(
    nome: str,
    data_inicio: str,
    data_fim: str,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Debug: compara aulas encontradas pela regência vs pela grade para um professor."""
    from datetime import date as _date
    from app.models.evento import Evento
    from sqlalchemy import and_ as _and_, or_ as _or_

    d_ini = _date.fromisoformat(data_inicio)
    d_fim = _date.fromisoformat(data_fim)

    res_profs = await db.execute(select(Professor).where(Professor.nome.ilike(f"%{nome}%")))
    professores = res_profs.scalars().all()

    resultado = []
    for prof in professores:
        # Método regência: só Aula.professor_id, sem join Evento
        res_reg = await db.execute(
            select(Aula.id, Aula.data, Aula.status, Aula.professor_id, Aula.evento_id, Aula.fonte)
            .where(_and_(
                Aula.professor_id == prof.id,
                Aula.data >= d_ini,
                Aula.data <= d_fim,
            ))
            .order_by(Aula.data)
        )
        aulas_regencia = [
            {"id": r.id, "data": str(r.data), "status": r.status, "evento_id": r.evento_id, "fonte": r.fonte}
            for r in res_reg.fetchall()
        ]

        # Método grade: com JOIN Evento
        res_grade = await db.execute(
            select(Aula.id, Aula.data, Aula.status, Aula.professor_id, Aula.evento_id, Aula.fonte, Evento.professor_id.label("evt_prof"))
            .select_from(Aula)
            .join(Evento, Aula.evento_id == Evento.id)
            .where(_and_(
                Aula.data >= d_ini,
                Aula.data <= d_fim,
                Aula.status != "Cancelada",
                _or_(Aula.professor_id == prof.id, Evento.professor_id == prof.id),
            ))
            .order_by(Aula.data)
        )
        aulas_grade = [
            {"id": r.id, "data": str(r.data), "status": r.status, "evento_id": r.evento_id, "fonte": r.fonte, "evt_prof": r.evt_prof}
            for r in res_grade.fetchall()
        ]

        # Aulas sem evento vinculado (evento_id null ou evento deletado)
        res_sem_evento = await db.execute(
            select(Aula.id, Aula.data, Aula.status, Aula.evento_id)
            .where(_and_(
                Aula.professor_id == prof.id,
                Aula.data >= d_ini,
                Aula.data <= d_fim,
                ~Aula.evento_id.in_(select(Evento.id)),
            ))
        )
        sem_evento = [
            {"id": r.id, "data": str(r.data), "status": r.status, "evento_id": r.evento_id}
            for r in res_sem_evento.fetchall()
        ]

        resultado.append({
            "professor_id": prof.id,
            "nome": prof.nome,
            "total_regencia": len(aulas_regencia),
            "total_grade": len(aulas_grade),
            "total_sem_evento": len(sem_evento),
            "aulas_regencia": aulas_regencia,
            "aulas_grade": aulas_grade,
            "sem_evento_vinculado": sem_evento,
        })

    return resultado


@router.get("/{professor_id}/detalhes")
async def obter_professor_detalhes(
    professor_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Professor com disponibilidades formatadas e atuações agrupadas por curso."""
    result = await db.execute(
        select(Professor)
        .options(
            selectinload(Professor.atuacoes).selectinload(Atuacao.curso),
            selectinload(Professor.disponibilidades),
        )
        .where(Professor.id == professor_id)
    )
    p = result.scalar_one_or_none()
    if not p:
        raise HTTPException(status_code=404, detail="Professor não encontrado")

    DIAS = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"]

    disponibilidades = [
        {
            "id": d.id,
            "dia_semana": d.dia_semana,
            "dia_nome": DIAS[d.dia_semana] if d.dia_semana < len(DIAS) else str(d.dia_semana),
            "horario_inicio": str(d.horario_inicio)[:5],
            "horario_fim": str(d.horario_fim)[:5],
            "tipo": d.tipo_disponibilidade,
        }
        for d in sorted(p.disponibilidades, key=lambda x: (x.dia_semana, x.horario_inicio))
    ]

    # Agrupa atuações por curso — inclui id da atuação para permitir deleção
    cursos_map: dict = {}
    for a in sorted(p.atuacoes, key=lambda x: (x.curso_id or 0, x.disciplina)):
        key = a.curso_id or 0
        if key not in cursos_map:
            cursos_map[key] = {
                "curso_id": a.curso_id,
                "curso_codigo": a.curso.codigo if a.curso else None,
                "curso_nome": a.curso.nome if a.curso else "Sem curso vinculado",
                "atuacoes": [],
            }
        # evita duplicata de disciplina no mesmo curso
        if not any(x["nome"] == a.disciplina for x in cursos_map[key]["atuacoes"]):
            cursos_map[key]["atuacoes"].append({
                "id": a.id,
                "nome": a.disciplina,
                "modalidade": a.modalidade or "Presencial",
            })

    return {
        "id": p.id,
        "nome": p.nome,
        "email": p.email,
        "telefone": p.telefone,
        "tipo": p.tipo,
        "horas_contratadas": p.horas_contratadas,
        "valor_hora": p.valor_hora,
        "especialidades": p.especialidades,
        "titulacao": p.titulacao,
        "area": p.area,
        "ativo": p.ativo,
        "disponibilidades": disponibilidades,
        "atuacoes_por_curso": list(cursos_map.values()),
    }


@router.get("/{professor_id}", response_model=ProfessorComDetalhes)
async def obter_professor(
    professor_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    result = await db.execute(
        select(Professor)
        .options(selectinload(Professor.atuacoes), selectinload(Professor.disponibilidades))
        .where(Professor.id == professor_id)
    )
    professor = result.scalar_one_or_none()
    if not professor:
        raise HTTPException(status_code=404, detail="Professor não encontrado")
    return professor


@router.put("/{professor_id}", response_model=ProfessorOut)
async def atualizar_professor(
    professor_id: int,
    data: ProfessorUpdate,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    result = await db.execute(select(Professor).where(Professor.id == professor_id))
    professor = result.scalar_one_or_none()
    if not professor:
        raise HTTPException(status_code=404, detail="Professor não encontrado")

    for campo, valor in data.model_dump(exclude_unset=True).items():
        setattr(professor, campo, valor)
    await db.commit()
    await db.refresh(professor)
    return professor


class FotoBody(BaseModel):
    foto: str | None  # data URI base64 ou null para remover

@router.patch("/{professor_id}/foto")
async def atualizar_foto(
    professor_id: int,
    body: FotoBody,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    result = await db.execute(select(Professor).where(Professor.id == professor_id))
    professor = result.scalar_one_or_none()
    if not professor:
        raise HTTPException(status_code=404, detail="Professor não encontrado")
    professor.foto = body.foto
    await db.commit()
    return {"id": professor_id, "foto": professor.foto}


@router.get("/{professor_id}/regencia")
async def regencia_professor(
    professor_id: int,
    data_inicio: date | None = None,
    data_fim: date | None = None,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    result = await db.execute(select(Professor).where(Professor.id == professor_id))
    professor = result.scalar_one_or_none()
    if not professor:
        raise HTTPException(status_code=404, detail="Professor não encontrado")
    return await calcular_regencia_professor(professor, db, data_inicio, data_fim)


@router.post("/{professor_id}/atuacoes", status_code=201)
async def adicionar_atuacao(
    professor_id: int,
    disciplina: str,
    curso_id: int | None = None,
    modalidade: str = "Habilitação Técnica",
    nivel: int = 3,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    result = await db.execute(select(Professor).where(Professor.id == professor_id))
    if not result.scalar_one_or_none():
        raise HTTPException(status_code=404, detail="Professor não encontrado")

    # Upsert: se já existe (professor_id, disciplina, curso_id), atualiza a modalidade
    existing = await db.execute(
        select(Atuacao).where(
            Atuacao.professor_id == professor_id,
            Atuacao.disciplina == disciplina,
            Atuacao.curso_id == curso_id,
        )
    )
    atuacao = existing.scalar_one_or_none()
    if atuacao:
        if atuacao.modalidade != modalidade:
            atuacao.modalidade = modalidade
            await db.commit()
        return {"id": atuacao.id, "disciplina": atuacao.disciplina, "modalidade": atuacao.modalidade}

    atuacao = Atuacao(
        professor_id=professor_id,
        disciplina=disciplina,
        curso_id=curso_id,
        modalidade=modalidade,
        nivel_competencia=nivel,
    )
    db.add(atuacao)
    await db.commit()
    await db.refresh(atuacao)
    return {"id": atuacao.id, "disciplina": atuacao.disciplina, "modalidade": atuacao.modalidade}


@router.patch("/{professor_id}/atuacoes/{atuacao_id}")
async def atualizar_atuacao(
    professor_id: int,
    atuacao_id: int,
    modalidade: str | None = None,
    curso_id: int | None = None,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    result = await db.execute(
        select(Atuacao).where(
            Atuacao.id == atuacao_id,
            Atuacao.professor_id == professor_id,
        )
    )
    a = result.scalar_one_or_none()
    if not a:
        raise HTTPException(status_code=404, detail="Atuação não encontrada")

    if modalidade is not None:
        a.modalidade = modalidade

    if curso_id is not None:
        # Verifica se já existe uma atuação com o mesmo curso para a mesma disciplina
        result2 = await db.execute(
            select(Atuacao).where(
                Atuacao.professor_id == professor_id,
                Atuacao.disciplina == a.disciplina,
                Atuacao.curso_id == curso_id,
                Atuacao.id != a.id,
            )
        )
        existente = result2.scalar_one_or_none()
        if existente:
            # Já existe com o curso destino — remove o registro sem curso
            await db.delete(a)
            await db.commit()
            return {"id": existente.id, "modalidade": existente.modalidade, "curso_id": existente.curso_id}
        else:
            a.curso_id = curso_id

    await db.commit()
    return {"id": a.id, "modalidade": a.modalidade, "curso_id": a.curso_id}


@router.post("/{professor_id}/disponibilidades", status_code=201)
async def adicionar_disponibilidade(
    professor_id: int,
    dia_semana: int,
    horario_inicio: str,
    horario_fim: str,
    tipo: str = "Disponível",
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    from datetime import time as dt_time
    result = await db.execute(select(Professor).where(Professor.id == professor_id))
    if not result.scalar_one_or_none():
        raise HTTPException(status_code=404, detail="Professor não encontrado")

    def parse_time(s: str) -> dt_time:
        h, m = s.split(":")
        return dt_time(int(h), int(m))

    disp = DisponibilidadeDetalhada(
        professor_id=professor_id,
        dia_semana=dia_semana,
        horario_inicio=parse_time(horario_inicio),
        horario_fim=parse_time(horario_fim),
        tipo_disponibilidade=tipo,
    )
    db.add(disp)
    await db.commit()
    await db.refresh(disp)
    return {"id": disp.id}


@router.delete("/{professor_id}/disponibilidades/{disp_id}", status_code=204)
async def remover_disponibilidade(
    professor_id: int,
    disp_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(require_admin),
):
    result = await db.execute(
        select(DisponibilidadeDetalhada).where(
            DisponibilidadeDetalhada.id == disp_id,
            DisponibilidadeDetalhada.professor_id == professor_id,
        )
    )
    d = result.scalar_one_or_none()
    if not d:
        raise HTTPException(status_code=404, detail="Disponibilidade não encontrada")
    await db.delete(d)
    await db.commit()


@router.put("/{professor_id}/disponibilidades/bulk")
async def atualizar_disponibilidade_bulk(
    professor_id: int,
    slots: list[dict],
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Substitui TODAS as disponibilidades do professor pelos slots enviados."""
    from datetime import time as dt_time
    from sqlalchemy import delete as sa_delete

    result = await db.execute(select(Professor).where(Professor.id == professor_id))
    if not result.scalar_one_or_none():
        raise HTTPException(status_code=404, detail="Professor não encontrado")

    await db.execute(
        sa_delete(DisponibilidadeDetalhada).where(
            DisponibilidadeDetalhada.professor_id == professor_id
        )
    )

    def parse_time(s: str) -> dt_time:
        h, m = s.split(":")
        return dt_time(int(h), int(m))

    novos = []
    for s in slots:
        d = DisponibilidadeDetalhada(
            professor_id=professor_id,
            dia_semana=int(s["dia_semana"]),
            horario_inicio=parse_time(s["horario_inicio"]),
            horario_fim=parse_time(s["horario_fim"]),
            tipo_disponibilidade=s.get("tipo", "Disponível"),
        )
        db.add(d)
        novos.append(d)

    await db.commit()
    return {"ok": True, "total": len(novos)}


@router.delete("/{professor_id}/atuacoes/{atuacao_id}", status_code=204)
async def remover_atuacao(
    professor_id: int,
    atuacao_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(require_admin),
):
    result = await db.execute(
        select(Atuacao).where(
            Atuacao.id == atuacao_id,
            Atuacao.professor_id == professor_id,
        )
    )
    a = result.scalar_one_or_none()
    if not a:
        raise HTTPException(status_code=404, detail="Atuação não encontrada")
    await db.delete(a)
    await db.commit()


@router.delete("/{professor_id}", status_code=204)
async def excluir_professor(
    professor_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(require_admin),
):
    """
    Exclui permanentemente um professor. Bloqueado se houver aulas vinculadas.
    Use para remover duplicatas ou cadastros incorretos.
    """
    result = await db.execute(select(Professor).where(Professor.id == professor_id))
    prof = result.scalar_one_or_none()
    if not prof:
        raise HTTPException(status_code=404, detail="Professor não encontrado")

    total_aulas = await db.scalar(
        select(func.count(Aula.id)).where(Aula.professor_id == professor_id)
    )
    if total_aulas and total_aulas > 0:
        raise HTTPException(
            status_code=409,
            detail=f"Não é possível excluir: professor possui {total_aulas} aula(s) vinculada(s). "
                   "Reatribua ou remova as aulas antes de excluir o professor.",
        )

    # DELETE direto via SQL — deixa o banco executar ON DELETE CASCADE/SET NULL
    await db.execute(sa_delete(Professor).where(Professor.id == professor_id))
    await db.commit()


# ── Indisponibilidades em datas específicas (férias, viagem, compromisso...) ──────────────
# Mesma tabela dos afastamentos da Não Regência: o que se cadastra aqui aparece lá e vice-versa.

class IndisponibilidadeIn(BaseModel):
    tipo: str
    data_inicio: date
    data_fim: date
    horario_inicio: str | None = None  # "HH:MM"; nulos = dia inteiro
    horario_fim: str | None = None
    observacao: str | None = None


def _ind_dict(a) -> dict:
    from app.services.indisponibilidade import abate_carga
    return {
        "id": a.id, "professor_id": a.professor_id, "tipo": a.tipo,
        "data_inicio": a.data_inicio.isoformat(), "data_fim": a.data_fim.isoformat(),
        "horario_inicio": a.horario_inicio.strftime("%H:%M") if a.horario_inicio else None,
        "horario_fim": a.horario_fim.strftime("%H:%M") if a.horario_fim else None,
        "observacao": a.observacao, "abate_carga": abate_carga(a),
    }


def _validar_ind(data: IndisponibilidadeIn):
    from datetime import time as _time
    from app.services.indisponibilidade import TIPOS_INDISPONIBILIDADE
    if data.tipo not in TIPOS_INDISPONIBILIDADE:
        raise HTTPException(400, "Motivo inválido")
    if data.data_fim < data.data_inicio:
        raise HTTPException(400, "A data final é anterior à inicial")
    hi = (data.horario_inicio or "").strip() or None
    hf = (data.horario_fim or "").strip() or None
    if (hi is None) != (hf is None):
        raise HTTPException(400, "Informe o horário de início e de fim, ou marque o dia inteiro")
    try:
        t_ini = _time.fromisoformat(hi) if hi else None
        t_fim = _time.fromisoformat(hf) if hf else None
    except ValueError:
        raise HTTPException(400, "Horário inválido")
    if t_ini and t_fim <= t_ini:
        raise HTTPException(400, "O horário final deve ser depois do inicial")
    return t_ini, t_fim


async def _aulas_impactadas(db: AsyncSession, professor_id: int, a) -> list[dict]:
    """Aulas já gravadas do professor (titular ou 2º professor) que caem na indisponibilidade."""
    from sqlalchemy import or_
    from app.models.evento import Evento
    from app.models.unidade_curricular import UnidadeCurricular
    from app.services.indisponibilidade import conflito, de_registro
    ind = de_registro(a)
    rows = (await db.execute(
        select(Aula, Evento.nome_turma, UnidadeCurricular.nome)
        .join(Evento, Evento.id == Aula.evento_id)
        .outerjoin(UnidadeCurricular, UnidadeCurricular.id == Aula.unidade_curricular_id)
        .where(or_(Aula.professor_id == professor_id, Aula.professor2_id == professor_id),
               Aula.data >= a.data_inicio, Aula.data <= a.data_fim,
               Aula.status.notin_(["Cancelada", "Substituída", "Remarcada"]))
        .order_by(Aula.data, Aula.horario_inicio)
    )).all()
    out = []
    for aula, turma, uc in rows:
        if conflito([ind], aula.data, aula.horario_inicio, aula.horario_fim):
            out.append({
                "aula_id": aula.id, "evento_id": aula.evento_id, "turma": turma,
                "uc": uc or aula.uc_nome_original, "data": aula.data.isoformat(),
                "horario": f"{aula.horario_inicio.strftime('%H:%M')}–{aula.horario_fim.strftime('%H:%M')}",
                "status": aula.status,
            })
    return out


@router.get("/{professor_id}/indisponibilidades")
async def listar_indisponibilidades(
    professor_id: int,
    db: AsyncSession = Depends(get_db),
    user=Depends(get_current_user),
):
    from app.models.nao_regencia import NrAfastamento
    from app.services import nao_regencia as nr
    from app.services.indisponibilidade import TIPOS_INDISPONIBILIDADE, TIPOS_NAO_ABATEM_CARGA
    regs = (await db.execute(
        select(NrAfastamento).where(NrAfastamento.professor_id == professor_id)
        .order_by(NrAfastamento.data_inicio.desc())
    )).scalars().all()
    return {
        "itens": [_ind_dict(a) for a in regs],
        "tipos": TIPOS_INDISPONIBILIDADE,
        "tipos_nao_abatem": sorted(TIPOS_NAO_ABATEM_CARGA),
        "pode_editar": nr.eh_gestao(user),
    }


async def _salvar_ind(db, user, professor_id: int, data: IndisponibilidadeIn, ind_id: int | None):
    from app.models.nao_regencia import NrAfastamento
    from app.services import nao_regencia as nr
    if not nr.eh_gestao(user):
        raise HTTPException(403, "Somente a gestão pode registrar indisponibilidades")
    prof = await db.get(Professor, professor_id)
    if not prof:
        raise HTTPException(404, "Professor não encontrado")
    t_ini, t_fim = _validar_ind(data)
    if ind_id is None:
        a = NrAfastamento(professor_id=professor_id)
        db.add(a)
    else:
        a = await db.get(NrAfastamento, ind_id)
        if not a or a.professor_id != professor_id:
            raise HTTPException(404, "Indisponibilidade não encontrada")
    a.tipo = data.tipo
    a.data_inicio, a.data_fim = data.data_inicio, data.data_fim
    a.horario_inicio, a.horario_fim = t_ini, t_fim
    a.observacao = (data.observacao or "").strip() or None
    await db.flush()
    faixa = f" {t_ini.strftime('%H:%M')}–{t_fim.strftime('%H:%M')}" if t_ini else ""
    nr.registrar(db, user, "afastamento", a.id, None, "criacao" if ind_id is None else "edicao",
                 f"{prof.nome}: {a.tipo} {a.data_inicio.strftime('%d/%m/%Y')}–{a.data_fim.strftime('%d/%m/%Y')}{faixa}")
    impactadas = await _aulas_impactadas(db, professor_id, a)
    item = _ind_dict(a)
    await db.commit()
    return {"item": item, "aulas_impactadas": impactadas}


@router.post("/{professor_id}/indisponibilidades", status_code=201)
async def criar_indisponibilidade(
    professor_id: int, data: IndisponibilidadeIn,
    db: AsyncSession = Depends(get_db), user=Depends(get_current_user),
):
    return await _salvar_ind(db, user, professor_id, data, None)


@router.put("/{professor_id}/indisponibilidades/{ind_id}")
async def atualizar_indisponibilidade(
    professor_id: int, ind_id: int, data: IndisponibilidadeIn,
    db: AsyncSession = Depends(get_db), user=Depends(get_current_user),
):
    return await _salvar_ind(db, user, professor_id, data, ind_id)


@router.get("/{professor_id}/indisponibilidades/{ind_id}/aulas")
async def aulas_da_indisponibilidade(
    professor_id: int, ind_id: int,
    db: AsyncSession = Depends(get_db), _=Depends(get_current_user),
):
    from app.models.nao_regencia import NrAfastamento
    a = await db.get(NrAfastamento, ind_id)
    if not a or a.professor_id != professor_id:
        raise HTTPException(404, "Indisponibilidade não encontrada")
    return await _aulas_impactadas(db, professor_id, a)


@router.delete("/{professor_id}/indisponibilidades/{ind_id}", status_code=204)
async def excluir_indisponibilidade(
    professor_id: int, ind_id: int,
    db: AsyncSession = Depends(get_db), user=Depends(get_current_user),
):
    from app.models.nao_regencia import NrAfastamento
    from app.services import nao_regencia as nr
    if not nr.eh_gestao(user):
        raise HTTPException(403, "Somente a gestão pode excluir indisponibilidades")
    a = await db.get(NrAfastamento, ind_id)
    if not a or a.professor_id != professor_id:
        raise HTTPException(404, "Indisponibilidade não encontrada")
    nr.registrar(db, user, "afastamento", a.id, None, "exclusao", f"{a.tipo} {a.data_inicio}")
    await db.delete(a)
    await db.commit()


@router.delete("/{professor_id}/indisponibilidades/{ind_id}/dia/{dia}")
async def remover_dia_indisponibilidade(
    professor_id: int, ind_id: int, dia: date,
    db: AsyncSession = Depends(get_db), user=Depends(get_current_user),
):
    """Tira um único dia de um período: no início ou no fim encurta; no meio divide em dois;
    se o período tinha só esse dia, exclui o registro."""
    from datetime import timedelta as _td
    from app.models.nao_regencia import NrAfastamento
    from app.services import nao_regencia as nr
    if not nr.eh_gestao(user):
        raise HTTPException(403, "Somente a gestão pode alterar indisponibilidades")
    a = await db.get(NrAfastamento, ind_id)
    if not a or a.professor_id != professor_id:
        raise HTTPException(404, "Indisponibilidade não encontrada")
    if not (a.data_inicio <= dia <= a.data_fim):
        raise HTTPException(400, "Esse dia não faz parte da indisponibilidade")
    desc = f"{a.tipo}: removido o dia {dia.strftime('%d/%m/%Y')}"
    if a.data_inicio == a.data_fim:
        nr.registrar(db, user, "afastamento", a.id, None, "exclusao", desc)
        await db.delete(a)
        await db.commit()
        return {"resultado": "excluido", "itens": []}
    if dia == a.data_inicio:
        a.data_inicio = dia + _td(days=1)
        novos = [a]
    elif dia == a.data_fim:
        a.data_fim = dia - _td(days=1)
        novos = [a]
    else:
        b = NrAfastamento(professor_id=a.professor_id, tipo=a.tipo, data_inicio=dia + _td(days=1),
                          data_fim=a.data_fim, horario_inicio=a.horario_inicio,
                          horario_fim=a.horario_fim, observacao=a.observacao)
        a.data_fim = dia - _td(days=1)
        db.add(b)
        novos = [a, b]
    await db.flush()
    nr.registrar(db, user, "afastamento", a.id, None, "edicao", desc)
    itens = [_ind_dict(x) for x in novos]
    await db.commit()
    return {"resultado": "dividido" if len(novos) > 1 else "encurtado", "itens": itens}
