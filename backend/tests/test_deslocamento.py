"""Deslocar o planejamento gravado para uma nova data de início (evento inteiro ou UC e seguintes)."""
import uuid
from datetime import date, time

from sqlalchemy import select

from app.models.aula import Aula
from app.models.calendario import CalendarioAcademico
from app.models.curso import Curso
from app.models.evento import Evento
from app.models.nao_regencia import NrAfastamento
from app.models.professor import Professor
from app.models.unidade_curricular import UnidadeCurricular
from tests.test_crm import _hdr, _usuario

D = date.fromisoformat


async def _cenario(db, feriado: date | None = None):
    curso = Curso(nome="CURSO DESL", codigo=f"DS{uuid.uuid4().hex[:8]}", carga_horaria_total=100)
    db.add(curso)
    await db.flush()
    a = UnidadeCurricular(curso_id=curso.id, codigo_uc="DA", nome="UC A DESL", sequencia=1, carga_horaria=16)
    b = UnidadeCurricular(curso_id=curso.id, codigo_uc="DB", nome="UC B DESL", sequencia=2, carga_horaria=16)
    x = Professor(nome="PROF X DESL", tipo="Mensalista", horas_contratadas=40, ativo=True)
    ev = Evento(nome_turma="TURMA DESL", disciplina="CURSO DESL", carga_horaria_total=100, horas_semanais=8,
                data_inicio=D("2027-02-24"), data_fim=D("2027-03-24"), dias_semana=[0, 2], status="Ativo",
                horario_inicio=time(19), horario_fim=time(23), curso_id=curso.id)
    outro = Evento(nome_turma="OUTRA TURMA DESL", disciplina="X", carga_horaria_total=10, horas_semanais=4,
                   data_inicio=D("2027-03-22"), data_fim=D("2027-03-22"), dias_semana=[0], status="Ativo",
                   horario_inicio=time(19), horario_fim=time(23))
    db.add_all([a, b, x, ev, outro])
    if feriado:
        db.add(CalendarioAcademico(data=feriado, tipo="Feriado", letivo=False))
    await db.flush()

    def aula(evento, uc, d, status="Agendada"):
        return Aula(evento_id=evento.id, unidade_curricular_id=uc.id if uc else None, professor_id=x.id,
                    data=D(d), horario_inicio=time(19), horario_fim=time(23), status=status, ambiente="LAB 1")
    aulas = [aula(ev, a, "2027-02-24", "Realizada")]  # já realizada: não se move
    aulas += [aula(ev, a, d) for d in ("2027-03-01", "2027-03-03", "2027-03-08", "2027-03-10")]
    aulas += [aula(ev, b, d) for d in ("2027-03-15", "2027-03-17", "2027-03-22", "2027-03-24")]
    aulas.append(aula(outro, None, "2027-03-22"))  # X já ocupado na outra turma
    db.add_all(aulas)
    await db.flush()
    return {"ev": ev.id, "a": a.id, "b": b.id, "x": x.id}


async def _datas(db, ev_id, uc_id):
    r = await db.execute(select(Aula.data).where(Aula.evento_id == ev_id, Aula.unidade_curricular_id == uc_id,
                                                 Aula.status == "Agendada")
                         .order_by(Aula.data).execution_options(populate_existing=True))
    return [d.isoformat() for d in r.scalars().all()]


