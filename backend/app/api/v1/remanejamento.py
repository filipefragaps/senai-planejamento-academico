"""Otimizar regência: simulação, relatório, dupla confirmação, aplicação, histórico e restauração."""
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import bearer_scheme, get_current_user
from app.database import get_db
from app.models.remanejamento import PontoRestauracao, RemanejamentoLog, RemanejamentoProposta
from app.models.usuario import Usuario
from app.services import remanejamento_aplicacao as svc

router = APIRouter(prefix="/remanejamento", tags=["Otimizar regência"])

PERFIS_SIMULAR = {"admin", "coordenador", "analista"}
PERFIS_APLICAR = {"admin", "coordenador"}


def _pode(user: Usuario, perfis: set[str]) -> None:
    if user.perfil not in perfis:
        raise HTTPException(status_code=403, detail="Seu perfil não tem permissão para esta operação.")


def _erro(e: svc.ErroRemanejamento):
    raise HTTPException(status_code=e.status, detail={"mensagem": e.mensagem, "detalhes": e.detalhes})


class SimularRequest(BaseModel):
    periodo_inicio: Optional[str] = None
    periodo_fim: Optional[str] = None
    curso_ids: list[int] = []
    evento_ids: list[int] = []
    professor_ids: list[int] = []
    permitir_datas: bool = True
    incluir_rpa_pj: bool = False
    respeitar_ajustes_manuais: bool = True
    fixos: list[dict] = []
    travas: list[dict] = []
    tempo_limite: int = 60
    hoje: Optional[str] = None   # apenas para testes/admin


class RecalcularRequest(BaseModel):
    manter_como_esta: list[str] = []
    travas: list[dict] = []
    periodo_inicio: Optional[str] = None
    periodo_fim: Optional[str] = None


class SenhaRequest(BaseModel):
    senha: str
    versao: Optional[int] = None
    hash: Optional[str] = None


class Etapa2Request(BaseModel):
    token: str
    senha: str


class TokenRequest(BaseModel):
    token: str


def _hoje(user: Usuario, valor: Optional[str]) -> Optional[date]:
    if valor and user.perfil == "admin":
        return date.fromisoformat(valor)
    return None


async def _nomes(db: AsyncSession, ids: set) -> dict[int, str]:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    res = await db.execute(select(Usuario.id, Usuario.nome).where(Usuario.id.in_(ids)))
    return dict(res.all())


def _resumo_prop(p: RemanejamentoProposta, nomes: dict, pontos: dict) -> dict:
    r = (p.resultado or {}).get("resumo", {})
    return {
        "id": p.id, "codigo": p.codigo, "status": p.status, "versao": p.versao, "validacao": p.validacao,
        "desatualizada": p.desatualizada, "criado_em": p.criado_em.isoformat() if p.criado_em else None,
        "criado_por": nomes.get(p.criado_por_id), "periodo": [p.periodo_inicio, p.periodo_fim],
        "alteracoes": r.get("alteracoes"), "docentes_afetados": r.get("docentes_afetados"),
        "turmas_afetadas": r.get("turmas_afetadas"),
        "aplicado_em": p.aplicado_em.isoformat() if p.aplicado_em else None, "aplicado_por": nomes.get(p.aplicado_por_id),
        "ponto_restauracao": pontos.get(p.ponto_restauracao_id), "hash_dados": (p.hash_dados or "")[:12],
    }


async def _detalhe(db: AsyncSession, p: RemanejamentoProposta) -> dict:
    nomes = await _nomes(db, {p.criado_por_id, p.aplicado_por_id})
    ponto = None
    if p.ponto_restauracao_id:
        pt = (await db.execute(select(PontoRestauracao).where(PontoRestauracao.id == p.ponto_restauracao_id))).scalar_one_or_none()
        if pt:
            ponto = {"id": pt.id, "codigo": pt.codigo, "situacao": pt.situacao}
    logs = (await db.execute(select(RemanejamentoLog).where(RemanejamentoLog.proposta_id == p.id)
                             .order_by(RemanejamentoLog.id))).scalars().all()
    nomes_log = await _nomes(db, {l.usuario_id for l in logs})
    return {
        **_resumo_prop(p, nomes, {}), "ponto_restauracao": ponto,
        "hash_proposta": p.hash_proposta, "hash_dados": p.hash_dados,
        "parametros": p.parametros, "resultado": p.resultado, "resultado_aplicacao": p.resultado_aplicacao,
        "erro": p.erro, "total_aulas_plano": len(p.plano_aulas or []),
        "historico": [{"acao": l.acao, "usuario": nomes_log.get(l.usuario_id), "detalhe": l.detalhe,
                       "em": l.criado_em.isoformat() if l.criado_em else None} for l in logs],
    }


async def _prop(db: AsyncSession, pid: int) -> RemanejamentoProposta:
    p = (await db.execute(select(RemanejamentoProposta).where(RemanejamentoProposta.id == pid))).scalar_one_or_none()
    if not p:
        raise HTTPException(status_code=404, detail="Proposta não encontrada")
    return p


