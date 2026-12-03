from app.models.usuario import Usuario
from app.models.curso import Curso
from app.models.unidade_curricular import UnidadeCurricular
from app.models.professor import Professor
from app.models.coordenacao import Coordenacao
from app.models.atuacao import Atuacao
from app.models.disponibilidade import DisponibilidadeDetalhada
from app.models.calendario import CalendarioAcademico
from app.models.evento import Evento
from app.models.aula import Aula
from app.models.versao import VersaoCronograma
from app.models.oferta import OfertaCurso
from app.models.ambiente import Ambiente
from app.models.contrato import ContratoDocente
from app.models.pagamento import PagamentoAula, HistoricoPagamento
from app.models.diario import DiarioAula
from app.models.planejamento_snapshot import PlanejamentoSnapshot
from app.models.grupo_aula import GrupoAula
from app.models.ponto import PontoMensal
from app.models.gestao_ponto import GpColaborador, GpRegistroDiario, GpOcorrencia, GpBancoHoras, GpImportacao, GpPainel
from app.models.contrato_virtual import ContratoVirtual
from app.models.crm import CrmCampanha, CrmLead, CrmHistorico, CrmConfig, CrmGasto
from app.models.nao_regencia import (
    NrCategoria, NrConfig, NrProjeto, NrVinculo, NrVinculoPeriodo, NrEntrega, NrApontamento, NrAfastamento,
    NrOutraAlocacao, NrAnexo, NrHistorico,
)
from app.models.remanejamento import (
    RemanejamentoProposta, RemanejamentoConfirmacao, PontoRestauracao, RemanejamentoLog,
)

__all__ = [
    "Usuario",
    "Curso",
    "UnidadeCurricular",
    "Professor",
    "Coordenacao",
    "Atuacao",
    "DisponibilidadeDetalhada",
    "CalendarioAcademico",
    "Evento",
    "Aula",
    "VersaoCronograma",
    "OfertaCurso",
    "Ambiente",
    "ContratoDocente",
    "PagamentoAula",
    "HistoricoPagamento",
    "DiarioAula",
    "PlanejamentoSnapshot",
    "GrupoAula",
    "PontoMensal",
    "GpColaborador",
    "GpRegistroDiario",
    "GpOcorrencia",
    "GpBancoHoras",
    "GpImportacao",
    "GpPainel",
    "ContratoVirtual",
    "CrmCampanha",
    "CrmLead",
    "CrmHistorico",
    "CrmConfig",
]
