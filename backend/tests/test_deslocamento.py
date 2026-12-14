"""Deslocar o planejamento gravado para uma nova data de início (evento inteiro ou UC e seguintes)."""
import uuid
from datetime import date, time

from sqlalchemy import delete, select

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
                data_inicio=D("2031-02-26"), data_fim=D("2031-03-26"), dias_semana=[0, 2], status="Ativo",
                horario_inicio=time(19), horario_fim=time(23), curso_id=curso.id)
    outro = Evento(nome_turma="OUTRA TURMA DESL", disciplina="X", carga_horaria_total=10, horas_semanais=4,
                   data_inicio=D("2031-03-24"), data_fim=D("2031-03-24"), dias_semana=[0], status="Ativo",
                   horario_inicio=time(19), horario_fim=time(23))
    db.add_all([a, b, x, ev, outro])
    if feriado:
        db.add(CalendarioAcademico(data=feriado, tipo="Feriado", letivo=False))
    await db.flush()

    def aula(evento, uc, d, status="Agendada"):
        return Aula(evento_id=evento.id, unidade_curricular_id=uc.id if uc else None, professor_id=x.id,
                    data=D(d), horario_inicio=time(19), horario_fim=time(23), status=status, ambiente="LAB 1")
    aulas = [aula(ev, a, "2031-02-26", "Realizada")]  # já realizada: não se move
    aulas += [aula(ev, a, d) for d in ("2031-03-03", "2031-03-05", "2031-03-10", "2031-03-12")]
    aulas += [aula(ev, b, d) for d in ("2031-03-17", "2031-03-19", "2031-03-24", "2031-03-26")]
    aulas.append(aula(outro, None, "2031-03-24"))  # X já ocupado na outra turma
    db.add_all(aulas)
    await db.flush()
    return {"ev": ev.id, "a": a.id, "b": b.id, "x": x.id}


async def _datas(db, ev_id, uc_id):
    r = await db.execute(select(Aula.data).where(Aula.evento_id == ev_id, Aula.unidade_curricular_id == uc_id,
                                                 Aula.status == "Agendada")
                         .order_by(Aula.data).execution_options(populate_existing=True))
    return [d.isoformat() for d in r.scalars().all()]


async def test_desloca_evento_mantem_dia_da_semana_pula_feriado_e_reverte(client, db_session):
    try:
        await _desloca_evento(client, db_session)
    finally:
        # O commit da rota é real no SQLite de teste: o feriado não pode vazar para outros testes
        await db_session.rollback()
        await db_session.execute(delete(CalendarioAcademico).where(CalendarioAcademico.data == D("2031-03-19")))
        await db_session.commit()


