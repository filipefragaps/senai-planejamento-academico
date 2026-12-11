"""
Router de Planejamento Automático de Cronogramas.
v2
"""
import re
import math
import unicodedata
from datetime import date, time, datetime
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Query
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, and_, or_, func, update

from app.database import get_db
from app.core.deps import get_current_user, require_pode_deletar_planejamento
from app.config import settings
from app.models.aula import Aula
from app.models.evento import Evento
from app.models.oferta import OfertaCurso
from app.models.professor import Professor
from app.models.unidade_curricular import UnidadeCurricular
from app.models.curso import Curso
from app.models.planejamento_snapshot import PlanejamentoSnapshot
from app.models.grupo_aula import GrupoAula
from app.models.calendario import CalendarioAcademico
from app.services.planejamento_service import gerar_planejamento, confirmar_planejamento, analisar_proprio, PlanejamentoResult
from app.services.regencia import calcular_regencia_professor

router = APIRouter(prefix="/planejamento", tags=["Planejamento"])


# ── Helpers internos ───────────────────────────────────────────────────────────

_DIAS_MAP = {
    "seg": 0, "segunda": 0,
    "ter": 1, "terca": 1, "terca-feira": 1,
    "qua": 2, "quarta": 2,
    "qui": 3, "quinta": 3,
    "sex": 4, "sexta": 4,
    "sab": 5, "sabado": 5,
    "dom": 6, "domingo": 6,
}

def _norm(s: str) -> str:
    return unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower().strip()


def _ordem_etapa(nome: str) -> tuple:
    """Ordena etapas pelo número inicial ("2º Período" antes de "10º Período"); as demais pelo nome."""
    import re
    m = re.match(r"\s*(\d+)", nome or "")
    return (0, int(m.group(1)), nome) if m else (1, 0, nome or "")


async def _resolver_curso_id(evento: Evento, evento_id: int, db: AsyncSession) -> int | None:
    """
    Resolve curso_id de um evento usando fallbacks baseados em código/ID.
    Fallbacks por nome parcial (ilike) foram removidos — causavam associação
    com a pasta errada quando múltiplos cursos têm nomes similares.
    Se nenhum fallback resolver, retorna None (pasta não cadastrada).
    """
    curso_id = evento.curso_id
    pasta = None

    # Fallback 1: via oferta vinculada ao evento
    if not curso_id and evento.oferta_id:
        res = await db.execute(
            select(OfertaCurso.curso_id, OfertaCurso.pasta).where(OfertaCurso.id == evento.oferta_id)
        )
        row = res.one_or_none()
        if row:
            curso_id, pasta = row[0], row[1]

    # Fallback 2: oferta cujo codigo_evento bate com o id do evento
    if not curso_id and not pasta:
        res = await db.execute(
            select(OfertaCurso.curso_id, OfertaCurso.pasta)
            .where(OfertaCurso.codigo_evento == str(evento_id))
        )
        row = res.one_or_none()
        if row:
            curso_id, pasta = row[0], row[1]

    # Fallback 3: pasta conhecida → busca Curso pelo código exato
    if not curso_id and pasta:
        res = await db.execute(select(Curso.id).where(Curso.codigo == pasta))
        curso_id = res.scalar_one_or_none()

    # Fallback 4: extrai código de pasta do nome_turma ("... - 20157") — sufixo numérico exato
    if not curso_id:
        for campo in [evento.nome_turma or "", evento.disciplina or ""]:
            if " - " in campo:
                sufixo = campo.rsplit(" - ", 1)[-1].strip()
                if sufixo and sufixo.isdigit():
                    res = await db.execute(select(Curso.id).where(Curso.codigo == sufixo))
                    curso_id = res.scalar_one_or_none()
                    if curso_id:
                        break

    # Fallback 5: busca no banco pelo padrão LIKE usado nas migrações de startup
    # "nome_turma LIKE '% - ' || c.codigo" — robusto para qualquer separador SQL
    if not curso_id:
        from sqlalchemy import text as _text
        res = await db.execute(
            _text(
                "SELECT c.id FROM cursos c "
                "WHERE c.ativo = true "
                "AND ("
                "  :turma LIKE '% - ' || c.codigo "
                "  OR :disc LIKE '% - ' || c.codigo"
                ") LIMIT 1"
            ),
            {"turma": evento.nome_turma or "", "disc": evento.disciplina or ""},
        )
        row = res.fetchone()
        if row:
            curso_id = row[0]

    return curso_id

def _parsear_dias_semana(texto: str) -> list[int]:
    dias = []
    for parte in re.split(r"[,/\s\-e]+", texto):
        key = _norm(parte)
        if key in _DIAS_MAP and _DIAS_MAP[key] not in dias:
            dias.append(_DIAS_MAP[key])
    return sorted(dias)

def _serializar_evento(ev: Evento) -> dict:
    return {
        "id": ev.id,
        "nome_turma": ev.nome_turma,
        "disciplina": ev.disciplina,
        "curso_id": ev.curso_id,
        "oferta_id": ev.oferta_id,
        "carga_horaria_total": ev.carga_horaria_total,
        "horas_semanais": ev.horas_semanais,
        "data_inicio": ev.data_inicio.isoformat() if ev.data_inicio else None,
        "data_fim": ev.data_fim.isoformat() if ev.data_fim else None,
        "dias_semana": ev.dias_semana,
        "horario_inicio": str(ev.horario_inicio)[:5] if ev.horario_inicio else None,
        "horario_fim": str(ev.horario_fim)[:5] if ev.horario_fim else None,
        "modalidade": ev.modalidade,
        "status": ev.status,
        "sala": ev.sala,
        "observacoes": ev.observacoes,
        "professores_preferidos": ev.professores_preferidos,
        "modulo_etapa_inicial": ev.modulo_etapa_inicial,
    }


# ── Schemas ────────────────────────────────────────────────────────────────────

class UCOrdenada(BaseModel):
    uc_id: int
    ordem: int
    professor_preferido_id: Optional[int] = None
    data_inicio: Optional[str] = None
    nao_agendar: bool = False
    dias_semana: Optional[list[int]] = None  # override dos dias do evento para esta UC


class GerarRequest(BaseModel):
    ucs: list[UCOrdenada]
    modo_superior: bool = False
    clipar_semestre: bool = False
    datas_excluir: list[str] = []  # datas ISO a excluir do pool (ex: sábados FIC sem aula)


class ConfirmarRequest(BaseModel):
    alocacoes: list[dict]
    substituir_futuras: bool = True


class FromOfertaRequest(BaseModel):
    horario_inicio: Optional[str] = None   # "HH:MM" — usa o da oferta se ausente
    horario_fim: Optional[str] = None      # "HH:MM"
    dias_semana: Optional[list[int]] = None
    horas_semanais: Optional[float] = None


class UcAvulsaRequest(BaseModel):
    nome: str
    carga_horaria: int
    modulo_etapa: Optional[str] = None


# ── Helpers ────────────────────────────────────────────────────────────────────

def _serializar_alocacao(a) -> dict:
    return {
        "uc_id": a.uc_id,
        "uc_nome": a.uc_nome,
        "uc_codigo": a.uc_codigo,
        "etapa": a.etapa,
        "carga_horaria": a.carga_horaria,
        "professor_id": a.professor_id,
        "professor_nome": a.professor_nome,
        "aulas_necessarias": a.aulas_necessarias,
        "datas_aulas": [d.isoformat() for d in a.datas_aulas],
        "justificativa": a.justificativa,
        "alerta": a.alerta,
        "score": a.score,
    }


def _serializar_aula(a: Aula, nome_prof: str | None = None, nome_uc: str | None = None, nome_evento: str | None = None, nome_curso: str | None = None, coordenador: str | None = None, tipo_modalidade: str | None = None, nome_prof2: str | None = None) -> dict:
    return {
        "id": a.id,
        "evento_id": a.evento_id,
        "nome_evento": nome_evento,
        "nome_curso": nome_curso,
        "coordenador": coordenador,
        "data": a.data.isoformat() if a.data else None,
        "turno": a.turno,
        "horario_inicio": str(a.horario_inicio)[:5] if a.horario_inicio else None,
        "horario_fim": str(a.horario_fim)[:5] if a.horario_fim else None,
        "unidade_curricular_id": a.unidade_curricular_id,
        "uc_nome": nome_uc or a.uc_nome_original,
        "numero_aula": a.numero_aula,
        "subturma": a.subturma,
        "professor_id": a.professor_id,
        "professor_nome": nome_prof,
        "professor2_id": a.professor2_id,
        "professor2_nome": nome_prof2,
        "ambiente": a.ambiente or a.sala,
        "ambiente2": a.ambiente2,
        "etapa": a.etapa,
        "tipo_contrato": a.tipo_contrato,
        "observacoes": a.observacoes,
        "status": a.status,
        "alterada_manualmente": a.alterada_manualmente,
        "grupo_aula_id": a.grupo_aula_id,
        "tipo_modalidade": tipo_modalidade,
    }


# ── Endpoints ──────────────────────────────────────────────────────────────────

