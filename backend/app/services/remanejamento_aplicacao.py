"""
Otimizar regência — proposta persistente, dupla confirmação por senha, ponto de restauração,
aplicação integral (tudo ou nada), histórico e restauração.

Garantias:
  - Simulação nunca altera aulas; só grava a proposta.
  - Confirmação: duas validações de senha distintas, presas ao usuário, à sessão (hash do token de
    acesso) e ao hash exato da proposta. Só o hash dos tokens é guardado; senhas nunca.
  - Aplicação: troca atômica de status (simulada → aplicando) contra cliques repetidos; conferência dos
    dados contra a versão simulada; ponto de restauração gravado e conferido ANTES da 1ª alteração;
    alterações numa única transação (falha = rollback, nada muda); verificação pós-aplicação.
  - Restauração: mostra o que volta, bloqueia se houve alteração posterior, cria outro ponto antes.
"""
from __future__ import annotations

import hashlib
import json
import secrets
from datetime import date, datetime, time, timedelta, timezone
from typing import Optional

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import verify_password
from app.models.aula import Aula
from app.models.professor import Professor
from app.models.remanejamento import (
    PontoRestauracao, RemanejamentoConfirmacao, RemanejamentoLog, RemanejamentoProposta,
)
from app.models.usuario import Usuario
from app.services.remanejamento_analise import hash_dados, hash_proposta, simular

VALIDADE_ETAPA1 = timedelta(minutes=10)
VALIDADE_ETAPA2 = timedelta(minutes=5)
MAX_FALHAS = 5
JANELA_FALHAS = timedelta(minutes=15)
CAMPOS = ("unidade_curricular_id", "professor_id", "tipo_contrato", "etapa")   # o que o remanejamento muda
CAMPOS_CONFERENCIA = ("evento_id", "unidade_curricular_id", "professor_id", "data", "horario_inicio",
                      "horario_fim", "status")


class ErroRemanejamento(Exception):
    def __init__(self, mensagem: str, status: int = 409, detalhes: list | None = None):
        super().__init__(mensagem)
        self.mensagem, self.status, self.detalhes = mensagem, status, detalhes or []


def _agora() -> datetime:
    return datetime.now(timezone.utc)


def _aware(d: datetime | None) -> datetime | None:
    if d is None:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _sha(texto: str) -> str:
    return hashlib.sha256(texto.encode()).hexdigest()


def sessao_hash(token_acesso: str) -> str:
    return _sha("sessao:" + token_acesso)


def _ser(v):
    if isinstance(v, (date, datetime)):
        return v.isoformat()
    if isinstance(v, time):
        return v.strftime("%H:%M:%S")
    return v


def linha_aula(a: Aula) -> dict:
    """Linha completa da aula (para o ponto de restauração)."""
    return {c.key: _ser(getattr(a, c.key)) for c in Aula.__mapper__.column_attrs}


def checksum(linhas: list) -> str:
    return _sha(json.dumps(linhas, sort_keys=True, default=str))


def _valor_conf(a: Aula, campo: str) -> str | int | None:
    v = getattr(a, campo)
    if campo == "data":
        return v.isoformat()
    if campo in ("horario_inicio", "horario_fim"):
        return str(v)[:5]
    return v


async def registrar(db: AsyncSession, acao: str, usuario_id: int | None, proposta_id: int | None = None,
                    ponto_id: int | None = None, detalhe: dict | None = None) -> None:
    db.add(RemanejamentoLog(acao=acao, usuario_id=usuario_id, proposta_id=proposta_id, ponto_id=ponto_id,
                            detalhe=detalhe))


# ── Proposta ──────────────────────────────────────────────────────────────────

def _periodo(params: dict, hoje: date) -> tuple[date, date]:
    ini = date.fromisoformat(params["periodo_inicio"]) if params.get("periodo_inicio") else hoje
    fim = date.fromisoformat(params["periodo_fim"]) if params.get("periodo_fim") else ini + timedelta(days=182)
    return ini, fim


