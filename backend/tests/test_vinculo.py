"""Vínculo de aulas entre eventos por abrangência (aula, UC, módulo, evento) e a partir de uma data."""
import uuid
from datetime import date, time

from sqlalchemy import select

from app.models.aula import Aula
from app.models.curso import Curso
from app.models.evento import Evento
from app.models.professor import Professor
from app.models.unidade_curricular import UnidadeCurricular
from tests.test_crm import _hdr, _usuario

D = date.fromisoformat
URL = "/api/v1/planejamento/aulas"


async def _cenario(db):
    curso = Curso(nome="CURSO VINC", codigo=f"VC{uuid.uuid4().hex[:8]}", carga_horaria_total=100)
    db.add(curso)
    await db.flush()
    a = UnidadeCurricular(curso_id=curso.id, codigo_uc="VA", nome="UC A VINC", sequencia=1, carga_horaria=12, modulo_etapa="BÁSICO")
    b = UnidadeCurricular(curso_id=curso.id, codigo_uc="VB", nome="UC B VINC", sequencia=2, carga_horaria=8, modulo_etapa="Básico ")
    c = UnidadeCurricular(curso_id=curso.id, codigo_uc="VCC", nome="UC C VINC", sequencia=3, carga_horaria=8, modulo_etapa="ESPECÍFICO I")
    x = Professor(nome="PROF VINC", tipo="Mensalista", horas_contratadas=40, ativo=True)
    ev = Evento(nome_turma="ORIGEM VINC", disciplina="X", carga_horaria_total=100, horas_semanais=8,
                data_inicio=D("2033-03-07"), data_fim=D("2033-04-30"), dias_semana=[0], status="Ativo",
                horario_inicio=time(19), horario_fim=time(23), curso_id=curso.id)
    alvo = Evento(nome_turma="ALVO VINC", disciplina="Y", carga_horaria_total=100, horas_semanais=8,
                  data_inicio=D("2033-03-07"), data_fim=D("2033-04-30"), dias_semana=[0], status="Ativo",
                  horario_inicio=time(19), horario_fim=time(23))
    db.add_all([a, b, c, x, ev, alvo])
    await db.flush()

    def aula(evento, uc, d, **kw):
        return Aula(evento_id=evento.id, unidade_curricular_id=uc.id if uc else None, professor_id=x.id,
                    data=D(d), horario_inicio=time(19), horario_fim=time(23), status="Agendada", **kw)
    origem = [aula(ev, a, d) for d in ("2033-03-07", "2033-03-14", "2033-03-21")]
    origem += [aula(ev, b, d) for d in ("2033-03-28", "2033-04-04")]
    origem += [aula(ev, c, d) for d in ("2033-04-11", "2033-04-18")]
    # O alvo só tem aula em algumas datas
    pares = [aula(alvo, None, d) for d in ("2033-03-07", "2033-03-14", "2033-04-04", "2033-04-11")]
    db.add_all(origem + pares)
    await db.flush()
    ids = {o.data.isoformat(): o.id for o in origem}
    return {"ev": ev.id, "alvo": alvo.id, "aula": ids, "x": x.id}


async def _grupos(db, evento_id):
    r = await db.execute(select(Aula.data, Aula.grupo_aula_id).where(Aula.evento_id == evento_id)
                         .order_by(Aula.data).execution_options(populate_existing=True))
    return {d.isoformat(): g for d, g in r.all()}


