"""Indisponibilidades em datas específicas: cadastro no professor e efeito no planejamento."""
from datetime import date, time

from app.models.aula import Aula
from app.models.nao_regencia import NrAfastamento
from app.services import indisponibilidade as ind
from tests.test_crm import _hdr, _usuario
from tests.test_planejamento_lote import _cenario


def test_regras_de_conflito():
    dia = ind.Indisp(1, 9, "Férias", date(2027, 3, 1), date(2027, 3, 5), None, None)
    tarde = ind.Indisp(2, 9, "Compromisso pessoal", date(2027, 3, 10), date(2027, 3, 10), 13 * 60, 17 * 60)
    assert ind.conflito([dia], date(2027, 3, 3), time(19), time(23)) is dia
    assert ind.conflito([dia], date(2027, 3, 6), time(19), time(23)) is None
    assert ind.conflito([tarde], date(2027, 3, 10), time(19), time(23)) is None  # noite livre
    assert ind.conflito([tarde], date(2027, 3, 10), time(14), time(18)) is tarde
    assert ind.conflito([tarde], date(2027, 3, 10)) is tarde  # horário desconhecido conta como conflito
    conf = ind.datas_em_conflito([dia, tarde], [date(2027, 3, d) for d in (1, 2, 10)], "14:00", "16:00")
    assert ind.descrever(conf) == "01/03, 02/03 (Férias); 10/03 (Compromisso pessoal)"