async def _preencher(db: AsyncSession, prop: RemanejamentoProposta, params: dict, hoje: date) -> None:
    sim = await simular(db, params, hoje=hoje)
    ini, fim = _periodo(params, hoje)
    prop.parametros = params
    prop.periodo_inicio, prop.periodo_fim = ini.isoformat(), fim.isoformat()
    sim["resultado"]["professores_envolvidos"] = sim["professores_envolvidos"]
    prop.resultado = sim["resultado"]
    prop.plano_aulas = sim["plano_aulas"]
    prop.validacao = sim["validacao"]
    prop.desatualizada = False
    prop.hash_dados = await hash_dados(db, sim["plano_aulas"], sim["professores_envolvidos"], ini, fim)
    prop.hash_proposta = hash_proposta(prop.id, prop.versao, sim["plano_aulas"])


async def criar_proposta(db: AsyncSession, user: Usuario, params: dict, hoje: Optional[date] = None) -> RemanejamentoProposta:
    hoje = hoje or date.today()
    prop = RemanejamentoProposta(criado_por_id=user.id, status="simulada", versao=1)
    db.add(prop)
    await db.flush()
    prop.codigo = f"REM-{hoje.year}-{prop.id:04d}"
    await _preencher(db, prop, params, hoje)
    await registrar(db, "gerada", user.id, prop.id, detalhe={"versao": 1, "periodo": [prop.periodo_inicio, prop.periodo_fim],
                                                              "alteracoes": len(prop.resultado["alteracoes"])})
    await db.commit()
    return prop


async def recalcular(db: AsyncSession, user: Usuario, prop: RemanejamentoProposta, ajustes: dict,
                     hoje: Optional[date] = None) -> RemanejamentoProposta:
    """Ajustes: manter_como_esta=[ids de alterações], travas=[{evento_id, uc_id, professor_id}],
    além de qualquer parâmetro do recorte. Gera nova versão (confirmações anteriores deixam de valer)."""
    if prop.status != "simulada":
        raise ErroRemanejamento("Só propostas em simulação podem ser recalculadas.")
    hoje = hoje or date.today()
    params = dict(prop.parametros or {})
    for k in ("periodo_inicio", "periodo_fim", "curso_ids", "evento_ids", "professor_ids", "permitir_datas",
              "incluir_rpa_pj", "respeitar_ajustes_manuais", "tempo_limite"):
        if k in ajustes:
            params[k] = ajustes[k]
    alts = {a["id"]: a for a in (prop.resultado or {}).get("alteracoes", [])}
    fixos = {(f["evento_id"], f["uc_id"]) for f in params.get("fixos") or []}
    datas_fixas = set(params.get("eventos_datas_fixas") or [])
    for aid in ajustes.get("manter_como_esta") or []:
        a = alts.get(aid)
        if not a:
            continue
        fixos.add((a["evento_id"], a["uc_id"]))
        if a["tipo"] != "docente":
            datas_fixas.add(a["evento_id"])   # a reordenação envolve outra UC da turma: mantém as datas da turma
    params["fixos"] = [{"evento_id": e, "uc_id": u} for e, u in sorted(fixos)]
    params["eventos_datas_fixas"] = sorted(datas_fixas)
    travas = {(t["evento_id"], t["uc_id"]): t["professor_id"] for t in params.get("travas") or []}
    for t in ajustes.get("travas") or []:
        chave = (int(t["evento_id"]), int(t["uc_id"]))
        if t.get("professor_id"):
            travas[chave] = int(t["professor_id"])
        else:
            travas.pop(chave, None)
    params["travas"] = [{"evento_id": e, "uc_id": u, "professor_id": p} for (e, u), p in sorted(travas.items())]
    prop.versao += 1
    await _preencher(db, prop, params, hoje)
    await registrar(db, "recalculada", user.id, prop.id, detalhe={"versao": prop.versao, "ajustes": {
        k: v for k, v in ajustes.items() if k != "senha"}})
    await db.commit()
    return prop


async def descartar(db: AsyncSession, user: Usuario, prop: RemanejamentoProposta) -> None:
    if prop.status != "simulada":
        raise ErroRemanejamento("Só propostas em simulação podem ser descartadas.")
    prop.status = "descartada"
    await registrar(db, "descartada", user.id, prop.id, detalhe={"versao": prop.versao})
    await db.commit()


# ── Dupla confirmação por senha ───────────────────────────────────────────────