async def test_vincula_uc_a_partir_de_uma_data_sem_criar(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    c = await _cenario(db_session)
    ref = c["aula"]["2033-03-14"]
    corpo = {"evento_id": c["alvo"], "escopo": "uc", "a_partir": True}
    p = (await client.post(f"{URL}/{ref}/vincular/previa", headers=_hdr(admin), json=corpo)).json()
    assert p["total"] == 2 and p["com_par"] == 1 and p["sem_par"] == 1  # 14/03 tem par, 21/03 não
    assert "a partir de 14/03/2033" in p["abrangencia"]

    r = await client.post(f"{URL}/{ref}/vincular", headers=_hdr(admin), json=corpo)
    assert r.status_code == 200 and r.json()["vinculadas"] == 1 and r.json()["criadas"] == 0
    g = await _grupos(db_session, c["ev"])
    assert g["2033-03-14"] and not g["2033-03-07"] and not g["2033-03-21"] and not g["2033-03-28"]
    n_alvo = len((await db_session.execute(select(Aula.id).where(Aula.evento_id == c["alvo"]))).all())
    assert n_alvo == 4  # nada criado no outro evento


async def test_modulo_cria_faltantes_e_desvincular_apaga_as_criadas(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    c = await _cenario(db_session)
    ref = c["aula"]["2033-03-07"]
    corpo = {"evento_id": c["alvo"], "escopo": "modulo", "criar_faltantes": True}
    p = (await client.post(f"{URL}/{ref}/vincular/previa", headers=_hdr(admin), json=corpo)).json()
    assert p["total"] == 5  # A e B (BÁSICO, sem diferença de caixa/espaço); C (ESPECÍFICO I) fica fora
    r = (await client.post(f"{URL}/{ref}/vincular", headers=_hdr(admin), json=corpo)).json()
    assert r["vinculadas"] == 5 and r["criadas"] == 2
    g = await _grupos(db_session, c["ev"])
    assert not g["2033-04-11"]  # UC C não foi vinculada

    # Desvincular o evento inteiro: a prévia aponta as 2 aulas criadas pelo vínculo
    d = (await client.post(f"{URL}/{ref}/desvincular/previa", headers=_hdr(admin), json={"escopo": "evento"})).json()
    assert d["aulas"] == 5 and d["eventos_parceiros"] == ["ALVO VINC"]
    criadas = [x for x in d["criadas"] if x["marcada"]]
    assert sorted(x["data"] for x in criadas) == ["2033-03-21", "2033-03-28"]
    r = await client.post(f"{URL}/{ref}/desvincular", headers=_hdr(admin),
                          json={"escopo": "evento", "apagar_ids": [x["aula_id"] for x in criadas]})
    assert r.status_code == 200 and r.json() == {"ok": True, "desvinculadas": 5, "apagadas": 2}
    assert not any((await _grupos(db_session, c["ev"])).values())
    assert not any((await _grupos(db_session, c["alvo"])).values())
    n_alvo = len((await db_session.execute(select(Aula.id).where(Aula.evento_id == c["alvo"]))).all())
    assert n_alvo == 4  # o outro evento voltou a ser como era


async def test_desvincular_a_partir_de_data_e_reconhece_criada_antiga(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    c = await _cenario(db_session)
    ref = c["aula"]["2033-03-07"]
    # Vínculo legado do evento inteiro (toda_uc) com criação, como o botão antigo fazia
    await client.post(f"{URL}/{ref}/vincular", headers=_hdr(admin),
                      json={"evento_id": c["alvo"], "toda_uc": True, "criar_faltantes": True})
    # Simula aula criada antes da marcação existir
    antiga = (await db_session.execute(select(Aula).where(Aula.evento_id == c["alvo"], Aula.data == D("2033-04-18")))).scalar_one()
    antiga.criada_por_vinculo, antiga.alterada_manualmente = False, True
    await db_session.commit()

    ref2 = c["aula"]["2033-04-04"]
    d = (await client.post(f"{URL}/{ref2}/desvincular/previa", headers=_hdr(admin),
                           json={"escopo": "evento", "a_partir": True})).json()
    assert d["aulas"] == 3  # 04/04, 11/04, 18/04
    por_data = {x["data"]: x for x in d["criadas"]}
    assert por_data["2033-04-18"]["marcada"] is False  # reconhecida como provável criação do vínculo
    r = await client.post(f"{URL}/{ref2}/desvincular", headers=_hdr(admin), json={"escopo": "evento", "a_partir": True})
    assert r.status_code == 200
    g = await _grupos(db_session, c["ev"])
    assert g["2033-03-07"] and g["2033-03-28"]                 # antes da data: continua vinculado
    assert not g["2033-04-04"] and not g["2033-04-18"]          # dali em diante: desvinculado

    # Abrangência UC numa aula sem UC no módulo: erro claro
    r = await client.post(f"{URL}/{ref}/vincular/previa", headers=_hdr(admin), json={"evento_id": c["ev"], "escopo": "uc"})
    assert r.status_code == 422
