"use client";

import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { relatoriosApi, professoresApi, eventosApi, pagamentosApi, contratosApi, diarioApi, notificacoesApi, downloadBlob } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { PageHeader } from "@/components/page-header";
import { toast } from "sonner";
import { Download, FileSpreadsheet, Users, BookOpen, Database, ShoppingBag, History, Receipt, ListChecks, CreditCard, CheckCircle2, RotateCcw, X, AlertCircle, TrendingUp, Clock, Wallet, ChevronDown, ChevronRight, FileX, Mail, Loader2, Search } from "lucide-react";

const TIPOS_CONTRATO_PAG = ["PJ", "RPA", "Inclusão em Folha"];

const TIPOS_CONTRATO = ["Inclusão em Folha", "RPA", "PJ"] as const;

export default function RelatoriosPage() {
  const qc = useQueryClient();
  const [perfil, setPerfil] = useState("");
  useEffect(() => {
    const me = getCurrentUser();
    if (me?.perfil) setPerfil(me.perfil);
  }, []);
  const isAdmin = perfil === "admin";
  const podeEncaminhar = ["admin", "coordenador", "analista"].includes(perfil);

  const [loadingReg, setLoadingReg] = useState(false);
  const [loadingProf, setLoadingProf] = useState(false);
  const [loadingTurma, setLoadingTurma] = useState(false);
  const [loadingDados, setLoadingDados] = useState(false);
  const [loadingOfertas, setLoadingOfertas] = useState(false);
  const [loadingHistorico, setLoadingHistorico] = useState(false);
  const [loadingContrato, setLoadingContrato] = useState(false);
  const [selectedProf, setSelectedProf] = useState("");
  const [selectedTurma, setSelectedTurma] = useState("");
  const [selectedEventoHist, setSelectedEventoHist] = useState("");
  const [dateIni, setDateIni] = useState("");
  const [dateFim, setDateFim] = useState("");
  // Novo: relatório por tipo de contrato
  const [tiposContrato, setTiposContrato] = useState<string[]>([]);
  const [selectedProfContrato, setSelectedProfContrato] = useState("");
  const [dateIniContrato, setDateIniContrato] = useState("");
  const [dateFimContrato, setDateFimContrato] = useState("");

  // Relatório de saldos de contratos
  const [filtroAtivoContrato, setFiltroAtivoContrato] = useState<"todos" | "ativos" | "inativos">("ativos");
  const [filtroProfContrato, setFiltroProfContrato] = useState("");
  const { data: relatorioContratos, isLoading: loadingRelContratos } = useQuery({
    queryKey: ["relatorio-contratos", filtroAtivoContrato],
    queryFn: () => contratosApi.relatorio(filtroAtivoContrato === "todos" ? undefined : filtroAtivoContrato === "ativos"),
    staleTime: 60_000,
  });

  const [selectedEventoUC, setSelectedEventoUC] = useState("");
  const [loadingUCExcel, setLoadingUCExcel] = useState(false);

  const { data: ucsEvento, isLoading: loadingUCs } = useQuery({
    queryKey: ["ucs-evento", selectedEventoUC],
    queryFn: () => relatoriosApi.ucsEvento(+selectedEventoUC),
    enabled: !!selectedEventoUC,
    staleTime: 60_000,
  });

  const { data: professores = [] } = useQuery({
    queryKey: ["professores-ativos"],
    queryFn: () => professoresApi.listar({ ativo: true }),
  });

  const { data: eventos = [] } = useQuery({
    queryKey: ["eventos-ativos"],
    queryFn: () => eventosApi.listar(),
  });

  async function baixarRegencia() {
    setLoadingReg(true);
    try {
      const res = await relatoriosApi.regencia();
      downloadBlob(res.data, "regencia_docente.xlsx");
      toast.success("Relatório de regência exportado!");
    } catch {
      toast.error("Erro ao exportar relatório");
    } finally {
      setLoadingReg(false);
    }
  }

  async function baixarCronogramaProfessor() {
    if (!selectedProf || !dateIni || !dateFim) {
      toast.error("Selecione professor e período");
      return;
    }
    setLoadingProf(true);
    try {
      const res = await relatoriosApi.cronogramaProfessor(+selectedProf, dateIni, dateFim);
      const prof = professores.find((p: any) => p.id === +selectedProf);
      downloadBlob(res.data, `cronograma_${prof?.nome || selectedProf}.xlsx`);
      toast.success("Cronograma exportado!");
    } catch {
      toast.error("Erro ao exportar cronograma");
    } finally {
      setLoadingProf(false);
    }
  }

  async function baixarCronogramaTurma() {
    if (!selectedTurma) {
      toast.error("Selecione uma turma");
      return;
    }
    setLoadingTurma(true);
    try {
      const res = await relatoriosApi.cronogramaTurma(+selectedTurma);
      const ev = eventos.find((e: any) => e.id === +selectedTurma);
      downloadBlob(res.data, `cronograma_${ev?.nome_turma || selectedTurma}.xlsx`);
      toast.success("Cronograma da turma exportado!");
    } catch {
      toast.error("Erro ao exportar cronograma");
    } finally {
      setLoadingTurma(false);
    }
  }

  async function baixarDadosMestres() {
    setLoadingDados(true);
    try {
      const res = await relatoriosApi.dadosMestres();
      downloadBlob(res.data, "dados_mestres.xlsx");
      toast.success("Dados mestres exportados!");
    } catch {
      toast.error("Erro ao exportar dados mestres");
    } finally {
      setLoadingDados(false);
    }
  }

  async function baixarOfertas() {
    setLoadingOfertas(true);
    try {
      const res = await relatoriosApi.ofertas();
      downloadBlob(res.data, "ofertas_senai.xlsx");
      toast.success("Ofertas exportadas!");
    } catch {
      toast.error("Erro ao exportar ofertas");
    } finally {
      setLoadingOfertas(false);
    }
  }

  const professoresFiltradosTipo = (professores as any[]).filter(
    (p) => tiposContrato.length === 0 || tiposContrato.includes(p.tipo)
  );

  function toggleTipoContrato(tipo: string) {
    setTiposContrato((prev) =>
      prev.includes(tipo) ? prev.filter((t) => t !== tipo) : [...prev, tipo]
    );
    setSelectedProfContrato("");
  }

  async function baixarCronogramaContrato() {
    if (!selectedProfContrato || !dateIniContrato || !dateFimContrato) {
      toast.error("Selecione professor e período");
      return;
    }
    setLoadingContrato(true);
    try {
      const res = await relatoriosApi.cronogramaContrato(+selectedProfContrato, dateIniContrato, dateFimContrato);
      const prof = (professores as any[]).find((p) => p.id === +selectedProfContrato);
      downloadBlob(res.data, `cronograma_contrato_${prof?.nome || selectedProfContrato}.xlsx`);
      toast.success("Relatório exportado!");
    } catch {
      toast.error("Erro ao exportar relatório");
    } finally {
      setLoadingContrato(false);
    }
  }

  async function baixarUCsExcel() {
    if (!selectedEventoUC) return;
    setLoadingUCExcel(true);
    try {
      const res = await relatoriosApi.ucsEventoExcel(+selectedEventoUC);
      const ev = (eventos as any[]).find((e) => e.id === +selectedEventoUC);
      downloadBlob(res.data, `ucs_${ev?.nome_turma || selectedEventoUC}.xlsx`);
      toast.success("Relatório exportado!");
    } catch {
      toast.error("Erro ao exportar relatório");
    } finally {
      setLoadingUCExcel(false);
    }
  }

  // ── Controle de Pagamento ──────────────────────────────────────────────────
  const [profPag, setProfPag] = useState("");
  const [dateIniPag, setDateIniPag] = useState("");
  const [dateFimPag, setDateFimPag] = useState("");
  const [statusFiltro, setStatusFiltro] = useState("pendente");
  const [aulasSel, setAulasSel] = useState<Set<number>>(new Set());
  const [contratoIdSel, setContratoIdSel] = useState("");
  const [encaminhadosSel, setEncaminhadosSel] = useState<Set<number>>(new Set());
  const [modalReverter, setModalReverter] = useState<{ open: boolean; pagamentoId: number | null; obs: string }>({ open: false, pagamentoId: null, obs: "" });
  const [loadingExcelPag, setLoadingExcelPag] = useState(false);
  const [abaConfirmar, setAbaConfirmar] = useState<"encaminhado" | "pago">("encaminhado");
  const [profConfirmar, setProfConfirmar] = useState("");

  const professoresPag = (professores as any[]).filter(p => TIPOS_CONTRATO_PAG.includes(p.tipo));

  const { data: aulasPag = [], isLoading: loadingAulasPag } = useQuery({
    queryKey: ["pagamentos-aulas", profPag, dateIniPag, dateFimPag, statusFiltro],
    queryFn: () => pagamentosApi.aulas({
      ...(profPag && { professor_id: +profPag }),
      ...(dateIniPag && { data_inicio: dateIniPag }),
      ...(dateFimPag && { data_fim: dateFimPag }),
      ...(statusFiltro !== "todos" && { status: statusFiltro }),
    }),
    staleTime: 30_000,
  });

  const { data: contratosPag = [] } = useQuery({
    queryKey: ["contratos-pag", profPag],
    queryFn: () => contratosApi.listar(+profPag),
    enabled: !!profPag,
    staleTime: 30_000,
  });

  const { data: encaminhados = [], isLoading: loadingEnc } = useQuery({
    queryKey: ["pagamentos-encaminhados"],
    queryFn: () => pagamentosApi.encaminhados(),
    staleTime: 30_000,
  });

  const { data: aulasPagas = [], isLoading: loadingPagos } = useQuery({
    queryKey: ["pagamentos-pagos"],
    queryFn: () => pagamentosApi.aulas({ status: "pago" }),
    staleTime: 30_000,
  });

  const contratoSelecionado = (contratosPag as any[]).find(c => c.id === +contratoIdSel);

  // Filtro por docente na seção Confirmar Pagamentos
  const encaminhadosFiltrados = (encaminhados as any[]).filter(
    (e: any) => !profConfirmar || e.professor_id === +profConfirmar
  );
  const pagasFiltradas = (aulasPagas as any[]).filter(
    (a: any) => !profConfirmar || a.professor_id === +profConfirmar
  );
  const docentesConfirmar = (() => {
    const lista = abaConfirmar === "encaminhado" ? (encaminhados as any[]) : (aulasPagas as any[]);
    const mapa = new Map<number, string>();
    lista.forEach((x: any) => { if (x.professor_id) mapa.set(x.professor_id, x.professor_nome); });
    return [...mapa.entries()].sort((a, b) => (a[1] || "").localeCompare(b[1] || ""));
  })();

  // Seções colapsáveis
  const [encaminharAberto, setEncaminharAberto] = useState(true);
  const [diarioAberto, setDiarioAberto] = useState(true);

  // Relatório de diários não preenchidos
  const [profSemDiario, setProfSemDiario] = useState("");
  const [dateIniSemDiario, setDateIniSemDiario] = useState("");
  const [dateFimSemDiario, setDateFimSemDiario] = useState("");

  // Modal de notificação por e-mail
  const [notifModalAberto, setNotifModalAberto] = useState(false);
  const [notifDataIni, setNotifDataIni] = useState("");
  const [notifDataFim, setNotifDataFim] = useState("");
  const [notifCCs, setNotifCCs] = useState("");
  const [notifResultado, setNotifResultado] = useState<any>(null);
  const [notifEnviando, setNotifEnviando] = useState(false);
  const [notifCarregando, setNotifCarregando] = useState(false);
  const [notifLista, setNotifLista] = useState<any[]>([]); // lista de docentes para envio
  const [notifRemovidosIds, setNotifRemovidosIds] = useState<Set<number>>(new Set());
  const [notifBusca, setNotifBusca] = useState("");

  async function carregarPreviewNotif(dataIni: string, dataFim: string) {
    if (!dataIni || !dataFim) return;
    setNotifCarregando(true);
    try {
      const res = await notificacoesApi.preview({ data_inicio: dataIni, data_fim: dataFim, ccs: [] });
      setNotifLista(res.professores || []);
    } catch {
      setNotifLista([]);
    } finally {
      setNotifCarregando(false);
    }
  }
  const { data: aulasSemDiario = [], isLoading: loadingSemDiario } = useQuery({
    queryKey: ["aulas-sem-diario", profSemDiario, dateIniSemDiario, dateFimSemDiario],
    queryFn: () => diarioApi.semDiario({
      ...(profSemDiario && { professor_id: +profSemDiario }),
      ...(dateIniSemDiario && { data_inicio: dateIniSemDiario }),
      ...(dateFimSemDiario && { data_fim: dateFimSemDiario }),
    }),
    staleTime: 30_000,
  });

  const encaminharMutation = useMutation({
    mutationFn: () => pagamentosApi.encaminhar({ aula_ids: [...aulasSel], contrato_id: +contratoIdSel }),
    onSuccess: (data: any) => {
      qc.invalidateQueries({ queryKey: ["pagamentos-aulas"] });
      qc.invalidateQueries({ queryKey: ["contratos-pag"] });
      qc.invalidateQueries({ queryKey: ["pagamentos-encaminhados"] });
      setAulasSel(new Set());
      setContratoIdSel("");
      setStatusFiltro("encaminhado"); // mostra as aulas recém-encaminhadas
      toast.success(`${data.encaminhados} aula(s) encaminhada(s) para pagamento!`);
      if (data.ja_processadas?.length > 0)
        toast.warning(`${data.ja_processadas.length} aula(s) já tinham pagamento ativo e foram ignoradas.`);
    },
    onError: (e: any) => toast.error(e.response?.data?.detail || "Erro ao encaminhar"),
  });

  const confirmarMutation = useMutation({
    mutationFn: (ids: number[]) => pagamentosApi.confirmar(ids),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pagamentos-encaminhados"] });
      qc.invalidateQueries({ queryKey: ["pagamentos-aulas"] });
      qc.invalidateQueries({ queryKey: ["pagamentos-pagos"] });
      setEncaminhadosSel(new Set());
      toast.success("Pagamento(s) confirmado(s)!");
    },
    onError: (e: any) => toast.error(e.response?.data?.detail || "Erro ao confirmar"),
  });

  const reverterMutation = useMutation({
    mutationFn: ({ id, obs }: { id: number; obs: string }) => pagamentosApi.reverter(id, obs || undefined),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pagamentos-encaminhados"] });
      qc.invalidateQueries({ queryKey: ["pagamentos-aulas"] });
      qc.invalidateQueries({ queryKey: ["pagamentos-pagos"] });
      setModalReverter({ open: false, pagamentoId: null, obs: "" });
      toast.success("Pagamento revertido!");
    },
    onError: (e: any) => toast.error(e.response?.data?.detail || "Erro ao reverter"),
  });

  function toggleAula(id: number) {
    setAulasSel(prev => {
      const n = new Set(prev);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  }

  function toggleTodosAulas() {
    const pendentes = (aulasPag as any[]).filter(a => a.status_pagamento === "pendente").map((a: any) => a.id);
    if (pendentes.every(id => aulasSel.has(id))) {
      setAulasSel(new Set());
    } else {
      setAulasSel(new Set(pendentes));
    }
  }

  function toggleEncaminhado(id: number) {
    setEncaminhadosSel(prev => {
      const n = new Set(prev);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  }

  function toggleTodosEncaminhados() {
    const ids = encaminhadosFiltrados.map((e: any) => e.id);
    if (ids.every(id => encaminhadosSel.has(id))) {
      setEncaminhadosSel(new Set());
    } else {
      setEncaminhadosSel(new Set(ids));
    }
  }

  async function baixarExcelPagamentos() {
    setLoadingExcelPag(true);
    try {
      const res = await pagamentosApi.relatorioExcel({
        status: abaConfirmar,
        ...(profConfirmar && { professor_id: +profConfirmar }),
      });
      downloadBlob(res.data, "boletim_medicao.xlsx");
      toast.success("Relatório exportado!");
    } catch {
      toast.error("Erro ao exportar relatório de pagamentos");
    } finally {
      setLoadingExcelPag(false);
    }
  }

  const fmt = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  async function baixarHistorico() {
    setLoadingHistorico(true);
    try {
      const eventoId = selectedEventoHist ? +selectedEventoHist : undefined;
      const res = await relatoriosApi.historico(eventoId ? { evento_id: eventoId } : undefined);
      const ev = eventos.find((e: any) => e.id === eventoId);
      downloadBlob(res.data, `historico_${ev?.nome_turma || "completo"}.xlsx`);
      toast.success("Histórico exportado!");
    } catch {
      toast.error("Erro ao exportar histórico");
    } finally {
      setLoadingHistorico(false);
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader title="Relatórios" description="Exporte dados em Excel para análise e reaproveitamento" />

      {/* ── Relatórios analíticos ─────────────────────────────────────────── */}
      <section>
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">
          Relatórios analíticos
        </h2>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Regência geral */}
          <div className="card p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-green-100 rounded-lg">
                <Users className="h-5 w-5 text-green-600" />
              </div>
              <div>
                <h3 className="font-semibold text-gray-800">Regência Docente</h3>
                <p className="text-xs text-gray-400">Todos os professores</p>
              </div>
            </div>
            <p className="text-sm text-gray-500 mb-4">
              Exporta planilha com regência de todos os professores, incluindo horas contratadas,
              ministradas, percentual e status.
            </p>
            <button
              onClick={baixarRegencia}
              disabled={loadingReg}
              className="btn-primary w-full flex items-center justify-center gap-2"
            >
              <Download className="h-4 w-4" />
              {loadingReg ? "Exportando..." : "Exportar Excel"}
            </button>
          </div>

          {/* Cronograma por professor */}
          <div className="card p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-blue-100 rounded-lg">
                <FileSpreadsheet className="h-5 w-5 text-blue-600" />
              </div>
              <div>
                <h3 className="font-semibold text-gray-800">Cronograma por Professor</h3>
                <p className="text-xs text-gray-400">Aulas no período selecionado</p>
              </div>
            </div>
            <div className="space-y-3 mb-4">
              <select className="input w-full" value={selectedProf}
                onChange={(e) => setSelectedProf(e.target.value)}>
                <option value="">Selecionar professor</option>
                {professores.map((p: any) => <option key={p.id} value={p.id}>{p.nome}</option>)}
              </select>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Início</label>
                  <input type="date" className="input w-full" value={dateIni}
                    onChange={(e) => setDateIni(e.target.value)} />
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Fim</label>
                  <input type="date" className="input w-full" value={dateFim}
                    onChange={(e) => setDateFim(e.target.value)} />
                </div>
              </div>
            </div>
            <button
              onClick={baixarCronogramaProfessor}
              disabled={loadingProf}
              className="btn-primary w-full flex items-center justify-center gap-2"
            >
              <Download className="h-4 w-4" />
              {loadingProf ? "Exportando..." : "Exportar Excel"}
            </button>
          </div>

          {/* Cronograma por turma */}
          <div className="card p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-indigo-100 rounded-lg">
                <BookOpen className="h-5 w-5 text-indigo-600" />
              </div>
              <div>
                <h3 className="font-semibold text-gray-800">Cronograma por Turma</h3>
                <p className="text-xs text-gray-400">Todas as aulas da turma</p>
              </div>
            </div>
            <div className="mb-4">
              <select className="input w-full" value={selectedTurma}
                onChange={(e) => setSelectedTurma(e.target.value)}>
                <option value="">Selecionar turma</option>
                {eventos.map((e: any) => <option key={e.id} value={e.id}>{e.nome_turma}</option>)}
              </select>
            </div>
            <button
              onClick={baixarCronogramaTurma}
              disabled={loadingTurma}
              className="btn-primary w-full flex items-center justify-center gap-2"
            >
              <Download className="h-4 w-4" />
              {loadingTurma ? "Exportando..." : "Exportar Excel"}
            </button>
          </div>

          {/* Cronograma por tipo de contrato */}
          <div className="card p-6 lg:col-span-3">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-rose-100 rounded-lg">
                <Receipt className="h-5 w-5 text-rose-600" />
              </div>
              <div>
                <h3 className="font-semibold text-gray-800">Cronograma por Tipo de Contrato</h3>
                <p className="text-xs text-gray-400">Inclusão em Folha, RPA e PJ — com valor total</p>
              </div>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-4">
              {/* Tipo de contrato */}
              <div>
                <p className="text-xs text-gray-500 mb-2 font-medium">Tipo de contrato</p>
                <div className="flex flex-wrap gap-3">
                  {TIPOS_CONTRATO.map((tipo) => (
                    <label key={tipo} className="flex items-center gap-2 cursor-pointer text-sm">
                      <input
                        type="checkbox"
                        checked={tiposContrato.includes(tipo)}
                        onChange={() => toggleTipoContrato(tipo)}
                        className="rounded border-gray-300"
                      />
                      {tipo}
                    </label>
                  ))}
                </div>
              </div>
              {/* Professor filtrado */}
              <div>
                <label className="block text-xs text-gray-500 mb-1 font-medium">Professor</label>
                <select
                  className="input w-full"
                  value={selectedProfContrato}
                  onChange={(e) => setSelectedProfContrato(e.target.value)}
                  disabled={professoresFiltradosTipo.length === 0}
                >
                  <option value="">
                    {tiposContrato.length === 0
                      ? "Selecione o tipo primeiro"
                      : professoresFiltradosTipo.length === 0
                      ? "Nenhum professor encontrado"
                      : "Selecionar professor"}
                  </option>
                  {professoresFiltradosTipo.map((p: any) => (
                    <option key={p.id} value={p.id}>
                      {p.nome} ({p.tipo})
                    </option>
                  ))}
                </select>
              </div>
              {/* Período */}
              <div>
                <p className="text-xs text-gray-500 mb-1 font-medium">Período</p>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs text-gray-400 mb-1">Início</label>
                    <input
                      type="date"
                      className="input w-full"
                      value={dateIniContrato}
                      onChange={(e) => setDateIniContrato(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-400 mb-1">Fim</label>
                    <input
                      type="date"
                      className="input w-full"
                      value={dateFimContrato}
                      onChange={(e) => setDateFimContrato(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </div>
            <button
              onClick={baixarCronogramaContrato}
              disabled={loadingContrato || !selectedProfContrato || !dateIniContrato || !dateFimContrato}
              className="btn-primary flex items-center justify-center gap-2 px-6"
            >
              <Download className="h-4 w-4" />
              {loadingContrato ? "Exportando..." : "Exportar Excel"}
            </button>
          </div>
        </div>
      </section>

      {/* ── Estrutura curricular por pasta ───────────────────────────────── */}
      <UcsPorPasta />

      {/* ── UCs por Evento ────────────────────────────────────────────────── */}
      <section>
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">
          Planejamento por UC
        </h2>
        <div className="card p-6">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2 bg-purple-100 rounded-lg">
              <ListChecks className="h-5 w-5 text-purple-600" />
            </div>
            <div>
              <h3 className="font-semibold text-gray-800">UCs por Evento</h3>
              <p className="text-xs text-gray-400">CH prevista vs CH planejada por Unidade Curricular</p>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3 mb-5">
            <div className="flex-1 min-w-48">
              <label className="block text-xs text-gray-500 mb-1 font-medium">Evento / Turma</label>
              <select
                className="input w-full"
                value={selectedEventoUC}
                onChange={(e) => setSelectedEventoUC(e.target.value)}
              >
                <option value="">Selecionar evento</option>
                {(eventos as any[]).map((e) => (
                  <option key={e.id} value={e.id}>{e.nome_turma} — {e.disciplina}</option>
                ))}
              </select>
            </div>
            {selectedEventoUC && (
              <button
                onClick={baixarUCsExcel}
                disabled={loadingUCExcel || loadingUCs}
                className="btn-primary flex items-center gap-2 px-4"
              >
                <Download className="h-4 w-4" />
                {loadingUCExcel ? "Exportando..." : "Exportar Excel"}
              </button>
            )}
          </div>

          {/* Tabela de UCs */}
          {loadingUCs && <p className="text-sm text-gray-400 py-4">Carregando UCs...</p>}

          {ucsEvento && !loadingUCs && (() => {
            const dados = ucsEvento as any;
            const ucs: any[] = dados.ucs ?? [];

            if (!dados.curso_id && ucs.length === 0) {
              return (
                <p className="text-sm text-amber-600 bg-amber-50 rounded-lg p-3">
                  Este evento não está vinculado a nenhuma pasta/curso com UCs cadastradas.
                </p>
              );
            }

            const chPrev = ucs.reduce((s: number, u: any) => s + (u.carga_horaria ?? 0), 0);
            const chPlan = ucs.reduce((s: number, u: any) => s + u.ch_planejada, 0);
            const planejadas = ucs.filter((u: any) => u.status === "Planejada").length;
            const naoPlan = ucs.filter((u: any) => u.status === "Não planejada").length;

            return (
              <div>
                {/* Resumo */}
                <div className="flex flex-wrap gap-4 mb-4">
                  <div className="rounded-lg bg-gray-50 border px-4 py-2 text-center">
                    <p className="text-xs text-gray-500">Total UCs</p>
                    <p className="text-lg font-bold text-gray-800">{dados.total_ucs}</p>
                  </div>
                  <div className="rounded-lg bg-green-50 border border-green-200 px-4 py-2 text-center">
                    <p className="text-xs text-green-600">Planejadas</p>
                    <p className="text-lg font-bold text-green-700">{planejadas}</p>
                  </div>
                  <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-2 text-center">
                    <p className="text-xs text-red-600">Não planejadas</p>
                    <p className="text-lg font-bold text-red-700">{naoPlan}</p>
                  </div>
                  <div className="rounded-lg bg-blue-50 border border-blue-200 px-4 py-2 text-center">
                    <p className="text-xs text-blue-600">CH Prevista</p>
                    <p className="text-lg font-bold text-blue-700">{chPrev}h</p>
                  </div>
                  <div className="rounded-lg bg-indigo-50 border border-indigo-200 px-4 py-2 text-center">
                    <p className="text-xs text-indigo-600">CH Planejada</p>
                    <p className="text-lg font-bold text-indigo-700">{chPlan.toFixed(1)}h</p>
                  </div>
                </div>

                {/* Tabela */}
                <div className="overflow-x-auto">
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className="bg-gray-100 text-gray-600 text-xs uppercase">
                        <th className="text-left px-3 py-2 border-b">Módulo/Etapa</th>
                        <th className="text-left px-3 py-2 border-b">Código</th>
                        <th className="text-left px-3 py-2 border-b">Nome da UC</th>
                        <th className="text-right px-3 py-2 border-b">CH Prevista</th>
                        <th className="text-right px-3 py-2 border-b">CH Planejada</th>
                        <th className="text-right px-3 py-2 border-b">Saldo</th>
                        <th className="text-center px-3 py-2 border-b">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ucs.map((uc: any, idx: number) => (
                        <tr key={uc.uc_id ?? `nome-${idx}`} className={idx % 2 === 0 ? "bg-white" : "bg-gray-50"}>
                          <td className="px-3 py-2 border-b text-gray-500 text-xs">{uc.modulo_etapa || "—"}</td>
                          <td className="px-3 py-2 border-b text-gray-500 font-mono text-xs">{uc.codigo_uc || "—"}</td>
                          <td className="px-3 py-2 border-b font-medium text-gray-800">{uc.nome}</td>
                          <td className="px-3 py-2 border-b text-right text-gray-600">
                            {uc.carga_horaria != null ? `${uc.carga_horaria}h` : "—"}
                          </td>
                          <td className="px-3 py-2 border-b text-right font-semibold text-gray-800">
                            {uc.ch_planejada > 0 ? `${uc.ch_planejada}h` : "—"}
                          </td>
                          <td className={`px-3 py-2 border-b text-right text-xs font-medium ${uc.saldo != null ? (uc.saldo >= 0 ? "text-green-600" : "text-red-600") : "text-gray-400"}`}>
                            {uc.saldo != null ? `${uc.saldo > 0 ? "+" : ""}${uc.saldo}h` : "—"}
                          </td>
                          <td className="px-3 py-2 border-b text-center">
                            <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${
                              uc.status === "Planejada" ? "bg-green-100 text-green-700"
                              : uc.status === "Não planejada" ? "bg-red-100 text-red-700"
                              : "bg-gray-100 text-gray-600"
                            }`}>
                              {uc.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-gray-100 font-bold">
                        <td colSpan={3} className="px-3 py-2 border-t text-gray-700">Total</td>
                        <td className="px-3 py-2 border-t text-right">{chPrev}h</td>
                        <td className="px-3 py-2 border-t text-right">{chPlan.toFixed(1)}h</td>
                        <td className={`px-3 py-2 border-t text-right text-xs font-bold ${chPlan - chPrev >= 0 ? "text-green-600" : "text-red-600"}`}>
                          {(chPlan - chPrev) > 0 ? "+" : ""}{(chPlan - chPrev).toFixed(1)}h
                        </td>
                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            );
          })()}
        </div>
      </section>

      {/* ── Exportação no formato de importação ───────────────────────────── */}
      <section>
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">
          Exportar no formato de importação
        </h2>
        <p className="text-xs text-gray-400 mb-4">
          Exporte os dados atuais do sistema usando exatamente as mesmas colunas e abas das planilhas de importação —
          útil para backup, revisão ou reaproveitamento em outro período.
        </p>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

          {/* Dados Mestres */}
          <div className="card p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-violet-100 rounded-lg">
                <Database className="h-5 w-5 text-violet-600" />
              </div>
              <div>
                <h3 className="font-semibold text-gray-800">Dados Mestres</h3>
                <p className="text-xs text-gray-400">Formato idêntico ao da importação</p>
              </div>
            </div>
            <p className="text-sm text-gray-500 mb-3">
              Gera planilha com 4 abas: <span className="font-medium">PROFESSORES</span>,{" "}
              <span className="font-medium">ATUAÇÃO</span>,{" "}
              <span className="font-medium">DISPONIBILIDADE DETALHADA</span> e{" "}
              <span className="font-medium">CALENDÁRIO ACADÊMICO</span>.
            </p>
            <button
              onClick={baixarDadosMestres}
              disabled={loadingDados}
              className="btn-primary w-full flex items-center justify-center gap-2"
            >
              <Download className="h-4 w-4" />
              {loadingDados ? "Exportando..." : "Exportar Excel"}
            </button>
          </div>

          {/* Ofertas SENAI */}
          <div className="card p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-amber-100 rounded-lg">
                <ShoppingBag className="h-5 w-5 text-amber-600" />
              </div>
              <div>
                <h3 className="font-semibold text-gray-800">Ofertas SENAI</h3>
                <p className="text-xs text-gray-400">Formato idêntico ao da importação</p>
              </div>
            </div>
            <p className="text-sm text-gray-500 mb-3">
              Gera planilha com abas <span className="font-medium">1° SEMESTRE</span> e{" "}
              <span className="font-medium">2° SEMESTRE</span> com todos os campos de oferta de curso.
            </p>
            <button
              onClick={baixarOfertas}
              disabled={loadingOfertas}
              className="btn-primary w-full flex items-center justify-center gap-2"
            >
              <Download className="h-4 w-4" />
              {loadingOfertas ? "Exportando..." : "Exportar Excel"}
            </button>
          </div>

          {/* Histórico de Aulas */}
          <div className="card p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-teal-100 rounded-lg">
                <History className="h-5 w-5 text-teal-600" />
              </div>
              <div>
                <h3 className="font-semibold text-gray-800">Histórico de Aulas</h3>
                <p className="text-xs text-gray-400">Mesmo formato do “Baixar Modelo BD” do Planejamento</p>
              </div>
            </div>
            <p className="text-sm text-gray-500 mb-3">
              Exporta as aulas com as 16 colunas do Modelo BD (horário em HORA_INICIO e HORA_TERMINO).
              Filtre por turma para exportar apenas um evento específico.
            </p>
            <div className="mb-4">
              <select
                className="input w-full"
                value={selectedEventoHist}
                onChange={(e) => setSelectedEventoHist(e.target.value)}
              >
                <option value="">Todos os eventos</option>
                {eventos.map((e: any) => {
                  const base = e.nome_turma || String(e.id);
                  const curso = e.nome_curso || e.disciplina || "";
                  const label = curso && !base.toLowerCase().includes(curso.toLowerCase().slice(0, 15))
                    ? `${base} – ${curso}`
                    : base;
                  return <option key={e.id} value={e.id}>{label.toUpperCase()}</option>;
                })}
              </select>
            </div>
            <button
              onClick={baixarHistorico}
              disabled={loadingHistorico}
              className="btn-primary w-full flex items-center justify-center gap-2"
            >
              <Download className="h-4 w-4" />
              {loadingHistorico ? "Exportando..." : "Exportar Excel"}
            </button>
          </div>

        </div>
      </section>

      {/* ── Controle de Pagamento ─────────────────────────────────────────── */}
      <section>
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">
          Controle de Pagamento
        </h2>

        {/* ── Encaminhar aulas ── */}
        <div className="card p-6 mb-6">
          <div
            className="flex items-center gap-3 cursor-pointer select-none"
            onClick={() => setEncaminharAberto(o => !o)}
          >
            <div className="p-2 bg-blue-100 rounded-lg">
              <CreditCard className="h-5 w-5 text-blue-600" />
            </div>
            <div className="flex-1">
              <h3 className="font-semibold text-gray-800">Encaminhar Aulas para Pagamento</h3>
              <p className="text-xs text-gray-400">Selecione aulas PJ / RPA / Inclusão em Folha e vincule ao contrato</p>
            </div>
            {encaminharAberto
              ? <ChevronDown className="h-4 w-4 text-gray-400" />
              : <ChevronRight className="h-4 w-4 text-gray-400" />}
          </div>

          {encaminharAberto && <>
          {/* Filtros */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-5 mb-4">
            <div>
              <label className="block text-xs text-gray-500 mb-1 font-medium">Professor</label>
              <select
                className="input w-full"
                value={profPag}
                onChange={e => { setProfPag(e.target.value); setAulasSel(new Set()); setContratoIdSel(""); }}
              >
                <option value="">Todos</option>
                {professoresPag.map((p: any) => (
                  <option key={p.id} value={p.id}>{p.nome} ({p.tipo})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1 font-medium">Status</label>
              <select className="input w-full" value={statusFiltro} onChange={e => setStatusFiltro(e.target.value)}>
                <option value="pendente">Pendente</option>
                <option value="encaminhado">Encaminhado</option>
                <option value="pago">Pago</option>
                <option value="todos">Todos</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1 font-medium">Data início</label>
              <input type="date" className="input w-full" value={dateIniPag} onChange={e => setDateIniPag(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1 font-medium">Data fim</label>
              <input type="date" className="input w-full" value={dateFimPag} onChange={e => setDateFimPag(e.target.value)} />
            </div>
          </div>

          {/* Tabela de aulas */}
          {loadingAulasPag ? (
            <p className="text-sm text-gray-400 py-4">Carregando aulas...</p>
          ) : (aulasPag as any[]).length === 0 ? (
            <p className="text-sm text-gray-400 py-4 italic">Nenhuma aula encontrada para os filtros selecionados.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-gray-200 mb-4">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-gray-50 text-gray-500 uppercase text-[10px]">
                    {podeEncaminhar && (
                      <th className="px-3 py-2 border-b w-8">
                        <input
                          type="checkbox"
                          onChange={toggleTodosAulas}
                          checked={(aulasPag as any[]).filter(a => a.status_pagamento === "pendente").length > 0
                            && (aulasPag as any[]).filter(a => a.status_pagamento === "pendente").every(a => aulasSel.has(a.id))}
                          className="rounded"
                        />
                      </th>
                    )}
                    <th className="px-3 py-2 border-b text-left">Data</th>
                    <th className="px-3 py-2 border-b text-left">Professor</th>
                    <th className="px-3 py-2 border-b text-left">Evento / Turma</th>
                    <th className="px-3 py-2 border-b text-left">UC / Disciplina</th>
                    <th className="px-3 py-2 border-b text-center">Horário</th>
                    <th className="px-3 py-2 border-b text-right">Horas</th>
                    <th className="px-3 py-2 border-b text-center">Diário</th>
                    <th className="px-3 py-2 border-b text-center">Status</th>
                    <th className="px-3 py-2 border-b text-left">Contrato</th>
                  </tr>
                </thead>
                <tbody>
                  {(aulasPag as any[]).map((a: any, idx: number) => {
                    const isPendente = a.status_pagamento === "pendente";
                    return (
                      <tr
                        key={a.id}
                        className={idx % 2 === 0 ? "bg-white" : "bg-gray-50"}
                        onClick={() => podeEncaminhar && isPendente && toggleAula(a.id)}
                      >
                        {podeEncaminhar && (
                          <td className="px-3 py-2 border-b">
                            {isPendente && (
                              <input
                                type="checkbox"
                                checked={aulasSel.has(a.id)}
                                onChange={() => toggleAula(a.id)}
                                onClick={e => e.stopPropagation()}
                                className="rounded"
                              />
                            )}
                          </td>
                        )}
                        <td className="px-3 py-2 border-b whitespace-nowrap font-mono text-gray-600">
                          {a.data?.replace(/(\d{4})-(\d{2})-(\d{2})/, "$3/$2/$1")}
                        </td>
                        <td className="px-3 py-2 border-b max-w-[120px] truncate">
                          <span className="font-medium text-gray-800">{a.professor_nome}</span>
                          <span className="ml-1 text-[10px] text-gray-400">({a.professor_tipo})</span>
                        </td>
                        <td className="px-3 py-2 border-b max-w-[130px] truncate text-gray-600">
                          {a.evento_nome}
                        </td>
                        <td className="px-3 py-2 border-b max-w-[130px] truncate text-gray-600">
                          {a.uc_nome}
                        </td>
                        <td className="px-3 py-2 border-b text-center text-gray-500 whitespace-nowrap">
                          {a.horario_inicio}–{a.horario_fim}
                        </td>
                        <td className="px-3 py-2 border-b text-right font-semibold text-gray-700 tabular-nums">
                          {a.horas}h
                        </td>
                        <td className="px-3 py-2 border-b text-center">
                          {a.tem_diario ? (
                            <span
                              className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-green-100 text-green-700 font-bold text-xs cursor-help"
                              title={a.diario_conteudo ? `Conteúdo: ${a.diario_conteudo}` : "Diário preenchido"}
                            >✓</span>
                          ) : (
                            <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-red-100 text-red-500 font-bold text-xs" title="Diário não preenchido">✗</span>
                          )}
                        </td>
                        <td className="px-3 py-2 border-b text-center">
                          <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            a.status_pagamento === "pago"
                              ? "bg-green-100 text-green-700"
                              : a.status_pagamento === "encaminhado"
                              ? "bg-amber-100 text-amber-700"
                              : "bg-gray-100 text-gray-500"
                          }`}>
                            {a.status_pagamento === "pago" ? "Pago"
                              : a.status_pagamento === "encaminhado" ? "Encaminhado"
                              : "Pendente"}
                          </span>
                        </td>
                        <td className="px-3 py-2 border-b text-gray-400 text-[10px]">
                          {a.contrato_numero || "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Ação: vincular contrato e encaminhar */}
          {podeEncaminhar && aulasSel.size > 0 && (
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
              <p className="text-sm font-medium text-blue-800 mb-3">
                {aulasSel.size} aula(s) selecionada(s) — vincule a um contrato e encaminhe
              </p>
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex-1 min-w-48">
                  <label className="block text-xs text-blue-600 mb-1 font-medium">
                    Contrato {!profPag && <span className="text-amber-600">(filtre por professor primeiro)</span>}
                  </label>
                  <select
                    className="input w-full"
                    value={contratoIdSel}
                    onChange={e => setContratoIdSel(e.target.value)}
                    disabled={!profPag}
                  >
                    <option value="">Selecionar contrato</option>
                    {(contratosPag as any[]).filter(c => c.ativo).map((c: any) => (
                      <option key={c.id} value={c.id}>
                        {c.numero_contrato} — {fmt(c.valor_hora)}/h — saldo: {c.saldo_horas}h
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  onClick={() => encaminharMutation.mutate()}
                  disabled={!contratoIdSel || encaminharMutation.isPending}
                  className="btn-primary flex items-center gap-2 whitespace-nowrap"
                >
                  <CreditCard className="h-4 w-4" />
                  {encaminharMutation.isPending ? "Encaminhando..." : "Encaminhar para Pagamento"}
                </button>
              </div>

              {/* Barra de progresso do contrato selecionado */}
              {contratoSelecionado && (
                <div className="mt-3">
                  <div className="flex items-center justify-between text-xs text-blue-700 mb-1">
                    <span>Utilização do contrato: {contratoSelecionado.horas_utilizadas}h / {contratoSelecionado.total_horas_previstas}h</span>
                    <span className="font-semibold">{contratoSelecionado.percentual_utilizado}%</span>
                  </div>
                  <div className="h-2 bg-blue-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${contratoSelecionado.percentual_utilizado >= 90 ? "bg-red-500" : contratoSelecionado.percentual_utilizado >= 70 ? "bg-amber-400" : "bg-blue-500"}`}
                      style={{ width: `${Math.min(100, contratoSelecionado.percentual_utilizado)}%` }}
                    />
                  </div>
                  <p className="text-xs text-blue-600 mt-1">
                    Saldo disponível: <strong>{contratoSelecionado.saldo_horas}h ({fmt(contratoSelecionado.saldo_financeiro)})</strong>
                  </p>
                </div>
              )}
            </div>
          )}
          </>}
        </div>

        {/* ── Confirmar / Reverter (admin) + Excel ── */}
        <div className="card p-6">
          <div className="flex items-center justify-between mb-5">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-100 rounded-lg">
                <CheckCircle2 className="h-5 w-5 text-green-600" />
              </div>
              <div>
                <h3 className="font-semibold text-gray-800">
                  {isAdmin ? "Confirmar Pagamentos" : "Pagamentos Encaminhados"}
                </h3>
                <p className="text-xs text-gray-400">
                  {isAdmin
                    ? "Aulas encaminhadas aguardando sua confirmação"
                    : "Acompanhe o status dos encaminhamentos realizados"}
                </p>
              </div>
            </div>
            <button
              onClick={baixarExcelPagamentos}
              disabled={loadingExcelPag}
              className="btn-secondary flex items-center gap-2"
            >
              <Download className="h-4 w-4" />
              {loadingExcelPag ? "Exportando..." : "Exportar Excel"}
            </button>
          </div>

          {/* Abas */}
          <div className="flex gap-1 mb-4 border-b border-gray-200">
            <button
              onClick={() => setAbaConfirmar("encaminhado")}
              className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
                abaConfirmar === "encaminhado"
                  ? "border-primary text-primary"
                  : "border-transparent text-gray-500 hover:text-gray-700"
              }`}
            >
              Encaminhados
              {(encaminhados as any[]).length > 0 && (
                <span className="ml-2 px-1.5 py-0.5 rounded-full text-[10px] bg-amber-100 text-amber-700 font-semibold">
                  {(encaminhados as any[]).length}
                </span>
              )}
            </button>
            <button
              onClick={() => setAbaConfirmar("pago")}
              className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
                abaConfirmar === "pago"
                  ? "border-primary text-primary"
                  : "border-transparent text-gray-500 hover:text-gray-700"
              }`}
            >
              Confirmados / Pagos
              {(aulasPagas as any[]).length > 0 && (
                <span className="ml-2 px-1.5 py-0.5 rounded-full text-[10px] bg-green-100 text-green-700 font-semibold">
                  {(aulasPagas as any[]).length}
                </span>
              )}
            </button>
          </div>

          {/* Filtro por docente (quando houver mais de um) */}
          {(docentesConfirmar.length > 1 || profConfirmar) && (
            <div className="flex items-center gap-2 mb-4">
              <label className="text-xs text-gray-500 font-medium whitespace-nowrap">Docente:</label>
              <select
                className="input text-sm py-1 max-w-xs"
                value={profConfirmar}
                onChange={(e) => { setProfConfirmar(e.target.value); setEncaminhadosSel(new Set()); }}
              >
                <option value="">Todos os docentes ({docentesConfirmar.length})</option>
                {docentesConfirmar.map(([id, nome]) => (
                  <option key={id} value={id}>{nome}</option>
                ))}
              </select>
            </div>
          )}

          {/* ── Aba Encaminhados ── */}
          {abaConfirmar === "encaminhado" && (
            loadingEnc ? (
              <p className="text-sm text-gray-400 py-2">Carregando...</p>
            ) : encaminhadosFiltrados.length === 0 ? (
              <div className="flex items-center gap-2 text-gray-400 text-sm py-4">
                <AlertCircle className="h-4 w-4" />
                Nenhum pagamento aguardando confirmação.
              </div>
            ) : (
              <>
                {isAdmin && encaminhadosSel.size > 0 && (
                  <div className="flex items-center gap-3 mb-3 bg-green-50 border border-green-200 rounded-lg p-3">
                    <span className="text-sm text-green-700 flex-1">
                      {encaminhadosSel.size} pagamento(s) selecionado(s) — total:{" "}
                      <strong>{fmt(encaminhadosFiltrados.filter((e: any) => encaminhadosSel.has(e.id)).reduce((s, e: any) => s + e.valor, 0))}</strong>
                    </span>
                    <button
                      onClick={() => confirmarMutation.mutate([...encaminhadosSel])}
                      disabled={confirmarMutation.isPending}
                      className="btn-primary flex items-center gap-1.5 text-sm"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {confirmarMutation.isPending ? "Confirmando..." : "Confirmar Pagamento"}
                    </button>
                  </div>
                )}

                <div className="overflow-x-auto rounded-lg border border-gray-200">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-gray-50 text-gray-500 uppercase text-[10px]">
                        {isAdmin && (
                          <th className="px-3 py-2 border-b w-8">
                            <input
                              type="checkbox"
                              onChange={toggleTodosEncaminhados}
                              checked={encaminhadosFiltrados.length > 0 && encaminhadosFiltrados.every((e: any) => encaminhadosSel.has(e.id))}
                              className="rounded"
                            />
                          </th>
                        )}
                        <th className="px-3 py-2 border-b text-left">Data Aula</th>
                        <th className="px-3 py-2 border-b text-left">Professor</th>
                        <th className="px-3 py-2 border-b text-left">Evento</th>
                        <th className="px-3 py-2 border-b text-left">Contrato</th>
                        <th className="px-3 py-2 border-b text-right">Horas</th>
                        <th className="px-3 py-2 border-b text-right">Valor</th>
                        <th className="px-3 py-2 border-b text-left">Encaminhado por</th>
                        {isAdmin && <th className="px-3 py-2 border-b text-center">Ações</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {encaminhadosFiltrados.map((enc: any, idx: number) => (
                        <tr key={enc.id} className={idx % 2 === 0 ? "bg-white" : "bg-gray-50"}>
                          {isAdmin && (
                            <td className="px-3 py-2 border-b">
                              <input
                                type="checkbox"
                                checked={encaminhadosSel.has(enc.id)}
                                onChange={() => toggleEncaminhado(enc.id)}
                                className="rounded"
                              />
                            </td>
                          )}
                          <td className="px-3 py-2 border-b font-mono text-gray-600 whitespace-nowrap">
                            {enc.aula_data?.replace(/(\d{4})-(\d{2})-(\d{2})/, "$3/$2/$1")}
                          </td>
                          <td className="px-3 py-2 border-b font-medium text-gray-800 max-w-[120px] truncate">
                            {enc.professor_nome}
                          </td>
                          <td className="px-3 py-2 border-b text-gray-600 max-w-[120px] truncate">
                            {enc.evento_nome}
                          </td>
                          <td className="px-3 py-2 border-b text-gray-500 font-mono">
                            {enc.contrato_numero || "—"}
                          </td>
                          <td className="px-3 py-2 border-b text-right font-semibold tabular-nums">
                            {enc.horas}h
                          </td>
                          <td className="px-3 py-2 border-b text-right font-semibold text-amber-700 tabular-nums">
                            {fmt(enc.valor)}
                          </td>
                          <td className="px-3 py-2 border-b text-gray-400">
                            {enc.encaminhado_por}
                          </td>
                          {isAdmin && (
                            <td className="px-3 py-2 border-b text-center">
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  onClick={() => confirmarMutation.mutate([enc.id])}
                                  disabled={confirmarMutation.isPending}
                                  className="p-1 rounded hover:bg-green-100 text-green-600"
                                  title="Confirmar pagamento"
                                >
                                  <CheckCircle2 className="h-4 w-4" />
                                </button>
                                <button
                                  onClick={() => setModalReverter({ open: true, pagamentoId: enc.id, obs: "" })}
                                  className="p-1 rounded hover:bg-red-100 text-red-500"
                                  title="Reverter encaminhamento"
                                >
                                  <RotateCcw className="h-4 w-4" />
                                </button>
                              </div>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-gray-100 font-bold">
                        <td colSpan={isAdmin ? 6 : 5} className="px-3 py-2 border-t text-gray-700">Total</td>
                        <td className="px-3 py-2 border-t text-right text-amber-700 tabular-nums">
                          {fmt(encaminhadosFiltrados.reduce((s, e: any) => s + e.valor, 0))}
                        </td>
                        <td colSpan={isAdmin ? 2 : 1} />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </>
            )
          )}

          {/* ── Aba Confirmados / Pagos ── */}
          {abaConfirmar === "pago" && (
            loadingPagos ? (
              <p className="text-sm text-gray-400 py-2">Carregando...</p>
            ) : pagasFiltradas.length === 0 ? (
              <div className="flex items-center gap-2 text-gray-400 text-sm py-4">
                <AlertCircle className="h-4 w-4" />
                Nenhum pagamento confirmado encontrado.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-gray-200">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-gray-50 text-gray-500 uppercase text-[10px]">
                      <th className="px-3 py-2 border-b text-left">Data Aula</th>
                      <th className="px-3 py-2 border-b text-left">Professor</th>
                      <th className="px-3 py-2 border-b text-left">Evento</th>
                      <th className="px-3 py-2 border-b text-left">Contrato</th>
                      <th className="px-3 py-2 border-b text-right">Horas</th>
                      <th className="px-3 py-2 border-b text-right">Valor</th>
                      {isAdmin && <th className="px-3 py-2 border-b text-center">Reverter</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {pagasFiltradas.map((a: any, idx: number) => (
                      <tr key={a.id} className={idx % 2 === 0 ? "bg-white" : "bg-gray-50"}>
                        <td className="px-3 py-2 border-b font-mono text-gray-600 whitespace-nowrap">
                          {a.data?.replace(/(\d{4})-(\d{2})-(\d{2})/, "$3/$2/$1")}
                        </td>
                        <td className="px-3 py-2 border-b font-medium text-gray-800 max-w-[120px] truncate">
                          {a.professor_nome}
                          <span className="ml-1 text-[10px] text-gray-400">({a.professor_tipo})</span>
                        </td>
                        <td className="px-3 py-2 border-b text-gray-600 max-w-[130px] truncate">
                          {a.evento_nome}
                        </td>
                        <td className="px-3 py-2 border-b text-gray-500 font-mono">
                          {a.contrato_numero || "—"}
                        </td>
                        <td className="px-3 py-2 border-b text-right font-semibold tabular-nums">
                          {a.horas}h
                        </td>
                        <td className="px-3 py-2 border-b text-right font-semibold text-green-700 tabular-nums">
                          {a.valor_pagamento != null ? fmt(a.valor_pagamento) : "—"}
                        </td>
                        {isAdmin && (
                          <td className="px-3 py-2 border-b text-center">
                            <button
                              onClick={() => setModalReverter({ open: true, pagamentoId: a.pagamento_id, obs: "" })}
                              className="p-1 rounded hover:bg-red-100 text-red-500"
                              title="Reverter pagamento confirmado"
                            >
                              <RotateCcw className="h-4 w-4" />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-gray-100 font-bold">
                      <td colSpan={isAdmin ? 5 : 4} className="px-3 py-2 border-t text-gray-700">Total</td>
                      <td className="px-3 py-2 border-t text-right text-green-700 tabular-nums">
                        {fmt(pagasFiltradas.reduce((s, a: any) => s + (a.valor_pagamento || 0), 0))}
                      </td>
                      {isAdmin && <td />}
                    </tr>
                  </tfoot>
                </table>
              </div>
            )
          )}
        </div>

        {/* ── Diários não preenchidos ── */}
        <div className="card p-6 mt-6">
          <div
            className="flex items-center gap-3 cursor-pointer select-none"
            onClick={() => setDiarioAberto(o => !o)}
          >
            <div className="p-2 bg-red-100 rounded-lg">
              <FileX className="h-5 w-5 text-red-600" />
            </div>
            <div className="flex-1">
              <h3 className="font-semibold text-gray-800">Diários não Preenchidos</h3>
              <p className="text-xs text-gray-400">Aulas de todos os docentes sem diário importado</p>
            </div>
            {(aulasSemDiario as any[]).length > 0 && (
              <span className="px-2 py-0.5 bg-red-100 text-red-700 text-xs font-semibold rounded-full mr-1">
                {(aulasSemDiario as any[]).length}
              </span>
            )}
            <button
              onClick={e => {
                e.stopPropagation();
                const ini = dateIniSemDiario;
                const fim = dateFimSemDiario;
                setNotifDataIni(ini);
                setNotifDataFim(fim);
                setNotifResultado(null);
                setNotifLista([]);
                setNotifRemovidosIds(new Set());
                setNotifBusca("");
                setNotifModalAberto(true);
                carregarPreviewNotif(ini, fim);
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors"
              title="Enviar e-mail para docentes com diários em aberto"
            >
              <Mail className="h-3.5 w-3.5" />
              Notificar Docentes
            </button>
            {diarioAberto
              ? <ChevronDown className="h-4 w-4 text-gray-400" />
              : <ChevronRight className="h-4 w-4 text-gray-400" />}
          </div>

          {diarioAberto && <>
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mt-4 mb-4">
              <div>
                <label className="block text-xs text-gray-500 mb-1 font-medium">Professor</label>
                <select className="input w-full" value={profSemDiario} onChange={e => setProfSemDiario(e.target.value)}>
                  <option value="">Todos</option>
                  {(professores as any[]).map((p: any) => (
                    <option key={p.id} value={p.id}>{p.nome} ({p.tipo})</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1 font-medium">Data início</label>
                <input type="date" className="input w-full" value={dateIniSemDiario} onChange={e => setDateIniSemDiario(e.target.value)} />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1 font-medium">Data fim</label>
                <input type="date" className="input w-full" value={dateFimSemDiario} onChange={e => setDateFimSemDiario(e.target.value)} />
              </div>
            </div>

            {loadingSemDiario ? (
              <p className="text-sm text-gray-400 py-4">Carregando...</p>
            ) : (aulasSemDiario as any[]).length === 0 ? (
              <p className="text-sm text-green-600 py-4 italic flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4" /> Nenhuma aula sem diário nos filtros selecionados.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-gray-200">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-gray-50 text-gray-500 uppercase text-[10px]">
                      <th className="px-3 py-2 border-b text-left">Data</th>
                      <th className="px-3 py-2 border-b text-left">Professor</th>
                      <th className="px-3 py-2 border-b text-left">Evento / Turma</th>
                      <th className="px-3 py-2 border-b text-left">UC / Disciplina</th>
                      <th className="px-3 py-2 border-b text-center">Horário</th>
                      <th className="px-3 py-2 border-b text-right">Horas</th>
                      <th className="px-3 py-2 border-b text-center">Status Pgto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(aulasSemDiario as any[]).map((a: any, idx: number) => (
                      <tr key={a.id} className={idx % 2 === 0 ? "bg-white" : "bg-red-50"}>
                        <td className="px-3 py-2 border-b whitespace-nowrap font-mono text-gray-600">
                          {a.data?.replace(/(\d{4})-(\d{2})-(\d{2})/, "$3/$2/$1")}
                        </td>
                        <td className="px-3 py-2 border-b max-w-[120px] truncate">
                          <span className="font-medium text-gray-800">{a.professor_nome}</span>
                          <span className="ml-1 text-[10px] text-gray-400">({a.professor_tipo})</span>
                        </td>
                        <td className="px-3 py-2 border-b max-w-[130px] truncate text-gray-600">{a.evento_nome}</td>
                        <td className="px-3 py-2 border-b max-w-[130px] truncate text-gray-500">{a.uc_nome}</td>
                        <td className="px-3 py-2 border-b text-center text-gray-500 whitespace-nowrap">
                          {a.horario_inicio}–{a.horario_fim}
                        </td>
                        <td className="px-3 py-2 border-b text-right font-semibold text-gray-700 tabular-nums">{a.horas}h</td>
                        <td className="px-3 py-2 border-b text-center">
                          <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            a.status_pagamento === "pago" ? "bg-green-100 text-green-700"
                            : a.status_pagamento === "encaminhado" ? "bg-amber-100 text-amber-700"
                            : "bg-gray-100 text-gray-500"
                          }`}>
                            {a.status_pagamento === "pago" ? "Pago" : a.status_pagamento === "encaminhado" ? "Encaminhado" : "Pendente"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>}
        </div>
      </section>

      {/* ── Modal: Notificar Docentes por E-mail ── */}
      {notifModalAberto && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => setNotifModalAberto(false)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-6" onClick={e => e.stopPropagation()}>
            <div className="flex items-start gap-3 mb-5">
              <div className="p-2 bg-blue-100 rounded-lg shrink-0">
                <Mail className="h-5 w-5 text-blue-600" />
              </div>
              <div className="flex-1">
                <h2 className="font-semibold text-gray-900">Notificar Docentes por E-mail</h2>
                <p className="text-xs text-gray-500 mt-0.5">Envia e-mail para cada docente com diário em aberto no período selecionado.</p>
              </div>
              <button onClick={() => setNotifModalAberto(false)} className="text-gray-400 hover:text-gray-600">
                <X className="h-4 w-4" />
              </button>
            </div>

            {notifResultado ? (
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="bg-green-50 border border-green-200 rounded-lg p-3">
                    <div className="text-xl font-bold text-green-700">{notifResultado.enviados}</div>
                    <div className="text-xs text-green-600">Enviados</div>
                  </div>
                  <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
                    <div className="text-xl font-bold text-amber-700">{notifResultado.sem_email}</div>
                    <div className="text-xs text-amber-600">Sem e-mail</div>
                  </div>
                  <div className="bg-red-50 border border-red-200 rounded-lg p-3">
                    <div className="text-xl font-bold text-red-700">{notifResultado.erros}</div>
                    <div className="text-xs text-red-600">Erros</div>
                  </div>
                </div>
                {notifResultado.detalhes_sem_email?.length > 0 && (
                  <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3">
                    <strong>Sem e-mail cadastrado:</strong>{" "}
                    {notifResultado.detalhes_sem_email.join(", ")}
                  </div>
                )}
                {notifResultado.detalhes_erros?.length > 0 && (
                  <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
                    <strong>Falhas:</strong>{" "}
                    {notifResultado.detalhes_erros.map((e: any) => `${e.nome} (${e.erro})`).join("; ")}
                  </div>
                )}
                <button
                  onClick={() => setNotifModalAberto(false)}
                  className="w-full px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors"
                >
                  Fechar
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Período */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-gray-500 mb-1 font-medium">Data início</label>
                    <input type="date" className="input w-full" value={notifDataIni}
                      onChange={e => { setNotifDataIni(e.target.value); setNotifLista([]); carregarPreviewNotif(e.target.value, notifDataFim); }} />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-500 mb-1 font-medium">Data fim</label>
                    <input type="date" className="input w-full" value={notifDataFim}
                      onChange={e => { setNotifDataFim(e.target.value); setNotifLista([]); carregarPreviewNotif(notifDataIni, e.target.value); }} />
                  </div>
                </div>

                {/* Lista de docentes */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs text-gray-500 font-medium">Docentes com diários pendentes</label>
                    {notifLista.length > 0 && (
                      <span className="text-xs text-gray-400">
                        {notifLista.filter(p => !notifRemovidosIds.has(p.id)).length} de {notifLista.length} selecionados
                      </span>
                    )}
                  </div>
                  {notifLista.length > 0 && (
                    <div className="flex items-center gap-2 mb-1.5">
                      <div className="relative flex-1">
                        <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
                        <input
                          className="w-full h-8 pl-7 pr-2 text-xs border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-200"
                          placeholder="Buscar docente..."
                          value={notifBusca}
                          onChange={e => setNotifBusca(e.target.value)}
                        />
                      </div>
                      <button
                        onClick={() => setNotifRemovidosIds(new Set())}
                        className="h-8 px-2.5 text-xs border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50"
                      >
                        Marcar todos
                      </button>
                      <button
                        onClick={() => setNotifRemovidosIds(new Set(notifLista.map((p: any) => p.id)))}
                        className="h-8 px-2.5 text-xs border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50"
                      >
                        Desmarcar todos
                      </button>
                    </div>
                  )}
                  <div className="border border-gray-200 rounded-lg overflow-hidden max-h-52 overflow-y-auto">
                    {notifCarregando ? (
                      <div className="flex items-center justify-center gap-2 py-6 text-gray-400 text-xs">
                        <Loader2 className="h-4 w-4 animate-spin" /> Carregando docentes...
                      </div>
                    ) : !notifDataIni || !notifDataFim ? (
                      <p className="text-center text-xs text-gray-400 py-6">Selecione o período para ver os docentes</p>
                    ) : notifLista.length === 0 ? (
                      <p className="text-center text-xs text-green-600 py-6">Nenhum docente com diário pendente neste período</p>
                    ) : (
                      <table className="w-full text-xs">
                        <tbody>
                          {notifLista
                            .filter((prof: any) => !notifBusca || prof.nome.toLowerCase().includes(notifBusca.toLowerCase()))
                            .map((prof: any) => {
                            const marcado = !notifRemovidosIds.has(prof.id);
                            const alternar = () => setNotifRemovidosIds(prev => {
                              const next = new Set(prev);
                              if (marcado) next.add(prof.id); else next.delete(prof.id);
                              return next;
                            });
                            return (
                              <tr key={prof.id} onClick={alternar}
                                className={`border-b last:border-0 cursor-pointer ${marcado ? "bg-white hover:bg-blue-50/40" : "bg-gray-50 text-gray-400 hover:bg-gray-100"}`}>
                                <td className="pl-3 py-2 w-6">
                                  <input type="checkbox" checked={marcado} onChange={alternar} onClick={e => e.stopPropagation()}
                                    className="h-3.5 w-3.5 rounded border-gray-300 text-blue-600 cursor-pointer" />
                                </td>
                                <td className={`px-2 py-2 font-medium truncate max-w-[180px] ${marcado ? "text-gray-800" : ""}`}>{prof.nome}</td>
                                <td className="px-2 py-2 text-gray-400 truncate max-w-[140px]">
                                  {prof.tem_email ? prof.email : <span className="text-amber-500 italic">sem e-mail</span>}
                                </td>
                                <td className="px-2 py-2 text-center tabular-nums">
                                  <span className="px-1.5 py-0.5 bg-red-50 text-red-600 rounded font-semibold">{prof.total_aulas}</span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>

                {/* CC */}
                <div>
                  <label className="block text-xs text-gray-500 mb-1 font-medium">Cópia para (CC) — um e-mail por linha</label>
                  <textarea
                    className="input w-full h-16 resize-none text-xs"
                    placeholder={"coordenacao@senai.org.br\ngerencia@senai.org.br"}
                    value={notifCCs}
                    onChange={e => setNotifCCs(e.target.value)}
                  />
                </div>

                <div className="flex gap-2">
                  <button
                    onClick={() => setNotifModalAberto(false)}
                    disabled={notifEnviando}
                    className="flex-1 px-4 py-2 border border-gray-200 text-gray-600 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors disabled:opacity-50"
                  >
                    Cancelar
                  </button>
                  <button
                    disabled={notifEnviando || !notifDataIni || !notifDataFim || notifLista.filter(p => !notifRemovidosIds.has(p.id)).length === 0}
                    onClick={async () => {
                      setNotifEnviando(true);
                      try {
                        const ccs = notifCCs.split("\n").map(s => s.trim()).filter(Boolean);
                        const idsEnvio = notifLista
                          .filter((p: any) => !notifRemovidosIds.has(p.id))
                          .map((p: any) => p.id);
                        const res = await notificacoesApi.notificarDiariosAbertos({
                          data_inicio: notifDataIni,
                          data_fim: notifDataFim,
                          ccs,
                          professor_ids: idsEnvio,
                        });
                        setNotifResultado(res);
                        toast.success(`${res.enviados} e-mail(s) enviado(s) com sucesso.`);
                      } catch (err: any) {
                        toast.error(err?.response?.data?.detail || "Erro ao enviar e-mails");
                      } finally {
                        setNotifEnviando(false);
                      }
                    }}
                    className="flex-1 flex items-center justify-center gap-1.5 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50 transition-colors"
                  >
                    {notifEnviando
                      ? <><Loader2 className="h-4 w-4 animate-spin" /> Enviando...</>
                      : <><Mail className="h-4 w-4" /> Disparar E-mails</>}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Relatório de Saldos de Contratos ──────────────────────────────── */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h2 className="text-lg font-semibold text-gray-800">Saldo de Contratos</h2>
            <p className="text-sm text-gray-400">Visão financeira consolidada de todos os contratos de docentes</p>
          </div>
          <div className="flex gap-2 flex-wrap">
            {(["ativos","todos","inativos"] as const).map(f => (
              <button key={f} onClick={() => setFiltroAtivoContrato(f)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${filtroAtivoContrato === f ? "bg-blue-600 text-white border-blue-600" : "bg-white text-gray-600 border-gray-200 hover:border-blue-300"}`}>
                {f === "ativos" ? "Ativos" : f === "inativos" ? "Inativos" : "Todos"}
              </button>
            ))}
            <input
              className="input text-sm w-44"
              placeholder="Filtrar professor..."
              value={filtroProfContrato}
              onChange={e => setFiltroProfContrato(e.target.value)}
            />
          </div>
        </div>

        {loadingRelContratos ? (
          <div className="card p-8 text-center text-gray-400 text-sm">Carregando...</div>
        ) : (() => {
          const todosContratos: any[] = relatorioContratos?.contratos ?? [];
          const totais: any = relatorioContratos?.totais ?? {};
          const filtrados = filtroProfContrato.trim()
            ? todosContratos.filter((c: any) => c.professor_nome?.toLowerCase().includes(filtroProfContrato.toLowerCase()))
            : todosContratos;

          const fmt = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
          const fmtH = (h: number) => `${h.toFixed(1)}h`;

          // Recalcula totais filtrados
          const t = {
            contratos: filtrados.length,
            valor_total: filtrados.reduce((s: number, c: any) => s + c.valor_total, 0),
            valor_pago: filtrados.reduce((s: number, c: any) => s + c.valor_pago, 0),
            valor_encaminhado: filtrados.reduce((s: number, c: any) => s + c.valor_encaminhado, 0),
            saldo: filtrados.reduce((s: number, c: any) => s + c.saldo_financeiro, 0),
            horas_total: filtrados.reduce((s: number, c: any) => s + c.total_horas_previstas, 0),
            horas_pagas: filtrados.reduce((s: number, c: any) => s + c.horas_pagas, 0),
            horas_enc: filtrados.reduce((s: number, c: any) => s + c.horas_encaminhadas, 0),
            saldo_horas: filtrados.reduce((s: number, c: any) => s + c.saldo_horas, 0),
          };

          return (
            <>
              {/* Cards de resumo */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="card p-4">
                  <p className="text-xs text-gray-400 mb-1">Valor Total Contratado</p>
                  <p className="text-xl font-bold text-gray-800">{fmt(t.valor_total)}</p>
                  <p className="text-xs text-gray-400 mt-0.5">{fmtH(t.horas_total)} previstas · {t.contratos} contratos</p>
                </div>
                <div className="card p-4 border-green-200">
                  <p className="text-xs text-gray-400 mb-1 flex items-center gap-1"><CheckCircle2 className="h-3 w-3 text-green-500" /> Pago</p>
                  <p className="text-xl font-bold text-green-700">{fmt(t.valor_pago)}</p>
                  <p className="text-xs text-gray-400 mt-0.5">{fmtH(t.horas_pagas)} executadas</p>
                </div>
                <div className="card p-4 border-blue-200">
                  <p className="text-xs text-gray-400 mb-1 flex items-center gap-1"><Clock className="h-3 w-3 text-blue-500" /> Encaminhado</p>
                  <p className="text-xl font-bold text-blue-700">{fmt(t.valor_encaminhado)}</p>
                  <p className="text-xs text-gray-400 mt-0.5">{fmtH(t.horas_enc)} a pagar</p>
                </div>
                <div className="card p-4 border-orange-200">
                  <p className="text-xs text-gray-400 mb-1 flex items-center gap-1"><Wallet className="h-3 w-3 text-orange-500" /> Saldo em Aberto</p>
                  <p className="text-xl font-bold text-orange-700">{fmt(t.saldo)}</p>
                  <p className="text-xs text-gray-400 mt-0.5">{fmtH(t.saldo_horas)} restantes</p>
                </div>
              </div>

              {/* Tabela */}
              {filtrados.length > 0 ? (
                <div className="card overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs border-collapse">
                      <thead>
                        <tr className="bg-gray-50 border-b">
                          {["Professor","Tipo","Contrato","Eventos","Valor/h","H. Prev.","H. Pagas","H. Enc.","Saldo H","Valor Total","Pago","Encaminhado","Saldo R$","Status"].map(h => (
                            <th key={h} className="px-3 py-2 text-left font-semibold text-gray-500 whitespace-nowrap">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {filtrados.map((c: any, i: number) => {
                          const saldoNeg = c.saldo_financeiro < 0;
                          return (
                            <tr key={c.id} className={`border-b last:border-0 ${i % 2 === 0 ? "bg-white" : "bg-gray-50/50"}`}>
                              <td className="px-3 py-2 font-medium text-gray-800 whitespace-nowrap">{c.professor_nome}</td>
                              <td className="px-3 py-2 text-gray-500 whitespace-nowrap">{c.professor_tipo}</td>
                              <td className="px-3 py-2 font-mono text-gray-700 whitespace-nowrap">{c.numero_contrato}</td>
                              <td className="px-3 py-2 text-gray-500 max-w-[140px]">
                                {(c.eventos || []).length > 0
                                  ? (c.eventos as any[]).map((e: any) => e.id).join(", ")
                                  : <span className="text-gray-300">—</span>}
                              </td>
                              <td className="px-3 py-2 text-right whitespace-nowrap">{fmt(c.valor_hora)}</td>
                              <td className="px-3 py-2 text-right whitespace-nowrap">{fmtH(c.total_horas_previstas)}</td>
                              <td className="px-3 py-2 text-right whitespace-nowrap text-green-700 font-medium">{fmtH(c.horas_pagas)}</td>
                              <td className="px-3 py-2 text-right whitespace-nowrap text-blue-700 font-medium">{fmtH(c.horas_encaminhadas)}</td>
                              <td className={`px-3 py-2 text-right whitespace-nowrap font-semibold ${saldoNeg ? "text-red-600" : "text-gray-700"}`}>{fmtH(c.saldo_horas)}</td>
                              <td className="px-3 py-2 text-right whitespace-nowrap">{fmt(c.valor_total)}</td>
                              <td className="px-3 py-2 text-right whitespace-nowrap text-green-700">{fmt(c.valor_pago)}</td>
                              <td className="px-3 py-2 text-right whitespace-nowrap text-blue-700">{fmt(c.valor_encaminhado)}</td>
                              <td className={`px-3 py-2 text-right whitespace-nowrap font-bold ${saldoNeg ? "text-red-600" : "text-orange-700"}`}>{fmt(c.saldo_financeiro)}</td>
                              <td className="px-3 py-2 whitespace-nowrap">
                                <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${c.ativo ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>
                                  {c.ativo ? "Ativo" : "Inativo"}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="bg-gray-100 border-t-2 font-bold text-gray-700">
                          <td colSpan={4} className="px-3 py-2">Total ({t.contratos} contratos)</td>
                          <td className="px-3 py-2" />
                          <td className="px-3 py-2 text-right">{fmtH(t.horas_total)}</td>
                          <td className="px-3 py-2 text-right text-green-700">{fmtH(t.horas_pagas)}</td>
                          <td className="px-3 py-2 text-right text-blue-700">{fmtH(t.horas_enc)}</td>
                          <td className="px-3 py-2 text-right">{fmtH(t.saldo_horas)}</td>
                          <td className="px-3 py-2 text-right">{fmt(t.valor_total)}</td>
                          <td className="px-3 py-2 text-right text-green-700">{fmt(t.valor_pago)}</td>
                          <td className="px-3 py-2 text-right text-blue-700">{fmt(t.valor_encaminhado)}</td>
                          <td className="px-3 py-2 text-right text-orange-700">{fmt(t.saldo)}</td>
                          <td className="px-3 py-2" />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              ) : (
                <div className="card p-8 text-center text-gray-400 text-sm">Nenhum contrato encontrado.</div>
              )}
            </>
          );
        })()}
      </section>

      {/* Modal reverter */}
      {modalReverter.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md mx-4 p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-gray-900">Reverter Pagamento</h3>
              <button onClick={() => setModalReverter({ open: false, pagamentoId: null, obs: "" })}>
                <X className="h-5 w-5 text-gray-400" />
              </button>
            </div>
            <p className="text-sm text-gray-600 mb-4">
              Esta ação irá reverter o encaminhamento. O pagamento voltará ao status{" "}
              <strong>Revertido</strong> e a aula ficará disponível para novo encaminhamento.
            </p>
            <textarea
              className="input w-full resize-none"
              rows={3}
              placeholder="Motivo da reversão (opcional)"
              value={modalReverter.obs}
              onChange={e => setModalReverter(m => ({ ...m, obs: e.target.value }))}
            />
            <div className="flex justify-end gap-3 mt-4">
              <button
                onClick={() => setModalReverter({ open: false, pagamentoId: null, obs: "" })}
                className="btn-secondary"
              >
                Cancelar
              </button>
              <button
                onClick={() => reverterMutation.mutate({ id: modalReverter.pagamentoId!, obs: modalReverter.obs })}
                disabled={reverterMutation.isPending}
                className="btn-primary !bg-red-600 hover:!bg-red-700"
              >
                {reverterMutation.isPending ? "Revertendo..." : "Reverter"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Estrutura curricular (UCs) de uma ou mais pastas — códigos de curso — exportada em Excel. */
function UcsPorPasta() {
  const [texto, setTexto] = useState("");
  const [previa, setPrevia] = useState<Awaited<ReturnType<typeof relatoriosApi.ucsPastas>> | null>(null);
  const [carregando, setCarregando] = useState<"" | "previa" | "excel">("");
  // Aceita "18144, 18123" ou um texto colado com as pastas entre parênteses: "Técnico em X (18144)"
  const pastas = (() => {
    const entre = Array.from(texto.matchAll(/\((\d+)\)/g)).map((m) => m[1]);
    const base = entre.length ? entre : texto.split(/[\s,;]+/).map((s) => s.trim()).filter((s) => /^\d+$/.test(s));
    return Array.from(new Set(base));
  })();

  async function verPrevia() {
    if (!pastas.length) return;
    setCarregando("previa");
    try { setPrevia(await relatoriosApi.ucsPastas(pastas.join(","))); }
    catch { toast.error("Erro ao consultar as pastas"); }
    finally { setCarregando(""); }
  }

  async function exportar() {
    if (!pastas.length) return;
    setCarregando("excel");
    try {
      const res = await relatoriosApi.ucsPastasExcel(pastas.join(","));
      downloadBlob(res.data, `ucs_pastas_${pastas.slice(0, 6).join("_")}.xlsx`);
      toast.success("Planilha exportada!");
    } catch (e: any) {
      let msg = "Erro ao exportar";
      try { const j = JSON.parse(await e?.response?.data?.text?.()); if (j?.detail) msg = j.detail; } catch {}
      toast.error(msg);
    } finally { setCarregando(""); }
  }

  return (
    <section>
      <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">Estrutura curricular por pasta</h2>
      <div className="card p-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="p-2 bg-indigo-100 rounded-lg">
            <ListChecks className="h-5 w-5 text-indigo-600" />
          </div>
          <div>
            <h3 className="font-semibold text-gray-800">UCs por pasta</h3>
            <p className="text-xs text-gray-400">Curso, módulo, UC, código, carga horária e modalidade (Presencial/EaD) de cada pasta</p>
          </div>
        </div>
        <label className="block text-xs text-gray-500 mb-1 font-medium">Pastas (códigos dos cursos)</label>
        <textarea
          className="input w-full min-h-[72px] text-sm"
          placeholder={"Ex.: 18144, 18123, 17579 — ou cole a lista de eventos: só os números entre parênteses são usados"}
          value={texto}
          onChange={(e) => { setTexto(e.target.value); setPrevia(null); }}
        />
        <div className="flex flex-wrap items-center gap-2 mt-2">
          <span className="text-xs text-gray-500 flex-1 min-w-0">
            {pastas.length ? <>{pastas.length} pasta(s): <span className="tabular-nums">{pastas.join(", ")}</span></> : "Nenhuma pasta informada"}
          </span>
          <button type="button" onClick={verPrevia} disabled={!pastas.length || !!carregando}
            className="px-3 py-2 text-sm border rounded-md bg-white hover:bg-gray-50 disabled:opacity-50">
            {carregando === "previa" ? "Consultando..." : "Ver prévia"}
          </button>
          <button type="button" onClick={exportar} disabled={!pastas.length || !!carregando}
            className="btn-primary flex items-center gap-2 px-4 disabled:opacity-50">
            <Download className="h-4 w-4" />
            {carregando === "excel" ? "Exportando..." : "Exportar Excel"}
          </button>
        </div>
        {previa && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-500 border-b">
                  <th className="text-left py-1.5 pr-3 font-medium">Pasta</th>
                  <th className="text-left py-1.5 pr-3 font-medium">Curso</th>
                  <th className="text-right py-1.5 px-2 font-medium">UCs</th>
                  <th className="text-right py-1.5 px-2 font-medium">Presencial</th>
                  <th className="text-right py-1.5 px-2 font-medium">EaD</th>
                  <th className="text-right py-1.5 pl-2 font-medium">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {previa.cursos.map((c) => (
                  <tr key={c.pasta}>
                    <td className="py-1.5 pr-3 tabular-nums text-gray-500">{c.pasta}</td>
                    <td className="py-1.5 pr-3 text-gray-800">{c.curso}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums">{c.ucs}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums">{c.ch_presencial}h</td>
                    <td className="py-1.5 px-2 text-right tabular-nums">{c.ch_ead}h</td>
                    <td className="py-1.5 pl-2 text-right tabular-nums font-medium">{c.ch_total}h</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {previa.nao_encontradas.length > 0 && (
              <p className="mt-2 text-xs text-red-600">Pastas não encontradas: {previa.nao_encontradas.join(", ")}</p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
