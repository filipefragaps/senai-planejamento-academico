"""Organograma docente: coordenações, vínculos e o campo na regência."""
import uuid

from sqlalchemy import delete, update

from app.core.security import create_access_token, hash_password
from app.models.coordenacao import Coordenacao
from app.models.professor import Professor
from app.models.usuario import Usuario


async def test_organograma_fluxo(auth_client, client, db_session):
    coord = Professor(nome="Org Coordenadora", tipo="Mensalista", horas_contratadas=40, ativo=True, coordenador=True)
    d1 = Professor(nome="Org Docente A", tipo="Mensalista", horas_contratadas=40, ativo=True, area="Mecânica")
    d2 = Professor(nome="Org Docente B", tipo="Horista", horas_contratadas=20, ativo=True)
    analista = Usuario(nome="Org Analista", email=f"org-{uuid.uuid4().hex[:6]}@t.com",
                       hashed_password=hash_password("x12345678"), perfil="analista", ativo=True)
    db_session.add_all([coord, d1, d2, analista])
    await db_session.flush()
    ids = {"coord": coord.id, "d1": d1.id, "d2": d2.id, "analista": analista.id}
    try:
        # cria coordenação e instrução orientadora
        r = await auth_client.post("/api/v1/organograma/coordenacoes",
                                   json={"nome": "Mecânica", "tipo": "coordenador", "responsavel_id": ids["coord"]})
        assert r.status_code == 201, r.text
        c1 = r.json()["id"]
        r = await auth_client.post("/api/v1/organograma/coordenacoes",
                                   json={"nome": "Elétrica", "tipo": "instrutor_orientador"})
        c2 = r.json()["id"]
        assert (await auth_client.post("/api/v1/organograma/coordenacoes",
                                       json={"nome": "X", "tipo": "chefe"})).status_code == 422

        # vincula e move
        r = await auth_client.put("/api/v1/organograma/vinculos",
                                  json={"professor_ids": [ids["d1"], ids["d2"]], "coordenacao_id": c1})
        assert r.status_code == 200 and r.json()["atualizados"] == 2
        await auth_client.put("/api/v1/organograma/vinculos", json={"professor_ids": [ids["d2"]], "coordenacao_id": c2})

        org = (await auth_client.get("/api/v1/organograma")).json()
        assert org["pode_editar"] is True
        por = {c["id"]: c for c in org["coordenacoes"]}
        assert [d["id"] for d in por[c1]["docentes"]] == [ids["d1"]]
        assert por[c1]["responsavel"]["nome"] == "Org Coordenadora"
        assert [d["id"] for d in por[c2]["docentes"]] == [ids["d2"]]
        assert ids["coord"] in {d["id"] for d in org["sem_coordenacao"]}

        # regência traz a coordenação
        reg = (await auth_client.get("/api/v1/professores/regencia")).json()
        assert {r["professor_id"]: r.get("coordenacao_id") for r in reg}.get(ids["d1"]) == c1

        # analista só consulta
        tok = create_access_token({"sub": str(ids["analista"]), "perfil": "analista"})
        h = {"Authorization": f"Bearer {tok}"}
        assert (await client.get("/api/v1/organograma", headers=h)).json()["pode_editar"] is False
        assert (await client.put("/api/v1/organograma/vinculos", headers=h,
                                 json={"professor_ids": [ids["d1"]], "coordenacao_id": None})).status_code == 403
        assert (await client.post("/api/v1/organograma/coordenacoes", headers=h,
                                  json={"nome": "Y"})).status_code == 403

        # excluir a coordenação devolve os docentes para "sem coordenação"
        assert (await auth_client.delete(f"/api/v1/organograma/coordenacoes/{c2}")).status_code == 204
        org = (await auth_client.get("/api/v1/organograma")).json()
        assert ids["d2"] in {d["id"] for d in org["sem_coordenacao"]}
        assert c2 not in {c["id"] for c in org["coordenacoes"]}
    finally:
        await db_session.rollback()
        await db_session.execute(update(Professor).where(Professor.id.in_(list(ids.values()))).values(coordenacao_id=None))
        await db_session.execute(delete(Coordenacao))
        await db_session.execute(delete(Professor).where(Professor.id.in_([ids["coord"], ids["d1"], ids["d2"]])))
        await db_session.execute(delete(Usuario).where(Usuario.id == ids["analista"]))
        await db_session.commit()
