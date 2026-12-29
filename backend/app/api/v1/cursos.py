import pathlib
import aiofiles
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, or_
from app.database import get_db
from app.models.curso import Curso
from app.models.unidade_curricular import UnidadeCurricular
from app.schemas.curso import CursoCreate, CursoUpdate, CursoOut, UCCreate, UCUpdate, UCOut, UCReorderItem
from app.core.deps import get_current_user, require_admin

MEDIA_DIR = pathlib.Path(__file__).parent.parent.parent / "media" / "planos_curso"
MEDIA_DIR.mkdir(parents=True, exist_ok=True)
MAX_PDF_SIZE = 25 * 1024 * 1024  # 25 MB

router = APIRouter(prefix="/cursos", tags=["Cursos"])


def _uc_dict(uc: UnidadeCurricular) -> dict:
    return {
        "id": uc.id,
        "curso_id": uc.curso_id,
        "codigo_uc": uc.codigo_uc,
        "nome": uc.nome,
        "tipo": uc.tipo,
        "modulo_etapa": uc.modulo_etapa,
        "sequencia": uc.sequencia,
        "carga_horaria": uc.carga_horaria,
        "pre_requisitos": uc.pre_requisitos or [],
    }


async def _sincronizar_ch(db: AsyncSession, curso_id: int) -> None:
    """CH total do curso = soma das UCs (presenciais + EaD), sempre que o curso tem UCs."""
    await db.flush()
    total = (await db.execute(
        select(func.coalesce(func.sum(UnidadeCurricular.carga_horaria), 0)).where(UnidadeCurricular.curso_id == curso_id)
    )).scalar() or 0
    if total > 0:
        curso = await db.get(Curso, curso_id)
        if curso and curso.carga_horaria_total != total:
            curso.carga_horaria_total = total


async def _validar_prerequisitos(db: AsyncSession, curso_id: int, uc_id: int | None, ids: list[int] | None) -> list[int]:
    """Pré-requisitos: UCs do mesmo curso, sem a própria UC e sem dependência circular."""
    from app.services.prerequisitos import mapa_prerequisitos, tem_ciclo

    ids = list(dict.fromkeys(int(i) for i in (ids or [])))
    if uc_id is not None and uc_id in ids:
        raise HTTPException(status_code=400, detail="Uma UC não pode ser pré-requisito dela mesma")
    res = await db.execute(select(UnidadeCurricular).where(UnidadeCurricular.curso_id == curso_id))
    ucs = res.scalars().all()
    do_curso = {u.id for u in ucs}
    if any(i not in do_curso for i in ids):
        raise HTTPException(status_code=400, detail="Pré-requisito precisa ser uma UC do mesmo curso")
    if uc_id is not None:
        pre = mapa_prerequisitos(ucs)
        pre[uc_id] = set(ids)
        if tem_ciclo(pre):
            raise HTTPException(status_code=400, detail="Pré-requisito circular: uma UC acabaria dependendo dela mesma")
    return ids