async def test_desloca_evento_mantem_dia_da_semana_pula_feriado_e_reverte(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    c = await _cenario(db_session, feriado=D("2027-03-17"))
    db_session.add(NrAfastamento(professor_id=c["x"], tipo="Viagem", data_inicio=D("2027-04-05"), data_fim=D("2027-04-05")))
    await db_session.flush()
    url = f"/api/v1/planejamento/deslocar/{c['ev']}"

    r = await client.post(f"{url}/previa", headers=_hdr(admin), json={"nova_data": "2027-03-15"})
    assert r.status_code == 200, r.text
    p = r.json()
    assert p["aulas_deslocadas"] == 8 and p["inicio_depois"] == "2027-03-15"
    ucs = {u["uc_nome"]: u for u in p["ucs"]}
    # Segundas: 15, 22, 29/03, 05/04 · Quartas (17/03 feriado): 24, 31/03, 07, 14/04
    assert (ucs["UC A DESL"]["inicio_depois"], ucs["UC A DESL"]["fim_depois"]) == ("2027-03-15", "2027-03-31")
    assert (ucs["UC B DESL"]["inicio_depois"], ucs["UC B DESL"]["fim_depois"]) == ("2027-03-29", "2027-04-14")
    tipos = {(ch["tipo"], ch["data"]) for ch in p["choques"]}
    assert ("docente", "2027-03-22") in tipos       # já está na outra turma
    assert ("indisponivel", "2027-04-05") in tipos  # viagem
    assert ("ambiente", "2027-03-22") in tipos
    assert p["docentes_com_choque"] == ["PROF X DESL"]
    assert any("fim do evento" in a for a in p["avisos"])

    # Assinatura diferente da prévia: recusa
    r = await client.post(f"{url}/aplicar", headers=_hdr(admin), json={"nova_data": "2027-03-15", "assinatura": "x"})
    assert r.status_code == 409
    # Choques não bloqueiam
    r = await client.post(f"{url}/aplicar", headers=_hdr(admin),
                          json={"nova_data": "2027-03-15", "assinatura": p["assinatura"]})
    assert r.status_code == 200, r.text
    assert await _datas(db_session, c["ev"], c["a"]) == ["2027-03-15", "2027-03-22", "2027-03-24", "2027-03-31"]
    ev = await db_session.get(Evento, c["ev"], populate_existing=True)
    assert ev.data_inicio == D("2027-02-24") and ev.data_fim == D("2027-04-14")  # realizada continua em 24/02
    realizada = (await db_session.execute(select(Aula.data).where(Aula.evento_id == c["ev"], Aula.status == "Realizada"))).scalar()
    assert realizada == D("2027-02-24")

    # Reverter desfaz só as datas
    snap = (await client.get(f"/api/v1/planejamento/snapshot/{c['ev']}", headers=_hdr(admin))).json()
    assert snap["disponivel"] and "Deslocamento" in snap["descricao"]
    r = await client.post(f"/api/v1/planejamento/reverter/{c['ev']}", headers=_hdr(admin))
    assert r.status_code == 200 and r.json()["aulas_restauradas"] == 8
    assert await _datas(db_session, c["ev"], c["b"]) == ["2027-03-15", "2027-03-17", "2027-03-22", "2027-03-24"]
    ev = await db_session.get(Evento, c["ev"], populate_existing=True)
    assert ev.data_fim == D("2027-03-24")


async def test_desloca_uc_e_seguintes_e_permissao(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    analista = await _usuario(db_session, "analista", "Analista")
    c = await _cenario(db_session)
    url = f"/api/v1/planejamento/deslocar/{c['ev']}"
    corpo = {"nova_data": "2027-03-29", "uc_id": c["b"]}
    assert (await client.post(f"{url}/previa", headers=_hdr(analista), json=corpo)).status_code == 403

    p = (await client.post(f"{url}/previa", headers=_hdr(admin), json=corpo)).json()
    assert p["aulas_deslocadas"] == 4 and [u["uc_nome"] for u in p["ucs"]] == ["UC B DESL"]
    r = await client.post(f"{url}/aplicar", headers=_hdr(admin), json={**corpo, "assinatura": p["assinatura"]})
    assert r.status_code == 200, r.text
    assert await _datas(db_session, c["ev"], c["b"]) == ["2027-03-29", "2027-03-31", "2027-04-05", "2027-04-07"]
    assert await _datas(db_session, c["ev"], c["a"]) == ["2027-03-01", "2027-03-03", "2027-03-08", "2027-03-10"]

    # Data numa quinta: as aulas continuam seg/qua, com aviso
    p = (await client.post(f"{url}/previa", headers=_hdr(admin),
                           json={"nova_data": "2027-04-15", "uc_id": c["b"]})).json()
    assert p["inicio_depois"] == "2027-04-19" and any("qui" in a for a in p["avisos"])

    # Recuar a UC B para cima da UC A: as datas ocupadas por A são puladas
    p = (await client.post(f"{url}/previa", headers=_hdr(admin),
                           json={"nova_data": "2027-03-08", "uc_id": c["b"]})).json()
    b = p["ucs"][0]
    assert b["inicio_depois"] == "2027-03-15"  # 08 e 10/03 são da UC A
