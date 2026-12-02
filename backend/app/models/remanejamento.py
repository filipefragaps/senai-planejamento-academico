"""
Remanejamento de regência (\"Otimizar regência\").

- RemanejamentoProposta: simulação persistente (nunca altera dados oficiais até ser aplicada).
- RemanejamentoConfirmacao: tokens das duas confirmações por senha (só o hash do token; nunca a senha).
- PontoRestauracao: estado anterior das aulas afetadas, gravado e conferido ANTES da primeira alteração.
  Não há rota de edição nem de exclusão.
- RemanejamentoLog: trilha de auditoria (geração, revisão, confirmações, aplicação, falhas, restauração).
"""
from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class RemanejamentoProposta(Base):
    __tablename__ = "remanejamento_propostas"

    id: Mapped[int] = mapped_column(primary_key=True, index=True)
    codigo: Mapped[str | None] = mapped_column(String(30), unique=True, index=True)
    criado_por_id: Mapped[int | None] = mapped_column(ForeignKey("usuarios.id", ondelete="SET NULL"))
    criado_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    atualizado_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    # simulada | descartada | aplicando | aplicada | aplicada_divergente | falhou | restaurada
    status: Mapped[str] = mapped_column(String(30), default="simulada", index=True)
    versao: Mapped[int] = mapped_column(Integer, default=1)
    hash_proposta: Mapped[str | None] = mapped_column(String(64))
    hash_dados: Mapped[str | None] = mapped_column(String(64))     # versão do planejamento usada
    desatualizada: Mapped[bool] = mapped_column(Boolean, default=False)
    periodo_inicio: Mapped[str | None] = mapped_column(String(10))
    periodo_fim: Mapped[str | None] = mapped_column(String(10))
    parametros: Mapped[dict | None] = mapped_column(JSON)          # recorte, opções, fixos, travas
    resultado: Mapped[dict | None] = mapped_column(JSON)           # relatório completo
    plano_aulas: Mapped[list | None] = mapped_column(JSON)         # [{aula_id, antes, depois}]
    validacao: Mapped[str | None] = mapped_column(String(20))      # validada | ressalvas | bloqueada
    ponto_restauracao_id: Mapped[int | None] = mapped_column(Integer)
    aplicado_por_id: Mapped[int | None] = mapped_column(ForeignKey("usuarios.id", ondelete="SET NULL"))
    aplicado_em: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resultado_aplicacao: Mapped[dict | None] = mapped_column(JSON)
    erro: Mapped[str | None] = mapped_column(Text)


class RemanejamentoConfirmacao(Base):
    __tablename__ = "remanejamento_confirmacoes"

    id: Mapped[int] = mapped_column(primary_key=True, index=True)
    alvo_tipo: Mapped[str] = mapped_column(String(20), nullable=False)   # proposta | ponto
    alvo_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    alvo_hash: Mapped[str] = mapped_column(String(64), nullable=False)   # versão exata aprovada
    usuario_id: Mapped[int] = mapped_column(ForeignKey("usuarios.id", ondelete="CASCADE"), nullable=False, index=True)
    sessao_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    etapa: Mapped[int] = mapped_column(Integer, nullable=False)          # 1 | 2
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    expira_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    usado_em: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    criado_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class PontoRestauracao(Base):
    __tablename__ = "pontos_restauracao"

    id: Mapped[int] = mapped_column(primary_key=True, index=True)
    codigo: Mapped[str | None] = mapped_column(String(30), unique=True, index=True)
    tipo: Mapped[str] = mapped_column(String(30), nullable=False)        # remanejamento | pre_restauracao
    proposta_id: Mapped[int | None] = mapped_column(Integer, index=True)
    origem_ponto_id: Mapped[int | None] = mapped_column(Integer)         # restauração que gerou este ponto
    criado_por_id: Mapped[int | None] = mapped_column(ForeignKey("usuarios.id", ondelete="SET NULL"))
    criado_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    hash_dados: Mapped[str | None] = mapped_column(String(64))
    descricao: Mapped[str | None] = mapped_column(String(300))
    antes: Mapped[list] = mapped_column(JSON, nullable=False)            # linhas completas antes da operação
    depois: Mapped[list | None] = mapped_column(JSON)                    # estado gravado pela operação
    checksum: Mapped[str] = mapped_column(String(64), nullable=False)
    total_registros: Mapped[int] = mapped_column(Integer, default=0)
    # pendente (operação não concluída) | disponivel | utilizado
    situacao: Mapped[str] = mapped_column(String(20), default="pendente", index=True)
    restaurado_em: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    restaurado_por_id: Mapped[int | None] = mapped_column(ForeignKey("usuarios.id", ondelete="SET NULL"))


class RemanejamentoLog(Base):
    __tablename__ = "remanejamento_logs"

    id: Mapped[int] = mapped_column(primary_key=True, index=True)
    proposta_id: Mapped[int | None] = mapped_column(Integer, index=True)
    ponto_id: Mapped[int | None] = mapped_column(Integer, index=True)
    usuario_id: Mapped[int | None] = mapped_column(ForeignKey("usuarios.id", ondelete="SET NULL"))
    acao: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    detalhe: Mapped[dict | None] = mapped_column(JSON)
    criado_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)
