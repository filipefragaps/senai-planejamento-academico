"""Indisponibilidades do professor em datas específicas (férias, licença, viagem, compromisso...).

Fonte única: tabela `nr_afastamentos` (a mesma da Não Regência). Cada registro cobre um período de
datas, o dia inteiro (horários nulos) ou só uma faixa de horário em cada dia do período.

Usado pelo planejamento (por evento, lote, SEDUC), pela troca manual de professor numa aula,
pelo Otimizar regência e pela Grade de Docentes.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, time
from typing import Iterable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.nao_regencia import NrAfastamento

TIPOS_INDISPONIBILIDADE = [
    "Férias", "Licença médica", "Licença maternidade/paternidade", "Afastamento", "Capacitação",
    "Viagem", "Compromisso pessoal", "Outro",
]
# Bloqueiam aula, mas não abatem a carga esperada de Não Regência
TIPOS_NAO_ABATEM_CARGA = {"Viagem", "Compromisso pessoal"}


@dataclass(frozen=True)
class Indisp:
    id: int
    professor_id: int
    tipo: str
    inicio: date
    fim: date
    h_ini: int | None  # minutos; None = dia inteiro
    h_fim: int | None
    observacao: str | None = None

    @property
    def dia_inteiro(self) -> bool:
        return self.h_ini is None or self.h_fim is None


def _min(t) -> int | None:
    if t is None:
        return None
    if isinstance(t, str):
        h, m = (t.split(":") + ["0"])[:2]
        return int(h) * 60 + int(m)
    return t.hour * 60 + t.minute


def abate_carga(a: NrAfastamento) -> bool:
    """Se o registro reduz a carga esperada de Não Regência (dia inteiro e motivo de afastamento)."""
    return a.horario_inicio is None and a.horario_fim is None and a.tipo not in TIPOS_NAO_ABATEM_CARGA


def de_registro(a: NrAfastamento) -> Indisp:
    return Indisp(a.id, a.professor_id, a.tipo, a.data_inicio, a.data_fim,
                  _min(a.horario_inicio), _min(a.horario_fim), a.observacao)


async def carregar(db: AsyncSession, professor_ids: Iterable[int] | None, ini: date, fim: date) -> dict[int, list[Indisp]]:
    """Indisponibilidades que tocam [ini, fim], por professor. `professor_ids=None` = todos."""
    q = select(NrAfastamento).where(NrAfastamento.data_inicio <= fim, NrAfastamento.data_fim >= ini)
    if professor_ids is not None:
        ids = list(set(professor_ids))
        if not ids:
            return {}
        q = q.where(NrAfastamento.professor_id.in_(ids))
    out: dict[int, list[Indisp]] = defaultdict(list)
    for a in (await db.execute(q)).scalars().all():
        out[a.professor_id].append(de_registro(a))
    return out


def conflito(lista: list[Indisp] | None, d: date, h_ini=None, h_fim=None) -> Indisp | None:
    """Registro que impede aula em `d` no horário dado (horário desconhecido conta como conflito)."""
    hi, hf = _min(h_ini), _min(h_fim)
    for x in lista or ():
        if not (x.inicio <= d <= x.fim):
            continue
        if x.dia_inteiro or hi is None or hf is None or (x.h_ini < hf and hi < x.h_fim):
            return x
    return None


def datas_em_conflito(lista: list[Indisp] | None, datas: Iterable[date], h_ini=None, h_fim=None) -> list[tuple[date, str]]:
    if not lista:
        return []
    out = []
    for d in sorted(set(datas)):
        x = conflito(lista, d, h_ini, h_fim)
        if x:
            out.append((d, x.tipo))
    return out


def descrever(conf: list[tuple[date, str]], limite: int = 6) -> str:
    """'12/01, 13/01 (Férias); 20/01 (Viagem)' — agrupa por motivo, mostra até `limite` datas."""
    if not conf:
        return ""
    por_tipo: dict[str, list[date]] = defaultdict(list)
    for d, t in conf:
        por_tipo[t].append(d)
    partes, mostradas = [], 0
    for t, ds in por_tipo.items():
        resto = max(0, limite - mostradas)
        txt = ", ".join(d.strftime("%d/%m") for d in ds[:resto])
        if len(ds) > resto:
            txt += (", " if txt else "") + f"+{len(ds) - resto}"
        mostradas += min(len(ds), resto)
        partes.append(f"{txt} ({t})")
    return "; ".join(partes)


def aviso(nome: str | None, conf: list[tuple[date, str]]) -> str:
    return f"⚠ Prof. {nome or ''} indisponível em {descrever(conf)}."
