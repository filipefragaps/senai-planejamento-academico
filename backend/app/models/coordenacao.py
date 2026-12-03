from datetime import datetime
from sqlalchemy import String, Integer, Boolean, DateTime, ForeignKey, func
from sqlalchemy.orm import Mapped, mapped_column
from app.database import Base

TIPOS_COORDENACAO = ("coordenador", "instrutor_orientador")


class Coordenacao(Base):
    """Nó do organograma docente: uma coordenação (ou instrução orientadora) com seu responsável.

    Os docentes vinculados ficam em `Professor.coordenacao_id`.
    """
    __tablename__ = "coordenacoes"

    id: Mapped[int] = mapped_column(primary_key=True, index=True)
    nome: Mapped[str] = mapped_column(String(200), nullable=False)
    tipo: Mapped[str] = mapped_column(String(30), nullable=False, default="coordenador")
    responsavel_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("professores.id", ondelete="SET NULL"), nullable=True
    )
    area: Mapped[str | None] = mapped_column(String(100))
    ordem: Mapped[int] = mapped_column(Integer, default=0)
    ativo: Mapped[bool] = mapped_column(Boolean, default=True)
    criado_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    atualizado_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
