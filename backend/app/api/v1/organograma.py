"""Organograma docente: coordenações / instruções orientadoras e os docentes vinculados a cada uma."""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user
from app.database import get_db
from app.models.coordenacao import Coordenacao, TIPOS_COORDENACAO
from app.models.professor import Professor
from app.models.usuario import Usuario

router = APIRouter(prefix="/organograma", tags=["Organograma"])

PERFIS_EDITAR = {"admin", "coordenador"}


def _exigir_edicao(user: Usuario) -> None:
    if user.perfil not in PERFIS_EDITAR:
        raise HTTPException(status_code=403, detail="Somente admin ou coordenador podem alterar o organograma")


class CoordenacaoIn(BaseModel):
    nome: str = Field(min_length=1, max_length=200)
    tipo: str = "coordenador"
    responsavel_id: int | None = None
    area: str | None = None
    ordem: int = 0


class VinculoIn(BaseModel):
    professor_ids: list[int] = Field(min_length=1)
    coordenacao_id: int | None = None  # None = remover da coordenação


def _docente(p: Professor) -> dict:
    return {
        "id": p.id, "nome": p.nome, "tipo": p.tipo, "area": p.area,
        "horas_contratadas": p.horas_contratadas, "coordenador": bool(p.coordenador),
        "foto": p.foto, "coordenacao_id": p.coordenacao_id,
    }


async def _validar(db: AsyncSession, data: CoordenacaoIn) -> None:
    if data.tipo not in TIPOS_COORDENACAO:
        raise HTTPException(status_code=422, detail="Tipo inválido: use coordenador ou instrutor_orientador")
    if data.responsavel_id is not None:
        ok = (await db.execute(
            select(Professor.id).where(Professor.id == data.responsavel_id)
        )).scalar_one_or_none()
        if not ok:
            raise HTTPException(status_code=422, detail="Responsável não encontrado em Professores")


@router.get("")
async def obter_organograma(
    db: AsyncSession = Depends(get_db),
    user: Usuario = Depends(get_current_user),
):
    coords = (await db.execute(
        select(Coordenacao).where(Coordenacao.ativo == True)  # noqa: E712
        .order_by(Coordenacao.ordem, Coordenacao.nome)
    )).scalars().all()
    profs = (await db.execute(
        select(Professor).where(Professor.ativo == True).order_by(Professor.nome)  # noqa: E712
    )).scalars().all()
    por_id = {p.id: p for p in profs}
    ids_coord = {c.id for c in coords}

    membros: dict[int, list[dict]] = {c.id: [] for c in coords}
    sem: list[dict] = []
    for p in profs:
        if p.coordenacao_id in ids_coord:
            membros[p.coordenacao_id].append(_docente(p))
        else:
            sem.append(_docente(p))

    saida = []
    for c in coords:
        r = por_id.get(c.responsavel_id) if c.responsavel_id else None
        if c.responsavel_id and not r:  # responsável inativo: ainda mostra o nome
            r = await db.get(Professor, c.responsavel_id)
        saida.append({
            "id": c.id, "nome": c.nome, "tipo": c.tipo, "area": c.area, "ordem": c.ordem,
            "responsavel": ({"id": r.id, "nome": r.nome, "foto": r.foto, "ativo": bool(r.ativo)} if r else None),
            "docentes": membros[c.id],
        })
    return {
        "coordenacoes": saida,
        "sem_coordenacao": sem,
        "pode_editar": user.perfil in PERFIS_EDITAR,
    }


@router.post("/coordenacoes", status_code=201)
async def criar_coordenacao(
    data: CoordenacaoIn,
    db: AsyncSession = Depends(get_db),
    user: Usuario = Depends(get_current_user),
):
    _exigir_edicao(user)
    await _validar(db, data)
    c = Coordenacao(
        nome=data.nome.strip(), tipo=data.tipo, responsavel_id=data.responsavel_id,
        area=(data.area or "").strip() or None, ordem=data.ordem,
    )
    db.add(c)
    await db.commit()
    return {"id": c.id}


@router.put("/coordenacoes/{coord_id}")
async def atualizar_coordenacao(
    coord_id: int,
    data: CoordenacaoIn,
    db: AsyncSession = Depends(get_db),
    user: Usuario = Depends(get_current_user),
):
    _exigir_edicao(user)
    c = await db.get(Coordenacao, coord_id)
    if not c or not c.ativo:
        raise HTTPException(status_code=404, detail="Coordenação não encontrada")
    await _validar(db, data)
    c.nome = data.nome.strip()
    c.tipo = data.tipo
    c.responsavel_id = data.responsavel_id
    c.area = (data.area or "").strip() or None
    c.ordem = data.ordem
    await db.commit()
    return {"id": coord_id}


@router.delete("/coordenacoes/{coord_id}", status_code=204)
async def excluir_coordenacao(
    coord_id: int,
    db: AsyncSession = Depends(get_db),
    user: Usuario = Depends(get_current_user),
):
    """Exclui a coordenação; os docentes vinculados voltam para "Sem coordenação"."""
    _exigir_edicao(user)
    c = await db.get(Coordenacao, coord_id)
    if not c:
        raise HTTPException(status_code=404, detail="Coordenação não encontrada")
    await db.execute(update(Professor).where(Professor.coordenacao_id == coord_id).values(coordenacao_id=None))
    await db.delete(c)
    await db.commit()


@router.put("/vinculos")
async def vincular_docentes(
    data: VinculoIn,
    db: AsyncSession = Depends(get_db),
    user: Usuario = Depends(get_current_user),
):
    """Move um ou mais docentes para uma coordenação (ou remove, com coordenacao_id nulo)."""
    _exigir_edicao(user)
    if data.coordenacao_id is not None:
        c = await db.get(Coordenacao, data.coordenacao_id)
        if not c or not c.ativo:
            raise HTTPException(status_code=404, detail="Coordenação não encontrada")
    ids = list(set(data.professor_ids))
    encontrados = (await db.execute(select(Professor.id).where(Professor.id.in_(ids)))).scalars().all()
    faltando = set(ids) - set(encontrados)
    if faltando:
        raise HTTPException(status_code=404, detail=f"Professor(es) não encontrado(s): {sorted(faltando)}")
    await db.execute(update(Professor).where(Professor.id.in_(ids)).values(coordenacao_id=data.coordenacao_id))
    await db.commit()
    return {"atualizados": len(ids)}