async def _checar_bloqueio(db: AsyncSession, user: Usuario) -> None:
    desde = _agora() - JANELA_FALHAS
    res = await db.execute(select(RemanejamentoLog.criado_em).where(and_(
        RemanejamentoLog.usuario_id == user.id, RemanejamentoLog.acao == "falha_autenticacao")))
    falhas = [c for c in res.scalars().all() if c and _aware(c) >= desde]
    if len(falhas) >= MAX_FALHAS:
        raise ErroRemanejamento("Muitas tentativas de senha inválida. Aguarde 15 minutos.", 429)


async def _validar_senha(db: AsyncSession, user: Usuario, senha: str, alvo_tipo: str, alvo_id: int, etapa: int) -> None:
    await _checar_bloqueio(db, user)
    if not senha or not verify_password(senha, user.hashed_password):
        await registrar(db, "falha_autenticacao", user.id,
                        proposta_id=alvo_id if alvo_tipo == "proposta" else None,
                        ponto_id=alvo_id if alvo_tipo == "ponto" else None, detalhe={"etapa": etapa})
        # invalida qualquer confirmação em andamento deste usuário para o alvo
        await db.execute(update(RemanejamentoConfirmacao).where(and_(
            RemanejamentoConfirmacao.usuario_id == user.id, RemanejamentoConfirmacao.alvo_tipo == alvo_tipo,
            RemanejamentoConfirmacao.alvo_id == alvo_id, RemanejamentoConfirmacao.usado_em.is_(None),
        )).values(usado_em=_agora()))
        await db.commit()
        raise ErroRemanejamento("Senha incorreta. A confirmação foi cancelada; reinicie o processo.", 401)


def _novo_token(db: AsyncSession, user: Usuario, sessao: str, alvo_tipo: str, alvo_id: int, alvo_hash: str,
                etapa: int) -> str:
    token = secrets.token_urlsafe(32)
    db.add(RemanejamentoConfirmacao(
        alvo_tipo=alvo_tipo, alvo_id=alvo_id, alvo_hash=alvo_hash, usuario_id=user.id, sessao_hash=sessao,
        etapa=etapa, token_hash=_sha(token),
        expira_em=_agora() + (VALIDADE_ETAPA1 if etapa == 1 else VALIDADE_ETAPA2)))
    return token


async def _consumir(db: AsyncSession, user: Usuario, sessao: str, alvo_tipo: str, alvo_id: int, alvo_hash: str,
                    etapa: int, token: str) -> None:
    res = await db.execute(select(RemanejamentoConfirmacao).where(
        RemanejamentoConfirmacao.token_hash == _sha(token or "")))
    c = res.scalar_one_or_none()
    if (not c or c.etapa != etapa or c.usuario_id != user.id or c.sessao_hash != sessao
            or c.alvo_tipo != alvo_tipo or c.alvo_id != alvo_id):
        raise ErroRemanejamento("Confirmação inválida para este usuário, sessão ou operação. Reinicie a confirmação.", 403)
    if c.alvo_hash != alvo_hash:
        raise ErroRemanejamento("A proposta mudou depois da confirmação. Revise e confirme novamente.", 409)
    if c.usado_em is not None:
        raise ErroRemanejamento("Esta confirmação já foi utilizada.", 409)
    if _aware(c.expira_em) < _agora():
        raise ErroRemanejamento("A confirmação expirou. Reinicie o processo.", 410)
    r = await db.execute(update(RemanejamentoConfirmacao).where(and_(
        RemanejamentoConfirmacao.id == c.id, RemanejamentoConfirmacao.usado_em.is_(None))).values(usado_em=_agora()))
    if r.rowcount != 1:
        raise ErroRemanejamento("Esta confirmação já foi utilizada.", 409)


async def confirmar_etapa1(db: AsyncSession, user: Usuario, sessao: str, alvo_tipo: str, alvo_id: int,
                           alvo_hash: str, senha: str) -> str:
    await _validar_senha(db, user, senha, alvo_tipo, alvo_id, 1)
    token = _novo_token(db, user, sessao, alvo_tipo, alvo_id, alvo_hash, 1)
    await registrar(db, "confirmacao_etapa1", user.id, proposta_id=alvo_id if alvo_tipo == "proposta" else None,
                    ponto_id=alvo_id if alvo_tipo == "ponto" else None, detalhe={"hash": alvo_hash[:12]})
    await db.commit()
    return token


