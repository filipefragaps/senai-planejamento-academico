"""Gráfico mensal de regência respeita os professores retirados da média."""
from datetime import date, timedelta

from sqlalchemy import delete

from app.models.professor import Professor


async def test_regencia_mensal_exclui_ids_e_fora_do_quadro(auth_client, db_session):
    a = Professor(nome="Exc A", tipo="Mensalista", horas_contratadas=40, ativo=True)
    b = Professor(nome="Exc B", tipo="Horista", horas_contratadas=20, ativo=True)
    pj = Professor(nome="Exc PJ", tipo="PJ", horas_contratadas=20, ativo=True)
    rpa = Professor(nome="Exc RPA", tipo="RPA", horas_contratadas=20, ativo=True)
    db_session.add_all([a, b, pj, rpa])
    await db_session.flush()
    ids = [a.id, b.id, pj.id, rpa.id]
    try:
        ini = (date.today().replace(day=1) - timedelta(days=1)).replace(day=1)
        fim = date.today().replace(day=1) - timedelta(days=1)
        url = "/api/v1/professores/regencia-mensal"
        params = {"data_inicio": ini.isoformat(), "data_fim": fim.isoformat()}
        base = (await auth_client.get(url, params=params)).json()[0]["n_professores"]
        com_excl = (await auth_client.get(url, params={**params, "excluir": f"{a.id},x"})).json()[0]["n_professores"]
        assert com_excl == base - 1
        # PJ e RPA nunca contam: excluí-los não muda nada
        so_pj = (await auth_client.get(url, params={**params, "excluir": f"{pj.id},{rpa.id}"})).json()[0]["n_professores"]
        assert so_pj == base
        # rota da regência real aceita o parâmetro
        r = await auth_client.get("/api/v1/professores/regencia-mensal-real", params={**params, "excluir": str(a.id)})
        assert r.status_code == 200
    finally:
        await db_session.rollback()
        await db_session.execute(delete(Professor).where(Professor.id.in_(ids)))
        await db_session.commit()