@router.post("/simular")
async def simular(body: SimularRequest, db: AsyncSession = Depends(get_db), user: Usuario = Depends(get_current_user)):
    _pode(user, PERFIS_SIMULAR)
    params = body.model_dump(exclude={"hoje"})
    try:
        p = await svc.criar_proposta(db, user, params, hoje=_hoje(user, body.hoje))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return await _detalhe(db, p)


@router.get("/propostas")
async def listar(db: AsyncSession = Depends(get_db), user: Usuario = Depends(get_current_user)):
    _pode(user, PERFIS_SIMULAR)
    ps = (await db.execute(select(RemanejamentoProposta).order_by(RemanejamentoProposta.id.desc()).limit(200))).scalars().all()
    nomes = await _nomes(db, {x for p in ps for x in (p.criado_por_id, p.aplicado_por_id)})
    pt_ids = {p.ponto_restauracao_id for p in ps if p.ponto_restauracao_id}
    pontos = {}
    if pt_ids:
        pontos = {pt.id: {"id": pt.id, "codigo": pt.codigo, "situacao": pt.situacao} for pt in
                  (await db.execute(select(PontoRestauracao).where(PontoRestauracao.id.in_(pt_ids)))).scalars().all()}
    return [_resumo_prop(p, nomes, pontos) for p in ps]


@router.get("/propostas/{pid}")
async def detalhe(pid: int, db: AsyncSession = Depends(get_db), user: Usuario = Depends(get_current_user)):
    _pode(user, PERFIS_SIMULAR)
    p = await _prop(db, pid)
    await svc.registrar(db, "consultada", user.id, p.id, detalhe={"versao": p.versao})
    return await _detalhe(db, p)


@router.post("/propostas/{pid}/recalcular")
async def recalcular(pid: int, body: RecalcularRequest, db: AsyncSession = Depends(get_db),
                     user: Usuario = Depends(get_current_user)):
    _pode(user, PERFIS_SIMULAR)
    p = await _prop(db, pid)
    try:
        p = await svc.recalcular(db, user, p, body.model_dump(exclude_none=True))
    except svc.ErroRemanejamento as e:
        _erro(e)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return await _detalhe(db, p)


@router.post("/propostas/{pid}/descartar")
async def descartar(pid: int, db: AsyncSession = Depends(get_db), user: Usuario = Depends(get_current_user)):
    _pode(user, PERFIS_SIMULAR)
    try:
        await svc.descartar(db, user, await _prop(db, pid))
    except svc.ErroRemanejamento as e:
        _erro(e)
    return {"ok": True}


@router.post("/propostas/{pid}/confirmacao/etapa1")
async def etapa1(pid: int, body: SenhaRequest, db: AsyncSession = Depends(get_db),
                 user: Usuario = Depends(get_current_user), cred: HTTPAuthorizationCredentials = Depends(bearer_scheme)):
    _pode(user, PERFIS_APLICAR)
    p = await _prop(db, pid)
    if p.status != "simulada" or p.desatualizada:
        raise HTTPException(status_code=409, detail="A proposta não está disponível para confirmação.")
    if p.validacao == "bloqueada":
        raise HTTPException(status_code=409, detail="A proposta tem bloqueios impeditivos.")
    if (body.versao is not None and body.versao != p.versao) or (body.hash and body.hash != p.hash_proposta):
        raise HTTPException(status_code=409, detail="A proposta mudou. Revise a versão atual antes de confirmar.")
    try:
        token = await svc.confirmar_etapa1(db, user, svc.sessao_hash(cred.credentials), "proposta", p.id,
                                           p.hash_proposta, body.senha)
    except svc.ErroRemanejamento as e:
        _erro(e)
    r = (p.resultado or {}).get("resumo", {})
    return {"token": token, "proposta": {"id": p.id, "codigo": p.codigo, "versao": p.versao,
                                         "hash": p.hash_proposta[:12], "alteracoes": r.get("alteracoes"),
                                         "docentes_afetados": r.get("docentes_afetados"),
                                         "turmas_afetadas": r.get("turmas_afetadas"),
                                         "aulas": len(p.plano_aulas or [])},
            "usuario": {"nome": user.nome, "email": user.email}}


@router.post("/propostas/{pid}/confirmacao/etapa2")
async def etapa2(pid: int, body: Etapa2Request, db: AsyncSession = Depends(get_db),
                 user: Usuario = Depends(get_current_user), cred: HTTPAuthorizationCredentials = Depends(bearer_scheme)):
    _pode(user, PERFIS_APLICAR)
    p = await _prop(db, pid)
    try:
        token = await svc.confirmar_etapa2(db, user, svc.sessao_hash(cred.credentials), "proposta", p.id,
                                           p.hash_proposta, body.token, body.senha)
    except svc.ErroRemanejamento as e:
        _erro(e)
    return {"token": token}


@router.post("/propostas/{pid}/aplicar")
async def aplicar(pid: int, body: TokenRequest, db: AsyncSession = Depends(get_db),
                  user: Usuario = Depends(get_current_user), cred: HTTPAuthorizationCredentials = Depends(bearer_scheme)):
    _pode(user, PERFIS_APLICAR)
    try:
        res = await svc.aplicar(db, user, pid, svc.sessao_hash(cred.credentials), body.token)
    except svc.ErroRemanejamento as e:
        _erro(e)
    return res