async def confirmar_etapa2(db: AsyncSession, user: Usuario, sessao: str, alvo_tipo: str, alvo_id: int,
                           alvo_hash: str, token1: str, senha: str) -> str:
    await _consumir(db, user, sessao, alvo_tipo, alvo_id, alvo_hash, 1, token1)
    await db.commit()   # a 1ª etapa é de uso único, mesmo que a senha falhe agora
    await _validar_senha(db, user, senha, alvo_tipo, alvo_id, 2)
    token = _novo_token(db, user, sessao, alvo_tipo, alvo_id, alvo_hash, 2)
    await registrar(db, "confirmacao_etapa2", user.id, proposta_id=alvo_id if alvo_tipo == "proposta" else None,
                    ponto_id=alvo_id if alvo_tipo == "ponto" else None, detalhe={"hash": alvo_hash[:12]})
    await db.commit()
    return token


# ── Aplicação ─────────────────────────────────────────────────────────────────

async def conferir(db: AsyncSession, prop: RemanejamentoProposta, hoje: date) -> list[str]:
    """Problemas que impedem aplicar a versão simulada (dados mudaram ou UC já começou)."""
    problemas: list[str] = []
    plano = prop.plano_aulas or []
    ids = [p["aula_id"] for p in plano]
    atuais = {a.id: a for a in (await db.execute(select(Aula).where(Aula.id.in_(ids or [0])))).scalars().all()}
    grupos = set()
    for p in plano:
        a = atuais.get(p["aula_id"])
        if not a:
            problemas.append(f"Aula #{p['aula_id']} foi excluída depois da simulação.")
            continue
        difs = [c for c in CAMPOS_CONFERENCIA if _valor_conf(a, c) != p["antes"].get(c)]
        if difs:
            problemas.append(f"Aula de {a.data.strftime('%d/%m/%Y')} (#{a.id}) foi alterada depois da simulação ({', '.join(difs)}).")
        grupos.add((p["antes"]["evento_id"], p["antes"]["unidade_curricular_id"]))
        grupos.add((p["antes"]["evento_id"], p["depois"]["unidade_curricular_id"]))
    for ev_id, uc_id in grupos:
        if uc_id is None:
            continue
        res = await db.execute(select(func.count()).select_from(Aula).where(and_(
            Aula.evento_id == ev_id, Aula.unidade_curricular_id == uc_id,
            Aula.status.notin_(("Cancelada", "Remarcada", "Substituída")),
            or_(Aula.data < hoje, Aula.status == "Realizada"))))
        if res.scalar():
            problemas.append(f"Uma UC da proposta já foi iniciada (evento #{ev_id}, UC #{uc_id}).")
    ini, fim = date.fromisoformat(prop.periodo_inicio), date.fromisoformat(prop.periodo_fim)
    atual = await hash_dados(db, plano, (prop.resultado or {}).get("professores_envolvidos", []), ini, fim)
    if atual != prop.hash_dados:
        problemas.append("O planejamento dos docentes envolvidos mudou depois da simulação "
                         "(outro usuário ou processo alterou aulas ou afastamentos).")
    return list(dict.fromkeys(problemas))


async def _criar_ponto(db: AsyncSession, user: Usuario, tipo: str, aulas: list[Aula], proposta_id: int | None,
                       descricao: str, hash_d: str | None, origem_ponto_id: int | None = None) -> PontoRestauracao:
    ids = [a.id for a in aulas]
    frescas = (await db.execute(select(Aula).where(Aula.id.in_(ids or [0]))
                                .execution_options(populate_existing=True))).scalars().all()
    antes = sorted((linha_aula(a) for a in frescas), key=lambda l: l["id"])
    ponto = PontoRestauracao(tipo=tipo, proposta_id=proposta_id, origem_ponto_id=origem_ponto_id,
                             criado_por_id=user.id, hash_dados=hash_d, descricao=descricao, antes=antes,
                             checksum=checksum(antes), total_registros=len(antes), situacao="pendente")
    db.add(ponto)
    await db.flush()
    ponto.codigo = f"PR-{_agora().year}-{ponto.id:05d}"
    ponto_id = ponto.id
    await db.commit()
    # Confirma que foi gravado e está íntegro antes de qualquer alteração (relê do banco)
    lido = (await db.execute(select(PontoRestauracao).where(PontoRestauracao.id == ponto_id)
                             .execution_options(populate_existing=True))).scalar_one_or_none()
    if not lido or checksum(lido.antes) != lido.checksum or len(lido.antes) != len(antes):
        raise ErroRemanejamento("O ponto de restauração não pôde ser confirmado. Nada foi alterado.", 500)
    return lido


