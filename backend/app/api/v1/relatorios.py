from datetime import date
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
import io
from sqlalchemy.ext.asyncio import AsyncSession
from app.database import get_db
from app.services.excel_export import (
    exportar_cronograma_professor,
    exportar_cronograma_contrato,
    exportar_regencia_excel,
    exportar_cronograma_turma,
    exportar_dados_mestres,
    exportar_ofertas_formatado,
    exportar_historico_aulas,
    calcular_ucs_evento,
    exportar_ucs_evento_excel,
)
from app.core.deps import get_current_user

router = APIRouter(prefix="/relatorios", tags=["Relatórios / Exportação"])


@router.get("/cronograma-professor/{professor_id}")
async def exportar_professor_excel(
    professor_id: int,
    data_inicio: date,
    data_fim: date,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    try:
        content = await exportar_cronograma_professor(professor_id, data_inicio, data_fim, db)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))

    return StreamingResponse(
        io.BytesIO(content),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename=cronograma_prof_{professor_id}.xlsx"},
    )


@router.get("/cronograma-contrato/{professor_id}")
async def exportar_contrato_excel(
    professor_id: int,
    data_inicio: date,
    data_fim: date,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    try:
        content = await exportar_cronograma_contrato(professor_id, data_inicio, data_fim, db)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return StreamingResponse(
        io.BytesIO(content),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename=cronograma_contrato_{professor_id}.xlsx"},
    )


@router.get("/regencia")
async def exportar_regencia(
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    content = await exportar_regencia_excel(db)
    return StreamingResponse(
        io.BytesIO(content),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=regencia_docente.xlsx"},
    )


@router.get("/cronograma-turma/{evento_id}")
async def exportar_turma_excel(
    evento_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    try:
        content = await exportar_cronograma_turma(evento_id, db)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))

    return StreamingResponse(
        io.BytesIO(content),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename=cronograma_turma_{evento_id}.xlsx"},
    )


@router.get("/dados-mestres")
async def exportar_dados_mestres_endpoint(
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    content = await exportar_dados_mestres(db)
    return StreamingResponse(
        io.BytesIO(content),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=dados_mestres.xlsx"},
    )


@router.get("/ofertas")
async def exportar_ofertas_endpoint(
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    content = await exportar_ofertas_formatado(db)
    return StreamingResponse(
        io.BytesIO(content),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=ofertas_senai.xlsx"},
    )


@router.get("/ucs-evento/{evento_id}")
async def ucs_por_evento(
    evento_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    try:
        return await calcular_ucs_evento(evento_id, db)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.get("/ucs-evento/{evento_id}/excel")
async def ucs_por_evento_excel(
    evento_id: int,
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    try:
        content = await exportar_ucs_evento_excel(evento_id, db)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return StreamingResponse(
        io.BytesIO(content),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename=ucs_evento_{evento_id}.xlsx"},
    )


@router.get("/historico")
async def exportar_historico_endpoint(
    evento_id: Optional[int] = Query(None),
    professor_id: Optional[int] = Query(None),
    data_inicio: Optional[date] = Query(None),
    data_fim: Optional[date] = Query(None),
    db: AsyncSession = Depends(get_db),
    _=Depends(get_current_user),
):
    content = await exportar_historico_aulas(
        db, evento_id=evento_id, professor_id=professor_id,
        data_inicio=data_inicio, data_fim=data_fim,
    )
    return StreamingResponse(
        io.BytesIO(content),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=cronograma.xlsx"},
    )


def _pastas_lista(pastas: str) -> list[str]:
    import re
    vistos, out = set(), []
    for p in re.split(r"[\s,;]+", pastas or ""):
        p = p.strip().strip("()")
        if p and p not in vistos:
            vistos.add(p)
            out.append(p)
    return out


async def _ucs_das_pastas(db: AsyncSession, pastas: list[str]):
    from sqlalchemy import select
    from app.models.curso import Curso
    from app.models.unidade_curricular import UnidadeCurricular
    cursos = {c.codigo: c for c in (await db.execute(select(Curso).where(Curso.codigo.in_(pastas)))).scalars().all()}
    blocos = []
    for p in pastas:
        c = cursos.get(p)
        if not c:
            continue
        ucs = (await db.execute(
            select(UnidadeCurricular).where(UnidadeCurricular.curso_id == c.id)
            .order_by(UnidadeCurricular.modulo_etapa, UnidadeCurricular.sequencia, UnidadeCurricular.id)
        )).scalars().all()
        blocos.append((c, ucs))
    return blocos, [p for p in pastas if p not in cursos]


def _modalidade_uc(tipo: str | None) -> str:
    t = (tipo or "").strip().upper()
    return "EaD" if t in ("EAD", "EAD/SEMIPRESENCIAL") else ("Híbrido" if t.startswith("H") else "Presencial")


@router.get("/ucs-pastas")
async def ucs_pastas_previa(pastas: str = Query(...), db: AsyncSession = Depends(get_db), _=Depends(get_current_user)):
    blocos, faltando = await _ucs_das_pastas(db, _pastas_lista(pastas))
    return {
        "cursos": [{
            "pasta": c.codigo, "curso": c.nome, "ucs": len(ucs),
            "ch_presencial": sum(u.carga_horaria or 0 for u in ucs if _modalidade_uc(u.tipo) == "Presencial"),
            "ch_ead": sum(u.carga_horaria or 0 for u in ucs if _modalidade_uc(u.tipo) == "EaD"),
            "ch_total": sum(u.carga_horaria or 0 for u in ucs),
        } for c, ucs in blocos],
        "nao_encontradas": faltando,
    }


@router.get("/ucs-pastas/excel")
async def ucs_pastas_excel(pastas: str = Query(...), db: AsyncSession = Depends(get_db), _=Depends(get_current_user)):
    import openpyxl
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
    lista = _pastas_lista(pastas)
    if not lista:
        raise HTTPException(400, "Informe ao menos uma pasta")
    blocos, faltando = await _ucs_das_pastas(db, lista)
    if not blocos:
        raise HTTPException(404, "Nenhuma das pastas foi encontrada: " + ", ".join(faltando))

    wb = openpyxl.Workbook()
    cab_fill = PatternFill("solid", fgColor="1F4E79")
    cab_font = Font(bold=True, color="FFFFFF")
    tot_fill = PatternFill("solid", fgColor="DDEBF7")

    def cabecalho(ws, cols, larguras):
        ws.append(cols)
        for i, w in enumerate(larguras, 1):
            cel = ws.cell(row=1, column=i)
            cel.fill, cel.font = cab_fill, cab_font
            cel.alignment = Alignment(vertical="center", wrap_text=True)
            ws.column_dimensions[get_column_letter(i)].width = w
        ws.freeze_panes = "A2"

    ws = wb.active
    ws.title = "UCs"
    cabecalho(ws, ["Pasta", "Curso", "Módulo / Etapa", "UC", "Código da UC", "Carga Horária", "Modalidade"],
              [10, 50, 30, 60, 14, 14, 13])
    for c, ucs in blocos:
        for u in ucs:
            ws.append([c.codigo, c.nome, u.modulo_etapa or "", u.nome, u.codigo_uc, u.carga_horaria or 0,
                       _modalidade_uc(u.tipo)])
        ws.append([c.codigo, c.nome, "", "TOTAL DO CURSO", "", sum(u.carga_horaria or 0 for u in ucs), ""])
        for cel in ws[ws.max_row]:
            cel.fill, cel.font = tot_fill, Font(bold=True)
    ws.auto_filter.ref = f"A1:G{ws.max_row}"

    rs = wb.create_sheet("Resumo")
    cabecalho(rs, ["Pasta", "Curso", "Nº de UCs", "CH Presencial", "CH EaD", "CH Total"], [10, 50, 11, 14, 11, 11])
    for c, ucs in blocos:
        rs.append([c.codigo, c.nome, len(ucs),
                   sum(u.carga_horaria or 0 for u in ucs if _modalidade_uc(u.tipo) == "Presencial"),
                   sum(u.carga_horaria or 0 for u in ucs if _modalidade_uc(u.tipo) == "EaD"),
                   sum(u.carga_horaria or 0 for u in ucs)])
    if faltando:
        rs.append([])
        rs.append(["Pastas não encontradas: " + ", ".join(faltando)])
        rs.cell(row=rs.max_row, column=1).font = Font(bold=True, color="C00000")

    buf = io.BytesIO()
    wb.save(buf)
    nome = "ucs_pastas_" + "_".join(c.codigo for c, _ in blocos[:6]) + ".xlsx"
    return StreamingResponse(
        io.BytesIO(buf.getvalue()),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename={nome}"},
    )
