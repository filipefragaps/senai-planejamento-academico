"""Planejamento em lote: professores escolhidos em conjunto para todos os eventos do curso."""
import uuid
from collections import defaultdict
from datetime import date, time

from app.models.atuacao import Atuacao
from app.models.curso import Curso
from app.models.evento import Evento
from app.models.professor import Professor
from app.models.unidade_curricular import UnidadeCurricular
from tests.test_crm import _hdr, _usuario


async def _cenario(db):
    curso = Curso(nome="CURSO LOTE", codigo=f"LOTE{uuid.uuid4().hex[:8]}", carga_horaria_total=400)
    db.add(curso)
    await db.flush()
    u1 = UnidadeCurricular(curso_id=curso.id, codigo_uc="L1", nome="MODELAGEM LOTE", modulo_etapa="1º PERÍODO",
                           sequencia=1, carga_horaria=16)
    u2 = UnidadeCurricular(curso_id=curso.id, codigo_uc="L2", nome="DESENHO LOTE", modulo_etapa="1º PERÍODO",
                           sequencia=2, carga_horaria=16)
    u3 = UnidadeCurricular(curso_id=curso.id, codigo_uc="L3", nome="SEM DOCENTE LOTE", modulo_etapa="1º PERÍODO",
                           sequencia=3, carga_horaria=8)
    u9 = UnidadeCurricular(curso_id=curso.id, codigo_uc="L9", nome="OUTRA ETAPA LOTE", modulo_etapa="2º PERÍODO",
                           sequencia=1, carga_horaria=8)
    x = Professor(nome="PROF X LOTE", tipo="Mensalista", horas_contratadas=40, ativo=True)
    y = Professor(nome="PROF Y LOTE", tipo="Horista", horas_contratadas=40, ativo=True)
    db.add_all([u1, u2, u3, u9, x, y])
    await db.flush()
    db.add_all([
        Atuacao(professor_id=x.id, curso_id=curso.id, disciplina="MODELAGEM LOTE"),
        Atuacao(professor_id=x.id, curso_id=curso.id, disciplina="DESENHO LOTE"),
        Atuacao(professor_id=y.id, curso_id=curso.id, disciplina="MODELAGEM LOTE"),
    ])
    # Duas turmas no mesmo horário: as UCs acontecem em paralelo e disputam os mesmos professores
    evs = []
    for nome in ("TURMA A LOTE", "TURMA B LOTE"):
        ev = Evento(nome_turma=nome, disciplina="CURSO LOTE", carga_horaria_total=400, horas_semanais=20,
                    data_inicio=date(2027, 2, 1), data_fim=date(2027, 6, 30), dias_semana=[0, 1, 2, 3, 4],
                    status="Ativo", horario_inicio=time(19, 0), horario_fim=time(23, 0), curso_id=curso.id)
        db.add(ev)
        evs.append(ev)
    await db.flush()
    return curso, (u1, u2, u3), (x, y), evs


def _por_data_prof(resp):
    uso = defaultdict(list)
    for ev in resp["eventos"]:
        for a in ev["alocacoes"]:
            if a["professor_id"]:
                for d in a["datas_aulas"]:
                    uso[(a["professor_id"], d)].append(ev["evento_id"])
    return uso