async def aplicar(db: AsyncSession, user: Usuario, prop_id: int, sessao: str, token2: str,
                  hoje: Optional[date] = None) -> dict:
    hoje = hoje or date.today()
    prop = (await db.execute(select(RemanejamentoProposta).where(RemanejamentoProposta.id == prop_id))).scalar_one_or_none()
    if not prop:
        raise ErroRemanejamento("Proposta não encontrada.", 404)
    if prop.status != "simulada":
        raise ErroRemanejamento(f"Esta proposta não pode ser aplicada (situação: {prop.status}).")
    if prop.validacao == "bloqueada":
        raise ErroRemanejamento("A proposta tem bloqueios impeditivos e não pode ser aplicada.")
    if prop.desatualizada:
        raise ErroRemanejamento("A proposta está desatualizada. Recalcule a simulação e revise novamente.")
    await _consumir(db, user, sessao, "proposta", prop.id, prop.hash_proposta, 2, token2)
    # valores fixos desta versão (a sessão expira objetos em commit/rollback)
    versao, pid_, codigo, hash_d, uid = prop.versao, prop.id, prop.codigo, prop.hash_dados, user.id
    plano = list(prop.plano_aulas or [])
    from types import SimpleNamespace
    snap = SimpleNamespace(plano_aulas=plano, periodo_inicio=prop.periodo_inicio, periodo_fim=prop.periodo_fim,
                           resultado={"professores_envolvidos": (prop.resultado or {}).get("professores_envolvidos", [])},
                           hash_dados=hash_d)

    # Trava contra execução simultânea/duplicada: simulada → aplicando (atômico)
    r = await db.execute(update(RemanejamentoProposta).where(and_(
        RemanejamentoProposta.id == pid_, RemanejamentoProposta.status == "simulada",
        RemanejamentoProposta.versao == versao)).values(status="aplicando"))
    if r.rowcount != 1:
        await db.rollback()
        raise ErroRemanejamento("Esta proposta já está sendo aplicada ou foi alterada.")
    await registrar(db, "aplicacao_iniciada", uid, pid_, detalhe={"versao": versao})
    await db.commit()

    async def voltar(status: str, acao: str, detalhe: dict, desatualizada: bool = False):
        await db.rollback()
        await db.execute(update(RemanejamentoProposta).where(RemanejamentoProposta.id == pid_).values(
            status=status, desatualizada=desatualizada, erro=detalhe.get("erro")))
        await registrar(db, acao, uid, pid_, detalhe=detalhe)
        await db.commit()

    # 1. Conferência final contra a versão simulada
    problemas = await conferir(db, snap, hoje)
    if problemas:
        await voltar("simulada", "bloqueada_versao", {"problemas": problemas[:50]}, desatualizada=True)
        raise ErroRemanejamento("Os dados mudaram desde a simulação. Recalcule e revise a proposta.", 409, problemas)

    # 2. Ponto de restauração (antes da 1ª alteração)
    ids = [p["aula_id"] for p in plano]
    try:
        aulas = list((await db.execute(select(Aula).where(Aula.id.in_(ids)))).scalars().all())
        ponto = await _criar_ponto(db, user, "remanejamento", aulas, pid_,
                                   f"Antes do remanejamento {codigo} v{versao}", hash_d)
        ponto_id, ponto_codigo = ponto.id, ponto.codigo
        await registrar(db, "ponto_criado", uid, pid_, ponto_id, {"codigo": ponto_codigo, "registros": len(aulas)})
        await db.commit()
    except Exception as e:  # noqa: BLE001
        await voltar("simulada", "falha_backup", {"erro": f"Falha ao criar o ponto de restauração: {e}"})
        raise ErroRemanejamento("Não foi possível criar o ponto de restauração. Nenhuma alteração foi feita.", 500)

    # 3. Aplicação integral (uma transação)
    try:
        aulas = {a.id: a for a in (await db.execute(select(Aula).where(Aula.id.in_(ids)))).scalars().all()}
        for p in plano:
            a = aulas[p["aula_id"]]
            for c in CAMPOS:
                setattr(a, c, p["depois"].get(c))
        await db.flush()
        # relê (atualizado_em é gerado pelo banco no UPDATE)
        recarregadas = (await db.execute(select(Aula).where(Aula.id.in_(ids))
                                         .execution_options(populate_existing=True))).scalars().all()
        depois = sorted((linha_aula(a) for a in recarregadas), key=lambda l: l["id"])
        ponto_db = (await db.execute(select(PontoRestauracao).where(PontoRestauracao.id == ponto_id))).scalar_one()
        ponto_db.depois = depois
        ponto_db.situacao = "disponivel"
        prop_db = (await db.execute(select(RemanejamentoProposta).where(RemanejamentoProposta.id == pid_))).scalar_one()
        prop_db.status = "aplicada"
        prop_db.aplicado_por_id = uid
        prop_db.aplicado_em = _agora()
        prop_db.ponto_restauracao_id = ponto_id
        await registrar(db, "aplicada", uid, pid_, ponto_id, {"aulas": len(plano), "versao": versao})
        await db.commit()
    except Exception as e:  # noqa: BLE001
        await db.rollback()
        await db.execute(update(PontoRestauracao).where(PontoRestauracao.id == ponto_id).values(situacao="nao_utilizado"))
        await db.commit()
        await voltar("falhou", "falha_aplicacao", {"erro": str(e)[:500]})
        raise ErroRemanejamento("Falha durante a aplicação. Todas as alterações foram desfeitas; o planejamento "
                                "anterior foi preservado.", 500)

    # 4. Verificação do resultado e indicadores
    return await _verificar_resultado(db, user, pid_, ponto_id, plano)