async def test_cadastro_no_professor_e_aulas_impactadas(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    prof_user = await _usuario(db_session, "professor", "Prof")
    curso, _ucs, (x, _y), evs = await _cenario(db_session)
    db_session.add(Aula(evento_id=evs[0].id, professor_id=x.id, data=date(2027, 3, 2),
                        horario_inicio=time(19), horario_fim=time(23), status="Agendada"))
    await db_session.flush()
    url = f"/api/v1/professores/{x.id}/indisponibilidades"

    r = await client.post(url, headers=_hdr(admin), json={
        "tipo": "Viagem", "data_inicio": "2027-03-01", "data_fim": "2027-03-03", "observacao": "Congresso"})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["item"]["abate_carga"] is False  # viagem bloqueia aula, não abate carga
    assert [a["data"] for a in body["aulas_impactadas"]] == ["2027-03-02"]
    iid = body["item"]["id"]

    # Só à tarde: a aula da noite deixa de ser afetada
    r = await client.put(f"{url}/{iid}", headers=_hdr(admin), json={
        "tipo": "Compromisso pessoal", "data_inicio": "2027-03-01", "data_fim": "2027-03-03",
        "horario_inicio": "13:00", "horario_fim": "17:00"})
    assert r.status_code == 200 and r.json()["aulas_impactadas"] == []

    # Validações e permissão
    assert (await client.post(url, headers=_hdr(admin), json={
        "tipo": "Férias", "data_inicio": "2027-03-05", "data_fim": "2027-03-01"})).status_code == 400
    assert (await client.post(url, headers=_hdr(admin), json={
        "tipo": "Férias", "data_inicio": "2027-03-01", "data_fim": "2027-03-02", "horario_inicio": "10:00"})).status_code == 400
    assert (await client.post(url, headers=_hdr(admin), json={
        "tipo": "Folga inventada", "data_inicio": "2027-03-01", "data_fim": "2027-03-02"})).status_code == 400
    assert (await client.post(url, headers=_hdr(prof_user), json={
        "tipo": "Férias", "data_inicio": "2027-03-01", "data_fim": "2027-03-02"})).status_code == 403

    lista = (await client.get(url, headers=_hdr(prof_user))).json()
    assert lista["pode_editar"] is False and len(lista["itens"]) == 1
    assert "Viagem" in lista["tipos"]

    # Mesmo dado aparece nos afastamentos da Não Regência
    nr = (await client.get("/api/v1/nao-regencia/afastamentos", headers=_hdr(admin),
                           params={"professor_id": x.id})).json()
    assert nr[0]["horario_inicio"] == "13:00"

    # Grade de docentes mostra os dias
    oc = (await client.get("/api/v1/professores/ocupacao", headers=_hdr(admin),
                           params={"data_inicio": "2027-03-01", "data_fim": "2027-03-07"})).json()
    assert {i["data"] for i in oc["indisponibilidades"] if i["professor_id"] == x.id} == {
        "2027-03-01", "2027-03-02", "2027-03-03"}

    assert (await client.delete(f"{url}/{iid}", headers=_hdr(admin))).status_code == 204
    assert (await client.get(url, headers=_hdr(admin))).json()["itens"] == []


async def test_planejamento_nao_sugere_professor_indisponivel(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    curso, (u1, u2, _u3), (x, y), evs = await _cenario(db_session)
    # X (único habilitado em DESENHO, e também em MODELAGEM) de férias durante todo o semestre
    db_session.add(NrAfastamento(professor_id=x.id, tipo="Férias", data_inicio=date(2027, 1, 1),
                                 data_fim=date(2027, 12, 31)))
    await db_session.flush()

    # Planejamento por evento (motor padrão)
    r = await client.post(f"/api/v1/planejamento/gerar/{evs[0].id}", headers=_hdr(admin), json={
        "ucs": [{"uc_id": u1.id, "ordem": 1}, {"uc_id": u2.id, "ordem": 2}]})
    assert r.status_code == 200, r.text
    por_uc = {a["uc_id"]: a for a in r.json()["alocacoes"]}
    assert por_uc[u1.id]["professor_id"] == y.id
    assert por_uc[u2.id]["professor_id"] is None

    # Escolha manual do indisponível: permitido, com aviso
    r = await client.post(f"/api/v1/planejamento/gerar/{evs[0].id}", headers=_hdr(admin), json={
        "ucs": [{"uc_id": u2.id, "ordem": 1, "professor_preferido_id": x.id}]})
    a = r.json()["alocacoes"][0]
    assert a["professor_id"] == x.id and "indisponível" in a["alerta"] and "Férias" in a["alerta"]

    # Planejamento em lote
    r = await client.post("/api/v1/planejamento-lote/preview", headers=_hdr(admin), json={
        "curso_id": curso.id,
        "eventos": [{"evento_id": evs[0].id, "modulo": "1º PERÍODO", "motor": "padrao"}],
    })
    assert r.status_code == 200, r.text
    alocs = {a["uc_id"]: a for a in r.json()["eventos"][0]["alocacoes"]}
    assert alocs[u1.id]["professor_id"] == y.id
    assert alocs[u2.id]["professor_id"] is None and "indisponíveis" in alocs[u2.id]["alerta"]
    cand_x = next(c for c in alocs[u2.id]["candidatos"] if c["professor_id"] == x.id)
    assert "Férias" in cand_x["indisponivel"]
    assert str(x.id) in alocs[u2.id]["indisponiveis"]

    # Lote com X travado: aceita, com aviso
    r = await client.post("/api/v1/planejamento-lote/preview", headers=_hdr(admin), json={
        "curso_id": curso.id,
        "eventos": [{"evento_id": evs[0].id, "modulo": "1º PERÍODO", "motor": "padrao"}],
        "travas": [{"evento_id": evs[0].id, "uc_id": u2.id, "professor_id": x.id}],
    })
    a2 = next(a for a in r.json()["eventos"][0]["alocacoes"] if a["uc_id"] == u2.id)
    assert a2["professor_id"] == x.id and a2["alerta"].startswith("⚠ Prof. PROF X LOTE indisponível")


async def test_remover_um_dia_da_indisponibilidade(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin2")
    _curso, _ucs, (x, _y), _evs = await _cenario(db_session)
    url = f"/api/v1/professores/{x.id}/indisponibilidades"
    iid = (await client.post(url, headers=_hdr(admin), json={
        "tipo": "Férias", "data_inicio": "2027-05-03", "data_fim": "2027-05-07"})).json()["item"]["id"]

    def periodos(lista):
        return sorted((i["data_inicio"], i["data_fim"]) for i in lista["itens"])

    r = await client.delete(f"{url}/{iid}/dia/2027-05-05", headers=_hdr(admin))  # meio: divide
    assert r.status_code == 200, r.text
    assert r.json()["resultado"] == "dividido"
    assert periodos((await client.get(url, headers=_hdr(admin))).json()) == [
        ("2027-05-03", "2027-05-04"), ("2027-05-06", "2027-05-07")]
    r = await client.delete(f"{url}/{iid}/dia/2027-05-03", headers=_hdr(admin))  # início: encurta
    assert r.json()["resultado"] == "encurtado"
    r = await client.delete(f"{url}/{iid}/dia/2027-05-04", headers=_hdr(admin))  # último dia: exclui
    assert r.json()["resultado"] == "excluido"
    assert periodos((await client.get(url, headers=_hdr(admin))).json()) == [("2027-05-06", "2027-05-07")]
    assert (await client.delete(f"{url}/{iid}/dia/2027-05-06", headers=_hdr(admin))).status_code == 404
