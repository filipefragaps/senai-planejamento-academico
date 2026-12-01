"""Planejamento SEDUC: 2 dias/semana, 6 aulas de 50 min por dia, sem horário vago."""
from collections import defaultdict
from datetime import date, time, timedelta

from sqlalchemy import select

from app.models.aula import Aula
from app.models.curso import Curso
from app.models.evento import Evento
from app.models.professor import Professor
from app.models.unidade_curricular import UnidadeCurricular
from app.services.planejamento_seduc import UCSeduc, distribuir_seduc
from tests.test_crm import _hdr, _usuario

# Planilha "Técnico em Eletromecânica" — Dia 1 = quarta, Dia 2 = quinta
PLANILHA = [  # nome, dia, aulas/dia, CHR (h)
    ("PROJETO DE VIDA", 1, 1, 33),
    ("MUNDO DO TRABALHO", 1, 1, 33),
    ("INTRODUCAO PROJETOS", 2, 1, 33),
    ("FUNDAMENTOS MECANICA", 2, 1, 33),
    ("FABRICACAO MECANICA", 2, 4, 133),
    ("MANUTENCAO MECANICA", 1, 2, 67),
    ("PLANEJAMENTO MANUTENCAO", 1, 2, 67),
]


def _quartas_quintas(inicio: date, n_semanas: int, sem_aula: set[date] = frozenset()) -> list[date]:
    datas = []
    d = inicio
    while len(datas) < n_semanas * 2:
        if d.weekday() in (2, 3) and d not in sem_aula:
            datas.append(d)
        d += timedelta(days=1)
    return datas


def _minutos(t: time) -> int:
    return t.hour * 60 + t.minute


def test_distribuicao_igual_a_planilha():
    ucs = [UCSeduc(uc_id=i + 1, nome=n, dia=dia, aulas_dia=a, minutos_total=ch * 60)
           for i, (n, dia, a, ch) in enumerate(PLANILHA)]
    feriados = {date(2027, 2, 10), date(2027, 3, 25)}
    datas = _quartas_quintas(date(2027, 1, 20), 60, feriados)
    sessoes = distribuir_seduc(datas, 2, 3, ucs, 6, 50, time(7, 0))

    # Toda a CHR cumprida, nem um minuto a mais
    total = defaultdict(int)
    for s in sessoes:
        total[s["uc_id"]] += s["minutos"]
    assert {u.uc_id: total[u.uc_id] for u in ucs} == {u.uc_id: u.minutos_total for u in ucs}

    # Nenhum horário vago: 5h por dia, exceto o último dia de aula
    por_dia = defaultdict(list)
    for s in sessoes:
        por_dia[s["data"]].append(s)
    dias = sorted(por_dia)
    assert all(sum(s["minutos"] for s in por_dia[d]) == 300 for d in dias[:-1])
    assert not feriados & set(dias)

    # Horários seguidos a partir de 07:00, sem sobreposição nem intervalo
    for d in dias:
        ss = por_dia[d]
        assert _minutos(ss[0]["inicio"]) == 7 * 60
        for a, b in zip(ss, ss[1:]):
            assert a["fim"] == b["inicio"]

    # No começo, cada UC no seu dia com o seu slot (ex.: quarta 20/01)
    primeira = {s["uc_id"]: s["minutos"] for s in por_dia[date(2027, 1, 20)]}
    assert primeira == {1: 50, 2: 50, 6: 100, 7: 100}
    # No fim, UCs de quinta completam a quarta (como a planilha em 01/12 e 08/12)
    quartas_finais = [d for d in dias[-6:] if d.weekday() == 2]
    assert any(any(s["uc_id"] in (3, 4, 5) for s in por_dia[d]) for d in quartas_finais)


async def test_gerar_e_gravar_seduc_com_horario_por_aula(client, db_session):
    admin = await _usuario(db_session, "admin", "Admin")
    curso = Curso(nome="ELETROMECANICA SEDUC", codigo="SEDUC-T1", carga_horaria_total=500)
    db_session.add(curso)
    await db_session.flush()
    ucs = []
    for i, (nome, _dia, _a, ch) in enumerate(PLANILHA):
        u = UnidadeCurricular(curso_id=curso.id, codigo_uc=f"S{i}", nome=nome, modulo_etapa="TERCEIRA SÉRIE",
                              sequencia=i + 1, carga_horaria=ch)
        db_session.add(u)
        ucs.append(u)
    p1 = Professor(nome="DOCENTE DIA 1", tipo="Mensalista", horas_contratadas=40, ativo=True)
    p2 = Professor(nome="DOCENTE DIA 2", tipo="Mensalista", horas_contratadas=40, ativo=True)
    ev = Evento(nome_turma="TEC ELETROMECANICA SEDUC", disciplina="ELETROMECANICA", carga_horaria_total=500,
                horas_semanais=10, data_inicio=date(2026, 8, 20), data_fim=date(2026, 8, 20), dias_semana=None,
                status="Ativo", horario_inicio=time(7, 0), horario_fim=time(12, 0), curso_id=curso.id,
                tipo_modalidade="35 - TÉCNICO ENSINO MÉDIO - SEDUC")
    db_session.add_all([p1, p2, ev])
    await db_session.flush()

    r = await client.post(f"/api/v1/planejamento/gerar-seduc/{ev.id}", headers=_hdr(admin), json={
        "data_inicio": "2027-01-20", "dia1": 2, "dia2": 3, "horario_inicio": "07:00",
        "professor_dia1": p1.id, "professor_dia2": p2.id,
        "ucs": [{"uc_id": u.id, "dia": dia, "aulas_dia": a} for u, (_n, dia, a, _ch) in zip(ucs, PLANILHA)],
    })
    assert r.status_code == 200, r.text
    prop = r.json()
    assert prop["avisos"] == []
    assert prop["datas"][0] == "2027-01-20"
    aloc = {a["uc_id"]: a for a in prop["alocacoes"]}
    assert all(a["minutos_planejados"] == a["chr_minutos"] for a in prop["alocacoes"])
    assert aloc[ucs[0].id]["professor_id"] == p1.id and aloc[ucs[4].id]["professor_id"] == p2.id
    assert aloc[ucs[0].id]["cha"] == 40  # 33h = 39,6 aulas de 50 min → 40

    rc = await client.post(f"/api/v1/planejamento/confirmar/{ev.id}", headers=_hdr(admin),
                           json={"alocacoes": prop["alocacoes"], "substituir_futuras": True})
    assert rc.status_code == 200, rc.text
    aulas = (await db_session.execute(select(Aula).where(Aula.evento_id == ev.id))).scalars().all()
    assert len(aulas) == sum(len(a["sessoes"]) for a in prop["alocacoes"])
    dia1 = sorted((a for a in aulas if a.data == date(2027, 1, 20)), key=lambda a: a.horario_inicio)
    assert [(str(a.horario_inicio)[:5], str(a.horario_fim)[:5]) for a in dia1] == [
        ("07:00", "07:50"), ("07:50", "08:40"), ("08:40", "10:20"), ("10:20", "12:00")]