async def _verificar_resultado(db: AsyncSession, user: Usuario, prop_id: int, ponto_id: int, plano: list[dict]) -> dict:
    from app.services.regencia import calcular_regencia_professor

    prop = (await db.execute(select(RemanejamentoProposta).where(RemanejamentoProposta.id == prop_id))).scalar_one()
    divergencias = []
    try:
        ids = [p["aula_id"] for p in plano]
        aulas = {a.id: a for a in (await db.execute(select(Aula).where(Aula.id.in_(ids)))).scalars().all()}
        for p in plano:
            a = aulas.get(p["aula_id"])
            if not a or any(getattr(a, c) != p["depois"].get(c) for c in CAMPOS):
                divergencias.append(p["aula_id"])
        ini, fim = date.fromisoformat(prop.periodo_inicio), date.fromisoformat(prop.periodo_fim)
        indicadores = []
        for pid in (prop.resultado or {}).get("professores_envolvidos", []):
            prof = (await db.execute(select(Professor).where(Professor.id == pid))).scalar_one_or_none()
            if prof:
                reg = await calcular_regencia_professor(prof, db, ini, fim)
                indicadores.append({"professor_id": pid, "nome": prof.nome, "tipo": prof.tipo,
                                    "regencia_pct": reg.get("percentual_regencia"), "horas": reg.get("horas_ministradas")})
        verificado = True
    except Exception as e:  # noqa: BLE001
        verificado, indicadores = False, []
        divergencias.append(f"verificação indisponível: {e}")
    ponto = (await db.execute(select(PontoRestauracao).where(PontoRestauracao.id == ponto_id))).scalar_one()
    resultado = {"verificado": verificado and not divergencias, "divergencias": divergencias[:50],
                 "aulas_alteradas": len(plano), "ponto_restauracao": {"id": ponto.id, "codigo": ponto.codigo},
                 "indicadores": indicadores}
    prop.resultado_aplicacao = resultado
    if divergencias:
        prop.status = "aplicada_divergente"
        await registrar(db, "divergencia", user.id, prop.id, ponto_id, {"divergencias": divergencias[:50]})
    else:
        await registrar(db, "verificada", user.id, prop.id, ponto_id, {"aulas": len(plano)})
    await db.commit()
    return resultado


# ── Restauração ───────────────────────────────────────────────────────────────

