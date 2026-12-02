"""Otimizar regência: simulação → relatório → dupla senha → ponto de restauração → aplicação → restauração."""
import uuid
from datetime import date, time, timedelta

from sqlalchemy import select

from app.core.security import create_access_token
from app.models.atuacao import Atuacao
from app.models.aula import Aula
from app.models.curso import Curso
from app.models.disponibilidade import DisponibilidadeDetalhada
from app.models.evento import Evento
from app.models.professor import Professor
from app.models.remanejamento import PontoRestauracao, RemanejamentoLog, RemanejamentoProposta
from app.models.unidade_curricular import UnidadeCurricular
from tests.test_crm import _hdr, _usuario

HOJE = date.today()
SEG = HOJE + timedelta(days=(7 - HOJE.weekday()) % 7 or 7)   # próxima segunda-feira
INI, FIM = SEG, SEG + timedelta(days=55)


def _disp(pid, ini=time(7), fim=time(23)):
    return [DisponibilidadeDetalhada(professor_id=pid, dia_semana=d, horario_inicio=ini, horario_fim=fim,
                                     tipo_disponibilidade="Disponível") for d in range(5)]


async def _cenario(db):
    tag = uuid.uuid4().hex[:6]
    curso = Curso(nome=f"TEC REM {tag}", codigo=f"REM{tag}", carga_horaria_total=400)
    db.add(curso)
    await db.flush()
    u1 = UnidadeCurricular(curso_id=curso.id, codigo_uc="R1", nome=f"ELETRICA REM {tag}", modulo_etapa="M1", sequencia=1, carga_horaria=32)
    u2 = UnidadeCurricular(curso_id=curso.id, codigo_uc="R2", nome=f"COMANDOS REM {tag}", modulo_etapa="M1", sequencia=2, carga_horaria=32)
    ub = UnidadeCurricular(curso_id=curso.id, codigo_uc="R3", nome=f"MANHA REM {tag}", modulo_etapa="M1", sequencia=3, carga_horaria=200)
    # M2 sobrecarregado (20h; manhã 20h + noite 8h ≈ 107%); M1 ocioso (40h, 0%)
    m1 = Professor(nome=f"M1 OCIOSO {tag}", tipo="Mensalista", horas_contratadas=40, ativo=True)
    m2 = Professor(nome=f"M2 SOBRECARREGADO {tag}", tipo="Mensalista", horas_contratadas=20, ativo=True)
    p3 = Professor(nome=f"P3 SEM DISP {tag}", tipo="Mensalista", horas_contratadas=40, ativo=True)
    db.add_all([u1, u2, ub, m1, m2, p3])
    await db.flush()
    db.add_all(_disp(m1.id) + _disp(m2.id))
    db.add_all([Atuacao(professor_id=p.id, disciplina=u1.nome) for p in (m1, m2, p3)])
    db.add(Atuacao(professor_id=m2.id, disciplina=u2.nome))
    db.add(Atuacao(professor_id=m2.id, disciplina=ub.nome))
    ev = Evento(nome_turma=f"TURMA NOITE {tag}", disciplina=curso.nome, carga_horaria_total=400, horas_semanais=8,
                data_inicio=SEG - timedelta(days=7), data_fim=FIM, dias_semana=[0, 2], status="Ativo",
                horario_inicio=time(19), horario_fim=time(23), curso_id=curso.id)
    evb = Evento(nome_turma=f"TURMA MANHA {tag}", disciplina=curso.nome, carga_horaria_total=400, horas_semanais=20,
                 data_inicio=SEG - timedelta(days=7), data_fim=FIM, dias_semana=[0, 1, 2, 3, 4], status="Ativo",
                 horario_inicio=time(8), horario_fim=time(12), curso_id=curso.id)
    db.add_all([ev, evb])
    await db.flush()
    # U2 já começou (aula na semana passada) → preservada; U1 só começa depois → pode mudar
    d = SEG - timedelta(days=7)
    db.add(Aula(evento_id=ev.id, unidade_curricular_id=u2.id, professor_id=m2.id, data=d,
                horario_inicio=time(19), horario_fim=time(23), status="Realizada"))
    for dd in (28, 30):
        db.add(Aula(evento_id=ev.id, unidade_curricular_id=u2.id, professor_id=m2.id, data=SEG + timedelta(days=dd),
                    horario_inicio=time(19), horario_fim=time(23)))
    for i in range(8):
        dia = SEG + timedelta(days=7 * (i // 2) + (2 if i % 2 else 0))
        db.add(Aula(evento_id=ev.id, unidade_curricular_id=u1.id, professor_id=m2.id, data=dia,
                    horario_inicio=time(19), horario_fim=time(23), tipo_contrato="Mensalista", etapa="M1"))
    for w in range(8):
        for k in range(5):
            db.add(Aula(evento_id=evb.id, unidade_curricular_id=ub.id, professor_id=m2.id,
                        data=SEG - timedelta(days=7) + timedelta(days=7 * w + k),
                        horario_inicio=time(8), horario_fim=time(12),
                        status="Realizada" if w == 0 else "Agendada"))
    await db.flush()
    return {"ev": ev, "evb": evb, "u1": u1, "u2": u2, "m1": m1, "m2": m2, "p3": p3, "curso": curso,
            "u1_id": u1.id, "u2_id": u2.id, "m1_id": m1.id, "m2_id": m2.id, "curso_id": curso.id, "u2_nome": u2.nome}


async def _aulas_u1(db, c):
    res = await db.execute(select(Aula).where(Aula.unidade_curricular_id == c["u1_id"])
                           .execution_options(populate_existing=True))
    return sorted(res.scalars().all(), key=lambda a: a.data)


async def _simular(client, hdr, c):
    r = await client.post("/api/v1/remanejamento/simular", headers=hdr, json={
        "periodo_inicio": INI.isoformat(), "periodo_fim": FIM.isoformat(), "curso_ids": [c["curso_id"]],
        "tempo_limite": 20})
    assert r.status_code == 200, r.text
    return r.json()


async def test_fluxo_completo_com_dupla_senha_ponto_e_restauracao(client, db_session):
    coord = await _usuario(db_session, "coordenador", "Coord Rem")
    hdr = _hdr(coord)
    c = await _cenario(db_session)

    prop = await _simular(client, hdr, c)
    res = prop["resultado"]
    alts = {a["uc_id"]: a for a in res["alteracoes"]}
    assert prop["status"] == "simulada" and prop["codigo"].startswith("REM-")
    assert alts[c["u1_id"]]["prof_atual"]["id"] == c["m2_id"]
    assert alts[c["u1_id"]]["prof_novo"]["id"] == c["m1_id"]          # P3 não tem disponibilidade cadastrada
    assert c["u2_id"] not in alts                                       # iniciada → preservada
    assert any(p["uc"] == c["u2_nome"] and p["motivo"] == "UC em andamento" for p in res["preservadas"])
    assert any("sem disponibilidade" in p["texto"] for p in res["pendencias"])
    doc = {d["professor_id"]: d for d in res["docentes"]}
    assert doc[c["m1_id"]]["pct_depois"] > doc[c["m1_id"]]["pct_antes"]
    assert doc[c["m2_id"]]["pct_depois"] < doc[c["m2_id"]]["pct_antes"]
    assert prop["validacao"] in ("validada", "ressalvas")
    # Simular não altera nada
    assert all(a.professor_id == c["m2_id"] for a in await _aulas_u1(db_session, c))

    url = f"/api/v1/remanejamento/propostas/{prop['id']}"
    # Senha errada na 1ª etapa
    r = await client.post(f"{url}/confirmacao/etapa1", headers=hdr, json={"senha": "errada", "versao": prop["versao"]})
    assert r.status_code == 401
    r = await client.post(f"{url}/confirmacao/etapa1", headers=hdr, json={"senha": "Senha@123", "versao": prop["versao"],
                                                                          "hash": prop["hash_proposta"]})
    assert r.status_code == 200, r.text
    t1 = r.json()["token"]
    # Outra sessão (outro token de acesso) não pode usar a confirmação
    outra = {"Authorization": "Bearer " + create_access_token({"sub": str(coord.id), "perfil": "coordenador", "sid": "2"})}
    r = await client.post(f"{url}/confirmacao/etapa2", headers=outra, json={"token": t1, "senha": "Senha@123"})
    assert r.status_code == 403
    r = await client.post(f"{url}/confirmacao/etapa2", headers=hdr, json={"token": t1, "senha": "Senha@123"})
    assert r.status_code == 200, r.text
    t2 = r.json()["token"]
    # Aplicar sem a 2ª etapa válida falha; com ela aplica uma única vez
    r = await client.post(f"{url}/aplicar", headers=hdr, json={"token": t1})
    assert r.status_code == 403
    r = await client.post(f"{url}/aplicar", headers=hdr, json={"token": t2})
    assert r.status_code == 200, r.text
    ap = r.json()
    assert ap["verificado"] and ap["ponto_restauracao"]["codigo"].startswith("PR-")
    assert all(a.professor_id == c["m1_id"] for a in await _aulas_u1(db_session, c))
    r = await client.post(f"{url}/aplicar", headers=hdr, json={"token": t2})
    assert r.status_code == 409                                          # sem aplicação duplicada

    ponto = (await db_session.execute(select(PontoRestauracao).where(
        PontoRestauracao.id == ap["ponto_restauracao"]["id"]))).scalar_one()
    assert ponto.situacao == "disponivel" and ponto.total_registros == 8
    assert all(l["professor_id"] == c["m2_id"] for l in ponto.antes)
    acoes = [l.acao for l in (await db_session.execute(select(RemanejamentoLog).where(
        RemanejamentoLog.proposta_id == prop["id"]).order_by(RemanejamentoLog.id))).scalars().all()]
    assert acoes[:1] == ["gerada"] and "falha_autenticacao" in acoes and "ponto_criado" in acoes
    assert acoes.index("ponto_criado") < acoes.index("aplicada")
    assert not any("Senha@123" in str(l.detalhe) for l in (await db_session.execute(select(RemanejamentoLog))).scalars().all())

    # Restauração: prévia, dupla senha, ponto do estado atual, volta ao anterior
    pu = f"/api/v1/remanejamento/pontos/{ponto.id}"
    prev = (await client.get(f"{pu}/previa", headers=hdr)).json()
    assert prev["pode_restaurar"] and len(prev["registros"]) == 8
    r = await client.post(f"{pu}/confirmacao/etapa1", headers=hdr, json={"senha": "Senha@123", "hash": prev["hash"]})
    assert r.status_code == 200, r.text
    r = await client.post(f"{pu}/confirmacao/etapa2", headers=hdr, json={"token": r.json()["token"], "senha": "Senha@123"})
    assert r.status_code == 200, r.text
    r = await client.post(f"{pu}/restaurar", headers=hdr, json={"token": r.json()["token"]})
    assert r.status_code == 200, r.text
    novo_ponto = r.json()["novo_ponto"]
    assert all(a.professor_id == c["m2_id"] for a in await _aulas_u1(db_session, c))
    p = (await db_session.execute(select(RemanejamentoProposta).where(RemanejamentoProposta.id == prop["id"])
                                  .execution_options(populate_existing=True))).scalar_one()
    assert p.status == "restaurada"
    pts = {x["id"]: x for x in (await client.get("/api/v1/remanejamento/pontos", headers=hdr)).json()}
    assert pts[ponto.id]["situacao"] == "utilizado" and pts[novo_ponto["id"]]["situacao"] == "disponivel"
    assert pts[novo_ponto["id"]]["tipo"] == "pre_restauracao" and pts[novo_ponto["id"]]["integro"]


async def test_bloqueia_aplicacao_se_dados_mudaram(client, db_session):
    coord = await _usuario(db_session, "coordenador", "Coord Rem 2")
    hdr = _hdr(coord)
    c = await _cenario(db_session)
    prop = await _simular(client, hdr, c)
    url = f"/api/v1/remanejamento/propostas/{prop['id']}"
    t1 = (await client.post(f"{url}/confirmacao/etapa1", headers=hdr, json={"senha": "Senha@123"})).json()["token"]
    t2 = (await client.post(f"{url}/confirmacao/etapa2", headers=hdr, json={"token": t1, "senha": "Senha@123"})).json()["token"]
    # Outro usuário altera uma aula da UC depois da simulação
    aula = (await _aulas_u1(db_session, c))[3]
    aula.horario_fim = time(22)
    await db_session.commit()
    r = await client.post(f"{url}/aplicar", headers=hdr, json={"token": t2})
    assert r.status_code == 409, r.text
    assert "mudaram" in r.json()["detail"]["mensagem"]
    assert all(a.professor_id == c["m2_id"] for a in await _aulas_u1(db_session, c))   # nada aplicado
    det = (await client.get(url, headers=hdr)).json()
    assert det["status"] == "simulada" and det["desatualizada"]
    assert not (await db_session.execute(select(PontoRestauracao).where(
        PontoRestauracao.proposta_id == prop["id"]))).scalars().all()


async def test_nao_cria_choque_e_respeita_compromisso_externo(client, db_session):
    coord = await _usuario(db_session, "coordenador", "Coord Rem 3")
    c = await _cenario(db_session)
    # M1 tem aula em outra turma (fora do recorte) numa quarta à noite → não pode assumir U1
    outro = Evento(nome_turma="OUTRA TURMA EXTERNA", disciplina="X", carga_horaria_total=10, horas_semanais=4,
                   data_inicio=SEG, data_fim=FIM, dias_semana=[2], status="Ativo",
                   horario_inicio=time(20), horario_fim=time(22))
    db_session.add(outro)
    await db_session.flush()
    db_session.add(Aula(evento_id=outro.id, professor_id=c["m1_id"], data=SEG + timedelta(days=9),
                        horario_inicio=time(20), horario_fim=time(22)))
    await db_session.flush()
    prop = await _simular(client, _hdr(coord), c)
    assert not any(a["prof_novo"]["id"] == c["m1_id"] for a in prop["resultado"]["alteracoes"])
    assert prop["resultado"]["resumo"]["conflitos_depois"] <= prop["resultado"]["resumo"]["conflitos_antes"]


async def test_perfis_e_ajuste_manter_como_esta(client, db_session):
    analista = await _usuario(db_session, "analista", "Analista Rem")
    c = await _cenario(db_session)
    prop = await _simular(client, _hdr(analista), c)               # analista simula e consulta
    url = f"/api/v1/remanejamento/propostas/{prop['id']}"
    r = await client.post(f"{url}/confirmacao/etapa1", headers=_hdr(analista), json={"senha": "Senha@123"})
    assert r.status_code == 403                                     # mas não confirma
    alt = prop["resultado"]["alteracoes"][0]["id"]
    r = await client.post(f"{url}/recalcular", headers=_hdr(analista), json={"manter_como_esta": [alt]})
    assert r.status_code == 200, r.text
    novo = r.json()
    assert novo["versao"] == prop["versao"] + 1 and novo["hash_proposta"] != prop["hash_proposta"]
    assert alt not in {a["id"] for a in novo["resultado"]["alteracoes"]}
    assert any(p["motivo"] == "Marcada como fixa pelo usuário" for p in novo["resultado"]["preservadas"])


async def test_reordena_ucs_nos_mesmos_encontros_para_liberar_docente(client, db_session):
    coord = await _usuario(db_session, "coordenador", "Coord Rem 4")
    tag = uuid.uuid4().hex[:6]
    curso = Curso(nome=f"TEC ORD {tag}", codigo=f"ORD{tag}", carga_horaria_total=100)
    db_session.add(curso)
    await db_session.flush()
    ua = UnidadeCurricular(curso_id=curso.id, codigo_uc="A", nome=f"UC A {tag}", sequencia=1, carga_horaria=16)
    ub = UnidadeCurricular(curso_id=curso.id, codigo_uc="B", nome=f"UC B {tag}", sequencia=2, carga_horaria=16)
    m1 = Professor(nome=f"M1 {tag}", tipo="Mensalista", horas_contratadas=40, ativo=True)
    m2 = Professor(nome=f"M2 {tag}", tipo="Mensalista", horas_contratadas=2.5, ativo=True)   # 160%: acima do limite
    db_session.add_all([ua, ub, m1, m2])
    await db_session.flush()
    db_session.add_all(_disp(m1.id) + _disp(m2.id))
    db_session.add_all([Atuacao(professor_id=m1.id, disciplina=ua.nome), Atuacao(professor_id=m2.id, disciplina=ua.nome),
                        Atuacao(professor_id=m2.id, disciplina=ub.nome)])
    ev = Evento(nome_turma=f"TURMA ORD {tag}", disciplina=curso.nome, carga_horaria_total=32, horas_semanais=8,
                data_inicio=SEG, data_fim=FIM, dias_semana=[0, 2], status="Ativo",
                horario_inicio=time(19), horario_fim=time(23), curso_id=curso.id)
    ext = Evento(nome_turma=f"EXTERNA {tag}", disciplina="X", carga_horaria_total=8, horas_semanais=4,
                 data_inicio=SEG, data_fim=FIM, dias_semana=[0], status="Ativo",
                 horario_inicio=time(19), horario_fim=time(23))
    db_session.add_all([ev, ext])
    await db_session.flush()
    datas = [SEG + timedelta(days=7 * (i // 2) + (2 if i % 2 else 0)) for i in range(8)]
    for i, d in enumerate(datas):   # A nas 2 primeiras semanas, B nas 2 seguintes, ambas com M2
        db_session.add(Aula(evento_id=ev.id, unidade_curricular_id=(ua if i < 4 else ub).id, professor_id=m2.id,
                            data=d, horario_inicio=time(19), horario_fim=time(23)))
    db_session.add(Aula(evento_id=ext.id, professor_id=m1.id, data=SEG, horario_inicio=time(19), horario_fim=time(23)))
    await db_session.flush()
    ids = {"a": ua.id, "b": ub.id, "m1": m1.id, "m2": m2.id, "ev": ev.id}

    r = await client.post("/api/v1/remanejamento/simular", headers=_hdr(coord), json={
        "periodo_inicio": INI.isoformat(), "periodo_fim": FIM.isoformat(), "evento_ids": [ids["ev"]], "tempo_limite": 20})
    assert r.status_code == 200, r.text
    alts = {a["uc_id"]: a for a in r.json()["resultado"]["alteracoes"]}
    assert alts[ids["a"]]["prof_novo"]["id"] == ids["m1"] and alts[ids["a"]]["tipo"] == "docente e datas"
    assert alts[ids["b"]]["tipo"] == "datas"
    # A passou para depois de B, nos mesmos encontros; nenhuma CH mudou
    assert alts[ids["a"]]["depois"]["inicio"] == datas[4].isoformat()
    assert alts[ids["b"]]["depois"]["inicio"] == datas[0].isoformat()
    assert alts[ids["a"]]["depois"]["aulas"] == alts[ids["a"]]["antes"]["aulas"] == 4
    assert r.json()["resultado"]["resumo"]["conflitos_depois"] == 0


async def test_restauracao_bloqueada_por_alteracao_posterior(client, db_session):
    coord = await _usuario(db_session, "coordenador", "Coord Rem 5")
    hdr = _hdr(coord)
    c = await _cenario(db_session)
    prop = await _simular(client, hdr, c)
    url = f"/api/v1/remanejamento/propostas/{prop['id']}"
    t1 = (await client.post(f"{url}/confirmacao/etapa1", headers=hdr, json={"senha": "Senha@123"})).json()["token"]
    t2 = (await client.post(f"{url}/confirmacao/etapa2", headers=hdr, json={"token": t1, "senha": "Senha@123"})).json()["token"]
    ap = (await client.post(f"{url}/aplicar", headers=hdr, json={"token": t2})).json()
    aula = (await _aulas_u1(db_session, c))[5]
    aula.horario_inicio = time(18)          # alteração posterior de outro usuário
    await db_session.commit()
    pu = f"/api/v1/remanejamento/pontos/{ap['ponto_restauracao']['id']}"
    prev = (await client.get(f"{pu}/previa", headers=hdr)).json()
    assert not prev["pode_restaurar"] and "horario_inicio" in prev["conflitos"][0]["motivo"]
    r = await client.post(f"{pu}/confirmacao/etapa1", headers=hdr, json={"senha": "Senha@123"})
    assert r.status_code == 409
