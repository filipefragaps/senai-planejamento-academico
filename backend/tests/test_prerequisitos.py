"""Pré-requisitos entre UCs e UCs EaD fora do planejamento na modalidade 31."""
import uuid
from datetime import date, time, timedelta

import pytest

from app.models.curso import Curso
from app.models.evento import Evento
from app.models.unidade_curricular import UnidadeCurricular
from app.services.prerequisitos import aplicar_prerequisitos, ordenar_topologico, violacoes
from tests.test_crm import _hdr, _usuario


def test_troca_datas_sem_deixar_dia_vago():
    # A e B em paralelo (seg/qua para A, ter/qui para B); B depende de A
    seg = date(2027, 2, 1)
    dias = [seg + timedelta(days=7 * s + d) for s in range(4) for d in range(4)]
    datas = {1: [d for d in dias if d.weekday() in (0, 2)], 2: [d for d in dias if d.weekday() in (1, 3)]}
    uniao, n1, n2 = sorted(datas[1] + datas[2]), len(datas[1]), len(datas[2])
    assert violacoes(datas, {2: {1}})
    assert aplicar_prerequisitos(datas, {2: {1}}) == []
    assert max(datas[1]) < min(datas[2])                      # B começa no dia seguinte ao fim de A
    assert sorted(datas[1] + datas[2]) == uniao                # mesmos dias do evento
    assert (len(datas[1]), len(datas[2])) == (n1, n2)          # mesma CH de cada UC


def test_cadeia_e_ordem_topologica():
    assert ordenar_topologico([3, 1, 2], {3: {2}, 2: {1}}) == [1, 2, 3]
    assert ordenar_topologico([1, 2, 3], {}) == [1, 2, 3]
    d0 = date(2027, 3, 1)
    datas = {u: [d0 + timedelta(days=i * 3 + k) for i in range(5)] for k, u in enumerate((1, 2, 3))}
    assert aplicar_prerequisitos(datas, {3: {1, 2}}) == []
    assert min(datas[3]) > max(datas[1]) and min(datas[3]) > max(datas[2])


async def _curso(db, n_ucs=3):
    curso = Curso(nome="CURSO PRE", codigo=f"PRE{uuid.uuid4().hex[:8]}", carga_horaria_total=400,
                  tipo="31 - HABILITAÇÃO TÉCNICA - EDUC. PROF. TÉCNICA")
    db.add(curso)
    await db.flush()
    return curso


async def test_api_cursos_valida_prerequisitos(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    curso = await _curso(db_session)
    outro = await _curso(db_session)
    url = f"/api/v1/cursos/{curso.id}/ucs"
    a = (await client.post(url, headers=_hdr(admin), json={"nome": "UC A", "carga_horaria": 20})).json()
    b = (await client.post(url, headers=_hdr(admin), json={"nome": "UC B", "carga_horaria": 20,
                                                           "pre_requisitos": [a["id"]]})).json()
    assert b["pre_requisitos"] == [a["id"]]
    x = (await client.post(f"/api/v1/cursos/{outro.id}/ucs", headers=_hdr(admin),
                           json={"nome": "UC X", "carga_horaria": 20})).json()

    r = await client.put(f"{url}/{a['id']}", headers=_hdr(admin), json={"pre_requisitos": [b["id"]]})
    assert r.status_code == 400 and "circular" in r.json()["detail"]
    r = await client.put(f"{url}/{a['id']}", headers=_hdr(admin), json={"pre_requisitos": [a["id"]]})
    assert r.status_code == 400
    r = await client.put(f"{url}/{a['id']}", headers=_hdr(admin), json={"pre_requisitos": [x["id"]]})
    assert r.status_code == 400 and "mesmo curso" in r.json()["detail"]

    lista = (await client.get(url, headers=_hdr(admin))).json()
    assert {u["nome"]: u["pre_requisitos"] for u in lista} == {"UC A": [], "UC B": [a["id"]]}
    assert (await client.delete(f"{url}/{a['id']}", headers=_hdr(admin))).status_code == 204
    lista = (await client.get(url, headers=_hdr(admin))).json()
    assert lista[0]["pre_requisitos"] == []


@pytest.mark.parametrize("motor", ["otimizado", "padrao"])
async def test_lote_respeita_prerequisito_e_tira_ead_na_31(client, db_session, motor):
    admin = await _usuario(db_session, "admin", "Admin")
    curso = await _curso(db_session)
    # A dependente vem antes na sequência, para provar que a ordem é corrigida
    dep = UnidadeCurricular(curso_id=curso.id, codigo_uc="P1", nome="MANUTENCAO II", modulo_etapa="MODULO I",
                            sequencia=1, carga_horaria=40)
    livre = UnidadeCurricular(curso_id=curso.id, codigo_uc="P2", nome="DESENHO", modulo_etapa="MODULO I",
                              sequencia=2, carga_horaria=40)
    req = UnidadeCurricular(curso_id=curso.id, codigo_uc="P3", nome="MANUTENCAO I", modulo_etapa="MODULO I",
                            sequencia=3, carga_horaria=40)
    ead = UnidadeCurricular(curso_id=curso.id, codigo_uc="P4", nome="ETICA EAD", tipo="EaD", modulo_etapa="MODULO I",
                            sequencia=4, carga_horaria=20)
    db_session.add_all([dep, livre, req, ead])
    await db_session.flush()
    dep.pre_requisitos = [req.id]
    ev = Evento(nome_turma="TEC PRE 31", disciplina="CURSO PRE", carga_horaria_total=400, horas_semanais=20,
                data_inicio=date(2027, 2, 1), data_fim=date(2027, 6, 30), dias_semana=[0, 1, 2, 3, 4],
                status="Ativo", horario_inicio=time(19, 0), horario_fim=time(23, 0), curso_id=curso.id,
                tipo_modalidade="31 - HABILITAÇÃO TÉCNICA - EDUC. PROF. TÉCNICA")
    db_session.add(ev)
    await db_session.flush()

    r = await client.post("/api/v1/planejamento-lote/preview", headers=_hdr(admin), json={
        "eventos": [{"evento_id": ev.id, "modulo": "MODULO I", "motor": motor}]})
    assert r.status_code == 200, r.text
    resp = r.json()
    e = resp["eventos"][0]
    aloc = {a["uc_nome"]: a for a in e["alocacoes"]}
    assert "ETICA EAD" not in aloc
    assert e["ead_fora"] == [{"uc_id": ead.id, "uc_nome": "ETICA EAD", "carga_horaria": 20}]
    assert aloc["MANUTENCAO II"]["pre_requisitos"] == ["MANUTENCAO I"]
    assert min(aloc["MANUTENCAO II"]["datas_aulas"]) > max(aloc["MANUTENCAO I"]["datas_aulas"])
    assert all(a["datas_aulas"] for a in aloc.values())
    assert not [a for a in resp["avisos"] if "pré-requisito" in a["aviso"]]