async def previa_restauracao(db: AsyncSession, ponto: PontoRestauracao, hoje: Optional[date] = None) -> dict:
    hoje = hoje or date.today()
    if ponto.situacao != "disponivel" or not ponto.depois:
        return {"pode_restaurar": False, "motivo": f"Ponto não disponível para restauração (situação: {ponto.situacao}).",
                "conflitos": [], "registros": [], "hash": ""}
    if checksum(ponto.antes) != ponto.checksum:
        return {"pode_restaurar": False, "motivo": "O conteúdo do ponto não confere com o checksum gravado.",
                "conflitos": [], "registros": [], "hash": ""}
    antes = {l["id"]: l for l in ponto.antes}
    esperado = {l["id"]: l for l in ponto.depois}
    atuais = {a.id: a for a in (await db.execute(select(Aula).where(Aula.id.in_(list(esperado) or [0])))).scalars().all()}
    from app.models.evento import Evento
    from app.models.unidade_curricular import UnidadeCurricular
    ev_ids = {l["evento_id"] for l in ponto.antes}
    uc_ids = {l.get("unidade_curricular_id") for l in ponto.antes + ponto.depois} - {None}
    prof_ids = {l.get("professor_id") for l in ponto.antes + ponto.depois} - {None}
    evs = {e.id: e.nome_turma for e in (await db.execute(select(Evento).where(Evento.id.in_(ev_ids or {0})))).scalars().all()}
    ucs = {u.id: u.nome for u in (await db.execute(select(UnidadeCurricular).where(UnidadeCurricular.id.in_(uc_ids or {0})))).scalars().all()}
    profs = {p.id: p.nome for p in (await db.execute(select(Professor).where(Professor.id.in_(prof_ids or {0})))).scalars().all()}

    conflitos, registros, estado = [], [], []
    for aid, exp in sorted(esperado.items()):
        a = atuais.get(aid)
        ant = antes.get(aid, {})
        reg = {"aula_id": aid, "data": exp["data"], "turma": evs.get(exp["evento_id"], ""),
               "uc_atual": ucs.get(exp.get("unidade_curricular_id")), "uc_restaurada": ucs.get(ant.get("unidade_curricular_id")),
               "docente_atual": profs.get(exp.get("professor_id")), "docente_restaurado": profs.get(ant.get("professor_id"))}
        if not a:
            conflitos.append({**reg, "motivo": "Aula excluída depois do remanejamento"})
            continue
        estado.append(linha_aula(a))
        difs = [c for c in CAMPOS + ("data", "horario_inicio", "horario_fim", "status", "evento_id")
                if _ser(getattr(a, c)) != exp.get(c)]
        if difs:
            conflitos.append({**reg, "motivo": f"Alterada depois do remanejamento ({', '.join(difs)})"})
        elif a.status == "Realizada" or a.data < hoje:
            conflitos.append({**reg, "motivo": "Aula já ocorreu/foi realizada depois do remanejamento"})
        registros.append(reg)
    h = checksum([ponto.id, ponto.checksum, sorted(estado, key=lambda l: l["id"])])
    return {"pode_restaurar": not conflitos,
            "motivo": None if not conflitos else "Há alterações posteriores ou aulas já iniciadas. Resolva-as antes de restaurar.",
            "conflitos": conflitos, "registros": registros, "hash": h,
            "resumo": {"aulas": len(esperado), "turmas": sorted({r["turma"] for r in registros}),
                       "docentes": sorted({x for r in registros for x in (r["docente_atual"], r["docente_restaurado"]) if x})}}