@router.get("/", response_model=list[CursoOut])
async def listar_cursos(
    ativo: bool | None = None,
    codigo: str | None = None,
    busca: str | None = None,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    query = select(Curso)
    if ativo is not None:
        query = query.where(Curso.ativo == ativo)
    if codigo:
        query = query.where(Curso.codigo == codigo)
    if busca:
        b = f"%{busca}%"
        query = query.where(or_(Curso.nome.ilike(b), Curso.codigo.ilike(b)))
    result = await db.execute(query.order_by(Curso.nome))
    return result.scalars().all()


@router.post("/", response_model=CursoOut, status_code=201)
async def criar_curso(
    data: CursoCreate,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    result = await db.execute(select(Curso).where(Curso.codigo == data.codigo))
    if result.scalar_one_or_none():
        raise HTTPException(status_code=400, detail="Código de curso já existe")

    curso = Curso(**data.model_dump())
    db.add(curso)
    await db.commit()
    await db.refresh(curso)
    return curso


@router.get("/{curso_id}", response_model=CursoOut)
async def obter_curso(curso_id: int, db: AsyncSession = Depends(get_db), _=Depends(get_current_user)):
    result = await db.execute(select(Curso).where(Curso.id == curso_id))
    curso = result.scalar_one_or_none()
    if not curso:
        raise HTTPException(status_code=404, detail="Curso não encontrado")
    return curso


@router.put("/{curso_id}", response_model=CursoOut)
async def atualizar_curso(
    curso_id: int,
    data: CursoUpdate,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    result = await db.execute(select(Curso).where(Curso.id == curso_id))
    curso = result.scalar_one_or_none()
    if not curso:
        raise HTTPException(status_code=404, detail="Curso não encontrado")

    for campo, valor in data.model_dump(exclude_unset=True).items():
        setattr(curso, campo, valor)
    await db.commit()
    await db.refresh(curso)
    return curso


@router.delete("/{curso_id}", status_code=204)
async def deletar_curso(curso_id: int, db: AsyncSession = Depends(get_db), _=Depends(require_admin)):
    result = await db.execute(select(Curso).where(Curso.id == curso_id))
    curso = result.scalar_one_or_none()
    if not curso:
        raise HTTPException(status_code=404, detail="Curso não encontrado")
    await db.delete(curso)
    await db.commit()


# ── Plano de Curso (PDF) ──────────────────────────────────────────────────────

@router.post("/{curso_id}/plano-pdf", status_code=200)
async def upload_plano_pdf(
    curso_id: int,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    result = await db.execute(select(Curso).where(Curso.id == curso_id))
    curso = result.scalar_one_or_none()
    if not curso:
        raise HTTPException(status_code=404, detail="Curso não encontrado")

    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Apenas arquivos PDF são aceitos")

    conteudo = await file.read()
    if len(conteudo) > MAX_PDF_SIZE:
        raise HTTPException(status_code=413, detail="Arquivo excede o limite de 5 MB")

    # Remove PDF anterior se existir
    arquivo_anterior = MEDIA_DIR / f"curso_{curso_id}.pdf"
    if arquivo_anterior.exists():
        arquivo_anterior.unlink()

    caminho = MEDIA_DIR / f"curso_{curso_id}.pdf"
    async with aiofiles.open(caminho, "wb") as f:
        await f.write(conteudo)

    curso.plano_curso_nome = file.filename
    await db.commit()
    return {"ok": True, "nome": file.filename, "tamanho": len(conteudo)}


@router.get("/{curso_id}/plano-pdf")
async def download_plano_pdf(
    curso_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    result = await db.execute(select(Curso).where(Curso.id == curso_id))
    curso = result.scalar_one_or_none()
    if not curso or not curso.plano_curso_nome:
        raise HTTPException(status_code=404, detail="Plano de curso não encontrado")

    caminho = MEDIA_DIR / f"curso_{curso_id}.pdf"
    if not caminho.exists():
        raise HTTPException(status_code=404, detail="Arquivo não encontrado no servidor")

    return FileResponse(
        path=str(caminho),
        media_type="application/pdf",
        filename=curso.plano_curso_nome,
    )


@router.delete("/{curso_id}/plano-pdf", status_code=204)
async def deletar_plano_pdf(
    curso_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    result = await db.execute(select(Curso).where(Curso.id == curso_id))
    curso = result.scalar_one_or_none()
    if not curso:
        raise HTTPException(status_code=404, detail="Curso não encontrado")

    caminho = MEDIA_DIR / f"curso_{curso_id}.pdf"
    if caminho.exists():
        caminho.unlink()

    curso.plano_curso_nome = None
    await db.commit()


# ── UC endpoints ───────────────────────────────────────────────────────────────

@router.get("/{curso_id}/ucs")
async def listar_ucs(curso_id: int, db: AsyncSession = Depends(get_db), _=Depends(get_current_user)):
    """Retorna a estrutura curricular (UCs) de um curso ordenada por módulo e sequência."""
    res_c = await db.execute(select(Curso).where(Curso.id == curso_id))
    if not res_c.scalar_one_or_none():
        raise HTTPException(status_code=404, detail="Curso não encontrado")

    res = await db.execute(
        select(UnidadeCurricular)
        .where(UnidadeCurricular.curso_id == curso_id)
        .order_by(UnidadeCurricular.modulo_etapa, UnidadeCurricular.sequencia)
    )
    return [_uc_dict(uc) for uc in res.scalars().all()]


@router.post("/{curso_id}/ucs", response_model=UCOut, status_code=201)
async def criar_uc(
    curso_id: int,
    data: UCCreate,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    res_c = await db.execute(select(Curso).where(Curso.id == curso_id))
    if not res_c.scalar_one_or_none():
        raise HTTPException(status_code=404, detail="Curso não encontrado")

    codigo_uc = data.codigo_uc.strip() if data.codigo_uc and data.codigo_uc.strip() else None
    if not codigo_uc:
        # Gera código sequencial único para o curso
        count_res = await db.execute(
            select(func.count()).where(UnidadeCurricular.curso_id == curso_id)
        )
        n = (count_res.scalar() or 0) + 1
        codigo_uc = f"UC{n:03d}"

    # Garante unicidade dentro do curso
    existing = await db.execute(
        select(UnidadeCurricular).where(
            UnidadeCurricular.curso_id == curso_id,
            UnidadeCurricular.codigo_uc == codigo_uc,
        )
    )
    if existing.scalar_one_or_none():
        raise HTTPException(status_code=400, detail=f"Código UC '{codigo_uc}' já existe neste curso")

    # Sequência automática dentro do módulo se não fornecida
    seq = data.sequencia
    if seq is None:
        seq_res = await db.execute(
            select(func.count()).where(
                UnidadeCurricular.curso_id == curso_id,
                UnidadeCurricular.modulo_etapa == data.modulo_etapa,
            )
        )
        seq = (seq_res.scalar() or 0) + 1

    uc = UnidadeCurricular(
        curso_id=curso_id,
        codigo_uc=codigo_uc,
        nome=data.nome,
        tipo=data.tipo,
        modulo_etapa=data.modulo_etapa or None,
        sequencia=seq,
        carga_horaria=data.carga_horaria,
        pre_requisitos=await _validar_prerequisitos(db, curso_id, None, data.pre_requisitos) or None,
    )
    db.add(uc)
    await _sincronizar_ch(db, curso_id)
    await db.commit()
    await db.refresh(uc)
    return uc


@router.put("/{curso_id}/ucs/{uc_id}", response_model=UCOut)
async def atualizar_uc(
    curso_id: int,
    uc_id: int,
    data: UCUpdate,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    res = await db.execute(
        select(UnidadeCurricular).where(
            UnidadeCurricular.id == uc_id,
            UnidadeCurricular.curso_id == curso_id,
        )
    )
    uc = res.scalar_one_or_none()
    if not uc:
        raise HTTPException(status_code=404, detail="UC não encontrada")

    updates = data.model_dump(exclude_unset=True)

    # Se mudou o codigo_uc, verifica unicidade
    if "codigo_uc" in updates and updates["codigo_uc"] != uc.codigo_uc:
        check = await db.execute(
            select(UnidadeCurricular).where(
                UnidadeCurricular.curso_id == curso_id,
                UnidadeCurricular.codigo_uc == updates["codigo_uc"],
                UnidadeCurricular.id != uc_id,
            )
        )
        if check.scalar_one_or_none():
            raise HTTPException(status_code=400, detail="Código UC já existe neste curso")

    if "pre_requisitos" in updates:
        updates["pre_requisitos"] = await _validar_prerequisitos(db, curso_id, uc_id, updates["pre_requisitos"]) or None

    for campo, valor in updates.items():
        setattr(uc, campo, valor)

    await _sincronizar_ch(db, curso_id)
    await db.commit()
    await db.refresh(uc)
    return uc


@router.delete("/{curso_id}/ucs/{uc_id}", status_code=204)
async def deletar_uc(
    curso_id: int,
    uc_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(require_admin),
):
    res = await db.execute(
        select(UnidadeCurricular).where(
            UnidadeCurricular.id == uc_id,
            UnidadeCurricular.curso_id == curso_id,
        )
    )
    uc = res.scalar_one_or_none()
    if not uc:
        raise HTTPException(status_code=404, detail="UC não encontrada")
    res_dep = await db.execute(select(UnidadeCurricular).where(UnidadeCurricular.curso_id == curso_id))
    for outra in res_dep.scalars().all():
        if outra.pre_requisitos and uc_id in outra.pre_requisitos:
            outra.pre_requisitos = [i for i in outra.pre_requisitos if i != uc_id] or None
    await db.delete(uc)
    await _sincronizar_ch(db, curso_id)
    await db.commit()


@router.patch("/{curso_id}/ucs/reorder", status_code=204)
async def reordenar_ucs(
    curso_id: int,
    items: list[UCReorderItem],
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    """Atualiza sequencia (e opcionalmente modulo_etapa) de múltiplas UCs de uma vez."""
    ids = [i.id for i in items]
    res = await db.execute(
        select(UnidadeCurricular).where(
            UnidadeCurricular.curso_id == curso_id,
            UnidadeCurricular.id.in_(ids),
        )
    )
    ucs = {uc.id: uc for uc in res.scalars().all()}

    for item in items:
        uc = ucs.get(item.id)
        if uc:
            uc.sequencia = item.sequencia
            if item.modulo_etapa is not None:
                uc.modulo_etapa = item.modulo_etapa or None

    await db.commit()