async def _desloca_evento(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    c = await _cenario(db_session, feriado=D("2031-03-19"))
    db_session.add(NrAfastamento(professor_id=c["x"], tipo="Viagem", data_inicio=D("2031-04-07"), data_fim=D("2031-04-07")))
    await db_session.flush()
    url = f"/api/v1/planejamento/deslocar/{c['ev']}"

    r = await client.post(f"{url}/previa", headers=_hdr(admin), json={"nova_data": "2031-03-17"})
    assert r.status_code == 200, r.text
    p = r.json()
    assert p["aulas_deslocadas"] == 8 and p["inicio_depois"] == "2031-03-17"
    ucs = {u["uc_nome"]: u for u in p["ucs"]}
    # Mesmo horário todo dia: em sequência nas seg/qua a partir da nova data, pulando o feriado (19/03) sem buraco
    assert (ucs["UC A DESL"]["inicio_depois"], ucs["UC A DESL"]["fim_depois"]) == ("2031-03-17", "2031-03-31")
    assert (ucs["UC B DESL"]["inicio_depois"], ucs["UC B DESL"]["fim_depois"]) == ("2031-04-02", "2031-04-14")
    tipos = {(ch["tipo"], ch["data"]) for ch in p["choques"]}
    assert ("docente", "2031-03-24") in tipos       # já está na outra turma
    assert ("indisponivel", "2031-04-07") in tipos  # viagem
    assert ("ambiente", "2031-03-24") in tipos
    assert p["docentes_com_choque"] == ["PROF X DESL"]
    assert any("fim do evento" in a for a in p["avisos"])

    # Assinatura diferente da prévia: recusa
    r = await client.post(f"{url}/aplicar", headers=_hdr(admin), json={"nova_data": "2031-03-17", "assinatura": "x"})
    assert r.status_code == 409
    # Choques não bloqueiam
    r = await client.post(f"{url}/aplicar", headers=_hdr(admin),
                          json={"nova_data": "2031-03-17", "assinatura": p["assinatura"]})
    assert r.status_code == 200, r.text
    assert await _datas(db_session, c["ev"], c["a"]) == ["2031-03-17", "2031-03-24", "2031-03-26", "2031-03-31"]
    ev = await db_session.get(Evento, c["ev"], populate_existing=True)
    assert ev.data_inicio == D("2031-02-26") and ev.data_fim == D("2031-04-14")  # realizada continua em 24/02
    realizada = (await db_session.execute(select(Aula.data).where(Aula.evento_id == c["ev"], Aula.status == "Realizada"))).scalar()
    assert realizada == D("2031-02-26")

    # Reverter desfaz só as datas
    snap = (await client.get(f"/api/v1/planejamento/snapshot/{c['ev']}", headers=_hdr(admin))).json()
    assert snap["disponivel"] and "Deslocamento" in snap["descricao"]
    r = await client.post(f"/api/v1/planejamento/reverter/{c['ev']}", headers=_hdr(admin))
    assert r.status_code == 200 and r.json()["aulas_restauradas"] == 8
    assert await _datas(db_session, c["ev"], c["b"]) == ["2031-03-17", "2031-03-19", "2031-03-24", "2031-03-26"]
    ev = await db_session.get(Evento, c["ev"], populate_existing=True)
    assert ev.data_fim == D("2031-03-26")


async def test_desloca_uc_e_seguintes_e_permissao(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    analista = await _usuario(db_session, "analista", "Analista")
    c = await _cenario(db_session)
    url = f"/api/v1/planejamento/deslocar/{c['ev']}"
    corpo = {"nova_data": "2031-03-31", "uc_id": c["b"]}
    assert (await client.post(f"{url}/previa", headers=_hdr(analista), json=corpo)).status_code == 403

    p = (await client.post(f"{url}/previa", headers=_hdr(admin), json=corpo)).json()
    assert p["aulas_deslocadas"] == 4 and [u["uc_nome"] for u in p["ucs"]] == ["UC B DESL"]
    r = await client.post(f"{url}/aplicar", headers=_hdr(admin), json={**corpo, "assinatura": p["assinatura"]})
    assert r.status_code == 200, r.text
    assert await _datas(db_session, c["ev"], c["b"]) == ["2031-03-31", "2031-04-02", "2031-04-07", "2031-04-09"]
    assert await _datas(db_session, c["ev"], c["a"]) == ["2031-03-03", "2031-03-05", "2031-03-10", "2031-03-12"]

    # Data numa quinta: as aulas continuam seg/qua, com aviso
    p = (await client.post(f"{url}/previa", headers=_hdr(admin),
                           json={"nova_data": "2031-04-17", "uc_id": c["b"]})).json()
    assert p["inicio_depois"] == "2031-04-21" and any("qui" in a for a in p["avisos"])

    # Recuar a UC B para cima da UC A: as datas ocupadas por A são puladas
    p = (await client.post(f"{url}/previa", headers=_hdr(admin),
                           json={"nova_data": "2031-03-10", "uc_id": c["b"]})).json()
    b = p["ucs"][0]
    assert b["inicio_depois"] == "2031-03-17"  # 08 e 10/03 são da UC A


async def test_desloca_a_partir_de_uma_aula_leva_todas_as_ucs_seguintes(client, db_session):
    # O feriado do 1º teste pode sobrar no SQLite compartilhado: este cenário é sem feriado
    await db_session.execute(delete(CalendarioAcademico).where(CalendarioAcademico.data == D("2031-03-19")))
    admin = await _usuario(db_session, "admin", "Admin")
    c = await _cenario(db_session)
    url = f"/api/v1/planejamento/deslocar/{c['ev']}"
    ref = (await db_session.execute(select(Aula.id).where(
        Aula.evento_id == c["ev"], Aula.unidade_curricular_id == c["a"], Aula.data == D("2031-03-10")))).scalar_one()
    realizada = (await db_session.execute(select(Aula.id).where(
        Aula.evento_id == c["ev"], Aula.status == "Realizada"))).scalar_one()

    # Aula já realizada não serve de ponto de partida
    r = await client.post(f"{url}/previa", headers=_hdr(admin), json={"nova_data": "2031-03-17", "aula_id": realizada})
    assert r.status_code == 422

    r = await client.post(f"{url}/previa", headers=_hdr(admin), json={"nova_data": "2031-03-17", "aula_id": ref})
    assert r.status_code == 200, r.text
    p = r.json()
    assert p["aulas_deslocadas"] == 6 and p["inicio_antes"] == "2031-03-10" and p["inicio_depois"] == "2031-03-17"
    r = await client.post(f"{url}/aplicar", headers=_hdr(admin),
                          json={"nova_data": "2031-03-17", "aula_id": ref, "assinatura": p["assinatura"]})
    assert r.status_code == 200, r.text
    # As aulas de A antes da aula escolhida ficam; dali em diante A e B andam uma semana
    assert await _datas(db_session, c["ev"], c["a"]) == ["2031-03-03", "2031-03-05", "2031-03-17", "2031-03-19"]
    assert await _datas(db_session, c["ev"], c["b"]) == ["2031-03-24", "2031-03-26", "2031-03-31", "2031-04-02"]

    # Voltar para trás a partir de uma aula: a de 17/03 volta para 10/03 e tudo o que vem depois recua junto
    ref2 = (await db_session.execute(select(Aula.id).where(
        Aula.evento_id == c["ev"], Aula.data == D("2031-03-17")).execution_options(populate_existing=True))).scalar_one()
    p = (await client.post(f"{url}/previa", headers=_hdr(admin), json={"nova_data": "2031-03-10", "aula_id": ref2})).json()
    assert p["aulas_deslocadas"] == 6 and p["inicio_depois"] == "2031-03-10"
    r = await client.post(f"{url}/aplicar", headers=_hdr(admin),
                          json={"nova_data": "2031-03-10", "aula_id": ref2, "assinatura": p["assinatura"]})
    assert r.status_code == 200, r.text
    assert await _datas(db_session, c["ev"], c["a"]) == ["2031-03-03", "2031-03-05", "2031-03-10", "2031-03-12"]
    assert await _datas(db_session, c["ev"], c["b"]) == ["2031-03-17", "2031-03-19", "2031-03-24", "2031-03-26"]
    ev = await db_session.get(Evento, c["ev"], populate_existing=True)
    assert ev.data_fim == D("2031-03-26")  # o fim do evento acompanha a última aula, também para trás


async def test_horarios_diferentes_por_dia_mantem_dia_da_semana(client, db_session):
    try:
        admin = await _usuario(db_session, "admin", "Admin")
        c = await _cenario(db_session, feriado=D("2031-03-19"))
        quartas = (await db_session.execute(select(Aula).where(
            Aula.evento_id == c["ev"], Aula.status == "Agendada"))).scalars().all()
        for a in quartas:
            if a.data.weekday() == 2:
                a.horario_inicio, a.horario_fim = time(13), time(17)
        await db_session.flush()
        url = f"/api/v1/planejamento/deslocar/{c['ev']}"
        p = (await client.post(f"{url}/previa", headers=_hdr(admin), json={"nova_data": "2031-03-17"})).json()
        r = await client.post(f"{url}/aplicar", headers=_hdr(admin),
                              json={"nova_data": "2031-03-17", "assinatura": p["assinatura"]})
        assert r.status_code == 200, r.text
        rows = (await db_session.execute(select(Aula.data, Aula.horario_inicio).where(
            Aula.evento_id == c["ev"], Aula.status == "Agendada").execution_options(populate_existing=True))).all()
        assert all((d.weekday() == 2) == (h == time(13)) for d, h in rows)  # aula da tarde continua na quarta
        assert D("2031-03-19") not in {d for d, _ in rows}
    finally:
        await db_session.rollback()
        await db_session.execute(delete(CalendarioAcademico).where(CalendarioAcademico.data == D("2031-03-19")))
        await db_session.commit()


async def test_uma_uc_por_dia_mantem_dia_da_semana(client, db_session):
    """Mesmo horário, mas segunda é uma UC e quarta é outra: cada uma continua no seu dia."""
    try:
        await db_session.execute(delete(CalendarioAcademico).where(CalendarioAcademico.data == D("2031-03-19")))
        admin = await _usuario(db_session, "admin", "Admin")
        c = await _cenario(db_session, feriado=D("2031-03-19"))
        for a in (await db_session.execute(select(Aula).where(
                Aula.evento_id == c["ev"], Aula.status == "Agendada"))).scalars().all():
            a.unidade_curricular_id = c["a"] if a.data.weekday() == 0 else c["b"]
        await db_session.flush()
        url = f"/api/v1/planejamento/deslocar/{c['ev']}"
        p = (await client.post(f"{url}/previa", headers=_hdr(admin), json={"nova_data": "2031-03-17"})).json()
        assert p["modo"] == "dia_semana"
        r = await client.post(f"{url}/aplicar", headers=_hdr(admin),
                              json={"nova_data": "2031-03-17", "assinatura": p["assinatura"]})
        assert r.status_code == 200, r.text
        assert all(D(d).weekday() == 0 for d in await _datas(db_session, c["ev"], c["a"]))
        assert all(D(d).weekday() == 2 for d in await _datas(db_session, c["ev"], c["b"]))
        assert "2031-03-19" not in await _datas(db_session, c["ev"], c["b"])
    finally:
        await db_session.rollback()
        await db_session.execute(delete(CalendarioAcademico).where(CalendarioAcademico.data == D("2031-03-19")))
        await db_session.commit()