# ── Pontos de restauração ─────────────────────────────────────────────────────

@router.get("/pontos")
async def pontos(db: AsyncSession = Depends(get_db), user: Usuario = Depends(get_current_user)):
    _pode(user, PERFIS_APLICAR)
    pts = (await db.execute(select(PontoRestauracao).order_by(PontoRestauracao.id.desc()).limit(300))).scalars().all()
    nomes = await _nomes(db, {x for p in pts for x in (p.criado_por_id, p.restaurado_por_id)})
    props = {}
    pids = {p.proposta_id for p in pts if p.proposta_id}
    if pids:
        props = {x.id: x.codigo for x in (await db.execute(select(RemanejamentoProposta).where(
            RemanejamentoProposta.id.in_(pids)))).scalars().all()}
    return [{"id": p.id, "codigo": p.codigo, "tipo": p.tipo, "situacao": p.situacao, "descricao": p.descricao,
             "proposta_id": p.proposta_id, "proposta": props.get(p.proposta_id), "registros": p.total_registros,
             "criado_em": p.criado_em.isoformat() if p.criado_em else None, "criado_por": nomes.get(p.criado_por_id),
             "restaurado_em": p.restaurado_em.isoformat() if p.restaurado_em else None,
             "restaurado_por": nomes.get(p.restaurado_por_id), "hash_dados": (p.hash_dados or "")[:12],
             "integro": svc.checksum(p.antes) == p.checksum} for p in pts]


async def _ponto(db: AsyncSession, pid: int) -> PontoRestauracao:
    p = (await db.execute(select(PontoRestauracao).where(PontoRestauracao.id == pid))).scalar_one_or_none()
    if not p:
        raise HTTPException(status_code=404, detail="Ponto de restauração não encontrado")
    return p


@router.get("/pontos/{pid}/previa")
async def previa(pid: int, db: AsyncSession = Depends(get_db), user: Usuario = Depends(get_current_user)):
    _pode(user, PERFIS_APLICAR)
    pt = await _ponto(db, pid)
    prev = await svc.previa_restauracao(db, pt)
    await svc.registrar(db, "restauracao_previa", user.id, pt.proposta_id, pt.id,
                        {"conflitos": len(prev["conflitos"])})
    return {"ponto": {"id": pt.id, "codigo": pt.codigo, "tipo": pt.tipo, "descricao": pt.descricao,
                      "criado_em": pt.criado_em.isoformat() if pt.criado_em else None}, **prev}


@router.post("/pontos/{pid}/confirmacao/etapa1")
async def ponto_etapa1(pid: int, body: SenhaRequest, db: AsyncSession = Depends(get_db),
                       user: Usuario = Depends(get_current_user), cred: HTTPAuthorizationCredentials = Depends(bearer_scheme)):
    _pode(user, PERFIS_APLICAR)
    pt = await _ponto(db, pid)
    prev = await svc.previa_restauracao(db, pt)
    if not prev["pode_restaurar"]:
        raise HTTPException(status_code=409, detail={"mensagem": prev["motivo"], "detalhes": [
            f"{c['data']} {c['turma']}: {c['motivo']}" for c in prev["conflitos"][:50]]})
    if body.hash and body.hash != prev["hash"]:
        raise HTTPException(status_code=409, detail="O estado mudou desde a prévia. Consulte a prévia novamente.")
    try:
        token = await svc.confirmar_etapa1(db, user, svc.sessao_hash(cred.credentials), "ponto", pt.id, prev["hash"], body.senha)
    except svc.ErroRemanejamento as e:
        _erro(e)
    return {"token": token, "ponto": {"id": pt.id, "codigo": pt.codigo, "registros": len(prev["registros"])},
            "usuario": {"nome": user.nome, "email": user.email}}


@router.post("/pontos/{pid}/confirmacao/etapa2")
async def ponto_etapa2(pid: int, body: Etapa2Request, db: AsyncSession = Depends(get_db),
                       user: Usuario = Depends(get_current_user), cred: HTTPAuthorizationCredentials = Depends(bearer_scheme)):
    _pode(user, PERFIS_APLICAR)
    pt = await _ponto(db, pid)
    prev = await svc.previa_restauracao(db, pt)
    try:
        token = await svc.confirmar_etapa2(db, user, svc.sessao_hash(cred.credentials), "ponto", pt.id, prev["hash"],
                                           body.token, body.senha)
    except svc.ErroRemanejamento as e:
        _erro(e)
    return {"token": token}


@router.post("/pontos/{pid}/restaurar")
async def restaurar(pid: int, body: TokenRequest, db: AsyncSession = Depends(get_db),
                    user: Usuario = Depends(get_current_user), cred: HTTPAuthorizationCredentials = Depends(bearer_scheme)):
    _pode(user, PERFIS_APLICAR)
    try:
        return await svc.restaurar(db, user, pid, svc.sessao_hash(cred.credentials), body.token)
    except svc.ErroRemanejamento as e:
        _erro(e)