@router.post("/uc-avulsa/{evento_id}", status_code=201)
async def criar_uc_avulsa(
    evento_id: int,
    body: UcAvulsaRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """
    Cria uma UC avulsa vinculada ao curso do evento.
    Útil quando o próprio curso é a UC (sem UCs cadastradas).
    Se já existir uma UC com o mesmo nome no curso, retorna a existente.
    """
    res_ev = await db.execute(select(Evento).where(Evento.id == evento_id))
    evento = res_ev.scalar_one_or_none()
    if not evento:
        raise HTTPException(status_code=404, detail="Evento não encontrado")
    if not evento.curso_id:
        raise HTTPException(status_code=422, detail="Evento não possui curso vinculado. Vincule um curso antes de adicionar UCs.")

    # Verifica se já existe UC com mesmo nome neste curso
    res_uc = await db.execute(
        select(UnidadeCurricular).where(
            and_(
                UnidadeCurricular.curso_id == evento.curso_id,
                UnidadeCurricular.nome == body.nome,
            )
        )
    )
    uc_existente = res_uc.scalars().first()
    if uc_existente:
        return {
            "id": uc_existente.id,
            "codigo_uc": uc_existente.codigo_uc,
            "nome": uc_existente.nome,
            "carga_horaria": uc_existente.carga_horaria,
            "modulo_etapa": uc_existente.modulo_etapa,
            "criada": False,
        }

    # Gera código automático
    res_count = await db.execute(
        select(UnidadeCurricular).where(UnidadeCurricular.curso_id == evento.curso_id)
    )
    qtd = len(res_count.scalars().all())
    codigo = f"UC{evento.curso_id:04d}{qtd + 1:02d}"

    nova_uc = UnidadeCurricular(
        curso_id=evento.curso_id,
        codigo_uc=codigo,
        nome=body.nome,
        carga_horaria=body.carga_horaria,
        modulo_etapa=body.modulo_etapa,
        tipo="Presencial",
    )
    db.add(nova_uc)
    await db.commit()
    await db.refresh(nova_uc)

    return {
        "id": nova_uc.id,
        "codigo_uc": nova_uc.codigo_uc,
        "nome": nova_uc.nome,
        "carga_horaria": nova_uc.carga_horaria,
        "modulo_etapa": nova_uc.modulo_etapa,
        "criada": True,
    }


@router.post("/from-oferta/{oferta_id}", status_code=201)
async def criar_evento_from_oferta(
    oferta_id: int,
    body: FromOfertaRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """
    Cria (ou retorna existente) um Evento de planejamento a partir de uma OfertaCurso.
    Preenche automaticamente: nome, disciplina, curso, datas, horário, carga horária.
    Campos que precisam de ajuste manual podem ser fornecidos no body.
    """
    res_oferta = await db.execute(select(OfertaCurso).where(OfertaCurso.id == oferta_id))
    oferta = res_oferta.scalar_one_or_none()
    if not oferta:
        raise HTTPException(status_code=404, detail="Oferta não encontrada")

    # Verifica se já existe Evento vinculado
    res_ev = await db.execute(select(Evento).where(Evento.oferta_id == oferta_id))
    existente = res_ev.scalar_one_or_none()
    if existente:
        return {"evento": _serializar_evento(existente), "criado": False}

    # --- Mapear campos da oferta ---
    nome_turma = f"{oferta.codigo_evento} – {oferta.nome_curso}"
    disciplina = oferta.nome_curso

    # Datas: prefere execução real, cai em previsão
    data_inicio = oferta.data_inicio
    data_fim = oferta.data_termino
    if not data_inicio or not data_fim:
        raise HTTPException(
            status_code=422,
            detail="A oferta não possui datas de início/fim cadastradas. Informe-as no cadastro da oferta antes de planejar."
        )

    # Horário: prioriza body, depois oferta
    def parse_time(s: str | None) -> time | None:
        if not s:
            return None
        try:
            parts = s.split(":")
            return time(int(parts[0]), int(parts[1]))
        except Exception:
            return None

    horario_inicio = parse_time(body.horario_inicio) or oferta.hora_inicio
    horario_fim = parse_time(body.horario_fim) or oferta.hora_termino
    if not horario_inicio or not horario_fim:
        raise HTTPException(
            status_code=422,
            detail="Horário de início e fim são obrigatórios. Informe no body ou cadastre na oferta."
        )

    # Dias da semana: prioriza body, tenta parsear texto da oferta
    dias_semana: list[int] = body.dias_semana or []
    if not dias_semana and oferta.dias_semana_texto:
        dias_semana = _parsear_dias_semana(oferta.dias_semana_texto)
    if not dias_semana:
        raise HTTPException(
            status_code=422,
            detail="Dias da semana não encontrados. Informe no body ou cadastre em 'dias_semana_texto' na oferta."
        )

    # Horas semanais: body > calculado a partir de horário × nº de dias
    if body.horas_semanais:
        horas_semanais = body.horas_semanais
    else:
        h_inicio = datetime.combine(data_inicio, horario_inicio)
        h_fim = datetime.combine(data_inicio, horario_fim)
        horas_por_dia = max((h_fim - h_inicio).seconds / 3600, 1.0)
        horas_semanais = round(horas_por_dia * len(dias_semana), 1)

    # Modalidade
    mapa_modalidade = {
        "qualificacao profissional": "Presencial",
        "habilitacao tecnica": "Presencial",
        "habilitacao tecnica de nivel medio": "Presencial",
        "fic": "Presencial",
    }
    modalidade_raw = _norm(oferta.modalidade or "")
    modalidade = mapa_modalidade.get(modalidade_raw, "Presencial")

    evento = Evento(
        nome_turma=nome_turma,
        disciplina=disciplina,
        curso_id=oferta.curso_id,
        oferta_id=oferta.id,
        carga_horaria_total=float(oferta.carga_horaria or 0),
        horas_semanais=horas_semanais,
        data_inicio=data_inicio,
        data_fim=data_fim,
        dias_semana=dias_semana,
        horario_inicio=horario_inicio,
        horario_fim=horario_fim,
        modalidade=modalidade,
        tipo_modalidade=oferta.modalidade,
        status="Planejado",
        sala=None,
    )
    db.add(evento)
    await db.commit()
    await db.refresh(evento)

    return {"evento": _serializar_evento(evento), "criado": True}


@router.post("/importar-historico", status_code=201)
async def importar_historico(
    arquivo: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Importa planilha histórica de agendamentos (aulas travadas como realizadas)."""
    if not arquivo.filename.endswith((".xlsx", ".xls")):
        raise HTTPException(status_code=400, detail="Arquivo deve ser .xlsx ou .xls")

    tamanho_max = settings.MAX_UPLOAD_SIZE_MB * 1024 * 1024
    conteudo = await arquivo.read()
    if len(conteudo) > tamanho_max:
        raise HTTPException(status_code=400, detail=f"Arquivo muito grande (máx {settings.MAX_UPLOAD_SIZE_MB}MB)")

    try:
        from app.services.excel_import_cronograma import importar_historico as _imp
        resultado = await _imp(conteudo, db)
        await db.commit()
    except Exception as e:
        raise HTTPException(status_code=422, detail=f"Erro ao processar: {str(e)}")

    return resultado


@router.get("/debug-modalidades")
async def debug_modalidades(
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Diagnóstico detalhado para resolver filtro de modalidade."""
    from sqlalchemy import func, text

    # 1. Amostra de eventos sem tipo_modalidade (para ver o formato real de disciplina)
    r_ev = await db.execute(text(
        "SELECT id, nome_turma, disciplina, curso_id, oferta_id, tipo_modalidade "
        "FROM eventos WHERE tipo_modalidade IS NULL ORDER BY id LIMIT 10"
    ))
    amostra_eventos = [
        {"id": r[0], "nome_turma": r[1], "disciplina": r[2], "curso_id": r[3], "oferta_id": r[4], "tipo_modalidade": r[5]}
        for r in r_ev.all()
    ]

    # 2. Amostra de Cursos (codigo + tipo)
    r_cur = await db.execute(text(
        "SELECT id, codigo, nome, tipo FROM cursos ORDER BY id LIMIT 10"
    ))
    amostra_cursos = [
        {"id": r[0], "codigo": r[1], "nome": r[2], "tipo": r[3]}
        for r in r_cur.all()
    ]

    # 3. Quantos eventos têm tipo_modalidade preenchido
    r_tm = await db.execute(text(
        "SELECT COUNT(*) FROM eventos WHERE tipo_modalidade IS NOT NULL AND tipo_modalidade <> ''"
    ))
    eventos_com_tipo_modalidade = r_tm.scalar()

    # 4. Quantos batem pelo padrão disciplina LIKE '% - ' || c.codigo
    r_like = await db.execute(text(
        "SELECT COUNT(DISTINCT e.id) FROM eventos e "
        "JOIN cursos c ON e.disciplina LIKE ('% - ' || c.codigo) "
        "WHERE c.tipo IS NOT NULL AND c.tipo <> ''"
    ))
    eventos_match_pasta = r_like.scalar()

    # 5. Quantos batem pelo padrão disciplina ILIKE c.nome || '%'
    r_nome = await db.execute(text(
        "SELECT COUNT(DISTINCT e.id) FROM eventos e "
        "JOIN cursos c ON e.disciplina ILIKE (c.nome || '%') "
        "WHERE c.tipo IS NOT NULL AND c.tipo <> ''"
    ))
    eventos_match_nome = r_nome.scalar()

    # 6. Tipos distintos nos cursos
    r_tipos = await db.execute(text(
        "SELECT tipo, COUNT(*) FROM cursos GROUP BY tipo ORDER BY tipo"
    ))
    tipos_curso = [{"tipo": r[0], "qtd": r[1]} for r in r_tipos.all()]

    # 7. Amostra: eventos que batem pelo código da pasta via disciplina
    r_sample = await db.execute(text(
        "SELECT e.nome_turma, e.disciplina, c.codigo, c.tipo FROM eventos e "
        "JOIN cursos c ON e.disciplina LIKE ('% - ' || c.codigo) "
        "LIMIT 5"
    ))
    amostra_match_pasta = [
        {"nome_turma": r[0], "disciplina": r[1], "codigo_curso": r[2], "tipo_curso": r[3]}
        for r in r_sample.all()
    ]

    return {
        "amostra_eventos": amostra_eventos,
        "amostra_cursos": amostra_cursos,
        "eventos_com_tipo_modalidade": eventos_com_tipo_modalidade,
        "eventos_match_pasta_codigo": eventos_match_pasta,
        "eventos_match_nome_curso": eventos_match_nome,
        "tipos_em_curso": tipos_curso,
        "amostra_match_pasta": amostra_match_pasta,
    }


@router.get("/cronograma")
async def cronograma_geral(
    evento_id: Optional[int] = None,
    professor_id: Optional[int] = None,
    data_inicio: Optional[date] = None,
    data_fim: Optional[date] = None,
    status: Optional[str] = None,
    modalidades: Optional[str] = None,  # códigos separados por vírgula: "41,81"
    skip: int = 0,
    limit: int = 5000,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Retorna aulas no formato da planilha com todos os campos enriquecidos."""
    query = select(Aula)
    filters = []
    if evento_id:
        filters.append(Aula.evento_id == evento_id)
    if professor_id:
        filters.append(Aula.professor_id == professor_id)
    if data_inicio:
        filters.append(Aula.data >= data_inicio)
    if data_fim:
        filters.append(Aula.data <= data_fim)
    if status:
        filters.append(Aula.status == status)
    if modalidades:
        codes = [c.strip() for c in modalidades.split(",") if c.strip()]
        # Aulas SEDUC (fonte='seduc') compartilham o mesmo evento do EaD (mesmo código de turma),
        # herdando tipo_modalidade='33' da oferta vinculada. Por isso o filtro de modalidade não
        # consegue distingui-las via tipo_modalidade. Usamos Aula.fonte='seduc' como discriminador.
        include_seduc = "35" in codes
        non_seduc_codes = [c for c in codes if c != "35"]
        # Apenas o EaD (33) compartilha o mesmo evento com aulas SEDUC (mesma nome_turma).
        # Para outros códigos (81, 41, etc.) não há essa sobreposição.
        ead_in_filter = "33" in non_seduc_codes

        ev_ids_modal: set[int] = set()
        if non_seduc_codes:
            modal_conds = [
                or_(
                    Evento.tipo_modalidade.ilike(f"{code} %"),
                    Evento.tipo_modalidade == code,
                )
                for code in non_seduc_codes
            ]
            res_ev = await db.execute(select(Evento.id).where(or_(*modal_conds)))
            ev_ids_modal = set(res_ev.scalars().all())

        if include_seduc and ev_ids_modal:
            # SEDUC + outras modalidades
            filters.append(or_(Aula.fonte == "seduc", Aula.evento_id.in_(list(ev_ids_modal))))
        elif include_seduc:
            # Somente SEDUC
            filters.append(Aula.fonte == "seduc")
        elif ev_ids_modal:
            filters.append(Aula.evento_id.in_(list(ev_ids_modal)))
            # Exclui aulas SEDUC somente quando filtrando pelo EaD (33), pois é o único
            # que divide o mesmo evento com aulas SEDUC
            if ead_in_filter:
                filters.append(or_(Aula.fonte.is_(None), Aula.fonte != "seduc"))
        else:
            filters.append(Aula.id < 0)
    if filters:
        query = query.where(and_(*filters))
    query = query.order_by(Aula.data, Aula.horario_inicio).offset(skip).limit(limit)

    result = await db.execute(query)
    aulas = result.scalars().all()

    # Enriquecer com nomes via lookups em batch
    prof_ids = {a.professor_id for a in aulas if a.professor_id}
    prof2_ids = {a.professor2_id for a in aulas if a.professor2_id}
    uc_ids = {a.unidade_curricular_id for a in aulas if a.unidade_curricular_id}
    ev_ids = {a.evento_id for a in aulas}

    profs = {}
    if prof_ids | prof2_ids:
        res = await db.execute(select(Professor).where(Professor.id.in_(prof_ids | prof2_ids)))
        profs = {p.id: p.nome for p in res.scalars().all()}

    ucs = {}
    if uc_ids:
        res = await db.execute(select(UnidadeCurricular).where(UnidadeCurricular.id.in_(uc_ids)))
        ucs = {u.id: u.nome for u in res.scalars().all()}

    eventos: dict[int, Evento] = {}
    cursos: dict[int, str] = {}
    if ev_ids:
        res = await db.execute(select(Evento).where(Evento.id.in_(ev_ids)))
        for e in res.scalars().all():
            eventos[e.id] = e
        curso_ids = {e.curso_id for e in eventos.values() if e.curso_id}
        if curso_ids:
            res2 = await db.execute(select(Curso).where(Curso.id.in_(curso_ids)))
            cursos = {c.id: c.nome for c in res2.scalars().all()}

    # Buscar coordenador via oferta vinculada ao evento
    # Caminho 1: oferta_id direto
    oferta_ids = {e.oferta_id for e in eventos.values() if e.oferta_id}
    ofertas_coord_by_id: dict[int, str | None] = {}
    if oferta_ids:
        res3 = await db.execute(
            select(OfertaCurso.id, OfertaCurso.coordenador).where(OfertaCurso.id.in_(oferta_ids))
        )
        ofertas_coord_by_id = {row[0]: row[1] for row in res3.all()}

    # Caminho 2: fallback por nome_turma == codigo_evento (quando oferta_id não está preenchido)
    nomes_sem_oferta = {
        e.nome_turma.strip(): e.id
        for e in eventos.values()
        if not e.oferta_id and e.nome_turma
    }
    coord_by_evento_id: dict[int, str | None] = {}
    if nomes_sem_oferta:
        res4 = await db.execute(
            select(OfertaCurso.codigo_evento, OfertaCurso.coordenador)
            .where(OfertaCurso.codigo_evento.in_(list(nomes_sem_oferta.keys())))
        )
        for codigo, coord in res4.all():
            ev_id = nomes_sem_oferta.get(codigo)
            if ev_id is not None:
                coord_by_evento_id[ev_id] = coord

    rows = []
    for a in aulas:
        ev = eventos.get(a.evento_id)
        nome_curso = cursos.get(ev.curso_id) if ev and ev.curso_id else None
        if ev and ev.oferta_id:
            coordenador = ofertas_coord_by_id.get(ev.oferta_id)
        else:
            coordenador = coord_by_evento_id.get(a.evento_id)

        # Garante que nome_evento sempre exibe: código – nome do curso
        nome_evt = (ev.nome_turma or "") if ev else ""
        disciplina = (ev.disciplina or "") if ev else ""
        if disciplina and disciplina.lower() not in nome_evt.lower():
            nome_evento = f"{nome_evt} – {disciplina}" if nome_evt else disciplina
        else:
            nome_evento = nome_evt or None

        rows.append(_serializar_aula(
            a,
            nome_prof=profs.get(a.professor_id),
            nome_uc=ucs.get(a.unidade_curricular_id),
            nome_evento=nome_evento,
            nome_curso=nome_curso,
            coordenador=coordenador,
            tipo_modalidade=ev.tipo_modalidade if ev else None,
            nome_prof2=profs.get(a.professor2_id) if a.professor2_id else None,
        ))

    return rows


@router.get("/modulos/{evento_id}")
async def listar_modulos_evento(
    evento_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Retorna lista de módulos/etapas distintos das UCs do curso vinculado ao evento."""
    result = await db.execute(select(Evento).where(Evento.id == evento_id))
    evento = result.scalar_one_or_none()
    if not evento:
        return []

    # Mesma resolução de curso da lista de UCs: senão as UCs aparecem e o seletor de etapa não
    curso_id = await _resolver_curso_id(evento, evento_id, db)
    if not curso_id:
        return []

    res = await db.execute(
        select(UnidadeCurricular.modulo_etapa)
        .where(
            and_(
                UnidadeCurricular.curso_id == curso_id,
                UnidadeCurricular.modulo_etapa.isnot(None),
                UnidadeCurricular.modulo_etapa != "",
            )
        )
        .distinct()
    )
    return sorted((row[0] for row in res.fetchall()), key=_ordem_etapa)


@router.get("/ucs/{evento_id}")
async def listar_ucs_evento(
    evento_id: int,
    modulo: Optional[str] = None,
    todos: bool = False,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Retorna UCs do curso vinculado ao evento, opcionalmente filtradas por módulo/etapa.
    Com todos=True retorna todas as UCs do curso sem filtro de módulo (usado em Trocar UC)."""
    result = await db.execute(select(Evento).where(Evento.id == evento_id))
    evento = result.scalar_one_or_none()
    if not evento:
        raise HTTPException(status_code=404, detail="Evento não encontrado")

    curso_id = await _resolver_curso_id(evento, evento_id, db)

    if not curso_id:
        return []

    query = (
        select(UnidadeCurricular)
        .where(UnidadeCurricular.curso_id == curso_id)
        .order_by(UnidadeCurricular.modulo_etapa, UnidadeCurricular.sequencia)
    )
    # Filtra pelo módulo solicitado (seleção manual pelo usuário); ignorado com todos=True
    if modulo:
        query = query.where(UnidadeCurricular.modulo_etapa == modulo)
    elif not todos and evento.modulo_etapa_inicial:
        # Fallback: filtro histórico por módulo inicial configurado no evento
        res_all = await db.execute(
            select(UnidadeCurricular.modulo_etapa)
            .where(UnidadeCurricular.curso_id == curso_id)
            .distinct()
            .order_by(UnidadeCurricular.modulo_etapa)
        )
        modulos_todos = [r[0] for r in res_all.fetchall() if r[0]]
        try:
            idx = modulos_todos.index(evento.modulo_etapa_inicial)
            modulos_validos = set(modulos_todos[idx:])
            query = query.where(
                UnidadeCurricular.modulo_etapa.in_(modulos_validos)
            )
        except ValueError:
            pass

    res_ucs = await db.execute(query)
    ucs = res_ucs.scalars().all()

    return [
        {
            "id": u.id,
            "codigo_uc": u.codigo_uc,
            "nome": u.nome,
            "tipo": u.tipo,
            "modulo_etapa": u.modulo_etapa,
            "sequencia": u.sequencia,
            "carga_horaria": u.carga_horaria,
        }
        for u in ucs
    ]


class CorrigirCursoRequest(BaseModel):
    curso_id: int


class TransferirAulasRequest(BaseModel):
    destino_evento_id: int


@router.post("/eventos/{evento_id}/transferir-aulas")
async def transferir_aulas_evento(
    evento_id: int,
    body: TransferirAulasRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Move todas as aulas de um evento para outro e exclui o evento de origem."""
    if evento_id == body.destino_evento_id:
        raise HTTPException(status_code=400, detail="Evento de origem e destino devem ser diferentes")

    src = (await db.execute(select(Evento).where(Evento.id == evento_id))).scalar_one_or_none()
    if not src:
        raise HTTPException(status_code=404, detail="Evento de origem não encontrado")

    dst = (await db.execute(select(Evento).where(Evento.id == body.destino_evento_id))).scalar_one_or_none()
    if not dst:
        raise HTTPException(status_code=404, detail="Evento de destino não encontrado")

    res = await db.execute(
        update(Aula).where(Aula.evento_id == evento_id).values(evento_id=body.destino_evento_id)
    )
    aulas_movidas = res.rowcount

    await db.execute(
        update(PlanejamentoSnapshot)
        .where(PlanejamentoSnapshot.evento_id == evento_id)
        .values(evento_id=body.destino_evento_id)
    )

    await db.delete(src)
    await db.commit()

    return {
        "ok": True,
        "aulas_movidas": aulas_movidas,
        "origem_id": evento_id,
        "destino_id": body.destino_evento_id,
        "destino_nome": dst.nome_turma,
    }


@router.patch("/eventos/{evento_id}/curso")
async def corrigir_curso_evento(
    evento_id: int,
    body: CorrigirCursoRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Corrige o curso_id de um evento com nome errado no banco."""
    result = await db.execute(select(Evento).where(Evento.id == evento_id))
    evento = result.scalar_one_or_none()
    if not evento:
        raise HTTPException(status_code=404, detail="Evento não encontrado")

    curso_result = await db.execute(select(Curso).where(Curso.id == body.curso_id))
    curso = curso_result.scalar_one_or_none()
    if not curso:
        raise HTTPException(status_code=404, detail="Curso não encontrado")

    evento.curso_id = body.curso_id
    await db.commit()
    return {"ok": True, "evento_id": evento_id, "curso_id": body.curso_id, "curso_nome": curso.nome}


@router.get("/candidatos/{evento_id}/{uc_id}")
async def candidatos_uc(
    evento_id: int,
    uc_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Professores candidatos para uma UC com score de adequação."""
    from app.services.planejamento_service import _candidatos_uc
    from app.services.regencia import calcular_regencia_professor

    result = await db.execute(select(Evento).where(Evento.id == evento_id))
    evento = result.scalar_one_or_none()
    if not evento:
        raise HTTPException(status_code=404, detail="Evento não encontrado")

    res_uc = await db.execute(select(UnidadeCurricular).where(UnidadeCurricular.id == uc_id))
    uc = res_uc.scalar_one_or_none()
    if not uc:
        raise HTTPException(status_code=404, detail="UC não encontrada")

    res_profs = await db.execute(select(Professor).where(Professor.ativo == True))
    todos = res_profs.scalars().all()
    regencias = {}
    for p in todos:
        regencias[p.id] = await calcular_regencia_professor(p, db)

    preferidos = evento.professores_preferidos or []
    candidatos = await _candidatos_uc(uc, evento, preferidos, regencias, db, verificar_disponibilidade=True)

    return [
        {
            "professor_id": c["professor"].id,
            "nome": c["professor"].nome,
            "tipo": c["professor"].tipo,
            "nivel_competencia": c["nivel_competencia"],
            "is_preferido": c["is_preferido"],
            "disponivel": c.get("disponivel", True),
            "score": c["score"],
            "percentual_regencia": c["percentual_regencia"],
            "status_regencia": c["status_regencia"],
        }
        for c in candidatos
    ]


# ── UCs Pendentes ─────────────────────────────────────────────────────────────

@router.get("/pendentes/{evento_id}")
async def get_ucs_pendentes(
    evento_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """
    Retorna todas as UCs do curso do evento com contagem de aulas agendadas
    vs necessárias. Útil para saber quais UCs ainda têm aulas faltando.
    """
    res_ev = await db.execute(select(Evento).where(Evento.id == evento_id))
    evento = res_ev.scalar_one_or_none()
    if not evento:
        raise HTTPException(status_code=404, detail="Evento não encontrado")

    # horas_por_aula do evento — usado apenas como fallback para aulas sem horário registrado
    # e para converter horas_faltando → número de aulas a criar
    hi, hf = evento.horario_inicio, evento.horario_fim
    if hi and hf:
        segundos_ev = (hf.hour * 3600 + hf.minute * 60) - (hi.hour * 3600 + hi.minute * 60)
        horas_por_aula_evento = max(segundos_ev / 3600, 0.5)
    else:
        horas_por_aula_evento = 1.0

    curso_id = await _resolver_curso_id(evento, evento_id, db)

    if not curso_id:
        return []

    res_ucs = await db.execute(
        select(UnidadeCurricular)
        .where(UnidadeCurricular.curso_id == curso_id)
        .order_by(UnidadeCurricular.modulo_etapa, UnidadeCurricular.sequencia)
    )
    ucs = res_ucs.scalars().all()

    # Soma horas reais de cada aula (horario_fim - horario_inicio individual),
    # em vez de usar a janela geral do evento. Assim "Eletrônica Digitais" com
    # aulas de 3h não é confundida com aulas de 4h do horário geral do evento.
    res_aulas = await db.execute(
        select(Aula.unidade_curricular_id, Aula.horario_inicio, Aula.horario_fim)
        .where(and_(Aula.evento_id == evento_id, Aula.status != "Cancelada"))
    )
    horas_agendadas_por_uc: dict[int, float] = {}
    contagens_uc: dict[int, int] = {}
    for uc_id_r, h_ini, h_fim in res_aulas.fetchall():
        if uc_id_r is None:
            continue
        contagens_uc[uc_id_r] = contagens_uc.get(uc_id_r, 0) + 1
        if h_ini and h_fim:
            seg = (h_fim.hour * 3600 + h_fim.minute * 60) - (h_ini.hour * 3600 + h_ini.minute * 60)
            horas = max(seg / 3600, 0.0)
        else:
            horas = horas_por_aula_evento  # fallback para aulas sem horário
        horas_agendadas_por_uc[uc_id_r] = horas_agendadas_por_uc.get(uc_id_r, 0.0) + horas

    resultado = []
    for uc in ucs:
        if not uc.carga_horaria:
            continue
        horas_ag = horas_agendadas_por_uc.get(uc.id, 0.0)
        horas_faltando = max((uc.carga_horaria or 0) - horas_ag, 0.0)
        aulas_faltando = math.ceil(horas_faltando / horas_por_aula_evento) if horas_faltando > 0 else 0
        resultado.append({
            "uc_id": uc.id,
            "uc_nome": uc.nome,
            "uc_codigo": uc.codigo_uc,
            "etapa": uc.modulo_etapa,
            "carga_horaria": uc.carga_horaria,
            "horas_agendadas": round(horas_ag, 1),
            "horas_faltando": round(horas_faltando, 1),
            "aulas_agendadas": contagens_uc.get(uc.id, 0),
            "aulas_necessarias": math.ceil((uc.carga_horaria or 0) / horas_por_aula_evento),
            "aulas_faltando": aulas_faltando,
        })

    return resultado


# ── Aula Manual ───────────────────────────────────────────────────────────────

def _parse_hhmm(s: str | None, fallback):
    if not s:
        return fallback
    try:
        parts = s.split(":")
        return time(int(parts[0]), int(parts[1]))
    except Exception:
        return fallback


class AulaManualRequest(BaseModel):
    uc_id: int
    data: str           # YYYY-MM-DD
    professor_id: Optional[int] = None
    horario_inicio: Optional[str] = None  # "HH:MM" — sobrescreve horário do evento
    horario_fim: Optional[str] = None


@router.post("/aula-manual/{evento_id}", status_code=201)
async def adicionar_aula_manual(
    evento_id: int,
    body: AulaManualRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """
    Adiciona uma aula manualmente em qualquer data (inclusive feriados).
    Usa horário do evento; marca alterada_manualmente=True.
    """
    res_ev = await db.execute(select(Evento).where(Evento.id == evento_id))
    evento = res_ev.scalar_one_or_none()
    if not evento:
        raise HTTPException(status_code=404, detail="Evento não encontrado")

    res_uc = await db.execute(select(UnidadeCurricular).where(UnidadeCurricular.id == body.uc_id))
    uc = res_uc.scalar_one_or_none()
    if not uc:
        raise HTTPException(status_code=404, detail="UC não encontrada")

    try:
        data_aula = date.fromisoformat(body.data)
    except ValueError:
        raise HTTPException(status_code=422, detail="Data inválida — use YYYY-MM-DD")

    hi = _parse_hhmm(body.horario_inicio, evento.horario_inicio)
    hf = _parse_hhmm(body.horario_fim, evento.horario_fim)
    turno_str = "Manhã"
    if hi:
        h = hi.hour
        turno_str = "Tarde" if 12 <= h < 18 else ("Noite" if h >= 18 else "Manhã")

    tipo_contrato = None
    prof_nome = None
    if body.professor_id:
        res_prof = await db.execute(select(Professor).where(Professor.id == body.professor_id))
        prof = res_prof.scalar_one_or_none()
        if prof:
            tipo_contrato = prof.tipo
            prof_nome = prof.nome

    res_max = await db.execute(
        select(func.max(Aula.numero_aula)).where(Aula.evento_id == evento_id)
    )
    max_num = res_max.scalar_one_or_none() or 0

    nova_aula = Aula(
        evento_id=evento_id,
        unidade_curricular_id=body.uc_id,
        professor_id=body.professor_id,
        data=data_aula,
        horario_inicio=hi,
        horario_fim=hf,
        turno=turno_str,
        status="Agendada",
        tipo="Reposição",
        etapa=uc.modulo_etapa or evento.modulo_etapa_inicial,
        sala=evento.sala,
        numero_aula=max_num + 1,
        tipo_contrato=tipo_contrato,
        alterada_manualmente=True,
    )
    db.add(nova_aula)
    await db.commit()
    await db.refresh(nova_aula)

    return _serializar_aula(nova_aula, nome_prof=prof_nome, nome_uc=uc.nome)


# ── Agendar UC pendente a partir de uma data ─────────────────────────────────

class AgendarUCRequest(BaseModel):
    uc_id: int
    data_inicio: str          # YYYY-MM-DD
    professor_id: Optional[int] = None
    quantidade: Optional[int] = None  # sobrescreve o cálculo automático
    horario_inicio: Optional[str] = None  # "HH:MM" — sobrescreve horário do evento
    horario_fim: Optional[str] = None


@router.post("/agendar-uc/{evento_id}", status_code=201)
async def agendar_uc_pendente(
    evento_id: int,
    body: AgendarUCRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """
    Gera todas as aulas pendentes de uma UC específica a partir de uma data,
    respeitando os dias da semana do evento. Útil para reagendar uma UC que
    foi apagada ou corrigida sem mexer nas demais.
    """
    res_ev = await db.execute(select(Evento).where(Evento.id == evento_id))
    evento = res_ev.scalar_one_or_none()
    if not evento:
        raise HTTPException(status_code=404, detail="Evento não encontrado")

    res_uc = await db.execute(select(UnidadeCurricular).where(UnidadeCurricular.id == body.uc_id))
    uc = res_uc.scalar_one_or_none()
    if not uc:
        raise HTTPException(status_code=404, detail="UC não encontrada")

    try:
        data_inicio = date.fromisoformat(body.data_inicio)
    except ValueError:
        raise HTTPException(status_code=422, detail="Data inválida — use YYYY-MM-DD")

    # Horas por aula — usa horário fornecido ou fallback do evento
    hi = _parse_hhmm(body.horario_inicio, evento.horario_inicio)
    hf = _parse_hhmm(body.horario_fim, evento.horario_fim)
    if hi and hf:
        segundos = (hf.hour * 3600 + hf.minute * 60) - (hi.hour * 3600 + hi.minute * 60)
        horas_por_aula = max(segundos / 3600, 0.5)
    else:
        horas_por_aula = 1.0

    # Quantas aulas já existem para esta UC neste evento
    res_exist = await db.execute(
        select(func.count(Aula.id))
        .where(Aula.evento_id == evento_id, Aula.unidade_curricular_id == body.uc_id, Aula.status != "Cancelada")
    )
    ja_agendadas = res_exist.scalar_one() or 0

    necessarias = math.ceil((uc.carga_horaria or 0) / horas_por_aula)
    faltando = body.quantidade if body.quantidade is not None else max(necessarias - ja_agendadas, 0)

    if faltando <= 0:
        return {"aulas_criadas": 0, "aviso": "UC já está com todas as aulas agendadas"}

    # Dias do evento (0=seg … 6=dom); se vazio, usa todos os dias úteis
    dias_evento: list[int] = evento.dias_semana or [0, 1, 2, 3, 4]

    # Datas já ocupadas por QUALQUER aula deste evento (evita sobreposição)
    res_datas = await db.execute(
        select(Aula.data).where(Aula.evento_id == evento_id, Aula.status != "Cancelada")
    )
    datas_ocupadas = {r[0] for r in res_datas.fetchall()}

    # Próximo número de aula
    res_max = await db.execute(select(func.max(Aula.numero_aula)).where(Aula.evento_id == evento_id))
    max_num = res_max.scalar_one_or_none() or 0

    # Turno
    turno_str = "Manhã"
    if hi:
        h = hi.hour
        turno_str = "Tarde" if 12 <= h < 18 else ("Noite" if h >= 18 else "Manhã")

    # Professor
    tipo_contrato = None
    prof_nome = None
    if body.professor_id:
        res_prof = await db.execute(select(Professor).where(Professor.id == body.professor_id))
        prof = res_prof.scalar_one_or_none()
        if prof:
            tipo_contrato = prof.tipo
            prof_nome = prof.nome

    # Gera aulas caminhando para frente a partir de data_inicio
    from datetime import timedelta
    criadas = []
    data_atual = data_inicio
    limite = data_inicio.replace(year=data_inicio.year + 2)  # teto de 2 anos

    while len(criadas) < faltando and data_atual <= limite:
        # weekday(): 0=seg … 6=dom  (igual ao padrão do sistema)
        if data_atual.weekday() in dias_evento and data_atual not in datas_ocupadas:
            max_num += 1
            aula = Aula(
                evento_id=evento_id,
                unidade_curricular_id=body.uc_id,
                professor_id=body.professor_id,
                data=data_atual,
                horario_inicio=hi,
                horario_fim=hf,
                turno=turno_str,
                status="Agendada",
                tipo="Regular",
                etapa=uc.modulo_etapa or evento.modulo_etapa_inicial,
                sala=evento.sala,
                numero_aula=max_num,
                tipo_contrato=tipo_contrato,
                alterada_manualmente=False,
            )
            db.add(aula)
            datas_ocupadas.add(data_atual)
            criadas.append(aula)
        data_atual += timedelta(days=1)

    await db.commit()
    for a in criadas:
        await db.refresh(a)

    return {
        "aulas_criadas": len(criadas),
        "uc_nome": uc.nome,
        "aulas": [_serializar_aula(a, nome_prof=prof_nome, nome_uc=uc.nome) for a in criadas],
    }


# ── Remover Aula ──────────────────────────────────────────────────────────────

@router.delete("/aula/{aula_id}", status_code=204)
async def remover_aula(
    aula_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Remove permanentemente uma aula do banco."""
    res = await db.execute(select(Aula).where(Aula.id == aula_id))
    aula = res.scalar_one_or_none()
    if not aula:
        raise HTTPException(status_code=404, detail="Aula não encontrada")
    await db.delete(aula)
    await db.commit()


@router.post("/aulas/{aula_id}/numerar")
async def numerar_aula(
    aula_id: int,
    numero: int = Query(..., ge=1),
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Define o número desta aula dentro da UC e propaga sequencialmente para as demais
    aulas da mesma UC no mesmo evento, ordenadas por data e horário."""
    res = await db.execute(select(Aula).where(Aula.id == aula_id))
    aula = res.scalar_one_or_none()
    if not aula:
        raise HTTPException(status_code=404, detail="Aula não encontrada")

    # Todas as aulas da mesma UC no mesmo evento, ordenadas cronologicamente
    filtros_uc = [Aula.evento_id == aula.evento_id]
    if aula.unidade_curricular_id:
        filtros_uc.append(Aula.unidade_curricular_id == aula.unidade_curricular_id)
    elif aula.uc_nome_original:
        filtros_uc.append(Aula.uc_nome_original == aula.uc_nome_original)

    res_todas = await db.execute(
        select(Aula).where(and_(*filtros_uc)).order_by(Aula.data, Aula.horario_inicio, Aula.id)
    )
    todas = res_todas.scalars().all()

    # Agrupa por data: aulas do mesmo dia recebem o mesmo número
    # (ex: dois turnos na mesma data = mesma "aula" da sequência)
    from itertools import groupby as _groupby
    grupos_data: list[tuple[date, list]] = []
    for d, grp in _groupby(todas, key=lambda a: a.data):
        grupos_data.append((d, list(grp)))

    # Descobre o índice do grupo de data da aula selecionada
    data_alvo = aula.data
    idx_grupo = next((i for i, (d, _) in enumerate(grupos_data) if d == data_alvo), None)
    if idx_grupo is None:
        raise HTTPException(status_code=500, detail="Aula não encontrada na sequência")

    total_aulas = sum(len(g) for _, g in grupos_data)
    for i, (_, grupo) in enumerate(grupos_data):
        n = numero + (i - idx_grupo)
        for a in grupo:
            a.numero_aula = n if n >= 1 else None

    await db.commit()
    primeiro = numero - idx_grupo
    return {"ok": True, "total": total_aulas, "primeiro_numero": primeiro if primeiro >= 1 else None}


class VincularAulaRequest(BaseModel):
    evento_id: int
    uc_id: Optional[int] = None
    toda_uc: bool = False  # True = vincular todas as aulas desta UC no evento


async def _vincular_par(aula_a: Aula, evento_id: int, uc_id: Optional[int], db: AsyncSession) -> dict:
    """Vincula uma aula a outra do evento indicado (mesma data/horário). Cria parceira se não existir."""
    if aula_a.evento_id == evento_id:
        raise HTTPException(status_code=422, detail="Não é possível vincular uma aula ao próprio evento")

    if aula_a.grupo_aula_id:
        res_grp = await db.execute(select(Aula).where(Aula.grupo_aula_id == aula_a.grupo_aula_id))
        if len(res_grp.scalars().all()) >= 3:
            raise HTTPException(status_code=422, detail="Grupo já atingiu o máximo de 3 eventos")

    res_b = await db.execute(
        select(Aula).where(
            Aula.evento_id == evento_id,
            Aula.data == aula_a.data,
            Aula.horario_inicio == aula_a.horario_inicio,
        ).limit(1)
    )
    aula_b = res_b.scalar_one_or_none()

    if aula_b is None:
        res_ev = await db.execute(select(Evento).where(Evento.id == evento_id))
        evento_b = res_ev.scalar_one_or_none()
        if not evento_b:
            raise HTTPException(status_code=404, detail="Evento alvo não encontrado")
        h = aula_a.horario_inicio.hour if aula_a.horario_inicio else 8
        turno_str = "Tarde" if 12 <= h < 18 else ("Noite" if h >= 18 else "Manhã")
        aula_b = Aula(
            evento_id=evento_id,
            data=aula_a.data,
            horario_inicio=aula_a.horario_inicio,
            horario_fim=aula_a.horario_fim,
            professor_id=aula_a.professor_id,
            ambiente=aula_a.ambiente,
            sala=aula_a.sala,
            turno=turno_str,
            unidade_curricular_id=uc_id,
            tipo_contrato=aula_a.tipo_contrato,
            status="Agendada",
            tipo="Regular",
            alterada_manualmente=True,
        )
        db.add(aula_b)
        await db.flush()
    else:
        if aula_a.professor_id and not aula_b.professor_id:
            aula_b.professor_id = aula_a.professor_id
        if aula_a.ambiente and not aula_b.ambiente:
            aula_b.ambiente = aula_a.ambiente

    if aula_b.grupo_aula_id and aula_a.grupo_aula_id and aula_b.grupo_aula_id != aula_a.grupo_aula_id:
        raise HTTPException(status_code=422, detail="As aulas já pertencem a grupos distintos")

    grupo_id = aula_a.grupo_aula_id or aula_b.grupo_aula_id
    if grupo_id is None:
        novo_grupo = GrupoAula()
        db.add(novo_grupo)
        await db.flush()
        grupo_id = novo_grupo.id

    aula_a.grupo_aula_id = grupo_id
    aula_b.grupo_aula_id = grupo_id
    return {"grupo_id": grupo_id}


@router.post("/aulas/{aula_id}/vincular")
async def vincular_aula(
    aula_id: int,
    body: VincularAulaRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Vincula esta aula (ou toda a UC) a outra do evento indicado. Cria aulas parceiras se não existirem."""
    res = await db.execute(select(Aula).where(Aula.id == aula_id))
    aula_a = res.scalar_one_or_none()
    if not aula_a:
        raise HTTPException(status_code=404, detail="Aula não encontrada")

    if body.toda_uc:
        # Vincula TODAS as aulas do evento (todas as UCs, todas as datas)
        res_todas = await db.execute(
            select(Aula)
            .where(Aula.evento_id == aula_a.evento_id)
            .order_by(Aula.data, Aula.horario_inicio, Aula.id)
        )
        aulas_todas = res_todas.scalars().all()
        vinculadas = 0
        for a in aulas_todas:
            try:
                await _vincular_par(a, body.evento_id, body.uc_id, db)
                vinculadas += 1
            except HTTPException:
                pass  # ignora aulas já no limite de grupo ou em grupos distintos
        await db.commit()
        return {"ok": True, "vinculadas": vinculadas, "total": len(aulas_todas)}

    # Vincula apenas a aula atual
    await _vincular_par(aula_a, body.evento_id, body.uc_id, db)
    await db.commit()

    last_grupo = aula_a.grupo_aula_id
    res_membros = await db.execute(select(Aula).where(Aula.grupo_aula_id == last_grupo))
    membros = res_membros.scalars().all()
    evento_ids = list({m.evento_id for m in membros})
    res_evs = await db.execute(select(Evento).where(Evento.id.in_(evento_ids)))
    ev_map = {e.id: (e.nome_turma or e.disciplina or str(e.id)) for e in res_evs.scalars().all()}

    return {
        "grupo_id": last_grupo,
        "membros": [
            {"aula_id": m.id, "evento_id": m.evento_id, "nome_evento": ev_map.get(m.evento_id)}
            for m in membros
        ],
    }


@router.delete("/aulas/{aula_id}/vincular", status_code=204)
async def desvincular_aula(
    aula_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Remove esta aula do seu grupo. Se o grupo ficar com ≤1 membro, é desfeito."""
    res = await db.execute(select(Aula).where(Aula.id == aula_id))
    aula = res.scalar_one_or_none()
    if not aula or not aula.grupo_aula_id:
        return

    grupo_id = aula.grupo_aula_id
    aula.grupo_aula_id = None
    await db.flush()

    res_restantes = await db.execute(select(Aula).where(Aula.grupo_aula_id == grupo_id))
    restantes = res_restantes.scalars().all()
    if len(restantes) <= 1:
        for r in restantes:
            r.grupo_aula_id = None
        await db.flush()
        res_grp = await db.execute(select(GrupoAula).where(GrupoAula.id == grupo_id))
        grp = res_grp.scalar_one_or_none()
        if grp:
            await db.delete(grp)

    await db.commit()


@router.post("/gerar-otimizado/{evento_id}")
async def gerar_otimizado(
    evento_id: int,
    body: GerarRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """
    Gera proposta OTIMIZADA usando OR-Tools CP-SAT.
    Resolve TODAS as UCs simultaneamente (vs. greedy UC-a-UC).
    Retorna alocações + análise de impacto para revisão do coordenador.
    NÃO salva no banco — use /confirmar para persistir.
    """
    import math
    from datetime import timedelta
    from app.services.ortools_planejamento import resolver_com_ortools, calcular_impacto
    from app.services.planejamento_service import _horas_aula, _turno, AlocacaoUC
    from app.services.regencia import calcular_regencia_professor
    from app.algorithms.constraint_solver import get_datas_letivas

    # ── Carrega evento ──────────────────────────────────────────────────────────
    res_ev = await db.execute(select(Evento).where(Evento.id == evento_id))
    evento = res_ev.scalar_one_or_none()
    if not evento:
        raise HTTPException(status_code=404, detail="Evento não encontrado")

    horas_por_aula = _horas_aula(evento)

    # ── Datas letivas (mesma lógica do greedy) ──────────────────────────────────
    dias_semana = list(evento.dias_semana or [])
    if not dias_semana:
        res_dias = await db.execute(
            select(Aula.data).where(Aula.evento_id == evento_id).limit(200)
        )
        dias_semana = sorted(set(row[0].weekday() for row in res_dias.fetchall()))
    if not dias_semana:
        raise HTTPException(
            status_code=422,
            detail="Evento sem dias da semana configurados. Configure os dias do evento antes de planejar."
        )
    # Ensino Superior: o dia fixo de cada UC pode estender os dias do evento (ex.: sexta/sábado)
    if body.modo_superior:
        dias_semana = sorted(set(dias_semana) | {d for it in body.ucs for d in (it.dias_semana or [])})

    from app.services.planejamento_service import fim_base_planejamento, fim_do_semestre, inicio_planejamento
    # Início efetivo: a data informada para o módulo (ex.: 2º semestre), se for depois do evento
    inicio_ref = inicio_planejamento(evento.data_inicio, body.ucs)
    data_fim_efetiva = fim_base_planejamento(evento.data_fim, inicio_ref)
    if body.modo_superior and body.clipar_semestre:
        data_fim_efetiva = min(data_fim_efetiva, fim_do_semestre(inicio_ref))

    # Estender data_fim se total de aulas excede datas letivas no período
    # Eventos só-sábado (FIC/51/54) nunca estendem: o período é fixo por design.
    apenas_sabado = set(dias_semana) <= {5}
    ucs_ids = [u.uc_id for u in body.ucs if not u.nao_agendar]
    if ucs_ids and horas_por_aula > 0 and not apenas_sabado:
        res_chs = await db.execute(
            select(UnidadeCurricular.carga_horaria).where(UnidadeCurricular.id.in_(ucs_ids))
        )
        total_aulas_prev = sum(
            math.ceil((row[0] or 0) / horas_por_aula) for row in res_chs.fetchall()
        )
        dias_base = [d for d in dias_semana if d != 5] or dias_semana
        excluir_set_check = {date.fromisoformat(d) for d in (body.datas_excluir or []) if d}
        datas_check = [
            d for d in await get_datas_letivas(inicio_ref, data_fim_efetiva, dias_base, db)
            if d not in excluir_set_check
        ]
        if total_aulas_prev > len(datas_check):
            faltam = total_aulas_prev - len(datas_check)
            extra_cal = int(faltam * 7 / max(len(dias_base), 1)) + 90
            data_fim_efetiva = data_fim_efetiva + timedelta(days=extra_cal)

    # Pool de datas letivas
    dias_sem_sabado = [d for d in dias_semana if d != 5]
    if dias_sem_sabado:
        datas_letivas = await get_datas_letivas(inicio_ref, data_fim_efetiva, dias_sem_sabado, db)
        if 5 in dias_semana:
            datas_letivas += await get_datas_letivas(inicio_ref, data_fim_efetiva, [5], db)
    else:
        datas_letivas = await get_datas_letivas(inicio_ref, data_fim_efetiva, dias_semana, db)

    # Filtra datas explicitamente excluídas (ex: sábados FIC marcados como "sem aula")
    if body.datas_excluir:
        excluir_set = {date.fromisoformat(d) for d in body.datas_excluir if d}
        datas_letivas = [d for d in datas_letivas if d not in excluir_set]

    if not datas_letivas:
        raise HTTPException(
            status_code=422,
            detail="Nenhuma data letiva no período do evento. Verifique o calendário acadêmico."
        )

    # ── Carrega professores e regências ─────────────────────────────────────────
    res_profs = await db.execute(select(Professor).where(Professor.ativo == True))
    todos_profs = list(res_profs.scalars().all())

    regencias: dict[int, dict] = {}
    for prof in todos_profs:
        regencias[prof.id] = await calcular_regencia_professor(prof, db)

    # ── Monta ucs_datas: {uc, datas, preferidos} por UC ─────────────────────────
    ucs_datas_solver = []
    horas_por_uc: dict[int, float] = {}
    data_cursor = 0
    datas_ocupadas: set[date] = set()

    preferidos_global = evento.professores_preferidos or []

    for item in sorted(body.ucs, key=lambda x: x.ordem):
        if item.nao_agendar:
            continue
        res_uc = await db.execute(select(UnidadeCurricular).where(UnidadeCurricular.id == item.uc_id))
        uc = res_uc.scalar_one_or_none()
        if not uc:
            continue

        aulas_necessarias = math.ceil((uc.carga_horaria or 0) / horas_por_aula) if horas_por_aula > 0 else 1
        if aulas_necessarias == 0:
            aulas_necessarias = 1

        # Compute dates for this UC (same cursor logic as greedy)
        dias_semana_uc = item.dias_semana or []
        if dias_semana_uc:
            datas_pool_uc = await get_datas_letivas(inicio_ref, data_fim_efetiva, dias_semana_uc, db)
            cursor_uc = 0
            if item.data_inicio:
                try:
                    dt_ini = date.fromisoformat(item.data_inicio) if isinstance(item.data_inicio, str) else item.data_inicio
                    while cursor_uc < len(datas_pool_uc) and datas_pool_uc[cursor_uc] < dt_ini:
                        cursor_uc += 1
                except (ValueError, TypeError):
                    pass
            datas_uc: list[date] = []
            while len(datas_uc) < aulas_necessarias and cursor_uc < len(datas_pool_uc):
                d = datas_pool_uc[cursor_uc]
                cursor_uc += 1
                if d not in datas_ocupadas:
                    datas_uc.append(d)
        else:
            if item.data_inicio:
                try:
                    dt_ini = date.fromisoformat(item.data_inicio) if isinstance(item.data_inicio, str) else item.data_inicio
                    while data_cursor < len(datas_letivas) and datas_letivas[data_cursor] < dt_ini:
                        datas_ocupadas.add(datas_letivas[data_cursor])
                        data_cursor += 1
                except (ValueError, TypeError):
                    pass
            datas_uc = []
            while len(datas_uc) < aulas_necessarias and data_cursor < len(datas_letivas):
                d = datas_letivas[data_cursor]
                data_cursor += 1
                if d not in datas_ocupadas:
                    datas_uc.append(d)

        datas_ocupadas.update(datas_uc)

        preferidos_uc = list(set(
            preferidos_global + ([item.professor_preferido_id] if item.professor_preferido_id else [])
        ))

        ucs_datas_solver.append({
            "uc": uc,
            "datas": datas_uc,
            "preferidos": preferidos_uc,
        })
        horas_por_uc[uc.id] = (uc.carga_horaria or 0)

    if not ucs_datas_solver:
        raise HTTPException(status_code=422, detail="Nenhuma UC válida para otimizar.")

    # ── Chama OR-Tools ───────────────────────────────────────────────────────────
    try:
        proposta, solver_status, alertas_solver, uc_dias_atribuidos = await resolver_com_ortools(
            evento=evento,
            ucs_datas=ucs_datas_solver,
            todos_profs=todos_profs,
            regencias=regencias,
            db=db,
        )
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Erro no solver: {str(e)}")

    # Ensino Superior: cada UC fica no seu dia fixo (regra do curso), não no dia que o
    # solver escolheu; e UC sem dia definido usa todos os dias do evento.
    dias_item_map = {it.uc_id: sorted(set(it.dias_semana)) for it in body.ucs if it.dias_semana}
    for ud in ucs_datas_solver:
        uid = ud["uc"].id
        if body.modo_superior and uid in dias_item_map:
            uc_dias_atribuidos[uid] = dias_item_map[uid]
        elif not uc_dias_atribuidos.get(uid):
            uc_dias_atribuidos[uid] = dias_semana

    # ── Re-gera datas: atribuição cronológica por track ──────────────────────────
    # Para cada data letiva em ordem cronológica, a UC que "possui" aquele dia
    # (via d_var do CP-SAT) recebe a data desde que ainda tenha orçamento.
    # Múltiplas UCs no mesmo track são servidas em sequência (ordem curriculum),
    # criando blocos contíguos — sem sumiços/reaparecimentos nem dias no dia errado.
    aulas_target_map: dict[int, int] = {
        ud["uc"].id: len(ud["datas"]) for ud in ucs_datas_solver
    }

    # Pool de datas letivas por dia da semana
    day_pool: dict[int, list[date]] = {}
    for dia in dias_semana:
        day_pool[dia] = await get_datas_letivas(
            inicio_ref, data_fim_efetiva, [dia], db
        )

    # Para cada dia da semana, ordem de prioridade das UCs:
    # primárias (track atribuído pelo solver) → secundárias (fallback quando primária esgota)
    day_priority: dict[int, list[int]] = {}
    for dia in dias_semana:
        prim = [i for i, ud in enumerate(ucs_datas_solver)
                if dia in uc_dias_atribuidos.get(ud["uc"].id, dias_semana)]
        fall = [i for i, ud in enumerate(ucs_datas_solver)
                if dia not in uc_dias_atribuidos.get(ud["uc"].id, dias_semana)]
        day_priority[dia] = prim + fall

    # Orçamento por UC (limitado ao planejado pela CH)
    remaining_budget: dict[int, int] = {
        ud["uc"].id: aulas_target_map[ud["uc"].id] for ud in ucs_datas_solver
    }
    new_dates_map: dict[int, list[date]] = {ud["uc"].id: [] for ud in ucs_datas_solver}

    # Processa todas as datas em ordem cronológica
    all_sorted_dates: list[tuple[date, int]] = sorted(
        (d, dia) for dia in dias_semana for d in day_pool[dia]
    )

    usadas_regen: set[date] = set()

    def _distribuir(datas: list[tuple[date, int]], prioridade: dict[int, list[int]]) -> None:
        for d, dia in datas:
            if d in usadas_regen:
                continue
            for uc_idx in prioridade.get(dia, []):
                uc_id = ucs_datas_solver[uc_idx]["uc"].id
                if remaining_budget[uc_id] > 0:
                    new_dates_map[uc_id].append(d)
                    remaining_budget[uc_id] -= 1
                    usadas_regen.add(d)
                    break

    # Ensino Superior: sábado é exceção — só quando não há dia útil livre no semestre
    sabado_excecao = body.modo_superior and 5 in dias_semana and not apenas_sabado
    if sabado_excecao:
        dias_item = {it.uc_id: set(it.dias_semana or []) for it in body.ucs}
        idx_sab = [
            i for i, ud in enumerate(ucs_datas_solver)
            if dias_item.get(ud["uc"].id) == {5} or set(uc_dias_atribuidos.get(ud["uc"].id, [])) == {5}
        ]
        limite_sem = min(data_fim_efetiva, fim_do_semestre(inicio_ref))
        # Dias úteis: o dono do dia primeiro; quando ele termina, a UC de sábado herda o dia
        def _dono(i: int, dia: int) -> bool:
            return dia in uc_dias_atribuidos.get(ucs_datas_solver[i]["uc"].id, dias_semana)

        # Dentro do semestre: cada dia útil só para o dono e, quando ele termina, para a UC
        # de sábado. As demais UCs não "herdam" dias de outras (cada dia é uma UC).
        prio_util = {
            dia: [i for i in day_priority[dia] if i not in idx_sab and _dono(i, dia)] + idx_sab
            for dia in dias_semana if dia != 5
        }
        prio_sab = {5: idx_sab + [i for i in range(len(ucs_datas_solver)) if i not in idx_sab]}
        _distribuir([(d, dia) for d, dia in all_sorted_dates if dia != 5 and d <= limite_sem], prio_util)
        _distribuir([(d, dia) for d, dia in all_sorted_dates if dia == 5 and d <= limite_sem], prio_sab)
        # Sobra (UC que não coube no seu dia): qualquer dia livre, sábado por último
        _distribuir([(d, dia) for d, dia in all_sorted_dates if dia != 5], day_priority)
        _distribuir(all_sorted_dates, day_priority)
    elif body.modo_superior:
        # Superior sem sábado: cada UC no seu dia; outros dias só para o que não couber
        prio_dono = {dia: [i for i in day_priority[dia]
                           if dia in uc_dias_atribuidos.get(ucs_datas_solver[i]["uc"].id, dias_semana)]
                     for dia in dias_semana}
        _distribuir(all_sorted_dates, prio_dono)
        _distribuir(all_sorted_dates, day_priority)
    else:
        _distribuir(all_sorted_dates, day_priority)

    # ── Gap-fill de cauda: preenche a janela de transição final ──────────────────
    # Após os budgets primários esgotarem, podem restar dias no pool na janela entre
    # o penúltimo UC terminar e o último terminar. A UC mais ativa (maior última data)
    # herda esses dias, com orçamento = (dias_liberados × 8 semanas) para não
    # ultrapassar significativamente a CH planejada.
    _MAX_FILL_WEEKS = 8
    used_dates: set[date] = {d for dates in new_dates_map.values() for d in dates}

    all_last_dates = sorted(
        max(dates) for dates in new_dates_map.values() if dates
    )
    fill_cutoff: date | None = all_last_dates[-1] if all_last_dates else None
    fill_start: date | None = all_last_dates[-2] if len(all_last_dates) >= 2 else None

    fill_budget: dict[int, int] = {}
    for ud in ucs_datas_solver:
        uid = ud["uc"].id
        n_proprios = len(uc_dias_atribuidos.get(uid, dias_semana))
        n_liberados = max(0, len(dias_semana) - n_proprios)
        fill_budget[uid] = n_liberados * _MAX_FILL_WEEKS

    remaining_fill: list[tuple[date, int]] = []
    for dia in ([] if body.modo_superior else dias_semana):  # Superior: não passa da CH
        if sabado_excecao and dia == 5:
            continue  # não completa a cauda com sábados
        for d in day_pool[dia]:
            if (d not in used_dates
                    and (fill_cutoff is None or d <= fill_cutoff)
                    and (fill_start is None or d >= fill_start)):
                remaining_fill.append((d, dia))
    remaining_fill.sort()

    for rem_date, _rem_dia in remaining_fill:
        best_uc_fill: dict | None = None
        best_last_fill: date | None = None
        for ud in ucs_datas_solver:
            uid = ud["uc"].id
            if fill_budget.get(uid, 0) <= 0:
                continue
            dates = new_dates_map[uid]
            if not dates:
                continue
            last = max(dates)
            if best_last_fill is None or last > best_last_fill:
                best_last_fill = last
                best_uc_fill = ud
        if best_uc_fill is not None:
            uid = best_uc_fill["uc"].id
            new_dates_map[uid].append(rem_date)
            used_dates.add(rem_date)
            fill_budget[uid] -= 1

    # Pré-requisitos: a dependente só começa depois da última aula do pré-requisito
    # (troca datas entre as duas; nenhum dia do evento fica vago)
    from app.services.prerequisitos import ajustar_datas_por_prerequisito
    for _msg in await ajustar_datas_por_prerequisito(
            db, new_dates_map, body.modo_superior, {ud["uc"].id: ud["uc"].nome for ud in ucs_datas_solver}):
        alertas_solver.setdefault(-1, _msg)

    for ud in ucs_datas_solver:
        ud["datas"] = sorted(new_dates_map[ud["uc"].id])

    # ── Monta alocações no formato padrão ────────────────────────────────────────
    turno = _turno(evento)
    alocacoes_serial = []
    prof_map = {p.id: p for p in todos_profs}
    from app.services import indisponibilidade as indisp_svc
    _ds = [d for ud in ucs_datas_solver for d in ud["datas"]]
    _indisp = await indisp_svc.carregar(db, None, min(_ds), max(_ds)) if _ds else {}

    for uc_data in ucs_datas_solver:
        uc = uc_data["uc"]
        prof_id = proposta.get(uc.id)
        prof = prof_map.get(prof_id) if prof_id else None
        datas_uc = uc_data["datas"]
        dias_uc = uc_dias_atribuidos.get(uc.id, dias_semana)

        justificativa = alertas_solver.get(uc.id) or "Otimizado via CP-SAT"
        if sorted(dias_uc) != sorted(dias_semana) and not alertas_solver.get(uc.id):
            nomes_dias = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"]
            dias_str = "+".join(nomes_dias[d] for d in sorted(dias_uc) if d < 7)
            justificativa = f"Otimizado via CP-SAT · dias fracionados: {dias_str}"

        alocacoes_serial.append({
            "uc_id": uc.id,
            "uc_nome": uc.nome,
            "uc_codigo": uc.codigo_uc or "",
            "etapa": uc.modulo_etapa,
            "carga_horaria": uc.carga_horaria or 0,
            "professor_id": prof_id,
            "professor_nome": prof.nome if prof else None,
            "aulas_necessarias": len(datas_uc),
            "datas_aulas": [d.isoformat() for d in datas_uc],
            "dias_semana_uc": dias_uc,
            "justificativa": justificativa,
            "alerta": alertas_solver.get(uc.id),
            "score": 0.0,
        })
        # Datas finais podem ter mudado depois do solver: avisa indisponibilidade (férias, viagem...)
        if prof_id and datas_uc:
            _ci = indisp_svc.datas_em_conflito(_indisp.get(prof_id), datas_uc, evento.horario_inicio, evento.horario_fim)
            if _ci:
                _a = alocacoes_serial[-1]
                _a["alerta"] = indisp_svc.aviso(prof.nome if prof else None, _ci) + (f" {_a['alerta']}" if _a["alerta"] else "")

    # ── Análise de impacto vs. estado atual ─────────────────────────────────────
    impacto = await calcular_impacto(
        evento_id=evento_id,
        proposta=proposta,
        todos_profs=todos_profs,
        regencias_antes=regencias,
        horas_por_uc=horas_por_uc,
        db=db,
    )

    return {
        "evento_id": evento_id,
        "solver_status": solver_status,
        "alocacoes": alocacoes_serial,
        "impacto": impacto,
        "alertas": {str(k): v for k, v in alertas_solver.items() if v},
    }


@router.get("/datas-bloqueadas")
async def datas_bloqueadas(
    inicio: str,
    fim: str,
    dias_semana: str = "5",  # ex: "5" ou "0,2,4"
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """
    Retorna datas bloqueadas pelo calendário acadêmico em um período.
    Útil para o frontend mostrar visualmente sábados indisponíveis no painel FIC.
    """
    try:
        data_ini = date.fromisoformat(inicio)
        data_fim_q = date.fromisoformat(fim)
    except ValueError:
        raise HTTPException(status_code=422, detail="Datas inválidas. Use formato YYYY-MM-DD.")

    try:
        dias = [int(d.strip()) for d in dias_semana.split(",") if d.strip()]
    except ValueError:
        dias = [5]

    from app.algorithms.constraint_solver import get_datas_letivas
    from sqlalchemy import or_, func as sqlfunc

    # Busca todas as datas do período nos dias solicitados
    todas = []
    current = data_ini
    while current <= data_fim_q:
        if current.weekday() in dias:
            todas.append(current)
        current += timedelta(days=1)

    # Busca bloqueios do calendário
    result = await db.execute(
        select(CalendarioAcademico.data, CalendarioAcademico.tipo, CalendarioAcademico.descricao).where(
            and_(
                CalendarioAcademico.data >= data_ini,
                CalendarioAcademico.data <= data_fim_q,
                or_(
                    CalendarioAcademico.letivo == False,
                    sqlfunc.lower(CalendarioAcademico.tipo).in_([
                        "feriado", "recesso", "ferias", "férias",
                        "folga", "compensacao", "compensação", "sem aula",
                    ]),
                ),
            )
        )
    )
    bloqueios = {row[0]: {"tipo": row[1], "descricao": row[2]} for row in result.fetchall()}

    return {
        "datas": [d.isoformat() for d in todas],
        "bloqueadas": {d.isoformat(): bloqueios[d] for d in todas if d in bloqueios},
    }


@router.post("/gerar/{evento_id}")
async def gerar(
    evento_id: int,
    body: GerarRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """
    Gera proposta de planejamento (não salva). Retorna alocações + análise IA.
    """
    try:
        resultado: PlanejamentoResult = await gerar_planejamento(
            evento_id=evento_id,
            ucs_ordenadas=[u.model_dump() for u in body.ucs],
            db=db,
            modo_superior=body.modo_superior,
            clipar_semestre=body.clipar_semestre,
            datas_excluir=body.datas_excluir,
        )
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Erro no planejamento: {str(e)}")

    alocacoes_serial = [_serializar_alocacao(a) for a in resultado.alocacoes]

    analise = analisar_proprio(resultado)

    return {
        "evento_id": evento_id,
        "alocacoes": alocacoes_serial,
        "regencia_projetada": resultado.regencia_projetada,
        "conflitos": resultado.conflitos,
        "alertas_regencia": resultado.alertas_regencia,
        "total_aulas": resultado.total_aulas,
        "horas_planejadas": resultado.horas_planejadas,
        "analise": analise,
    }


class UCSeducCfg(BaseModel):
    uc_id: int
    dia: int = 1          # 1 = Dia 1, 2 = Dia 2
    aulas_dia: int = 1


class GerarSeducRequest(BaseModel):
    data_inicio: Optional[str] = None
    dia1: int
    dia2: int
    aulas_por_dia: int = 6
    minutos_aula: int = 50
    horario_inicio: Optional[str] = None
    professor_dia1: Optional[int] = None
    professor_dia2: Optional[int] = None
    ucs: list[UCSeducCfg]


@router.post("/gerar-seduc/{evento_id}")
async def gerar_seduc(
    evento_id: int,
    body: GerarSeducRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Proposta SEDUC (2 dias/semana, N aulas de M min por dia, sem horário vago). Não grava."""
    from app.services.planejamento_seduc import gerar_planejamento_seduc

    evento = (await db.execute(select(Evento).where(Evento.id == evento_id))).scalar_one_or_none()
    if not evento:
        raise HTTPException(status_code=404, detail="Evento não encontrado")
    try:
        return await gerar_planejamento_seduc(db, evento, body.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.post("/confirmar/{evento_id}")
async def confirmar(
    evento_id: int,
    body: ConfirmarRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Salva as aulas da proposta no banco."""
    try:
        resultado = await confirmar_planejamento(
            evento_id=evento_id,
            alocacoes=body.alocacoes,
            substituir_futuras=body.substituir_futuras,
            db=db,
        )
        await db.commit()
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Erro ao confirmar: {str(e)}")

    return resultado


# ── Snapshot / Reversão ────────────────────────────────────────────────────────

class DeslocarRequest(BaseModel):
    nova_data: date
    uc_id: Optional[int] = None  # None = evento inteiro; UC = ela e as seguintes
    aula_id: Optional[int] = None  # a partir desta aula: ela e tudo o que vem na mesma data ou depois (qualquer UC)
    assinatura: Optional[str] = None  # obrigatória ao aplicar (vem da prévia)


@router.post("/deslocar/{evento_id}/previa")
async def deslocar_previa(
    evento_id: int,
    body: DeslocarRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(require_pode_deletar_planejamento),
):
    """Prévia do deslocamento do planejamento para uma nova data de início (não grava)."""
    from app.services import deslocamento as svc_desl
    try:
        return await svc_desl.prever(db, evento_id, body.nova_data, body.uc_id, body.aula_id)
    except svc_desl.ErroDeslocamento as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.post("/deslocar/{evento_id}/aplicar")
async def deslocar_aplicar(
    evento_id: int,
    body: DeslocarRequest,
    db: AsyncSession = Depends(get_db),
    user=Depends(require_pode_deletar_planejamento),
):
    """Aplica o deslocamento da prévia (choques são avisados, não bloqueiam). Desfeito pelo Reverter."""
    from app.services import deslocamento as svc_desl
    if not body.assinatura:
        raise HTTPException(status_code=422, detail="Gere a prévia antes de aplicar.")
    try:
        return await svc_desl.aplicar(db, evento_id, body.nova_data, body.uc_id, body.assinatura, user.nome,
                                      aula_id=body.aula_id)
    except svc_desl.ErroDeslocamento as e:
        raise HTTPException(status_code=409 if "mudou" in str(e) else 422, detail=str(e))


@router.get("/snapshot/{evento_id}")
async def get_snapshot(
    evento_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Retorna metadados do snapshot disponível para reversão (se houver)."""
    res = await db.execute(
        select(PlanejamentoSnapshot)
        .where(PlanejamentoSnapshot.evento_id == evento_id)
        .order_by(PlanejamentoSnapshot.criado_em.desc())
        .limit(1)
    )
    snap = res.scalar_one_or_none()
    if not snap:
        return {"disponivel": False}
    return {
        "disponivel": True,
        "snapshot_id": snap.id,
        "total_aulas": snap.total_aulas,
        "descricao": snap.descricao,
        "criado_em": snap.criado_em.isoformat(),
    }


@router.post("/reverter/{evento_id}")
async def reverter_planejamento(
    evento_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """
    Reverte o planejamento do evento ao estado do último snapshot salvo.

    Remove as aulas atuais não alteradas manualmente e restaura as aulas
    do snapshot. Aulas com alterada_manualmente=True são preservadas.
    """
    res = await db.execute(
        select(PlanejamentoSnapshot)
        .where(PlanejamentoSnapshot.evento_id == evento_id)
        .order_by(PlanejamentoSnapshot.criado_em.desc())
        .limit(1)
    )
    snap = res.scalar_one_or_none()
    if not snap:
        raise HTTPException(status_code=404, detail="Nenhum snapshot disponível para este evento.")

    # Deslocamento de datas: volta só as datas das aulas deslocadas
    from app.services import deslocamento as svc_desl
    if svc_desl.eh_snapshot_deslocamento(snap):
        return await svc_desl.reverter(db, snap)

    # Deleta aulas atuais não travadas (para dar lugar ao snapshot)
    res_aulas = await db.execute(
        select(Aula).where(
            and_(
                Aula.evento_id == evento_id,
                Aula.alterada_manualmente == False,
            )
        )
    )
    for aula in res_aulas.scalars().all():
        await db.delete(aula)

    await db.flush()

    # Restaura as aulas do snapshot
    restauradas = 0
    for dados in snap.aulas_snapshot:
        d_str = dados.get("data")
        if not d_str:
            continue

        from datetime import time as _time
        def _parse_time(v):
            if v is None:
                return None
            if isinstance(v, str):
                parts = v.split(":")
                return _time(int(parts[0]), int(parts[1]), int(parts[2]) if len(parts) > 2 else 0)
            return v

        aula = Aula(
            evento_id=evento_id,
            professor_id=dados.get("professor_id"),
            unidade_curricular_id=dados.get("unidade_curricular_id"),
            data=date.fromisoformat(d_str),
            horario_inicio=_parse_time(dados.get("horario_inicio")),
            horario_fim=_parse_time(dados.get("horario_fim")),
            sala=dados.get("sala"),
            ambiente=dados.get("ambiente"),
            numero_aula=dados.get("numero_aula"),
            subturma=dados.get("subturma"),
            etapa=dados.get("etapa"),
            turno=dados.get("turno"),
            tipo_contrato=dados.get("tipo_contrato"),
            status=dados.get("status", "Agendada"),
            tipo=dados.get("tipo", "Regular"),
            observacoes=dados.get("observacoes"),
            alterada_manualmente=dados.get("alterada_manualmente", False),
        )
        db.add(aula)
        restauradas += 1

    # Remove o snapshot usado (só havia 1, o mais recente)
    await db.delete(snap)
    await db.commit()

    return {
        "revertido": True,
        "evento_id": evento_id,
        "aulas_restauradas": restauradas,
    }


@router.get("/regencia-projetada")
async def regencia_projetada(
    evento_id: Optional[int] = None,
    data_inicio: Optional[date] = None,
    data_fim: Optional[date] = None,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """
    Regência dos professores no período.
    Prioridade: datas explícitas > período do evento > semestre atual.
    """
    # Se evento_id fornecido, usa o período do evento
    if evento_id and not data_inicio:
        res_ev = await db.execute(select(Evento).where(Evento.id == evento_id))
        ev = res_ev.scalar_one_or_none()
        if ev and ev.data_inicio and ev.data_fim:
            data_inicio = ev.data_inicio
            data_fim = ev.data_fim

    # Fallback: semestre vigente (ano corrente)
    if not data_inicio:
        from datetime import date as _date
        hoje = _date.today()
        if hoje.month <= 6:
            data_inicio = _date(hoje.year, 1, 1)
            data_fim = _date(hoje.year, 6, 30)
        else:
            data_inicio = _date(hoje.year, 7, 1)
            data_fim = _date(hoje.year, 12, 31)

    res = await db.execute(select(Professor).where(Professor.ativo == True))
    profs = res.scalars().all()

    resultado = []
    for prof in profs:
        reg = await calcular_regencia_professor(prof, db, data_inicio, data_fim)
        resultado.append(reg)

    return sorted(resultado, key=lambda x: x["percentual_regencia"])


# ── Remanejo ───────────────────────────────────────────────────────────────────

class RemanejRequest(BaseModel):
    tipo: str           # "substituicao" | "remarcacao"
    professor_id: Optional[int] = None   # para substituição
    nova_data: Optional[str] = None      # para remarcação (YYYY-MM-DD)


@router.get("/datas-disponiveis/{aula_id}")
async def datas_disponiveis(
    aula_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """
    Retorna datas letivas disponíveis para remarcação de uma aula:
    - Datas futuras do evento que pertencem ao período da aula
    - Excluídas: datas com conflito para o mesmo professor no mesmo horário
    """
    from app.algorithms.constraint_solver import get_datas_letivas, verificar_conflito_professor

    res = await db.execute(select(Aula).where(Aula.id == aula_id))
    aula = res.scalar_one_or_none()
    if not aula:
        raise HTTPException(status_code=404, detail="Aula não encontrada")

    res_ev = await db.execute(select(Evento).where(Evento.id == aula.evento_id))
    evento = res_ev.scalar_one_or_none()
    if not evento:
        raise HTTPException(status_code=404, detail="Evento não encontrado")

    import datetime as _dt
    inicio = aula.data + _dt.timedelta(days=1)

    # Estende até 1 ano à frente para cobrir aulas históricas com data_fim passada
    data_fim = max(evento.data_fim, aula.data + _dt.timedelta(days=365)) if evento.data_fim else aula.data + _dt.timedelta(days=365)

    # Remarcação aceita qualquer dia letivo — não filtra por dia da semana
    todas_letivas = await get_datas_letivas(
        inicio, data_fim, list(range(7)), db
    )

    disponiveis = []
    for d in todas_letivas:
        conflito = False
        if aula.professor_id:
            conflito = await verificar_conflito_professor(
                aula.professor_id, d, aula.horario_inicio, aula.horario_fim, db
            )
        disponiveis.append({
            "data": d.isoformat(),
            "disponivel": not conflito,
            "conflito": conflito,
        })

    return {"aula_id": aula_id, "datas": disponiveis}


@router.post("/remanejo/{aula_id}")
async def remanejo(
    aula_id: int,
    body: RemanejRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """
    Realiza o remanejo de uma aula.

    tipo=substituicao: troca o professor dessa aula (professor_id obrigatório).
    tipo=remarcacao:   marca original como 'Remarcada', cria nova aula em nova_data
                       e aciona cascade nas aulas seguintes do evento.
    """
    from app.services.replanejamento import alterar_aula_e_replaneja

    res = await db.execute(select(Aula).where(Aula.id == aula_id))
    aula = res.scalar_one_or_none()
    if not aula:
        raise HTTPException(status_code=404, detail="Aula não encontrada")

    if body.tipo == "substituicao":
        if not body.professor_id:
            raise HTTPException(status_code=422, detail="professor_id obrigatório para substituição")
        res_prof = await db.execute(select(Professor).where(Professor.id == body.professor_id))
        prof = res_prof.scalar_one_or_none()
        if not prof:
            raise HTTPException(status_code=404, detail="Professor não encontrado")

        aula.professor_id = body.professor_id
        aula.tipo_contrato = prof.tipo
        aula.alterada_manualmente = True
        await db.flush()
        return {"ok": True, "tipo": "substituicao", "aula_id": aula_id, "professor": prof.nome}

    elif body.tipo == "remarcacao":
        if not body.nova_data:
            raise HTTPException(status_code=422, detail="nova_data obrigatória para remarcação")
        try:
            nova_data = date.fromisoformat(body.nova_data)
        except ValueError:
            raise HTTPException(status_code=422, detail="nova_data inválida (use YYYY-MM-DD)")

        # Marca original como Remarcada e trava
        aula.status = "Remarcada"
        aula.alterada_manualmente = True

        # Cria nova aula na data indicada
        res_ev = await db.execute(select(Evento).where(Evento.id == aula.evento_id))
        evento = res_ev.scalar_one_or_none()

        turno_str = "Manhã"
        if aula.horario_inicio:
            h = aula.horario_inicio.hour
            turno_str = "Tarde" if h >= 12 and h < 18 else ("Noite" if h >= 18 else "Manhã")

        nova_aula = Aula(
            evento_id=aula.evento_id,
            professor_id=aula.professor_id,
            unidade_curricular_id=aula.unidade_curricular_id,
            data=nova_data,
            horario_inicio=aula.horario_inicio,
            horario_fim=aula.horario_fim,
            etapa=aula.etapa,
            turno=turno_str,
            numero_aula=aula.numero_aula,
            tipo_contrato=aula.tipo_contrato,
            status="Agendada",
            tipo="Regular",
            alterada_manualmente=True,
            observacoes=f"Remarcada de {aula.data.isoformat()}",
        )
        db.add(nova_aula)

        # Cascade: replaneja aulas futuras desta UC no evento
        await alterar_aula_e_replaneja(
            aula_id=aula_id,
            alteracoes={"status": "Remarcada"},
            replaneja_futuras=True,
            motivo="Remarcação via remanejo",
            usuario_id=None,
            db=db,
        )

        await db.flush()
        return {
            "ok": True,
            "tipo": "remarcacao",
            "aula_original_id": aula_id,
            "nova_data": nova_data.isoformat(),
        }

    else:
        raise HTTPException(status_code=422, detail="tipo deve ser 'substituicao' ou 'remarcacao'")


# ── Otimização Global de Regência ─────────────────────────────────────────────
# Substituída pelo módulo /remanejamento (simulação persistente, relatório, dupla confirmação por senha,
# ponto de restauração e histórico). As rotas antigas aplicavam mudanças sem essas proteções.


class AtribuirUcRequest(BaseModel):
    evento_id: int
    uc_id: int
    professor_id: int


@router.get("/ucs-sem-professor")
async def listar_ucs_sem_professor(
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """UCs com aulas futuras sem professor e os professores que têm a UC cadastrada (candidatos)."""
    from app.services.otimizacao_global_service import ucs_sem_professor
    return await ucs_sem_professor(db)


@router.post("/ucs-sem-professor/atribuir")
async def atribuir_uc_sem_professor(
    body: AtribuirUcRequest,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Põe o professor escolhido nas aulas futuras sem professor da UC."""
    from app.services.otimizacao_global_service import atribuir_professor_uc
    try:
        total = await atribuir_professor_uc(db, body.evento_id, body.uc_id, body.professor_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return {"ok": True, "aulas_atualizadas": total}


# ── Apagar Planejamento ────────────────────────────────────────────────────────

@router.get("/totem")
async def totem_display(
    token: str | None = Query(None),
    data: date | None = None,
    db: AsyncSession = Depends(get_db),
):
    """Endpoint público para display de cronograma diário (totem). Autenticação por token."""
    import os
    totem_token = os.environ.get("TOTEM_TOKEN", "senai-totem-2024")
    if not token or token != totem_token:
        raise HTTPException(status_code=401, detail="Token inválido")

    target_date = data or date.today()

    result = await db.execute(
        select(Aula)
        .where(Aula.data == target_date, Aula.status != "Cancelada")
        .order_by(Aula.horario_inicio, Aula.evento_id)
    )
    aulas = result.scalars().all()

    prof_ids = {p for a in aulas for p in (a.professor_id, a.professor2_id) if p}
    uc_ids = {a.unidade_curricular_id for a in aulas if a.unidade_curricular_id}
    ev_ids = {a.evento_id for a in aulas if a.evento_id}

    profs: dict[int, str] = {}
    if prof_ids:
        res = await db.execute(select(Professor.id, Professor.nome).where(Professor.id.in_(prof_ids)))
        profs = {r[0]: r[1] for r in res.all()}

    ucs: dict[int, str] = {}
    if uc_ids:
        res = await db.execute(select(UnidadeCurricular.id, UnidadeCurricular.nome).where(UnidadeCurricular.id.in_(uc_ids)))
        ucs = {r[0]: r[1] for r in res.all()}

    import re as _re
    eventos: dict[int, str] = {}
    codigos: dict[int, str] = {}
    if ev_ids:
        res = await db.execute(
            select(Evento.id, Evento.disciplina, Evento.nome_turma, OfertaCurso.codigo_evento)
            .outerjoin(OfertaCurso, Evento.oferta_id == OfertaCurso.id)
            .where(Evento.id.in_(ev_ids))
        )
        for ev_id, disciplina, nome_turma, codigo_oferta in res.all():
            # Remove sufixo numérico trailing (ex: "- 18204") para exibir só o nome do curso
            eventos[ev_id] = _re.sub(r'\s*-\s*\d+\s*$', '', disciplina or '').strip()
            # Número do evento: código da oferta vinculada → início do nome_turma ("1089644 – SOLDAGEM...")
            codigos[ev_id] = codigo_oferta or _re.split(r'\s+[–—-]\s+', (nome_turma or '').strip(), maxsplit=1)[0]

    def _turma_label(evento_id: int | None) -> str:
        if not evento_id:
            return ""
        return eventos.get(evento_id) or ""

    return [
        {
            "id": a.id,
            "horario_inicio": str(a.horario_inicio)[:5] if a.horario_inicio else None,
            "horario_fim": str(a.horario_fim)[:5] if a.horario_fim else None,
            "evento": codigos.get(a.evento_id, "") if a.evento_id else "",
            "turma": _turma_label(a.evento_id),
            "uc_nome": ucs.get(a.unidade_curricular_id) or a.uc_nome_original or "",
            # Divisão de turma: "Prof A / Prof B" e "Lab 1 / Lab 2"
            "professor": " / ".join(n for n in (profs.get(a.professor_id), profs.get(a.professor2_id)) if n),
            "ambiente": " / ".join(x for x in (a.ambiente or a.sala, a.ambiente2) if x),
            "status": a.status,
            "subturma": a.subturma,
            "etapa": a.etapa,
        }
        for a in aulas
    ]


@router.delete("/apagar/{evento_id}", status_code=200)
async def apagar_planejamento(
    evento_id: int,
    uc_id: Optional[int] = Query(default=None, description="Se informado, remove apenas as aulas desta UC"),
    db: AsyncSession = Depends(get_db),
    _=Depends(require_pode_deletar_planejamento),
):
    """
    Remove aulas planejadas de um evento do banco de dados.
    - Sem uc_id: remove TODAS as aulas do evento.
    - Com uc_id: remove apenas as aulas da UC especificada.
    O evento em si não é removido.
    """
    filters = [Aula.evento_id == evento_id]
    if uc_id is not None:
        filters.append(Aula.unidade_curricular_id == uc_id)

    result = await db.execute(select(Aula).where(and_(*filters)))
    aulas = result.scalars().all()

    for a in aulas:
        await db.delete(a)
    await db.commit()

    return {"removidas": len(aulas)}
