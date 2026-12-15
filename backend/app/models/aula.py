from datetime import datetime, date, time
from sqlalchemy import String, Integer, ForeignKey, DateTime, Date, Time, Text, JSON, func
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database import Base
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.models.grupo_aula import GrupoAula


class Aula(Base):
    """Aula individual gerada a partir de um Evento."""
    __tablename__ = "aulas"

    id: Mapped[int] = mapped_column(primary_key=True, index=True)
    evento_id: Mapped[int] = mapped_column(ForeignKey("eventos.id", ondelete="CASCADE"), nullable=False, index=True)
    professor_id: Mapped[int | None] = mapped_column(ForeignKey("professores.id", ondelete="SET NULL"), index=True)
    unidade_curricular_id: Mapped[int | None] = mapped_column(ForeignKey("unidades_curriculares.id", ondelete="SET NULL"), index=True)
    data: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    horario_inicio: Mapped[time] = mapped_column(Time, nullable=False)
    horario_fim: Mapped[time] = mapped_column(Time, nullable=False)
    sala: Mapped[str | None] = mapped_column(String(100))
    ambiente: Mapped[str | None] = mapped_column(String(100))   # nome completo do ambiente/laboratório
    ambiente2: Mapped[str | None] = mapped_column(String(100))  # ambiente do 2º professor (divisão de turma)
    numero_aula: Mapped[int | None] = mapped_column(Integer)    # sequência dentro do evento
    subturma: Mapped[str | None] = mapped_column(String(20))    # subgrupo: A, B, C...
    etapa: Mapped[str | None] = mapped_column(String(50))       # módulo/etapa (denorm da UC)
    turno: Mapped[str | None] = mapped_column(String(20))       # Manhã | Tarde | Noite
    tipo_contrato: Mapped[str | None] = mapped_column(String(20))  # Mensalista | Horista (denorm)
    status: Mapped[str] = mapped_column(String(30), default="Agendada")  # Agendada | Realizada | Cancelada | Substituída | Remarcada
    tipo: Mapped[str] = mapped_column(String(30), default="Regular")  # Regular | Reposição | Avaliação | Evento
    observacoes: Mapped[str | None] = mapped_column(Text)
    alterada_manualmente: Mapped[bool] = mapped_column(default=False)
    uc_nome_original: Mapped[str | None] = mapped_column(String(300))  # raw UC name from import when uc link fails
    fonte: Mapped[str | None] = mapped_column(String(50))              # origem da aula: 'seduc', etc.
    dados_anteriores: Mapped[dict | None] = mapped_column(JSON)  # snapshot before manual change
    professor2_id: Mapped[int | None] = mapped_column(ForeignKey("professores.id", ondelete="SET NULL"), nullable=True)  # segundo professor (divisão de turma)
    grupo_aula_id: Mapped[int | None] = mapped_column(ForeignKey("grupo_aula.id", ondelete="SET NULL"), nullable=True, index=True)
    criada_por_vinculo: Mapped[bool] = mapped_column(default=False, server_default="false")  # criada no evento parceiro ao vincular
    criado_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    atualizado_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    evento: Mapped["Evento"] = relationship("Evento", back_populates="aulas")
    professor: Mapped["Professor | None"] = relationship("Professor", back_populates="aulas", foreign_keys="[Aula.professor_id]")
    professor2: Mapped["Professor | None"] = relationship("Professor", foreign_keys="[Aula.professor2_id]")
    unidade_curricular: Mapped["UnidadeCurricular | None"] = relationship("UnidadeCurricular")
    grupo: Mapped["GrupoAula | None"] = relationship("GrupoAula", back_populates="aulas")