async def restaurar(db: AsyncSession, user: Usuario, ponto_id: int, sessao: str, token2: str,
                    hoje: Optional[date] = None) -> dict:
    hoje = hoje or date.today()
    ponto = (await db.execute(select(PontoRestauracao).where(PontoRestauracao.id == ponto_id))).scalar_one_or_none()
    if not ponto:
        raise ErroRemanejamento("Ponto de restauração não encontrado.", 404)
    prev = await previa_restauracao(db, ponto, hoje)
    from types import SimpleNamespace
    pt = SimpleNamespace(id=ponto.id, codigo=ponto.codigo, tipo=ponto.tipo, proposta_id=ponto.proposta_id,
                         origem_ponto_id=ponto.origem_ponto_id, antes=list(ponto.antes))
    uid = user.id
    await _consumir(db, user, sessao, "ponto", pt.id, prev["hash"], 2, token2)
    if not prev["pode_restaurar"]:
        await db.commit()
        raise ErroRemanejamento(prev["motivo"] or "Restauração bloqueada.", 409,
                                [f"{c['data']} {c['turma']}: {c['motivo']}" for c in prev["conflitos"][:50]])
    r = await db.execute(update(PontoRestauracao).where(and_(
        PontoRestauracao.id == pt.id, PontoRestauracao.situacao == "disponivel")).values(situacao="restaurando"))
    if r.rowcount != 1:
        await db.rollback()
        raise ErroRemanejamento("Este ponto já está sendo restaurado ou já foi utilizado.")
    await registrar(db, "restauracao_iniciada", uid, pt.proposta_id, pt.id)
    await db.commit()

    ids = [l["id"] for l in pt.antes]
    try:
        aulas = list((await db.execute(select(Aula).where(Aula.id.in_(ids)))).scalars().all())
        novo = await _criar_ponto(db, user, "pre_restauracao", aulas, pt.proposta_id,
                                  f"Antes de restaurar {pt.codigo}", None, origem_ponto_id=pt.id)
        novo_id, novo_codigo = novo.id, novo.codigo
        await registrar(db, "ponto_criado", uid, pt.proposta_id, novo_id, {"codigo": novo_codigo, "antes_de_restaurar": pt.codigo})
        await db.commit()
    except Exception as e:  # noqa: BLE001
        await db.rollback()
        await db.execute(update(PontoRestauracao).where(PontoRestauracao.id == pt.id).values(situacao="disponivel"))
        await registrar(db, "falha_backup", uid, pt.proposta_id, pt.id, {"erro": str(e)[:300]})
        await db.commit()
        raise ErroRemanejamento("Não foi possível criar o ponto de restauração do estado atual. Nada foi alterado.", 500)

    try:
        antes = {l["id"]: l for l in pt.antes}
        aulas = {a.id: a for a in (await db.execute(select(Aula).where(Aula.id.in_(ids)))).scalars().all()}
        for aid, l in antes.items():
            a = aulas[aid]
            for c in CAMPOS:
                setattr(a, c, l.get(c))
        await db.flush()
        # relê (atualizado_em é gerado pelo banco no UPDATE)
        recarregadas = (await db.execute(select(Aula).where(Aula.id.in_(ids))
                                         .execution_options(populate_existing=True))).scalars().all()
        depois = sorted((linha_aula(a) for a in recarregadas), key=lambda l: l["id"])
        novo_db = (await db.execute(select(PontoRestauracao).where(PontoRestauracao.id == novo_id))).scalar_one()
        novo_db.depois, novo_db.situacao = depois, "disponivel"
        p_db = (await db.execute(select(PontoRestauracao).where(PontoRestauracao.id == pt.id))).scalar_one()
        p_db.situacao, p_db.restaurado_em, p_db.restaurado_por_id = "utilizado", _agora(), uid
        if pt.tipo == "remanejamento" and pt.proposta_id:
            await db.execute(update(RemanejamentoProposta).where(RemanejamentoProposta.id == pt.proposta_id)
                             .values(status="restaurada"))
        elif pt.tipo == "pre_restauracao" and pt.origem_ponto_id:
            # desfaz a restauração: o remanejamento original volta a valer
            await db.execute(update(PontoRestauracao).where(PontoRestauracao.id == pt.origem_ponto_id)
                             .values(situacao="disponivel", restaurado_em=None, restaurado_por_id=None))
            if pt.proposta_id:
                await db.execute(update(RemanejamentoProposta).where(RemanejamentoProposta.id == pt.proposta_id)
                                 .values(status="aplicada"))
        await registrar(db, "restaurada", uid, pt.proposta_id, pt.id,
                        {"aulas": len(ids), "novo_ponto": novo_codigo})
        await db.commit()
    except Exception as e:  # noqa: BLE001
        await db.rollback()
        await db.execute(update(PontoRestauracao).where(PontoRestauracao.id == pt.id).values(situacao="disponivel"))
        await db.execute(update(PontoRestauracao).where(PontoRestauracao.id == novo_id).values(situacao="nao_utilizado"))
        await registrar(db, "falha_restauracao", uid, pt.proposta_id, pt.id, {"erro": str(e)[:300]})
        await db.commit()
        raise ErroRemanejamento("Falha ao restaurar. Nada foi alterado.", 500)

    return {"ok": True, "aulas_restauradas": len(ids), "novo_ponto": {"id": novo_id, "codigo": novo_codigo}}