async def test_lote_lista_eventos_e_etapas(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    curso, *_ , evs = await _cenario(db_session)
    r = await client.get(f"/api/v1/planejamento-lote/eventos/{curso.id}", headers=_hdr(admin))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["etapas"] == ["1º PERÍODO", "2º PERÍODO"]
    assert {e["id"] for e in body["eventos"]} == {e.id for e in evs}
    assert all(e["etapa_sugerida"] == "1º PERÍODO" for e in body["eventos"])


async def test_lote_escolhe_professores_em_conjunto(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    curso, (u1, u2, u3), (x, y), evs = await _cenario(db_session)
    r = await client.post("/api/v1/planejamento-lote/preview", headers=_hdr(admin), json={
        "curso_id": curso.id,
        "eventos": [{"evento_id": e.id, "modulo": "1º PERÍODO", "motor": "padrao"} for e in evs],
    })
    assert r.status_code == 200, r.text
    resp = r.json()

    # Só a etapa escolhida entra no lote
    nomes = {a["uc_nome"] for ev in resp["eventos"] for a in ev["alocacoes"]}
    assert nomes == {"MODELAGEM LOTE", "DESENHO LOTE", "SEM DOCENTE LOTE"}

    # Nenhum professor em duas turmas na mesma data
    assert all(len(v) == 1 for v in _por_data_prof(resp).values())

    # MODELAGEM em paralelo nas duas turmas: X numa, Y na outra; DESENHO só X pode → uma fica sem
    aloc = {(ev["evento_id"], a["uc_id"]): a for ev in resp["eventos"] for a in ev["alocacoes"]}
    assert {aloc[(e.id, u1.id)]["professor_id"] for e in evs} == {x.id, y.id}
    desenho = [aloc[(e.id, u2.id)]["professor_id"] for e in evs]
    assert sorted(desenho, key=lambda v: v or 0) == [None, x.id]

    motivos = {(s["uc_nome"], s["motivo"]) for s in resp["sem_professor"]}
    assert any(n == "SEM DOCENTE LOTE" and "Nenhum professor habilitado" in m for n, m in motivos)
    assert any(n == "DESENHO LOTE" and "disputam" in m for n, m in motivos)
    assert resp["resumo"]["cobertas"] == 3


async def test_lote_respeita_trava_e_confirma_com_rota_existente(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    curso, (u1, u2, u3), (x, y), evs = await _cenario(db_session)
    a, b = evs
    r = await client.post("/api/v1/planejamento-lote/preview", headers=_hdr(admin), json={
        "curso_id": curso.id,
        "eventos": [{"evento_id": e.id, "modulo": "1º PERÍODO", "motor": "padrao"} for e in evs],
        "travas": [{"evento_id": b.id, "uc_id": u1.id, "professor_id": x.id}],
    })
    assert r.status_code == 200, r.text
    resp = r.json()
    aloc = {(ev["evento_id"], al["uc_id"]): al for ev in resp["eventos"] for al in ev["alocacoes"]}
    assert aloc[(b.id, u1.id)]["professor_id"] == x.id and aloc[(b.id, u1.id)]["travado"]
    assert aloc[(a.id, u1.id)]["professor_id"] == y.id

    # Gravação: mesma rota do planejamento por evento
    for ev in resp["eventos"]:
        rc = await client.post(f"/api/v1/planejamento/confirmar/{ev['evento_id']}", headers=_hdr(admin),
                               json={"alocacoes": ev["alocacoes"], "substituir_futuras": True})
        assert rc.status_code == 200, rc.text


async def test_lote_seleciona_eventos_sem_escolher_curso(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    curso, (u1, u2, u3), (x, y), evs = await _cenario(db_session)
    r = await client.get("/api/v1/planejamento-lote/eventos", headers=_hdr(admin))
    assert r.status_code == 200, r.text
    meus = [e for e in r.json()["eventos"] if e["id"] in {ev.id for ev in evs}]
    assert len(meus) == 2
    assert all(e["curso_id"] == curso.id and e["curso_nome"] == "CURSO LOTE" for e in meus)
    assert all(e["etapas"] == ["1º PERÍODO", "2º PERÍODO"] for e in meus)

    r = await client.post("/api/v1/planejamento-lote/preview", headers=_hdr(admin), json={
        "eventos": [{"evento_id": e.id, "modulo": "1º PERÍODO", "motor": "padrao"} for e in evs],
    })
    assert r.status_code == 200, r.text
    assert r.json()["resumo"]["cobertas"] == 3


async def test_lote_horista_ch_contratada_e_minimo_nao_teto(client, db_session):
    """Horista com 4h/sem contratadas ainda pode pegar uma turma de 20h/sem."""
    admin = await _usuario(db_session, "admin", "Admin")
    curso, (u1, u2, u3), (x, y), evs = await _cenario(db_session)
    y.horas_contratadas = 4
    await db_session.flush()
    r = await client.post("/api/v1/planejamento-lote/preview", headers=_hdr(admin), json={
        "eventos": [{"evento_id": e.id, "modulo": "1º PERÍODO", "motor": "padrao"} for e in evs],
    })
    assert r.status_code == 200, r.text
    aloc = {(ev["evento_id"], a["uc_id"]): a for ev in r.json()["eventos"] for a in ev["alocacoes"]}
    assert {aloc[(e.id, u1.id)]["professor_id"] for e in evs} == {x.id, y.id}


async def test_lote_evento_com_fim_antes_da_etapa_usa_inicio_da_etapa(client, db_session):
    """Evento cadastrado com fim antigo (11/08/2026) e etapa começando em 25/01/2027,
    dia fixo por UC e limitado ao semestre: as datas saem a partir de 25/01/2027."""
    admin = await _usuario(db_session, "admin", "Admin")
    curso, (u1, u2, u3), (x, y), evs = await _cenario(db_session)
    for e in evs:
        e.data_inicio = date(2026, 8, 11)
        e.data_fim = date(2026, 8, 11)
    await db_session.flush()
    for motor in ("otimizado", "padrao"):
        r = await client.post("/api/v1/planejamento-lote/preview", headers=_hdr(admin), json={
            "eventos": [{"evento_id": e.id, "modulo": "1º PERÍODO", "data_inicio": "2027-01-25",
                         "modo_superior": True, "clipar_semestre": True, "motor": motor} for e in evs],
        })
        assert r.status_code == 200, r.text
        resp = r.json()
        datas = [d for ev in resp["eventos"] for a in ev["alocacoes"] for d in a["datas_aulas"]]
        assert datas, (motor, resp)
        assert min(datas) >= "2027-01-25" and max(datas) <= "2027-06-30", motor
        assert all(len(a["datas_aulas"]) == a["aulas_necessarias"]
                   for ev in resp["eventos"] for a in ev["alocacoes"]), motor
        assert all(ev["motor"] == motor for ev in resp["eventos"]), (motor, resp.get("avisos"))


async def test_lote_superior_evento_sem_dias_cadastrados_um_dia_por_uc(client, db_session):
    """Evento sem dias da semana no cadastro (deduz das aulas já gravadas): no Superior cada
    UC fica no seu dia fixo — não em sequência todos os dias —, nos dois motores."""
    from datetime import timedelta
    from app.models.aula import Aula

    admin = await _usuario(db_session, "admin", "Admin")
    curso = Curso(nome="ENG SEM DIAS", codigo=f"SD{uuid.uuid4().hex[:6]}", carga_horaria_total=400)
    db_session.add(curso)
    await db_session.flush()
    for i, (nome, ch) in enumerate([("CALC SD", 80), ("FIS SD", 76), ("ALG SD", 80), ("QUIM SD", 60), ("MET SD", 40)]):
        db_session.add(UnidadeCurricular(curso_id=curso.id, codigo_uc=f"SD{i}", nome=nome, modulo_etapa="SEGUNDO PERÍODO",
                                         sequencia=i + 1, carga_horaria=ch))
    antiga = UnidadeCurricular(curso_id=curso.id, codigo_uc="SDX", nome="ANTIGA SD", modulo_etapa="PRIMEIRO PERÍODO",
                               sequencia=1, carga_horaria=40)
    db_session.add(antiga)
    ev = Evento(nome_turma="TURMA SEM DIAS", disciplina="ENG", carga_horaria_total=400, horas_semanais=20,
                data_inicio=date(2026, 8, 11), data_fim=date(2026, 8, 11), dias_semana=None, status="Ativo",
                horario_inicio=time(8, 0), horario_fim=time(12, 0), curso_id=curso.id)
    db_session.add(ev)
    await db_session.flush()
    for k in [0, 1, 2, 3, 4, 7, 8, 9, 10, 11]:  # aulas antigas de segunda a sexta
        db_session.add(Aula(evento_id=ev.id, unidade_curricular_id=antiga.id, data=date(2026, 8, 17) + timedelta(days=k),
                            horario_inicio=time(8, 0), horario_fim=time(12, 0), status="Planejada"))
    await db_session.flush()

    for motor in ("otimizado", "padrao"):
        r = await client.post("/api/v1/planejamento-lote/preview", headers=_hdr(admin), json={
            "eventos": [{"evento_id": ev.id, "modulo": "SEGUNDO PERÍODO", "data_inicio": "2027-01-25",
                         "modo_superior": True, "clipar_semestre": True, "motor": motor}],
        })
        assert r.status_code == 200, r.text
        alocs = r.json()["eventos"][0]["alocacoes"]
        dias_por_uc = [{date.fromisoformat(d).weekday() for d in a["datas_aulas"]} for a in alocs]
        assert all(len(d) == 1 for d in dias_por_uc), (motor, dias_por_uc)
        assert sorted(next(iter(d)) for d in dias_por_uc) == [0, 1, 2, 3, 4], motor
        assert all(len(a["datas_aulas"]) == a["aulas_necessarias"] for a in alocs), motor


async def test_lote_nao_sugere_pj_mas_aceita_escolha_manual(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    curso, (u1, u2, u3), (x, y), evs = await _cenario(db_session)
    pj = Professor(nome="PROF PJ LOTE", tipo="PJ", horas_contratadas=0, ativo=True)
    db_session.add(pj)
    await db_session.flush()
    db_session.add(Atuacao(professor_id=pj.id, curso_id=curso.id, disciplina="SEM DOCENTE LOTE"))
    await db_session.flush()
    corpo = {"curso_id": curso.id,
             "eventos": [{"evento_id": evs[0].id, "modulo": "1º PERÍODO", "motor": "padrao"}]}

    r = await client.post("/api/v1/planejamento-lote/preview", headers=_hdr(admin), json=corpo)
    assert r.status_code == 200, r.text
    a3 = next(a for a in r.json()["eventos"][0]["alocacoes"] if a["uc_id"] == u3.id)
    assert a3["professor_id"] is None and "PJ" in a3["alerta"]
    assert any(c["professor_id"] == pj.id for c in a3["candidatos"])  # continua disponível para escolha

    r = await client.post("/api/v1/planejamento-lote/preview", headers=_hdr(admin), json={
        **corpo, "travas": [{"evento_id": evs[0].id, "uc_id": u3.id, "professor_id": pj.id}]})
    a3 = next(a for a in r.json()["eventos"][0]["alocacoes"] if a["uc_id"] == u3.id)
    assert a3["professor_id"] == pj.id
