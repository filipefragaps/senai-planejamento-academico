"""Grade de ocupação das salas: turno importado (MATUTINO/NOTURNO) e filtro por bloco."""
from datetime import date, time

from app.api.v1.ambientes import turno_canonico
from app.models.ambiente import Ambiente
from app.models.aula import Aula
from app.models.evento import Evento
from tests.test_crm import _hdr, _usuario


def test_turno_canonico():
    assert turno_canonico("NOTURNO") == "Noite"
    assert turno_canonico("Matutino") == "Manhã"
    assert turno_canonico("VESPERTINO") == "Tarde"
    assert turno_canonico("MANHÃ") == "Manhã"
    assert turno_canonico(None, time(19)) == "Noite"
    assert turno_canonico("??", time(13)) == "Tarde"


async def test_grade_vincula_sala_com_turno_importado_e_filtro_de_bloco(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    a6 = Ambiente(bloco="BLOCO 96", nome="ACIONAMENTO 1", sigla="BL 96 - ACIONAMENTO 1", tipo="Laboratório")
    a1 = Ambiente(bloco="BLOCO 91", nome="SALA 1", sigla="BL 91 - 1", tipo="Sala Teórica")
    ev = Evento(nome_turma="TURMA GRADE SALA", disciplina="X", carga_horaria_total=10, horas_semanais=4,
                data_inicio=date(2031, 5, 5), data_fim=date(2031, 5, 9), dias_semana=[0], status="Ativo",
                horario_inicio=time(19), horario_fim=time(23))
    db_session.add_all([a6, a1, ev])
    await db_session.flush()
    db_session.add_all([
        Aula(evento_id=ev.id, data=date(2031, 5, 5), horario_inicio=time(19), horario_fim=time(23),
             turno="NOTURNO", ambiente="BL 96 - ACIONAMENTO 1", status="Agendada", fonte="seduc"),
        Aula(evento_id=ev.id, data=date(2031, 5, 6), horario_inicio=time(7, 30), horario_fim=time(11, 30),
             turno="MATUTINO", ambiente="BL 91 - 1", status="Agendada", fonte="seduc"),
    ])
    await db_session.flush()

    r = await client.get("/api/v1/ambientes/ocupacao", headers=_hdr(admin),
                         params={"data_inicio": "2031-05-05", "data_fim": "2031-05-10", "bloco": "BLOCO 96"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert [a["sigla"] for a in body["ambientes"]] == ["BL 96 - ACIONAMENTO 1"]
    oc = [o for o in body["ocupacoes"] if o["ambiente"] == "BL 96 - ACIONAMENTO 1"]
    assert oc and oc[0]["turno"] == "Noite"
    # A sala do outro bloco está cadastrada: não pode aparecer como "sem correspondência"
    assert "BL 91 - 1" not in body["extras"]
    assert "BLOCO 91" in body["blocos"]

    dbg = (await client.get("/api/v1/ambientes/debug-aulas", headers=_hdr(admin),
                            params={"data_inicio": "2031-05-05", "data_fim": "2031-05-10"})).json()
    res = {v["raw"]: v["resolvido"] for v in dbg["valores_brutos_distintos"]}
    assert res["BL 91 - 1"] == "BL 91 - 1"
