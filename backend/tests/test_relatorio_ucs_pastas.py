"""Relatório de UCs por pasta (código do curso) em Excel."""
import io

import openpyxl

from app.models.curso import Curso
from app.models.unidade_curricular import UnidadeCurricular
from tests.test_crm import _hdr, _usuario


async def test_ucs_por_pasta_previa_e_excel(client, db_session):
    admin = await _usuario(db_session, "admin", "AdminRel")
    c = Curso(codigo="99881", nome="TÉCNICO TESTE PASTA", carga_horaria_total=60)
    db_session.add(c)
    await db_session.flush()
    db_session.add_all([
        UnidadeCurricular(curso_id=c.id, codigo_uc="1", nome="UC A", tipo="PRESENCIAL", modulo_etapa="BÁSICO", sequencia=1, carga_horaria=40),
        UnidadeCurricular(curso_id=c.id, codigo_uc="2", nome="UC B", tipo="EAD", modulo_etapa="BÁSICO", sequencia=2, carga_horaria=20),
    ])
    await db_session.flush()

    r = await client.get("/api/v1/relatorios/ucs-pastas", headers=_hdr(admin), params={"pastas": "(99881), 00000"})
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["nao_encontradas"] == ["00000"]
    assert b["cursos"][0] == {"pasta": "99881", "curso": "TÉCNICO TESTE PASTA", "ucs": 2,
                                  "ch_presencial": 40, "ch_ead": 20, "ch_total": 60}

    r = await client.get("/api/v1/relatorios/ucs-pastas/excel", headers=_hdr(admin), params={"pastas": "99881"})
    assert r.status_code == 200, r.text
    ws = openpyxl.load_workbook(io.BytesIO(r.content))["UCs"]
    linhas = [list(x) for x in ws.iter_rows(min_row=2, values_only=True)]
    assert linhas[0] == ["99881", "TÉCNICO TESTE PASTA", "BÁSICO", "UC A", "1", 40, "Presencial"]
    assert linhas[1][-1] == "EaD"
    assert linhas[2][3] == "TOTAL DO CURSO" and linhas[2][5] == 60


async def test_ch_total_do_curso_soma_presencial_e_ead(client, db_session):
    admin = await _usuario(db_session, "admin", "AdminCH")
    c = Curso(codigo="99882", nome="CURSO CH", carga_horaria_total=40)  # importação gravou só a presencial
    db_session.add(c)
    await db_session.flush()
    url = f"/api/v1/cursos/{c.id}/ucs"
    for cod, tipo, ch in (("1", "Presencial", 40), ("2", "EAD", 20)):
        r = await client.post(url, headers=_hdr(admin), json={
            "codigo_uc": cod, "nome": f"UC {cod}", "tipo": tipo, "modulo_etapa": "BÁSICO", "carga_horaria": ch})
        assert r.status_code == 201, r.text
    assert (await client.get(f"/api/v1/cursos/{c.id}", headers=_hdr(admin))).json()["carga_horaria_total"] == 60
