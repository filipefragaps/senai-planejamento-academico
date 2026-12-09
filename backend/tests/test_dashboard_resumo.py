"""Resumo do Dashboard: pendências (sem docente, choques, indisponibilidade, sem planejamento) e turmas."""
import uuid
from datetime import date, time

from app.models.ambiente import Ambiente
from app.models.aula import Aula
from app.models.coordenacao import Coordenacao
from app.models.evento import Evento
from app.models.nao_regencia import NrAfastamento
from app.models.professor import Professor
from app.services.dashboard_resumo import montar_resumo, periodo
from tests.test_crm import _hdr, _usuario

D = date.fromisoformat
HOJE = D("2032-05-12")  # quarta-feira; ano isolado dos outros testes


def _ev(nome, ini, fim, status="Ativo"):
    return Evento(nome_turma=nome, disciplina="X", carga_horaria_total=40, horas_semanais=8,
                  data_inicio=D(ini), data_fim=D(fim), dias_semana=[0, 2], status=status,
                  horario_inicio=time(19), horario_fim=time(23))


async def _cenario(db):
    tag = uuid.uuid4().hex[:6].upper()
    sala = Ambiente(nome=f"LAB DASH {tag}", sigla=f"LD{tag}", tipo="Laboratório", ativo=True)
    x = Professor(nome=f"PROF X DASH {tag}", tipo="Mensalista", horas_contratadas=40, ativo=True)
    y = Professor(nome=f"PROF Y DASH {tag}", tipo="Horista", horas_contratadas=20, ativo=True)
    db.add_all([sala, x, y])
    await db.flush()
    coord = Coordenacao(nome=f"COORD DASH {tag}", tipo="coordenador", ordem=0, ativo=True)
    db.add(coord)
    await db.flush()
    x.coordenacao_id = coord.id

    e1 = _ev(f"T1 {tag}", "2032-05-01", "2032-05-20")
    e2 = _ev(f"T2 {tag}", "2032-05-01", "2032-06-30")
    novo = _ev(f"NOVO {tag}", "2032-05-25", "2032-07-30", status="Planejado")
    db.add_all([e1, e2, novo])
    await db.flush()

    def aula(ev, d, prof, amb=None):
        return Aula(evento_id=ev.id, professor_id=prof.id if prof else None, data=D(d),
                    horario_inicio=time(19), horario_fim=time(23), status="Agendada", ambiente=amb)

    db.add_all([
        aula(e1, "2032-05-13", x, sala.sigla),  # choque de docente (X) com e2
        aula(e2, "2032-05-13", x),
        aula(e1, "2032-05-17", y, sala.sigla),  # choque de ambiente com e2
        aula(e2, "2032-05-17", None, sala.nome),  # sem docente
        aula(e1, "2032-05-24", x),  # depois do fim do evento (20/05): turma atrasada
    ])
    db.add(NrAfastamento(professor_id=x.id, tipo="Férias", data_inicio=D("2032-05-24"), data_fim=D("2032-05-24")))
    await db.flush()
    return {"x": x.id, "y": y.id, "coord": coord.id, "e1": e1.id, "e2": e2.id, "novo": novo.id}


def _bloco(res, chave):
    return next(b for b in res["atencao"] if b["chave"] == chave)


def _eventos(bloco):
    return {i["evento_id"] for i in bloco["itens"]}


async def test_pendencias_e_turmas(db_session):
    ids = await _cenario(db_session)
    res = await montar_resumo(db_session, "semana", hoje=HOJE)

    assert ids["e2"] in _eventos(_bloco(res, "sem_docente"))
    assert {ids["e1"], ids["e2"]} & _eventos(_bloco(res, "choque_docente"))
    assert {ids["e1"], ids["e2"]} & _eventos(_bloco(res, "choque_ambiente"))
    assert ids["e1"] in _eventos(_bloco(res, "indisponibilidade"))
    assert ids["novo"] in _eventos(_bloco(res, "sem_planejamento"))
    assert ids["e1"] in {t["evento_id"] for t in res["turmas"]["atrasadas"]}
    assert ids["novo"] in {t["evento_id"] for t in res["turmas"]["inicios"]}
    assert len(res["semana"]["dias"]) == 6 and res["semana"]["dias"][2]["hoje"]


async def test_filtro_de_coordenacao_restringe_pendencias_de_docente(db_session):
    ids = await _cenario(db_session)
    outra = Coordenacao(nome="OUTRA DASH", tipo="coordenador", ordem=1, ativo=True)
    db_session.add(outra)
    await db_session.flush()

    da_coord = await montar_resumo(db_session, "semana", coordenacao_id=ids["coord"], hoje=HOJE)
    assert ids["e1"] in _eventos(_bloco(da_coord, "indisponibilidade"))

    fora = await montar_resumo(db_session, "semana", coordenacao_id=outra.id, hoje=HOJE)
    assert ids["e1"] not in _eventos(_bloco(fora, "indisponibilidade"))
    assert not ({ids["e1"], ids["e2"]} & _eventos(_bloco(fora, "choque_docente")))
    # Aulas sem docente não pertencem a coordenação nenhuma: continuam visíveis
    assert ids["e2"] in _eventos(_bloco(fora, "sem_docente"))


def test_periodo_semana_e_mes():
    assert periodo("semana", HOJE) == (D("2032-05-10"), D("2032-05-16"), D("2032-05-03"), D("2032-05-09"))
    assert periodo("mes", HOJE) == (D("2032-05-01"), D("2032-05-31"), D("2032-04-01"), D("2032-04-30"))


async def test_rota_resumo(client, db_session):
    u = await _usuario(db_session, "admin", "ADM DASH")
    r = await client.get("/api/v1/dashboard/resumo?periodo=mes&excluir=1,2", headers=_hdr(u))
    assert r.status_code == 200
    body = r.json()
    assert {"kpis", "atencao", "semana", "regencia", "turmas", "coordenacoes"} <= body.keys()
