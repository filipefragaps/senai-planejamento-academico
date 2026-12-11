"use client";

import Link from "next/link";
import { useState, useRef, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { eventosApi, ofertasApi, planejamentoApi, cursosApi, importacaoApi } from "@/lib/api";
import { LimparBdButton } from "@/components/limpar-bd-button";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import { CronogramaTable, AulaRow } from "@/components/cronograma-table";
import { AulaEditDrawer } from "@/components/aula-edit-drawer";
import { AulaManualModal } from "@/components/aula-manual-modal";
import { PlanejamentoModal, UCParaPlanejar } from "@/components/planejamento-modal";
import { SeducPlanejamento } from "@/components/seduc-planejamento";
import { UcsSemProfessorModal } from "@/components/ucs-sem-professor-modal";
import { ConfirmSenhaModal } from "@/components/confirm-senha-modal";
import { DeslocarPlanejamentoModal, type AulaPartida } from "@/components/deslocar-planejamento";
import { getCurrentUser } from "@/lib/auth";
import { toast } from "sonner";
import {
  Search, Plus, Upload, Loader2, RefreshCw, ArrowUp, ArrowDown, X, Download,
  ChevronLeft, ChevronRight, Trash2, BarChart3, ArrowRightLeft, UserSearch,
  Info, CalendarClock,
} from "lucide-react";
import { cn, formatDate } from "@/lib/utils";
import { downloadModeloBancoDados } from "@/lib/templates";

// ── Types ─────────────────────────────────────────────────────────────────────

interface Evento {
  id: number;
  nome_turma: string;
  disciplina: string;
  nome_curso?: string | null;
  area?: string | null;
  status: string;
  data_inicio: string;
  data_fim: string;
  curso_id: number | null;
  oferta_id: number | null;
  horas_semanais: number;
  horario_inicio: string | null;
  horario_fim: string | null;
  dias_semana?: number[] | null;
  modalidade: string;
  professores_preferidos?: number[] | null;
  modulo_etapa_inicial?: string | null;
  turno?: string | null;
  coordenador?: string | null;
  tipo_modalidade?: string | null;
  tipo_curso?: string | null;
  pasta?: string | null;
  carga_horaria_oferta?: number | null;
}

interface Oferta {
  id: number;
  codigo_evento: string;
  nome_curso: string;
  area: string | null;
  modalidade: string;
  carga_horaria: number;
  hora_inicio: string | null;
  hora_termino: string | null;
  data_inicio: string | null;
  data_termino: string | null;
  turno: string | null;
  dias_semana_texto: string | null;
  status: string;
}

interface UCItem {
  id: number;
  codigo_uc: string;
  nome: string;
  tipo: string;
  modulo_etapa: string | null;
  sequencia: number | null;
  carga_horaria: number;
  professor_preferido_id?: number;
  nao_agendar?: boolean;
  dias_semana?: number[];
}

const DIAS_LABELS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];

// Parser de dias da semana em texto (ex: "Segunda e Quarta" → [0, 2])
const _DIAS_PARSER: Record<string, number> = {
  seg: 0, segunda: 0,
  ter: 1, terca: 1, "terça": 1,
  qua: 2, quarta: 2,
  qui: 3, quinta: 3,
  sex: 4, sexta: 4,
  sab: 5, sabado: 5, "sábado": 5,
  dom: 6, domingo: 6,
};
function parsearDiasSemana(texto: string): number[] {
  const dias: number[] = [];
  for (const p of texto.toLowerCase().split(/[,/\s\-e]+/)) {
    const k = p.trim();
    if (k in _DIAS_PARSER && !dias.includes(_DIAS_PARSER[k])) {
      dias.push(_DIAS_PARSER[k]);
    }
  }
  return dias.sort((a, b) => a - b);
}

type GrupoModalidade = "fic" | "tecnico" | "ead" | "seduc" | "superior" | "pos" | "outros";

function getGrupoModalidade(tipoModalidade: string | null | undefined): GrupoModalidade {
  if (!tipoModalidade) return "outros";
  const t = tipoModalidade.toUpperCase();

  // Formato com prefixo numérico: "31 – TÉCNICO PRESENCIAL"
  const codigo = parseInt(t.split(/[\s\-–]/)[0], 10);
  if (!isNaN(codigo)) {
    if ([3, 11, 21, 51, 53, 54].includes(codigo)) return "fic";
    if (codigo === 31) return "tecnico";
    if (codigo === 33) return "ead";
    if (codigo === 35) return "seduc";
    if ([41, 81].includes(codigo)) return "superior";
    if (codigo === 91) return "pos";
  }

  // Fallback por palavras-chave (ex: "QUALIFICAÇÃO PROFISSIONAL", "TÉCNICO PRESENCIAL")
  if (t.includes("PÓS") || t.includes("POS") || t.includes("ESPECIALIZACAO") || t.includes("ESPECIALIZAÇÃO")) return "pos";
  if (t.includes("SUPERIOR") || t.includes("GRADUAÇ") || t.includes("GRADUAC") || t.includes("LICENCIATURA") || t.includes("BACHARELADO") || t.includes("TECNOLOG")) return "superior";
  if (t.includes("EAD") || t.includes("À DISTÂNCIA") || t.includes("A DISTANCIA") || t.includes("DISTÂNCIA") || t.includes("SEMIPRESENCIAL")) return "ead";
  if (t.includes("SEDUC") || t.includes("ENSINO MÉDIO") || t.includes("ENSINO MEDIO")) return "seduc";
  if (t.includes("TÉCNICO") || t.includes("TECNICO") || t.includes("SUBSEQUENTE") || t.includes("CONCOMITANTE") || t.includes("INTEGRADO")) return "tecnico";
  if (t.includes("QUALIFICAÇ") || t.includes("QUALIFICAC") || t.includes("FIC") || t.includes("APERFEIÇOAMENTO") || t.includes("APERFEICOAMENTO") || t.includes("FORMAÇ") || t.includes("FORMAC")) return "fic";

  return "outros";
}

/** Grupo do EVENTO: a modalidade da oferta/do próprio evento vem antes do tipo do curso (o mesmo curso é
 *  ofertado presencial, EaD e SEDUC). Curso com "SEDUC" no nome é sempre SEDUC. */
function grupoDoEvento(e: { tipo_modalidade?: string | null; tipo_curso?: string | null; nome_curso?: string | null; disciplina?: string | null } | null | undefined): GrupoModalidade {
  if (!e) return "outros";
  if (/\bSEDUC\b/i.test(`${e.nome_curso ?? ""} ${e.disciplina ?? ""}`)) return "seduc";
  return getGrupoModalidade(e.tipo_modalidade || e.tipo_curso);
}

const GRUPO_BADGE: Record<GrupoModalidade, { label: string; cls: string }> = {
  fic:      { label: "FIC", cls: "bg-green-100 text-green-800 border-green-200" },
  tecnico:  { label: "Técnico Presencial", cls: "bg-blue-100 text-blue-800 border-blue-200" },
  ead:      { label: "Técnico EaD", cls: "bg-purple-100 text-purple-800 border-purple-200" },
  seduc:    { label: "Técnico SEDUC", cls: "bg-amber-100 text-amber-800 border-amber-200" },
  superior: { label: "Superior", cls: "bg-indigo-100 text-indigo-800 border-indigo-200" },
  pos:      { label: "Pós-Graduação", cls: "bg-rose-100 text-rose-800 border-rose-200" },
  outros:   { label: "Outra modalidade", cls: "bg-gray-100 text-gray-700 border-gray-200" },
};

function getSabadosNoPeriodo(inicio: string, fim: string): string[] {
  if (!inicio || !fim) return [];
  const result: string[] = [];
  const d = new Date(inicio + "T12:00:00");
  const end = new Date(fim + "T12:00:00");
  while (d.getDay() !== 6) { d.setDate(d.getDate() + 1); if (d > end) return []; }
  while (d <= end) {
    result.push(d.toISOString().slice(0, 10));
    d.setDate(d.getDate() + 7);
  }
  return result;
}

function gerarEncontrosPos(primeiraSexta: string, dataFim: string): Array<{ sexta: string; sabado: string }> {
  if (!primeiraSexta || !dataFim) return [];
  const result: Array<{ sexta: string; sabado: string }> = [];
  const d = new Date(primeiraSexta + "T12:00:00");
  const end = new Date(dataFim + "T12:00:00");
  if (d.getDay() !== 5) return []; // deve ser sexta
  while (d <= end) {
    const sexta = d.toISOString().slice(0, 10);
    const sab = new Date(d.getTime() + 86_400_000);
    result.push({ sexta, sabado: sab.toISOString().slice(0, 10) });
    d.setDate(d.getDate() + 14);
  }
  return result;
}

function formatDatePT(iso: string): string {
  if (!iso) return "";
  const [y, m, day] = iso.split("-");
  return `${day}/${m}/${y}`;
}

const DIAS_SEMANA_NOMES = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

// ── Sub-components ────────────────────────────────────────────────────────────

// ── Paleta de cores para UCs ──────────────────────────────────────────────────

const MESES_PT = [
  "Janeiro","Fevereiro","Março","Abril","Maio","Junho",
  "Julho","Agosto","Setembro","Outubro","Novembro","Dezembro",
];
const DIAS_CAL = ["Dom","Seg","Ter","Qua","Qui","Sex","Sáb"];

const UC_PALETTE = [
  "#7c3aed", "#0d9488", "#b45309", "#be185d",
  "#1d4ed8", "#047857", "#c2410c", "#0e7490",
  "#9f1239", "#4d7c0f", "#7e22ce", "#075985",
  "#92400e", "#1e40af", "#065f46", "#831843",
];

function buildUcColorMap(aulas: AulaRow[]): Map<number, string> {
  const map = new Map<number, string>();
  let idx = 0;
  for (const a of aulas) {
    const id = a.unidade_curricular_id;
    if (id != null && !map.has(id)) {
      map.set(id, UC_PALETTE[idx % UC_PALETTE.length]);
      idx++;
    }
  }
  return map;
}

function ucCor(id: number | null | undefined, map: Map<number, string>): string {
  if (!id) return "#6b7280";
  return map.get(id) ?? "#6b7280";
}

const STATUS_DOT_HEX: Record<string, string> = {
  Realizada: "#22c55e", Cancelada: "#ef4444",
  Substituída: "#a855f7", Remarcada: "#f97316", Agendada: "#93c5fd",
};
const STATUS_BADGE: Record<string, string> = {
  Realizada:   "bg-green-100 text-green-700 border-green-200",
  Agendada:    "bg-blue-100 text-blue-700 border-blue-200",
  Cancelada:   "bg-red-100 text-red-700 border-red-200",
  Substituída: "bg-purple-100 text-purple-700 border-purple-200",
  Remarcada:   "bg-orange-100 text-orange-700 border-orange-200",
};

// ── Calendário Mensal ─────────────────────────────────────────────────────────

interface CalendarioProps {
  mes: number; ano: number;
  aulas: AulaRow[];
  loading: boolean;
  diaSelecionado: string | null;
  onDiaClick: (d: string | null) => void;
  onMes: (m: number) => void;
  onAno: (a: number) => void;
  onAulaClick: (a: AulaRow) => void;
  // seletor de evento interno
  eventos?: Evento[];
  eventoAtualId?: number | null;
  onEventoChange?: (ev: Evento | null) => void;
  // callback para abrir modal de adicionar aula manual num dia
  onAdicionarAula?: (data: string) => void;
}

function CalendarioMes({
  mes, ano, aulas, loading, diaSelecionado, onDiaClick, onMes, onAno, onAulaClick,
  eventos, eventoAtualId, onEventoChange, onAdicionarAula,
}: CalendarioProps) {
  const [buscaEvento, setBuscaEvento] = useState("");
  const [areaLocal, setAreaLocal] = useState("");

  const areasLocais = useMemo(() => {
    if (!eventos) return [];
    const s = new Set<string>();
    for (const e of eventos) if (e.area) s.add(e.area);
    return Array.from(s).sort();
  }, [eventos]);

  const eventosFiltrados = useMemo(() => {
    if (!eventos) return [];
    const q = buscaEvento.toLowerCase();
    return eventos.filter((e) => {
      const matchQ = !q || [e.nome_turma, e.disciplina, e.nome_curso ?? ""].some((s) => s.toLowerCase().includes(q));
      const matchA = !areaLocal || e.area === areaLocal;
      return matchQ && matchA;
    });
  }, [eventos, buscaEvento, areaLocal]);

  const primeiroDia = new Date(ano, mes - 1, 1).getDay();
  const diasNoMes   = new Date(ano, mes, 0).getDate();
  const hojeStr     = new Date().toISOString().slice(0, 10);

  // Cores por UC
  const ucColorMap = useMemo(() => buildUcColorMap(aulas), [aulas]);

  // Legenda de UCs (ordem de primeiro aparecimento) — inclui UCs sem nome usando etapa ou ID
  const ucLegend = useMemo(() => {
    const visto = new Map<number, string>();
    for (const a of aulas) {
      if (a.unidade_curricular_id && !visto.has(a.unidade_curricular_id)) {
        visto.set(a.unidade_curricular_id, a.uc_nome || a.etapa || `UC ${a.unidade_curricular_id}`);
      }
    }
    return Array.from(visto.entries()).map(([id, nome]) => ({ id, nome, cor: ucCor(id, ucColorMap) }));
  }, [aulas, ucColorMap]);

  // Indexar aulas por data
  const aulasPorDia = useMemo(() => {
    const map = new Map<string, AulaRow[]>();
    for (const a of aulas) {
      if (!a.data) continue;
      const k = a.data.slice(0, 10);
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(a);
    }
    return map;
  }, [aulas]);

  function prevMes() {
    if (mes === 1) { onMes(12); onAno(ano - 1); } else onMes(mes - 1);
    onDiaClick(null);
  }
  function nextMes() {
    if (mes === 12) { onMes(1); onAno(ano + 1); } else onMes(mes + 1);
    onDiaClick(null);
  }

  const aulasNoDia = diaSelecionado ? (aulasPorDia.get(diaSelecionado) ?? []).slice().sort(
    (a, b) => (a.horario_inicio ?? "").localeCompare(b.horario_inicio ?? "")
  ) : [];

  return (
    <div className="p-4 space-y-3">
      {/* ── Seletor de evento com busca e filtro de área ── */}
      {eventos && onEventoChange && (
        <div className="pb-3 border-b space-y-2">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
              <input
                className="input w-full pl-8 pr-7 text-sm py-1.5"
                placeholder="Buscar evento ou curso..."
                value={buscaEvento}
                onChange={(e) => setBuscaEvento(e.target.value)}
              />
              {buscaEvento && (
                <button
                  onClick={() => setBuscaEvento("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            {areasLocais.length > 0 && (
              <select
                className="input text-sm py-1.5 shrink-0 max-w-[180px]"
                value={areaLocal}
                onChange={(e) => setAreaLocal(e.target.value)}
              >
                <option value="">Todas as áreas</option>
                {areasLocais.map((a) => (
                  <option key={a} value={a}>{a}</option>
                ))}
              </select>
            )}
          </div>
          <select
            className="input w-full text-sm py-1.5"
            value={eventoAtualId ?? ""}
            onChange={(e) => {
              const id = +e.target.value;
              onEventoChange(eventosFiltrados.find((ev) => ev.id === id) ?? null);
              onDiaClick(null);
            }}
          >
            <option value="" disabled>— Selecione o evento —</option>
            {eventosFiltrados.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.nome_turma}{ev.nome_curso ? ` – ${ev.nome_curso}` : ""}
              </option>
            ))}
          </select>
          {eventosFiltrados.length === 0 && (buscaEvento || areaLocal) && (
            <p className="text-xs text-gray-400 text-center py-1">Nenhum evento encontrado para este filtro.</p>
          )}
        </div>
      )}

      {/* ── Legenda de UCs ── */}
      {ucLegend.length > 0 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {ucLegend.map((l) => (
            <span key={l.id} className="flex items-center gap-1 text-[10px] text-gray-600">
              <span className="inline-block w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: l.cor }} />
              {l.nome}
            </span>
          ))}
        </div>
      )}

      {/* ── Cabeçalho: navegação mês/ano ── */}
      <div className="flex items-center gap-2">
        <button onClick={prevMes} className="p-2 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-500">
          <ChevronLeft className="h-4 w-4" />
        </button>
        <div className="flex items-center gap-2 flex-1 justify-center">
          <select
            className="input text-sm py-1.5 px-3 font-medium"
            value={mes}
            onChange={(e) => { onMes(+e.target.value); onDiaClick(null); }}
          >
            {MESES_PT.map((m, i) => <option key={i} value={i + 1}>{m}</option>)}
          </select>
          <input
            type="number"
            className="input text-sm py-1.5 px-3 w-20 font-medium"
            value={ano}
            min={2020} max={2035}
            onChange={(e) => { if (+e.target.value > 2000) { onAno(+e.target.value); onDiaClick(null); } }}
          />
        </div>
        <button onClick={nextMes} className="p-2 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-500">
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      {/* ── Grade do calendário ── */}
      {loading ? (
        <div className="flex items-center justify-center py-24 text-gray-400">
          <Loader2 className="h-5 w-5 animate-spin mr-2" /> Carregando aulas...
        </div>
      ) : (
        <>
          <div className="grid grid-cols-7 border-b pb-1">
            {DIAS_CAL.map((d) => (
              <div key={d} className="text-center text-xs font-semibold text-gray-400 py-1 uppercase tracking-wide">{d}</div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1.5">
            {Array.from({ length: primeiroDia }).map((_, i) => (
              <div key={`vazio-${i}`} className="min-h-[90px]" />
            ))}

            {Array.from({ length: diasNoMes }).map((_, i) => {
              const dia = i + 1;
              const dateStr = `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
              const aulasAqui = aulasPorDia.get(dateStr) ?? [];
              const isSel  = diaSelecionado === dateStr;
              const isHoje = dateStr === hojeStr;

              return (
                <button
                  key={dia}
                  onClick={() => onDiaClick(isSel ? null : dateStr)}
                  className={cn(
                    "min-h-[90px] rounded-xl border p-2 text-left flex flex-col gap-1 transition-all cursor-pointer",
                    isSel
                      ? "border-blue-500 bg-blue-50 shadow-md ring-2 ring-blue-200"
                      : aulasAqui.length > 0
                        ? "border-gray-200 bg-white hover:border-blue-300 hover:bg-blue-50/30 hover:shadow-sm"
                        : "border-gray-100 bg-gray-50/60 hover:border-gray-200 hover:bg-gray-100/60"
                  )}
                >
                  <span className={cn(
                    "text-sm font-bold leading-none self-start min-w-[22px] min-h-[22px] flex items-center justify-center rounded-full",
                    isHoje ? "bg-blue-600 text-white" : isSel ? "text-blue-700" : "text-gray-700"
                  )}>
                    {dia}
                  </span>

                  {aulasAqui.length > 0 && (
                    <div className="flex flex-col gap-0.5 w-full overflow-hidden">
                      {aulasAqui.slice(0, 3).map((a, ai) => {
                        const cor = ucCor(a.unidade_curricular_id, ucColorMap);
                        const dot = STATUS_DOT_HEX[a.status];
                        const label = (a.uc_nome || a.etapa || "Aula").split(" ").slice(0, 2).join(" ");
                        const prof = a.professor_nome?.split(" ")[0] ?? "";
                        return (
                          <div key={ai} className="rounded overflow-hidden" style={{ backgroundColor: cor }}>
                            <div className="px-1.5 py-0.5 flex items-center gap-1">
                              {dot && <span className="shrink-0 inline-block w-1.5 h-1.5 rounded-full" style={{ backgroundColor: dot }} />}
                              <span className="text-[9px] font-semibold text-white truncate flex-1 leading-tight">
                                {a.horario_inicio?.slice(0, 5)} {label}
                              </span>
                            </div>
                            {prof && (
                              <div className="px-1.5 pb-0.5">
                                <span className="text-[8px] text-white/80 truncate block">{prof}</span>
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {aulasAqui.length > 3 && (
                        <span className="text-[9px] text-gray-500 pl-1 font-medium">+{aulasAqui.length - 3} mais</span>
                      )}
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          {/* ── Painel do dia selecionado ── */}
          {diaSelecionado && (
            <div className="border rounded-xl overflow-hidden bg-white shadow-sm">
              <div className="flex items-center justify-between px-4 py-3 bg-blue-600 text-white">
                <div>
                  <p className="font-semibold text-sm">
                    {new Date(diaSelecionado + "T12:00:00").toLocaleDateString("pt-BR", {
                      weekday: "long", day: "numeric", month: "long", year: "numeric",
                    })}
                  </p>
                  <p className="text-blue-200 text-xs mt-0.5">
                    {aulasNoDia.length === 0 ? "Nenhuma aula" : `${aulasNoDia.length} aula(s)`}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  {onAdicionarAula && (
                    <button
                      onClick={() => onAdicionarAula(diaSelecionado!)}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-medium transition-colors"
                      title="Adicionar aula neste dia"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Adicionar aula
                    </button>
                  )}
                  <button onClick={() => onDiaClick(null)} className="p-1.5 rounded-lg hover:bg-blue-500 text-blue-200 hover:text-white transition-colors">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {aulasNoDia.length === 0 ? (
                <div className="py-8 text-center text-gray-400 text-sm">Nenhuma aula agendada para este dia.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b bg-gray-50 text-xs text-gray-500 uppercase tracking-wide">
                        <th className="px-3 py-2 text-left font-semibold w-4" />
                        <th className="px-4 py-2 text-left font-semibold">Horário</th>
                        <th className="px-4 py-2 text-left font-semibold">UC / Disciplina</th>
                        <th className="px-4 py-2 text-left font-semibold">Professor</th>
                        <th className="px-4 py-2 text-left font-semibold">Ambiente</th>
                        <th className="px-4 py-2 text-left font-semibold">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {aulasNoDia.map((a) => (
                        <tr key={a.id} onClick={() => onAulaClick(a)} className="hover:bg-blue-50 cursor-pointer transition-colors">
                          <td className="px-3 py-3">
                            <span className="inline-block w-3 h-3 rounded-sm" style={{ backgroundColor: ucCor(a.unidade_curricular_id, ucColorMap) }} />
                          </td>
                          <td className="px-4 py-3 font-mono text-gray-700 whitespace-nowrap">
                            {a.horario_inicio?.slice(0, 5)} – {a.horario_fim?.slice(0, 5)}
                          </td>
                          <td className="px-4 py-3 text-gray-900 font-medium">{a.uc_nome || a.nome_evento || "—"}</td>
                          <td className="px-4 py-3 text-gray-600">
                            {a.professor_nome || <span className="text-gray-400 italic">Não definido</span>}
                          </td>
                          <td className="px-4 py-3 text-gray-500">{a.ambiente || "—"}</td>
                          <td className="px-4 py-3">
                            <span className={cn(
                              "inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border",
                              STATUS_BADGE[a.status] ?? "bg-gray-100 text-gray-600 border-gray-200"
                            )}>
                              {a.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ── EventoCard ────────────────────────────────────────────────────────────────

function EventoCard({
  ev, selecionado, onClick,
}: { ev: Evento; selecionado: boolean; onClick: () => void }) {
  // nome_curso (from Curso table join) is authoritative.
  // For oferta events: nome_turma = "CODE – Course Name".
  // For imported events: nome_turma = event code only; disciplina may be a UC name (data issue).
  const sepIdx = ev.nome_turma.indexOf(" – ");
  const sepIdx2 = sepIdx >= 0 ? sepIdx : ev.nome_turma.indexOf(" - ");
  const codigo = sepIdx2 >= 0 ? ev.nome_turma.slice(0, sepIdx2).trim() : ev.nome_turma;
  const nomeFromTurma = sepIdx2 >= 0 ? ev.nome_turma.slice(sepIdx2 + 3).trim() : null;
  // Use nome_curso from API if available; else name parsed from nome_turma; else nothing
  // (avoid showing disciplina as course name since it may contain a UC name for old imports)
  const nomeCurso = ev.nome_curso || nomeFromTurma || null;

  return (
    <button
      onClick={onClick}
      className={cn(
        "w-full text-left px-3 py-3 rounded-lg border transition-colors",
        selecionado
          ? "border-blue-500 bg-blue-50"
          : "border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50"
      )}
    >
      <div className="flex items-start justify-between gap-2 mb-0.5">
        <p className="text-[10px] font-mono text-blue-700 font-semibold leading-none">{codigo}</p>
        <StatusBadge status={ev.status} />
      </div>
      {nomeCurso ? (
        <p className="font-medium text-sm text-gray-900 line-clamp-2 leading-tight mb-1">{nomeCurso}</p>
      ) : (
        <p className="text-xs text-gray-500 italic line-clamp-1 mb-1">{ev.disciplina}</p>
      )}
      <p className="text-[10px] text-gray-400">
        {formatDate(ev.data_inicio)} – {formatDate(ev.data_fim)}
      </p>
    </button>
  );
}

function RegenciaCard({ r }: { r: { professor_id: number; nome: string; percentual_regencia: number; status_regencia: string } }) {
  const pct = Math.min(r.percentual_regencia, 120);
  const colorCls =
    pct >= 70 ? "bg-green-500" : pct >= 50 ? "bg-amber-400" : "bg-red-400";
  const statusCls: Record<string, string> = {
    OK:        "text-green-700 bg-green-100",
    Alerta:    "text-amber-700 bg-amber-100",
    Crítico:   "text-red-700 bg-red-100",
    Sobrecarga:"text-purple-700 bg-purple-100",
  };
  return (
    <div className="border rounded-lg p-3 bg-white">
      <div className="flex justify-between items-center mb-2">
        <p className="text-sm font-medium text-gray-800 truncate">{r.nome}</p>
        <span className={cn("text-[10px] px-1.5 py-0.5 rounded font-semibold", statusCls[r.status_regencia] ?? "text-gray-600 bg-gray-100")}>
          {r.status_regencia}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <div className="flex-1 h-2.5 bg-gray-100 rounded-full overflow-hidden relative">
          <div className="absolute top-0 left-0 h-full opacity-20 bg-gray-400" style={{ width: "70%" }} />
          <div className={cn("h-full rounded-full", colorCls)} style={{ width: `${pct}%` }} />
        </div>
        <span className="font-mono text-xs text-gray-600 w-10 text-right">{r.percentual_regencia.toFixed(0)}%</span>
      </div>
      <p className="text-[10px] text-gray-400 mt-1">Meta 70% · Projetado</p>
    </div>
  );
}

// ── Picker de Oferta SENAI ────────────────────────────────────────────────────

interface OfertaPickerProps {
  onClose: () => void;
  onEventoCriado: (evento: Evento) => void;
}

function OfertaPickerModal({ onClose, onEventoCriado }: OfertaPickerProps) {
  const [busca, setBusca] = useState("");
  const [ofertaSelecionada, setOfertaSelecionada] = useState<Oferta | null>(null);
  const [step, setStep] = useState<"buscar" | "confirmar">("buscar");
  const [form, setForm] = useState({ horario_inicio: "", horario_fim: "", dias_semana: [] as number[], horas_semanais: "" });

  const { data: ofertas = [], isLoading } = useQuery({
    queryKey: ["ofertas-picker", busca],
    queryFn: () => ofertasApi.listar({ busca: busca || undefined, limit: 50 }),
    staleTime: 30_000,
  });

  const criarEvento = useMutation({
    mutationFn: () =>
      planejamentoApi.fromOferta(ofertaSelecionada!.id, {
        horario_inicio: form.horario_inicio || undefined,
        horario_fim: form.horario_fim || undefined,
        dias_semana: form.dias_semana.length > 0 ? form.dias_semana : undefined,
        horas_semanais: form.horas_semanais ? Number(form.horas_semanais) : undefined,
      }),
    onSuccess: (res) => {
      if (res.criado) {
        toast.success("Evento criado e vinculado à oferta.");
      } else {
        toast.info("Este evento SENAI já foi adicionado ao planejamento.");
      }
      onEventoCriado(res.evento);
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || "Erro ao criar evento"),
  });

  function selecionarOferta(o: Oferta) {
    setOfertaSelecionada(o);
    const diasParsed = o.dias_semana_texto ? parsearDiasSemana(o.dias_semana_texto) : [];
    setForm({
      horario_inicio: o.hora_inicio ? o.hora_inicio.slice(0, 5) : "",
      horario_fim: o.hora_termino ? o.hora_termino.slice(0, 5) : "",
      dias_semana: diasParsed,
      horas_semanais: "",
    });
    setStep("confirmar");
  }

  function toggleDia(d: number) {
    setForm((prev) => ({
      ...prev,
      dias_semana: prev.dias_semana.includes(d)
        ? prev.dias_semana.filter((x) => x !== d)
        : [...prev.dias_semana, d].sort(),
    }));
  }

  return (
    <>
      <div className="fixed inset-0 bg-black/40 z-40" onClick={onClose} />
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <div className="bg-white rounded-xl shadow-2xl w-full max-w-xl max-h-[85vh] flex flex-col">

          {/* Header */}
          <div className="px-5 py-4 border-b shrink-0 flex items-center justify-between">
            <div>
              <h2 className="font-semibold text-gray-900">
                {step === "buscar" ? "Selecionar Evento SENAI" : "Confirmar dados do evento"}
              </h2>
              <p className="text-xs text-gray-500 mt-0.5">
                {step === "buscar"
                  ? "Escolha um evento da lista de ofertas para gerar o planejamento"
                  : ofertaSelecionada?.codigo_evento + " – " + ofertaSelecionada?.nome_curso}
              </p>
            </div>
            <button onClick={onClose} className="p-1.5 rounded hover:bg-gray-100 text-gray-400">
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Step 1: Buscar oferta */}
          {step === "buscar" && (
            <>
              <div className="px-5 pt-4 pb-2 shrink-0">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                  <input
                    autoFocus
                    className="input w-full pl-9 text-sm"
                    placeholder="Buscar por código, nome do curso ou área..."
                    value={busca}
                    onChange={(e) => setBusca(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex-1 overflow-y-auto px-5 pb-4">
                {isLoading ? (
                  <div className="flex items-center justify-center py-10 text-gray-400">
                    <Loader2 className="h-5 w-5 animate-spin mr-2" /> Carregando...
                  </div>
                ) : (ofertas as Oferta[]).length === 0 ? (
                  <p className="text-center text-sm text-gray-400 py-10">Nenhuma oferta encontrada.</p>
                ) : (
                  <div className="space-y-1.5 mt-1">
                    {(ofertas as Oferta[]).map((o) => (
                      <button
                        key={o.id}
                        onClick={() => selecionarOferta(o)}
                        className="w-full text-left border rounded-lg px-3 py-2.5 hover:border-blue-400 hover:bg-blue-50 transition-colors"
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200 shrink-0">
                            {o.codigo_evento}
                          </span>
                          <p className="font-medium text-sm text-gray-900 truncate">{o.nome_curso}</p>
                        </div>
                        <div className="flex gap-3 mt-1 text-[11px] text-gray-400">
                          {o.area && <span>{o.area}</span>}
                          {o.carga_horaria > 0 && <span>{o.carga_horaria}h</span>}
                          {o.turno && <span>{o.turno}</span>}
                          {o.data_inicio && <span>{formatDate(o.data_inicio)}</span>}
                          {o.status && <span className="ml-auto">{o.status}</span>}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {/* Step 2: Confirmar / complementar dados */}
          {step === "confirmar" && ofertaSelecionada && (
            <>
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                {/* Resumo da oferta */}
                <div className="bg-blue-50 border border-blue-100 rounded-lg p-3 text-xs text-blue-800 space-y-1">
                  <p><span className="font-semibold">Curso:</span> {ofertaSelecionada.nome_curso}</p>
                  {ofertaSelecionada.area && <p><span className="font-semibold">Área:</span> {ofertaSelecionada.area}</p>}
                  <p><span className="font-semibold">Carga horária:</span> {ofertaSelecionada.carga_horaria}h</p>
                  {ofertaSelecionada.data_inicio && (
                    <p><span className="font-semibold">Período:</span> {formatDate(ofertaSelecionada.data_inicio)}
                      {ofertaSelecionada.data_termino ? ` – ${formatDate(ofertaSelecionada.data_termino)}` : ""}
                    </p>
                  )}
                  {ofertaSelecionada.dias_semana_texto && (
                    <p><span className="font-semibold">Dias (texto):</span> {ofertaSelecionada.dias_semana_texto}</p>
                  )}
                </div>

                {/* Horário */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Horário início *</label>
                    <input type="time" className="input w-full text-sm"
                      value={form.horario_inicio}
                      onChange={(e) => setForm({ ...form, horario_inicio: e.target.value })} />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Horário fim *</label>
                    <input type="time" className="input w-full text-sm"
                      value={form.horario_fim}
                      onChange={(e) => setForm({ ...form, horario_fim: e.target.value })} />
                  </div>
                </div>

                {/* Dias da semana */}
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-2">
                    Dias da semana
                    {form.dias_semana.length > 0 && ofertaSelecionada.dias_semana_texto && (
                      <span className="ml-1 font-normal text-green-600">
                        — detectados automaticamente de "{ofertaSelecionada.dias_semana_texto}"
                      </span>
                    )}
                    {form.dias_semana.length === 0 && !ofertaSelecionada.dias_semana_texto && (
                      <span className="ml-1 text-red-500">*</span>
                    )}
                  </label>
                  <div className="flex gap-1.5 flex-wrap">
                    {DIAS_LABELS.map((d, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => toggleDia(i)}
                        className={cn(
                          "px-3 py-1.5 text-xs rounded-md font-medium border transition-colors",
                          form.dias_semana.includes(i)
                            ? "bg-blue-600 text-white border-blue-600"
                            : "bg-white text-gray-600 border-gray-200 hover:border-blue-400"
                        )}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-gray-400 mt-1">
                    {form.dias_semana.length > 0
                      ? "Clique para ajustar os dias se necessário."
                      : ofertaSelecionada.dias_semana_texto
                        ? `Texto original: "${ofertaSelecionada.dias_semana_texto}" — não foi possível detectar os dias. Selecione acima.`
                        : "Nenhum dia cadastrado na oferta. Selecione acima."}
                  </p>
                </div>

                {/* Horas semanais */}
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">
                    Horas semanais
                    <span className="text-gray-400 font-normal ml-1">(calculado automaticamente se em branco)</span>
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="1"
                    className="input w-32 text-sm"
                    placeholder="Ex: 4"
                    value={form.horas_semanais}
                    onChange={(e) => setForm({ ...form, horas_semanais: e.target.value })}
                  />
                </div>
              </div>

              <div className="border-t px-5 py-3 shrink-0 flex justify-between">
                <button onClick={() => setStep("buscar")} className="btn-secondary text-sm">← Voltar</button>
                <button
                  onClick={() => criarEvento.mutate()}
                  disabled={criarEvento.isPending || !form.horario_inicio || !form.horario_fim}
                  className="btn-primary flex items-center gap-1.5 text-sm"
                >
                  {criarEvento.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                  Adicionar ao Planejamento
                </button>
              </div>
            </>
          )}

        </div>
      </div>
    </>
  );
}

// ── UC Row with per-UC candidatos ─────────────────────────────────────────────

function UCRowWithCandidatos({
  uc, idx, total, eventoId, onMover, onSetPreferido, onSetNaoAgendar, onSetDiasSemana, modoSuperior,
}: {
  uc: UCItem; idx: number; total: number; eventoId: number;
  onMover: (idx: number, dir: "up" | "down") => void;
  onSetPreferido: (ucId: number, profId: number | undefined) => void;
  onSetNaoAgendar: (ucId: number, valor: boolean) => void;
  onSetDiasSemana: (ucId: number, dias: number[]) => void;
  modoSuperior?: boolean;
}) {
  const { data: candidatos = [], isLoading } = useQuery({
    queryKey: ["candidatos", eventoId, uc.id],
    queryFn: () => planejamentoApi.candidatos(eventoId, uc.id),
    staleTime: 30_000,
  });

  const isEad = uc.tipo === "EaD" || uc.tipo === "ead" || uc.tipo?.toLowerCase() === "ead";
  const naoAgendar = uc.nao_agendar ?? false;

  return (
    <div className={cn(
      "border rounded-lg p-3 flex gap-3 transition-colors",
      naoAgendar ? "bg-blue-50 border-blue-200 opacity-75" : "bg-white"
    )}>
      <div className="flex flex-col gap-0.5 shrink-0 mt-1">
        <button onClick={() => onMover(idx, "up")} disabled={idx === 0}
          className="p-0.5 text-gray-300 hover:text-gray-600 disabled:opacity-30">
          <ArrowUp className="h-3.5 w-3.5" />
        </button>
        <button onClick={() => onMover(idx, "down")} disabled={idx === total - 1}
          className="p-0.5 text-gray-300 hover:text-gray-600 disabled:opacity-30">
          <ArrowDown className="h-3.5 w-3.5" />
        </button>
      </div>
      <span className="text-xs font-mono text-gray-400 w-5 text-right shrink-0 mt-1">{idx + 1}</span>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <p className={cn("text-sm font-medium truncate", naoAgendar ? "text-gray-400 line-through" : "text-gray-900")}>
            {uc.nome}
          </p>
          {isEad && (
            <span className="shrink-0 text-[9px] font-semibold px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 uppercase tracking-wide">
              EaD
            </span>
          )}
        </div>
        <div className="flex gap-2 text-[10px] text-gray-400 mt-0.5">
          <span>{uc.carga_horaria}h</span>
          {uc.modulo_etapa && <span>· {uc.modulo_etapa}</span>}
          <span className="text-gray-300">#{uc.codigo_uc}</span>
        </div>
        {/* Toggle "Não agendar" — disponível para EaD mas pode ser usado em qualquer UC */}
        <label className="mt-1.5 flex items-center gap-1.5 cursor-pointer w-fit group">
          <input
            type="checkbox"
            checked={naoAgendar}
            onChange={(e) => onSetNaoAgendar(uc.id, e.target.checked)}
            className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 h-3 w-3"
          />
          <span className={cn(
            "text-[10px] select-none",
            naoAgendar ? "text-blue-700 font-medium" : "text-gray-400 group-hover:text-gray-600"
          )}>
            {naoAgendar ? "EaD paralelo — sem agendamento" : "Não agendar (EaD paralelo)"}
          </span>
        </label>
      </div>
      <div className="shrink-0 w-44">
        {naoAgendar ? (
          <div className="flex items-center justify-center h-full text-[10px] text-blue-500 text-center py-2">
            Sem alocação de professor
          </div>
        ) : (
          <>
            <select
              className="input w-full text-xs py-1.5"
              value={uc.professor_preferido_id ?? ""}
              onChange={(e) => onSetPreferido(uc.id, e.target.value ? +e.target.value : undefined)}
              disabled={isLoading}
            >
              <option value="">Auto (sistema escolhe)</option>
              {(candidatos as any[]).map((c: any) => (
                <option key={c.professor_id} value={c.professor_id}>
                  {c.nome}{c.nivel_competencia ? ` ★${c.nivel_competencia}` : ""}{c.disponivel === false ? " ⚠ sem disponib." : ""}
                </option>
              ))}
            </select>
            {isLoading && <p className="text-[10px] text-gray-400 mt-0.5">Buscando aptos...</p>}
            {!isLoading && (candidatos as any[]).length === 0 && (
              <p className="text-[10px] text-amber-600 mt-0.5">Nenhum apto cadastrado</p>
            )}
            {!isLoading && uc.professor_preferido_id && (candidatos as any[]).find((c: any) => c.professor_id === uc.professor_preferido_id)?.disponivel === false && (
              <p className="text-[10px] text-amber-600 mt-0.5">⚠ Sem disponibilidade cadastrada neste horário — o sistema pode não alocar automaticamente</p>
            )}

            {/* Picker de dia da semana */}
            {modoSuperior ? (
              // Modo Ensino Superior: destaque visual, comportamento radio (1 dia)
              <div className={cn(
                "mt-2 pt-2 border-t rounded-b px-1.5 pb-1.5",
                (uc.dias_semana ?? []).length === 0
                  ? "border-amber-300 bg-amber-50"
                  : "border-indigo-200 bg-indigo-50"
              )}>
                <p className={cn(
                  "text-[9px] font-bold uppercase tracking-wide mb-1",
                  (uc.dias_semana ?? []).length === 0 ? "text-amber-700" : "text-indigo-700"
                )}>
                  {(uc.dias_semana ?? []).length === 0 ? "⚠ Dia da semana *" : "Dia da semana"}
                </p>
                <div className="flex gap-1 flex-wrap">
                  {["Seg","Ter","Qua","Qui","Sex","Sáb"].map((label, i) => {
                    const selecionado = (uc.dias_semana ?? []).includes(i);
                    return (
                      <button
                        key={i}
                        type="button"
                        onClick={() => {
                          const atual = uc.dias_semana ?? [];
                          const novo = selecionado ? atual.filter((d) => d !== i) : [...atual, i].sort();
                          onSetDiasSemana(uc.id, novo);
                        }}
                        className={cn(
                          "px-2 py-1 text-[10px] rounded font-semibold border transition-colors",
                          selecionado
                            ? "bg-indigo-600 text-white border-indigo-600 shadow-sm"
                            : "bg-white text-gray-500 border-gray-300 hover:border-indigo-400 hover:text-indigo-600"
                        )}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                {(uc.dias_semana ?? []).length > 1 && (
                  <p className="text-[9px] text-indigo-500 mt-0.5">
                    {(uc.dias_semana ?? []).length} dias/semana — para cobrir carga horária maior que o semestre
                  </p>
                )}
              </div>
            ) : (
              // Modo padrão: picker colapsado, múltiplos dias
              <div className="mt-2 pt-2 border-t border-gray-100">
                <p className="text-[9px] font-semibold uppercase tracking-wide text-gray-400 mb-1">
                  Dias específicos
                </p>
                <div className="flex gap-1 flex-wrap">
                  {["Seg","Ter","Qua","Qui","Sex","Sáb"].map((label, i) => {
                    const selecionado = (uc.dias_semana ?? []).includes(i);
                    return (
                      <button
                        key={i}
                        type="button"
                        onClick={() => {
                          const atual = uc.dias_semana ?? [];
                          const novo = selecionado ? atual.filter((d) => d !== i) : [...atual, i].sort();
                          onSetDiasSemana(uc.id, novo);
                        }}
                        className={cn(
                          "px-1.5 py-0.5 text-[9px] rounded font-medium border transition-colors",
                          selecionado
                            ? "bg-indigo-600 text-white border-indigo-600"
                            : "bg-white text-gray-500 border-gray-200 hover:border-indigo-400"
                        )}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                {(uc.dias_semana ?? []).length > 0 && (
                  <p className="text-[9px] text-indigo-600 mt-0.5">
                    Usará dias específicos no planejamento
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export default function EventosPage() {
  const qc = useQueryClient();
  const seducInputRef = useRef<HTMLInputElement>(null);
  const [seducRollbackConfirm, setSeducRollbackConfirm] = useState(false);

  const [search, setSearch] = useState("");
  const [statusFiltro, setStatusFiltro] = useState("");
  const [modalidadeFiltro, setModalidadeFiltro] = useState("");
  const [turnoFiltro, setTurnoFiltro] = useState("");
  const [coordenadorFiltro, setCoordenadorFiltro] = useState("");
  const [anoFiltro, setAnoFiltro] = useState("");
  const [semestreFiltro, setSemestreFiltro] = useState("");
  const [eventoSelecionado, setEventoSelecionado] = useState<Evento | null>(null);
  const [abaAtiva, setAbaAtiva] = useState<"cronograma" | "ucs" | "regencia">("cronograma");
  const [aulaEditando, setAulaEditando] = useState<AulaRow | null>(null);
  const [gerarAberto, setGerarAberto] = useState(false);
  const [reverterConfirm, setReverterConfirm] = useState(false);
  const [ofertaPickerAberto, setOfertaPickerAberto] = useState(false);
  const [ucsSemProfAberta, setUcsSemProfAberta] = useState(false);
  const [ucsOrdenadas, setUcsOrdenadas] = useState<UCItem[]>([]);
  const [modoSuperior, setModoSuperior] = useState(false);
  const [cliparSemestre, setCliparSemestre] = useState(false);
  const [moduloSelecionado, setModuloSelecionado] = useState<string | null>(null);
  const [moduloDataInicio, setModuloDataInicio] = useState<string>("");
  const [ucFormAberto, setUcFormAberto] = useState(false);
  const [ucForm, setUcForm] = useState({ nome: "", carga_horaria: "" });
  const [limparAberto, setLimparAberto] = useState(false);
  const [deslocar, setDeslocar] = useState<null | { ucId?: number | null; data?: string; aula?: AulaPartida }>(null);
  const podeDeslocar = ["admin", "coordenador"].includes(getCurrentUser()?.perfil ?? "");
  const [excluirEventoConfirm, setExcluirEventoConfirm] = useState(false);
  const [transferirAberto, setTransferirAberto] = useState(false);
  const [confirmSenha, setConfirmSenha] = useState<{ aberto: boolean; titulo: string; descricao?: string; callback: () => void }>({ aberto: false, titulo: "", callback: () => {} });
  function abrirConfirmSenha(titulo: string, callback: () => void, descricao?: string) {
    setConfirmSenha({ aberto: true, titulo, descricao, callback });
  }
  const [transferirBusca, setTransferirBusca] = useState("");
  const [transferirDestinoId, setTransferirDestinoId] = useState<number | null>(null);
  const [codigoVincular, setCodigoVincular] = useState("");
  const [cursosEncontrados, setCursosEncontrados] = useState<any[]>([]);
  const [ofertaBuscada, setOfertaBuscada] = useState<{id: number; codigo: string; nome: string} | null>(null);
  const [agendaEditando, setAgendaEditando] = useState(false);
  const [agendaForm, setAgendaForm] = useState({ data_inicio: "", data_fim: "", horario_inicio: "", horario_fim: "", dias_semana: [] as number[] });
  const [sabadosEad, setSabadosEad] = useState<Record<string, { ativo: boolean; h_inicio: string; h_fim: string }>>({});
  const [sabadosFic, setSabadosFic] = useState<Record<string, boolean>>({});
  const [posDataPrimeiro, setPosDataPrimeiro] = useState("");
  const [modoDistribuido, setModoDistribuido] = useState(false);
  const [grupoFiltro, setGrupoFiltro] = useState<GrupoModalidade | null>(null);

  // ── Calendário state ────────────────────────────────────────────────────────
  const _hoje = new Date();
  const [mesCal, setMesCal] = useState(_hoje.getMonth() + 1);
  const [anoCal, setAnoCal] = useState(_hoje.getFullYear());
  const [diaSel, setDiaSel] = useState<string | null>(null);
  const [aulaManualData, setAulaManualData] = useState<string | null>(null);

  // ── Queries ────────────────────────────────────────────────────────────────

  const { data: eventos = [], isLoading } = useQuery({
    queryKey: ["eventos", statusFiltro],
    queryFn: () => eventosApi.listar(statusFiltro ? { status: statusFiltro } : undefined),
  });

  // Link direto (ex.: vindo do Dashboard): /eventos?evento=123 abre o evento
  const eventoDoLink = useRef<number | null>(null);
  useEffect(() => {
    const id = Number(new URLSearchParams(window.location.search).get("evento"));
    if (id) eventoDoLink.current = id;
  }, []);
  useEffect(() => {
    const id = eventoDoLink.current;
    if (!id || eventos.length === 0) return;
    const ev = (eventos as Evento[]).find(e => e.id === id);
    if (ev) {
      eventoDoLink.current = null;
      setEventoSelecionado(ev);
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, [eventos]);

  const { data: cronograma = [], isLoading: loadingCronograma } = useQuery({
    queryKey: ["cronograma", eventoSelecionado?.id],
    queryFn: () => planejamentoApi.cronograma({ evento_id: eventoSelecionado!.id, limit: 1000 }),
    enabled: !!eventoSelecionado && (abaAtiva === "cronograma" || limparAberto || !!deslocar),
  });

  const { data: snapshotInfo } = useQuery({
    queryKey: ["planejamento-snapshot", eventoSelecionado?.id],
    queryFn: () => planejamentoApi.getSnapshot(eventoSelecionado!.id),
    enabled: !!eventoSelecionado && abaAtiva === "ucs",
    staleTime: 30_000,
  });

  const {
    data: rawModulos = [],
    isSuccess: modulosOk,
    isError: modulosErr,
  } = useQuery({
    queryKey: ["evento-modulos", eventoSelecionado?.id],
    queryFn: () => planejamentoApi.modulos(eventoSelecionado!.id),
    enabled: !!eventoSelecionado && abaAtiva === "ucs",
    staleTime: 60_000,
    retry: 0,  // falha rápida — não deixa o spinner girando
  });
  const modList = rawModulos as string[];
  // Resolvido = sucesso OU erro (qualquer resposta, mesmo negativa)
  const modulosResolvido = modulosOk || modulosErr;

  const { isLoading: loadingUcs } = useQuery({
    queryKey: ["evento-ucs", eventoSelecionado?.id, moduloSelecionado],
    queryFn: async () => {
      const lista: UCItem[] = await planejamentoApi.ucs(
        eventoSelecionado!.id,
        moduloSelecionado ?? undefined
      );
      // Modalidade 31 (Habilitação Técnica): UCs EaD já entram como "não agendar"
      const mod31 = [eventoSelecionado!.tipo_modalidade, eventoSelecionado!.tipo_curso]
        .some((t) => (t || "").trim().startsWith("31"));
      const ehEad = (t?: string) => /EAD|DIST[AÂ]NCIA/i.test(t || "");
      setUcsOrdenadas(mod31 ? lista.map((u) => (ehEad(u.tipo) ? { ...u, nao_agendar: true } : u)) : lista);
      return lista;
    },
    // Dispara quando: módulo selecionado, OU confirmado que não há módulos
    enabled: !!eventoSelecionado && abaAtiva === "ucs" && (
      moduloSelecionado !== null ||
      (modulosResolvido && modList.length === 0)
    ),
  });

  const { data: regencias = [], isLoading: loadingRegencia } = useQuery({
    queryKey: ["regencia-projetada", eventoSelecionado?.id],
    queryFn: () => planejamentoApi.regenciaProjetada({
      evento_id: eventoSelecionado?.id,
      data_inicio: eventoSelecionado?.data_inicio,
      data_fim: eventoSelecionado?.data_fim,
    }),
    enabled: abaAtiva === "regencia",
  });

  const { data: ofertaDetalhes } = useQuery({
    queryKey: ["oferta-detalhes", eventoSelecionado?.oferta_id],
    queryFn: () => ofertasApi.obter(eventoSelecionado!.oferta_id!),
    enabled: !!eventoSelecionado?.oferta_id && abaAtiva === "ucs",
    staleTime: 300_000,
  });

  // ── Efeitos de modalidade ──────────────────────────────────────────────────

  useEffect(() => {
    if (!eventoSelecionado) return;
    const grupo = grupoDoEvento(eventoSelecionado);
    setModoSuperior(grupo === "superior");
    setModoDistribuido(false);
    setSabadosEad({});
    setSabadosFic({});
    setPosDataPrimeiro("");
  }, [eventoSelecionado?.id]);

  // ── Mutations ──────────────────────────────────────────────────────────────

  const buscarCurso = useMutation({
    mutationFn: (busca: string) => {
      const trimmed = busca.trim();
      // Número puro = código da pasta (match exato); texto = busca parcial por nome
      const isNumerico = /^\d+$/.test(trimmed);
      return isNumerico
        ? cursosApi.listar(undefined, undefined, trimmed)
        : cursosApi.listar(undefined, trimmed);
    },
    onSuccess: (lista: any[]) => {
      setCursosEncontrados(lista);
      setOfertaBuscada(lista.length === 1 ? lista[0] : null);
    },
    onError: () => toast.error("Erro ao buscar curso"),
  });

  const vincularCurso = useMutation({
    mutationFn: () =>
      eventosApi.atualizar(eventoSelecionado!.id, { curso_id: ofertaBuscada!.id }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["evento-modulos", eventoSelecionado!.id] });
      qc.invalidateQueries({ queryKey: ["evento-ucs", eventoSelecionado!.id, moduloSelecionado] });
      qc.invalidateQueries({ queryKey: ["eventos"] });
      setOfertaBuscada(null);
      setCursosEncontrados([]);
      setCodigoVincular("");
      toast.success("Curso vinculado! Selecione o módulo para planejar.");
    },
    onError: () => toast.error("Erro ao vincular curso"),
  });

  const adicionarUcAvulsa = useMutation({
    mutationFn: (dados: { nome: string; carga_horaria: number }) =>
      planejamentoApi.criarUcAvulsa(eventoSelecionado!.id, dados),
    onSuccess: (uc: any) => {
      const novaUc: UCItem = {
        id: uc.id,
        codigo_uc: uc.codigo_uc,
        nome: uc.nome,
        carga_horaria: uc.carga_horaria,
        modulo_etapa: uc.modulo_etapa ?? null,
        sequencia: null,
        tipo: "Presencial",
      };
      setUcsOrdenadas((prev) => [...prev, novaUc]);
      setUcForm({ nome: "", carga_horaria: "" });
      setUcFormAberto(false);
      toast.success(uc.criada ? "UC criada e adicionada." : "UC já existia — adicionada à lista.");
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || "Erro ao criar UC"),
  });

  const importarSeduc = useMutation({
    mutationFn: (file: File) => importacaoApi.importarSeduc(file),
    onSuccess: (res: any) => {
      toast.success(res.mensagem || `Banco de Dados: ${res.criadas} criadas, ${res.atualizadas} atualizadas.`);
      if (res.erros?.length) {
        res.erros.slice(0, 3).forEach((e: string) => toast.error(e, { duration: 8000 }));
      }
      qc.invalidateQueries({ queryKey: ["cronograma"] });
      qc.invalidateQueries({ queryKey: ["cronograma-global"] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || "Erro ao importar Banco de Dados"),
  });

  const reverterSeduc = useMutation({
    mutationFn: () => importacaoApi.reverterSeduc(),
    onSuccess: (res: any) => {
      setSeducRollbackConfirm(false);
      toast.success(res.mensagem || `${res.deletadas} aulas do Banco de Dados removidas.`);
      qc.invalidateQueries({ queryKey: ["cronograma"] });
      qc.invalidateQueries({ queryKey: ["cronograma-global"] });
    },
    onError: (err: any) => {
      setSeducRollbackConfirm(false);
      toast.error(err?.response?.data?.detail || "Erro ao desfazer importação SEDUC");
    },
  });

  const alterarStatus = useMutation({
    mutationFn: (novoStatus: string) =>
      eventosApi.atualizar(eventoSelecionado!.id, { status: novoStatus }),
    onSuccess: (updated: any) => {
      setEventoSelecionado((prev) => prev ? { ...prev, ...updated } : prev);
      qc.invalidateQueries({ queryKey: ["eventos"] });
      toast.success("Status atualizado.");
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || "Erro ao atualizar status"),
  });

  const salvarAgenda = useMutation({
    mutationFn: () => eventosApi.atualizar(eventoSelecionado!.id, {
      data_inicio: agendaForm.data_inicio || undefined,
      data_fim: agendaForm.data_fim || undefined,
      horario_inicio: agendaForm.horario_inicio || undefined,
      horario_fim: agendaForm.horario_fim || undefined,
      dias_semana: agendaForm.dias_semana.length > 0 ? agendaForm.dias_semana : undefined,
    }),
    onSuccess: async (updated: any) => {
      const inicioAntes = eventoSelecionado?.data_inicio;
      setEventoSelecionado((prev) => prev ? { ...prev, ...updated } : prev);
      setAgendaEditando(false);
      qc.invalidateQueries({ queryKey: ["eventos"] });
      toast.success("Configuração de agendamento salva.");
      // Mudou o início e já há aulas gravadas: oferece deslocar o planejamento junto
      if (podeDeslocar && agendaForm.data_inicio && agendaForm.data_inicio !== inicioAntes) {
        try {
          const aulas = await planejamentoApi.cronograma({ evento_id: eventoSelecionado!.id, limit: 1 });
          if ((aulas as any[]).length > 0 &&
              confirm(`O evento já tem aulas planejadas. Deslocar o planejamento para começar em ${agendaForm.data_inicio.split("-").reverse().join("/")}?`)) {
            setDeslocar({ data: agendaForm.data_inicio });
          }
        } catch { /* sem cronograma: nada a deslocar */ }
      }
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || "Erro ao salvar configuração"),
  });

  const apagarPlanejamentoMut = useMutation({
    mutationFn: ({ ucId }: { ucId?: number }) =>
      planejamentoApi.apagarPlanejamento(eventoSelecionado!.id, ucId),
    onSuccess: (res: any) => {
      toast.success(`${res.removidas} aula(s) removida(s) com sucesso.`);
      setLimparAberto(false);
      qc.invalidateQueries({ queryKey: ["cronograma", eventoSelecionado?.id] });
      qc.invalidateQueries({ queryKey: ["regencia-projetada", eventoSelecionado?.id] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || "Erro ao remover aulas"),
  });

  const reverterPlanejamento = useMutation({
    mutationFn: () => planejamentoApi.reverter(eventoSelecionado!.id),
    onSuccess: (res: any) => {
      setReverterConfirm(false);
      toast.success(`Planejamento revertido. ${res.aulas_restauradas} aula(s) restaurada(s).`);
      qc.invalidateQueries({ queryKey: ["cronograma", eventoSelecionado?.id] });
      qc.invalidateQueries({ queryKey: ["planejamento-snapshot", eventoSelecionado?.id] });
      qc.invalidateQueries({ queryKey: ["regencia-projetada", eventoSelecionado?.id] });
    },
    onError: (err: any) => {
      setReverterConfirm(false);
      toast.error(err?.response?.data?.detail || "Erro ao reverter planejamento");
    },
  });

  const excluirEventoMut = useMutation({
    mutationFn: () => eventosApi.deletar(eventoSelecionado!.id),
    onSuccess: () => {
      toast.success("Evento excluído com sucesso.");
      setEventoSelecionado(null);
      setLimparAberto(false);
      setExcluirEventoConfirm(false);
      qc.invalidateQueries({ queryKey: ["eventos"] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || "Erro ao excluir evento"),
  });

  const transferirAulasMut = useMutation({
    mutationFn: () => planejamentoApi.transferirAulas(eventoSelecionado!.id, transferirDestinoId!),
    onSuccess: (res: any) => {
      toast.success(`${res.aulas_movidas} aula(s) movida(s) para ${res.destino_nome}. Evento de origem excluído.`);
      setEventoSelecionado(null);
      setLimparAberto(false);
      setTransferirAberto(false);
      setTransferirBusca("");
      setTransferirDestinoId(null);
      qc.invalidateQueries({ queryKey: ["eventos"] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || "Erro ao transferir aulas"),
  });

  // ── Handlers ───────────────────────────────────────────────────────────────

  function handleSeducUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) importarSeduc.mutate(file);
    e.target.value = "";
  }

  function handleRollbackSeduc() {
    if (!seducRollbackConfirm) {
      setSeducRollbackConfirm(true);
      return;
    }
    reverterSeduc.mutate();
  }

  function moverUc(idx: number, direcao: "up" | "down") {
    setUcsOrdenadas((prev) => {
      const arr = [...prev];
      const troca = direcao === "up" ? idx - 1 : idx + 1;
      if (troca < 0 || troca >= arr.length) return prev;
      [arr[idx], arr[troca]] = [arr[troca], arr[idx]];
      return arr;
    });
  }

  function setPreferidoUc(ucId: number, professorId: number | undefined) {
    setUcsOrdenadas((prev) =>
      prev.map((u) => (u.id === ucId ? { ...u, professor_preferido_id: professorId } : u))
    );
  }

  function setNaoAgendarUc(ucId: number, valor: boolean) {
    setUcsOrdenadas((prev) =>
      prev.map((u) => (u.id === ucId ? { ...u, nao_agendar: valor } : u))
    );
  }

  function setDiasSemanaUc(ucId: number, dias: number[]) {
    setUcsOrdenadas((prev) =>
      prev.map((u) => (u.id === ucId ? { ...u, dias_semana: dias } : u))
    );
  }

  function handleEventoCriado(ev: Evento) {
    qc.invalidateQueries({ queryKey: ["eventos"] });
    setOfertaPickerAberto(false);
    setEventoSelecionado(ev);
    setAbaAtiva("ucs");
  }

  const ucsDoCronograma = useMemo(() => {
    const visto = new Map<number, string>();
    for (const a of cronograma as AulaRow[]) {
      if (a.unidade_curricular_id && a.uc_nome && !visto.has(a.unidade_curricular_id)) {
        visto.set(a.unidade_curricular_id, a.uc_nome);
      }
    }
    return Array.from(visto.entries()).map(([id, nome]) => ({ id, nome }));
  }, [cronograma]);

  // Início de cada UC (aulas não canceladas) — para "Alterar data de início"
  const ucsInicio = useMemo(() => {
    const m = new Map<number, { id: number; nome: string; inicio: string }>();
    for (const a of cronograma as AulaRow[]) {
      if (!a.unidade_curricular_id || !a.data || ["Cancelada", "Remarcada", "Substituída"].includes(a.status)) continue;
      const atual = m.get(a.unidade_curricular_id);
      if (!atual || a.data < atual.inicio) m.set(a.unidade_curricular_id, { id: a.unidade_curricular_id, nome: a.uc_nome ?? "UC", inicio: a.data });
    }
    return Array.from(m.values()).sort((x, y) => x.inicio.localeCompare(y.inicio));
  }, [cronograma]);

  function handleApagarTudo() {
    abrirConfirmSenha(
      `Remover TODAS as aulas de "${eventoSelecionado?.nome_turma}"?`,
      () => apagarPlanejamentoMut.mutate({})
    );
  }

  function handleApagarUc(ucId: number, ucNome: string) {
    abrirConfirmSenha(
      `Remover aulas de "${ucNome}"?`,
      () => apagarPlanejamentoMut.mutate({ ucId }),
      `Evento: ${eventoSelecionado?.nome_turma}`
    );
  }

  const statusCounts = useMemo(() => {
    const c = { Ativo: 0, Planejado: 0, "Concluído": 0, Cancelado: 0, total: 0 };
    for (const e of (eventos as Evento[])) {
      c.total++;
      if (e.status in c) c[e.status as keyof typeof c]++;
    }
    return c;
  }, [eventos]);

  const contagemPorGrupo = useMemo(() => {
    const c: Partial<Record<GrupoModalidade, number>> = {};
    for (const e of (eventos as Evento[])) {
      const g = grupoDoEvento(e);
      c[g] = (c[g] ?? 0) + 1;
    }
    return c;
  }, [eventos]);

  // Ativos e Planejados vêm primeiro; Concluídos e Cancelados ficam no fim.
  // Dentro de cada grupo a ordem original da API é preservada (sem reordenar por nome).
  const STATUS_GROUP: Record<string, number> = { Planejado: 0, Ativo: 0, "Concluído": 1, Cancelado: 1 };

  const modalidades = useMemo(() =>
    [...new Set((eventos as Evento[]).map((e) => e.modalidade).filter(Boolean))].sort()
  , [eventos]);

  const turnos = useMemo(() =>
    [...new Set((eventos as Evento[]).map((e) => e.turno).filter(Boolean) as string[])].sort()
  , [eventos]);

  const coordenadores = useMemo(() =>
    [...new Set((eventos as Evento[]).map((e) => e.coordenador).filter(Boolean) as string[])].sort()
  , [eventos]);

  const anosDisponiveis = useMemo(() => {
    const anos = new Set<string>();
    for (const e of (eventos as Evento[])) {
      if (e.data_inicio) anos.add(String(new Date(e.data_inicio).getFullYear()));
    }
    return [...anos].sort((a, b) => Number(b) - Number(a)); // mais recente primeiro
  }, [eventos]);

  const filtrados = useMemo(() => {
    const q = search.toLowerCase();
    return (eventos as Evento[])
      .filter((e) => {
        const matchSearch = !q || [
          e.nome_turma, e.disciplina, e.nome_curso ?? "",
        ].some((s) => s.toLowerCase().includes(q));
        const matchStatus = !statusFiltro || e.status === statusFiltro;
        const matchModalidade = !modalidadeFiltro || e.modalidade === modalidadeFiltro;
        const matchTurno = !turnoFiltro || e.turno === turnoFiltro;
        const matchCoordenador = !coordenadorFiltro
          || (coordenadorFiltro === "__sem__" ? !e.coordenador : e.coordenador === coordenadorFiltro);
        const matchGrupo = !grupoFiltro || grupoDoEvento(e) === grupoFiltro;
        let matchAno = true;
        let matchSemestre = true;
        if ((anoFiltro || semestreFiltro) && e.data_inicio) {
          const d = new Date(e.data_inicio);
          const ano = d.getFullYear();
          const mes = d.getMonth() + 1; // 1-12
          if (anoFiltro) matchAno = String(ano) === anoFiltro;
          if (semestreFiltro === "1") matchSemestre = mes >= 1 && mes <= 6;
          if (semestreFiltro === "2") matchSemestre = mes >= 7 && mes <= 12;
        }
        return matchSearch && matchStatus && matchModalidade && matchTurno && matchCoordenador && matchGrupo && matchAno && matchSemestre;
      })
      .sort((a, b) => {
        const ga = STATUS_GROUP[a.status] ?? 0;
        const gb = STATUS_GROUP[b.status] ?? 0;
        return ga - gb;
      });
  }, [eventos, search, statusFiltro, modalidadeFiltro, turnoFiltro, coordenadorFiltro, grupoFiltro, anoFiltro, semestreFiltro]);

  const ucsParaPlanejar: UCParaPlanejar[] = useMemo(() => {
    if (!modoSuperior) {
      return ucsOrdenadas.map((u, i) => ({
        uc_id: u.id,
        uc_nome: u.nome,
        carga_horaria: u.carga_horaria,
        ordem: i + 1,
        professor_preferido_id: u.professor_preferido_id,
        data_inicio: i === 0 && moduloDataInicio ? moduloDataInicio : undefined,
        nao_agendar: u.nao_agendar ?? false,
        dias_semana: u.dias_semana && u.dias_semana.length > 0 ? u.dias_semana : undefined,
      }));
    }

    // Modo Ensino Superior: cada UC precisa de exatamente 1 dia fixo por semana.
    // UCs com dia já escolhido pelo usuário são respeitadas.
    // UCs sem dia recebem auto-atribuição: primeiro dias ainda livres, depois repete.
    const diasEvento: number[] = eventoSelecionado?.dias_semana ?? [];
    const diasManual = new Set(ucsOrdenadas.flatMap((u) => (u.dias_semana ?? [])));
    const diasLivres = diasEvento.filter((d) => !diasManual.has(d));

    // Conta UCs que precisam de dia automático (ativas, sem dia manual)
    const nAuto = ucsOrdenadas.filter((u) => !u.nao_agendar && !(u.dias_semana?.length)).length;

    // Pool base: dias livres do evento (ou todos se todos estiverem ocupados manualmente)
    const poolAuto: number[] = diasLivres.length > 0 ? [...diasLivres] : [...diasEvento];

    // Se há mais UCs do que dias únicos disponíveis, estende com Sex (4) e Sáb (5)
    // para que cada UC receba um dia exclusivo e não cause conflito em datas_ocupadas.
    if (nAuto > poolAuto.length) {
      for (const d of [4, 5] as const) {
        if (!poolAuto.includes(d) && !diasManual.has(d)) poolAuto.push(d);
        if (poolAuto.length >= nAuto) break;
      }
    }

    let autoIdx = 0;
    return ucsOrdenadas.map((u, i) => {
      let diasUc: number[] | undefined =
        u.dias_semana && u.dias_semana.length > 0 ? u.dias_semana : undefined;
      if (!u.nao_agendar && !diasUc && poolAuto.length > 0) {
        diasUc = [poolAuto[autoIdx % poolAuto.length]];
        autoIdx++;
      }
      return {
        uc_id: u.id,
        uc_nome: u.nome,
        carga_horaria: u.carga_horaria,
        ordem: i + 1,
        professor_preferido_id: u.professor_preferido_id,
        // Em modoSuperior cada UC tem seu dia fixo; todas começam no início do módulo (ex.: 2º semestre)
        data_inicio: moduloDataInicio || undefined,
        nao_agendar: u.nao_agendar ?? false,
        dias_semana: diasUc,
      };
    });
  }, [ucsOrdenadas, modoSuperior, eventoSelecionado?.dias_semana, moduloDataInicio]);

  const abas = [
    { id: "cronograma", label: "Cronograma" },
    { id: "ucs",        label: "UCs & Professores" },
    { id: "regencia",   label: "Regência" },
  ] as const;

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <>
      <div className="flex flex-col h-full">
        <PageHeader title="Planejamento" description="Cronogramas e alocação de professores">
          <div className="flex gap-2 flex-wrap">
            <LimparBdButton
              tipo="aulas"
              label="Limpar Aulas"
              onLimpou={() => qc.invalidateQueries({ queryKey: ["cronograma"] })}
            />
            <LimparBdButton
              tipo="planejamento"
              label="Limpar Planejamento"
              onLimpou={() => {
                qc.invalidateQueries({ queryKey: ["cronograma"] });
                qc.invalidateQueries({ queryKey: ["eventos"] });
                setEventoSelecionado(null);
              }}
            />
            <button
              onClick={downloadModeloBancoDados}
              className="btn-secondary flex items-center gap-1.5 text-sm"
              title="Baixar modelo de planilha para importação"
            >
              <Download className="h-4 w-4" />
              Baixar Modelo BD
            </button>
            <button
              onClick={() => seducInputRef.current?.click()}
              disabled={importarSeduc.isPending}
              className="btn-secondary flex items-center gap-1.5 text-sm"
              title="Importar planilha Banco de Dados"
            >
              {importarSeduc.isPending
                ? <Loader2 className="h-4 w-4 animate-spin" />
                : <Upload className="h-4 w-4" />}
              Importar Banco de Dados
            </button>
            {seducRollbackConfirm ? (
              <div className="flex items-center gap-1">
                <span className="text-xs text-red-600 font-medium">Confirmar rollback BD?</span>
                <button
                  onClick={handleRollbackSeduc}
                  disabled={reverterSeduc.isPending}
                  className="text-xs bg-red-600 hover:bg-red-700 text-white px-2 py-1 rounded flex items-center gap-1"
                >
                  {reverterSeduc.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                  Sim, excluir
                </button>
                <button onClick={() => setSeducRollbackConfirm(false)} className="text-xs text-gray-500 underline">
                  Cancelar
                </button>
              </div>
            ) : (
              <button
                onClick={handleRollbackSeduc}
                disabled={reverterSeduc.isPending}
                className="btn-secondary flex items-center gap-1.5 text-sm border-red-200 text-red-600 hover:bg-red-50"
                title="Remove todas as aulas importadas via Banco de Dados"
              >
                <Trash2 className="h-4 w-4" />
                Desfazer BD
              </button>
            )}
            <Link
              href="/remanejamento"
              className="btn-secondary flex items-center gap-1.5"
              title="Simula a reorganização das atividades futuras, com relatório antes/depois, dupla confirmação por senha e ponto de restauração"
            >
              <BarChart3 className="h-4 w-4" />
              Otimizar Regência
            </Link>
            <button
              onClick={() => setUcsSemProfAberta(true)}
              className="btn-secondary flex items-center gap-1.5"
              title="Lista as UCs com aulas futuras sem professor e quem tem a UC cadastrada"
            >
              <UserSearch className="h-4 w-4" />
              UCs sem Professor
            </button>
            <button onClick={() => setOfertaPickerAberto(true)} className="btn-primary flex items-center gap-1.5">
              <Plus className="h-4 w-4" />
              Adicionar Oferta SENAI
            </button>
          </div>
        </PageHeader>

        <input ref={seducInputRef} type="file" accept=".xlsx,.xls" onChange={handleSeducUpload} className="hidden" />

        {/* ── Sub-janelas por modalidade ──────────────────────────────────── */}
        {!isLoading && statusCounts.total > 0 && (
          <div className="grid grid-cols-6 gap-3 mt-4">
            {(["fic", "tecnico", "ead", "seduc", "superior", "pos"] as GrupoModalidade[]).map((grupo) => {
              const badge = GRUPO_BADGE[grupo];
              const count = contagemPorGrupo[grupo] ?? 0;
              const ativo = grupoFiltro === grupo;
              const pct = statusCounts.total > 0 ? Math.round((count / statusCounts.total) * 100) : 0;
              const eventosDoGrupo = (eventos as Evento[])
                .filter((e) => grupoDoEvento(e) === grupo)
                .slice(0, 5);
              return (
                <button
                  key={grupo}
                  onClick={() => setGrupoFiltro(ativo ? null : grupo)}
                  className={cn(
                    "rounded-xl border p-3 text-left transition-all flex flex-col gap-2",
                    badge.cls,
                    ativo ? "ring-2 ring-offset-1 shadow-md" : "hover:shadow-sm opacity-80 hover:opacity-100",
                    count === 0 && "opacity-40 cursor-default"
                  )}
                  disabled={count === 0}
                >
                  <div className="flex items-start justify-between gap-1">
                    <div>
                      <p className="text-2xl font-bold leading-none">{count}</p>
                      <p className="text-[11px] font-semibold mt-1">{badge.label}</p>
                    </div>
                    {ativo && <span className="text-[9px] font-bold uppercase tracking-wide border rounded px-1 py-0.5 opacity-70">Ativo</span>}
                  </div>
                  <div className="h-1 rounded-full bg-black/10 overflow-hidden">
                    <div className="h-full rounded-full bg-current opacity-40 transition-all" style={{ width: `${pct}%` }} />
                  </div>
                  {eventosDoGrupo.length > 0 && (
                    <div className="space-y-0.5 w-full">
                      {eventosDoGrupo.map((e) => (
                        <p key={e.id} className="text-[9px] leading-tight truncate opacity-70">
                          {e.nome_curso || e.nome_turma}
                        </p>
                      ))}
                      {(contagemPorGrupo[grupo] ?? 0) > 5 && (
                        <p className="text-[9px] opacity-50">+{(contagemPorGrupo[grupo] ?? 0) - 5} mais</p>
                      )}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}

        <div className="flex flex-1 min-h-0 gap-4 mt-4">
          {/* ── Left: Event List ─────────────────────────────────────────── */}
          <div className="w-80 shrink-0 flex flex-col gap-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
              <input
                className="input w-full pl-9 pr-8 text-sm"
                placeholder="Buscar evento, turma ou curso..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {search && (
                <button
                  onClick={() => setSearch("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {anosDisponiveis.length > 0 && (
              <select
                className="input w-full text-sm"
                value={anoFiltro}
                onChange={(e) => setAnoFiltro(e.target.value)}
              >
                <option value="">Todos os anos</option>
                {anosDisponiveis.map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
            )}
            <select
              className="input w-full text-sm"
              value={semestreFiltro}
              onChange={(e) => setSemestreFiltro(e.target.value)}
            >
              <option value="">Ambos os semestres</option>
              <option value="1">1º Semestre</option>
              <option value="2">2º Semestre</option>
            </select>
            <select
              className="input w-full text-sm"
              value={statusFiltro}
              onChange={(e) => setStatusFiltro(e.target.value)}
            >
              <option value="">Todos os status</option>
              {["Planejado", "Ativo", "Concluído", "Cancelado"].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            {modalidades.length > 0 && (
              <select
                className="input w-full text-sm"
                value={modalidadeFiltro}
                onChange={(e) => setModalidadeFiltro(e.target.value)}
              >
                <option value="">Todas as modalidades</option>
                {modalidades.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            )}
            {turnos.length > 0 && (
              <select
                className="input w-full text-sm"
                value={turnoFiltro}
                onChange={(e) => setTurnoFiltro(e.target.value)}
              >
                <option value="">Todos os turnos</option>
                {turnos.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            )}
            {coordenadores.length > 0 && (
              <select
                className="input w-full text-sm"
                value={coordenadorFiltro}
                onChange={(e) => setCoordenadorFiltro(e.target.value)}
              >
                <option value="">Todos os coordenadores</option>
                <option value="__sem__">Sem coordenador</option>
                {coordenadores.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            )}
            {(search || statusFiltro || modalidadeFiltro || turnoFiltro || coordenadorFiltro || grupoFiltro || anoFiltro || semestreFiltro) && (
              <button
                onClick={() => { setSearch(""); setStatusFiltro(""); setModalidadeFiltro(""); setTurnoFiltro(""); setCoordenadorFiltro(""); setGrupoFiltro(null); setAnoFiltro(""); setSemestreFiltro(""); }}
                className="text-xs text-blue-600 hover:text-blue-800 text-left"
              >
                Limpar filtros
              </button>
            )}
            {grupoFiltro && (
              <div className={cn("text-[11px] font-medium px-2 py-1 rounded border", GRUPO_BADGE[grupoFiltro].cls)}>
                Filtrando: {GRUPO_BADGE[grupoFiltro].label}
              </div>
            )}

            <div className="flex-1 overflow-y-auto space-y-2 pr-1">
              {isLoading ? (
                <div className="text-center py-8 text-gray-400 text-sm">Carregando...</div>
              ) : filtrados.length === 0 ? (
                <div className="text-center py-8 text-gray-400 text-sm">
                  Nenhuma turma encontrada.
                  <button
                    onClick={() => setOfertaPickerAberto(true)}
                    className="block mx-auto mt-3 text-blue-600 text-xs underline"
                  >
                    Adicionar evento SENAI
                  </button>
                </div>
              ) : (
                filtrados.map((ev) => (
                  <EventoCard
                    key={ev.id}
                    ev={ev}
                    selecionado={eventoSelecionado?.id === ev.id}
                    onClick={() => {
                      setEventoSelecionado(ev);
                      setAbaAtiva("cronograma");
                      setUcsOrdenadas([]);
                      setModuloSelecionado(null);
                      setModuloDataInicio("");
                      setDiaSel(null);
                      setCodigoVincular("");
                      setOfertaBuscada(null);
                      setCursosEncontrados([]);
                    }}
                  />
                ))
              )}
            </div>
          </div>

          {/* ── Right: Detail Panel ──────────────────────────────────────── */}
          <div className="flex-1 min-w-0 flex flex-col card overflow-hidden">
            {!eventoSelecionado ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-3 text-gray-400">
                <p className="text-sm">Selecione uma turma para visualizar o planejamento.</p>
                <button
                  onClick={() => setOfertaPickerAberto(true)}
                  className="btn-primary flex items-center gap-1.5 text-sm"
                >
                  <Plus className="h-4 w-4" />
                  Adicionar Oferta SENAI
                </button>
              </div>
            ) : (
              <>
                {/* Panel header */}
                <div className="px-5 py-3 border-b shrink-0 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[10px] font-mono text-blue-700 font-semibold leading-none mb-0.5">{eventoSelecionado.nome_turma}</p>
                    <p className="font-semibold text-gray-900 truncate">
                      {eventoSelecionado.nome_curso || eventoSelecionado.disciplina || eventoSelecionado.nome_turma}
                    </p>
                    <div className="flex items-center gap-2 mt-1">
                      <p className="text-xs text-gray-500">
                        {formatDate(eventoSelecionado.data_inicio)} – {formatDate(eventoSelecionado.data_fim)}
                      </p>
                      <StatusBadge status={eventoSelecionado.status} />
                      <select
                        className="text-[10px] border rounded px-1 py-0.5 text-gray-600 bg-white cursor-pointer"
                        value={eventoSelecionado.status}
                        onChange={(e) => alterarStatus.mutate(e.target.value)}
                        disabled={alterarStatus.isPending}
                        title="Alterar status do evento"
                      >
                        {["Planejado","Ativo","Concluído","Cancelado"].map((s) => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="relative shrink-0 flex items-center gap-2">
                  {podeDeslocar && (
                    <button
                      onClick={() => setDeslocar({})}
                      className="flex items-center gap-1 text-xs text-gray-600 hover:text-gray-800 font-medium border border-gray-200 hover:border-gray-300 rounded px-2 py-1 bg-white hover:bg-gray-50 transition-colors"
                      title="Deslocar o planejamento gravado para uma nova data de início (evento inteiro ou uma UC e as seguintes)"
                    >
                      <CalendarClock className="h-3 w-3" /> Alterar início
                    </button>
                  )}
                    <button
                      onClick={() => { setLimparAberto((v) => !v); setExcluirEventoConfirm(false); setTransferirAberto(false); setTransferirBusca(""); setTransferirDestinoId(null); }}
                      disabled={apagarPlanejamentoMut.isPending}
                      className="flex items-center gap-1 text-xs text-red-500 hover:text-red-700 font-medium border border-red-200 hover:border-red-300 rounded px-2 py-1 bg-red-50 hover:bg-red-100 transition-colors disabled:opacity-50"
                    >
                      {apagarPlanejamentoMut.isPending
                        ? <Loader2 className="h-3 w-3 animate-spin" />
                        : <Trash2 className="h-3 w-3" />}
                      Limpar
                    </button>
                    {limparAberto && (
                      <div className="absolute right-0 top-full mt-1 bg-white border rounded-lg shadow-lg z-20 min-w-[240px] py-1">
                        <button
                          onClick={handleApagarTudo}
                          className="w-full text-left px-4 py-2.5 text-sm text-red-600 hover:bg-red-50 font-medium"
                        >
                          Apagar todo o planejamento
                        </button>
                        {ucsDoCronograma.length > 0 && (
                          <>
                            <div className="border-t my-1" />
                            <p className="px-4 py-1.5 text-[11px] text-gray-400 font-semibold uppercase tracking-wide">
                              Apagar por UC:
                            </p>
                            {ucsDoCronograma.map((uc) => (
                              <button
                                key={uc.id}
                                onClick={() => handleApagarUc(uc.id, uc.nome)}
                                className="w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 truncate"
                              >
                                {uc.nome}
                              </button>
                            ))}
                          </>
                        )}
                        <div className="border-t mt-1 pt-1">
                          {/* Mover aulas para outro evento */}
                          {!transferirAberto ? (
                            <button
                              onClick={() => { setTransferirAberto(true); setExcluirEventoConfirm(false); }}
                              className="w-full text-left px-4 py-2.5 text-sm text-blue-700 hover:bg-blue-50 font-medium flex items-center gap-2"
                            >
                              <ArrowRightLeft className="h-3.5 w-3.5" />
                              Mover aulas para outro evento
                            </button>
                          ) : (
                            <div className="px-4 py-2 space-y-2">
                              <p className="text-xs text-blue-800 font-semibold">Selecionar evento de destino:</p>
                              <input
                                className="w-full border rounded px-2 py-1 text-xs"
                                placeholder="Buscar evento..."
                                value={transferirBusca}
                                onChange={(e) => { setTransferirBusca(e.target.value); setTransferirDestinoId(null); }}
                                autoFocus
                              />
                              <div className="max-h-32 overflow-y-auto border rounded text-xs">
                                {(eventos as any[])
                                  .filter((e: any) =>
                                    e.id !== eventoSelecionado?.id &&
                                    (transferirBusca === "" ||
                                      String(e.id).includes(transferirBusca) ||
                                      (e.nome_turma || "").toLowerCase().includes(transferirBusca.toLowerCase()) ||
                                      (e.nome_curso || "").toLowerCase().includes(transferirBusca.toLowerCase()))
                                  )
                                  .slice(0, 10)
                                  .map((e: any) => (
                                    <button
                                      key={e.id}
                                      onClick={() => setTransferirDestinoId(e.id)}
                                      className={cn(
                                        "w-full text-left px-2 py-1.5 hover:bg-blue-50 truncate",
                                        transferirDestinoId === e.id && "bg-blue-100 font-semibold text-blue-800"
                                      )}
                                    >
                                      <span className="font-mono text-blue-600 mr-1">{e.id}</span>
                                      {e.nome_turma}
                                    </button>
                                  ))}
                              </div>
                              <div className="flex gap-2">
                                <button
                                  onClick={() => abrirConfirmSenha(
                                    "Mover aulas e excluir evento de origem?",
                                    () => transferirAulasMut.mutate(),
                                    "As aulas serão movidas e o evento atual será excluído permanentemente."
                                  )}
                                  disabled={!transferirDestinoId || transferirAulasMut.isPending}
                                  className="flex-1 bg-blue-600 hover:bg-blue-700 text-white text-xs py-1.5 rounded font-semibold flex items-center justify-center gap-1 disabled:opacity-40"
                                >
                                  {transferirAulasMut.isPending
                                    ? <Loader2 className="h-3 w-3 animate-spin" />
                                    : <ArrowRightLeft className="h-3 w-3" />}
                                  Mover e excluir origem
                                </button>
                                <button
                                  onClick={() => { setTransferirAberto(false); setTransferirBusca(""); setTransferirDestinoId(null); }}
                                  className="flex-1 text-xs text-gray-500 hover:text-gray-700 border rounded py-1.5"
                                >
                                  Cancelar
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                        <div className="border-t mt-1 pt-1">
                          <button
                            onClick={() => abrirConfirmSenha(
                              `Excluir "${eventoSelecionado?.nome_turma}" permanentemente?`,
                              () => excluirEventoMut.mutate(),
                              "O evento e todas as aulas serão removidos do banco de dados."
                            )}
                            className="w-full text-left px-4 py-2.5 text-sm text-red-700 hover:bg-red-50 font-semibold flex items-center gap-2"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Excluir evento completamente
                          </button>
                          <button
                            onClick={() => { setLimparAberto(false); setExcluirEventoConfirm(false); setTransferirAberto(false); setTransferirBusca(""); setTransferirDestinoId(null); }}
                            className="w-full text-left px-4 py-2 text-xs text-gray-400 hover:text-gray-600"
                          >
                            Fechar
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Tabs */}
                <div className="border-b px-5 flex gap-4 shrink-0">
                  {abas.map((a) => (
                    <button
                      key={a.id}
                      onClick={() => setAbaAtiva(a.id)}
                      className={cn(
                        "py-2.5 text-sm border-b-2 -mb-px transition-colors",
                        abaAtiva === a.id
                          ? "border-blue-600 text-blue-700 font-medium"
                          : "border-transparent text-gray-500 hover:text-gray-700"
                      )}
                    >
                      {a.label}
                    </button>
                  ))}
                </div>

                {/* Tab content */}
                <div className="flex-1 min-h-0 overflow-y-auto">

                  {/* ── Tab: Cronograma ── */}
                  {abaAtiva === "cronograma" && (
                    <CalendarioMes
                      mes={mesCal}
                      ano={anoCal}
                      aulas={cronograma as AulaRow[]}
                      loading={loadingCronograma}
                      diaSelecionado={diaSel}
                      onDiaClick={setDiaSel}
                      onMes={setMesCal}
                      onAno={setAnoCal}
                      onAulaClick={setAulaEditando}
                      eventos={filtrados}
                      eventoAtualId={eventoSelecionado?.id}
                      onEventoChange={(ev) => {
                        if (ev) {
                          setEventoSelecionado(ev);
                          setUcsOrdenadas([]);
                          setModuloSelecionado(null);
                          setModuloDataInicio("");
                        }
                        setDiaSel(null);
                      }}
                      onAdicionarAula={eventoSelecionado ? (data) => setAulaManualData(data) : undefined}
                    />
                  )}

                  {/* ── Tab: UCs & Professores ── */}
                  {abaAtiva === "ucs" && (
                    <div className="p-5 space-y-4">

                      {/* ── Badge de modalidade ── */}
                      {(() => {
                        const grupo = grupoDoEvento(eventoSelecionado);
                        const badge = GRUPO_BADGE[grupo];
                        const pasta = eventoSelecionado?.pasta;
                        if (!eventoSelecionado?.tipo_modalidade && !pasta) return null;
                        return (
                          <div className="flex items-center gap-2 flex-wrap">
                            {eventoSelecionado?.tipo_modalidade && (
                              <span className={cn("text-[11px] font-semibold px-2 py-0.5 rounded border", badge.cls)}>
                                {badge.label}
                              </span>
                            )}
                            {pasta && (
                              <span className="text-[11px] text-gray-500">
                                Pasta: <span className="font-mono font-medium text-gray-700">{pasta}</span>
                              </span>
                            )}
                            {eventoSelecionado?.tipo_modalidade && (
                              <span className="text-[11px] text-gray-400">{eventoSelecionado.tipo_modalidade}</span>
                            )}
                            {eventoSelecionado?.carga_horaria_oferta && (
                              <span className="text-[11px] text-gray-500 ml-auto">
                                CH total: <span className="font-medium text-gray-700">{eventoSelecionado.carga_horaria_oferta}h</span>
                              </span>
                            )}
                          </div>
                        );
                      })()}

                      {/* ── Configuração de agendamento ── */}
                      {(() => {
                        const DIAS_NOMES = ["Seg","Ter","Qua","Qui","Sex","Sáb","Dom"];
                        const dias: number[] = eventoSelecionado?.dias_semana ?? [];
                        const semDias = dias.length === 0;

                        function preencherDaOferta() {
                          if (!ofertaDetalhes) return;
                          const diasParsed = ofertaDetalhes.dias_semana_texto
                            ? parsearDiasSemana(ofertaDetalhes.dias_semana_texto)
                            : [];
                          setAgendaForm({
                            data_inicio: ofertaDetalhes.data_inicio ?? "",
                            data_fim: ofertaDetalhes.data_termino ?? "",
                            horario_inicio: ofertaDetalhes.hora_inicio ? ofertaDetalhes.hora_inicio.slice(0, 5) : "",
                            horario_fim: ofertaDetalhes.hora_termino ? ofertaDetalhes.hora_termino.slice(0, 5) : "",
                            dias_semana: diasParsed,
                          });
                        }

                        return (
                          <div className={cn(
                            "rounded-lg border px-3 py-2 text-xs",
                            semDias ? "border-amber-300 bg-amber-50" : "border-gray-200 bg-gray-50"
                          )}>
                            {!agendaEditando ? (
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-3 flex-wrap">
                                  {semDias && grupoDoEvento(eventoSelecionado) !== "seduc" ? (
                                    <span className="text-amber-800 font-medium">
                                      ⚠ Dias da semana não configurados — o planejamento automático não funcionará.
                                    </span>
                                  ) : (
                                    <>
                                      <span className="text-gray-600">
                                        <span className="font-medium">Dias:</span>{" "}
                                        {dias.map((d) => DIAS_NOMES[d]).join(", ")}
                                      </span>
                                      {eventoSelecionado?.horario_inicio && (
                                        <span className="text-gray-500">
                                          {eventoSelecionado.horario_inicio} – {eventoSelecionado.horario_fim}
                                        </span>
                                      )}
                                    </>
                                  )}
                                </div>
                                <button
                                  onClick={() => {
                                    setAgendaForm({
                                      data_inicio: eventoSelecionado?.data_inicio ?? "",
                                      data_fim: eventoSelecionado?.data_fim ?? "",
                                      horario_inicio: eventoSelecionado?.horario_inicio ?? "",
                                      horario_fim: eventoSelecionado?.horario_fim ?? "",
                                      dias_semana: [...dias],
                                    });
                                    setAgendaEditando(true);
                                  }}
                                  className="shrink-0 text-blue-600 hover:text-blue-800 font-medium"
                                >
                                  {semDias ? "Configurar" : "Editar"}
                                </button>
                              </div>
                            ) : (
                              <div className="space-y-3">
                                <div className="flex items-center justify-between">
                                  <p className="font-semibold text-gray-700">Configurar agendamento do evento</p>
                                  {ofertaDetalhes && (
                                    <button
                                      type="button"
                                      onClick={preencherDaOferta}
                                      className="text-[11px] text-blue-600 hover:text-blue-800 font-medium border border-blue-200 bg-blue-50 hover:bg-blue-100 px-2 py-0.5 rounded transition-colors"
                                    >
                                      ↙ Preencher da oferta
                                    </button>
                                  )}
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                  <div>
                                    <label className="block text-gray-500 mb-1">Data início</label>
                                    <input type="date" className="input text-sm w-full"
                                      value={agendaForm.data_inicio}
                                      onChange={(e) => setAgendaForm((f) => ({ ...f, data_inicio: e.target.value }))}
                                    />
                                  </div>
                                  <div>
                                    <label className="block text-gray-500 mb-1">Data fim</label>
                                    <input type="date" className="input text-sm w-full"
                                      value={agendaForm.data_fim}
                                      onChange={(e) => setAgendaForm((f) => ({ ...f, data_fim: e.target.value }))}
                                    />
                                  </div>
                                  <div>
                                    <label className="block text-gray-500 mb-1">Horário início</label>
                                    <input type="time" className="input text-sm w-full"
                                      value={agendaForm.horario_inicio}
                                      onChange={(e) => setAgendaForm((f) => ({ ...f, horario_inicio: e.target.value }))}
                                    />
                                  </div>
                                  <div>
                                    <label className="block text-gray-500 mb-1">Horário fim</label>
                                    <input type="time" className="input text-sm w-full"
                                      value={agendaForm.horario_fim}
                                      onChange={(e) => setAgendaForm((f) => ({ ...f, horario_fim: e.target.value }))}
                                    />
                                  </div>
                                </div>
                                <div>
                                  <label className="block text-gray-500 mb-1">Dias da semana</label>
                                  <div className="flex gap-2 flex-wrap">
                                    {DIAS_NOMES.map((nome, idx) => (
                                      <button
                                        key={idx}
                                        type="button"
                                        onClick={() => setAgendaForm((f) => ({
                                          ...f,
                                          dias_semana: f.dias_semana.includes(idx)
                                            ? f.dias_semana.filter((d) => d !== idx)
                                            : [...f.dias_semana, idx].sort((a, b) => a - b),
                                        }))}
                                        className={cn(
                                          "px-2 py-1 rounded border text-xs font-medium transition-colors",
                                          agendaForm.dias_semana.includes(idx)
                                            ? "bg-blue-600 text-white border-blue-600"
                                            : "border-gray-300 text-gray-600 hover:border-blue-400"
                                        )}
                                      >
                                        {nome}
                                      </button>
                                    ))}
                                  </div>
                                  {ofertaDetalhes?.dias_semana_texto && (
                                    <p className="text-gray-400 mt-1">
                                      Oferta: "{ofertaDetalhes.dias_semana_texto}"
                                    </p>
                                  )}
                                </div>
                                <div className="flex gap-2 justify-end pt-1">
                                  <button onClick={() => setAgendaEditando(false)} className="btn-secondary text-xs py-1">Cancelar</button>
                                  <button
                                    onClick={() => salvarAgenda.mutate()}
                                    disabled={salvarAgenda.isPending || agendaForm.dias_semana.length === 0}
                                    className="btn-primary text-xs py-1 flex items-center gap-1 disabled:opacity-50"
                                  >
                                    {salvarAgenda.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                                    Salvar
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {/* ── Painéis específicos por modalidade ── */}
                      {(() => {
                        const grupo = grupoDoEvento(eventoSelecionado);
                        const dataInicio = eventoSelecionado?.data_inicio ?? "";
                        const dataFim = eventoSelecionado?.data_fim ?? "";

                        // ── FIC (51/54) com Sábado — Sábados consecutivos ─────
                        const temSabado = (eventoSelecionado?.dias_semana ?? []).includes(5);
                        if (grupo === "fic" && temSabado) {
                          const sabados = getSabadosNoPeriodo(dataInicio, dataFim);
                          const nAtivos = sabados.filter((s) => (sabadosFic[s] ?? true)).length;
                          const nExcluidos = sabados.length - nAtivos;
                          return (
                            <div className="rounded-lg border border-green-200 bg-green-50 p-3 space-y-3">
                              <div>
                                <p className="text-xs font-semibold text-green-800">Sábados FIC — Consecutivos</p>
                                <p className="text-[10px] text-green-600 mt-0.5">
                                  {sabados.length} sábados no período · {nAtivos} com aula{nExcluidos > 0 && ` · ${nExcluidos} sem aula`}
                                </p>
                                <p className="text-[10px] text-green-500 mt-0.5">
                                  Desmarque os sábados com previsão de não aula.
                                </p>
                              </div>
                              {sabados.length === 0 ? (
                                <p className="text-xs text-green-600">Configure as datas de início e fim do evento para ver os sábados.</p>
                              ) : (
                                <div className="grid grid-cols-2 gap-2 max-h-52 overflow-y-auto pr-1">
                                  {sabados.map((sab) => {
                                    const ativo = sabadosFic[sab] ?? true;
                                    return (
                                      <div key={sab} className={cn(
                                        "rounded border p-2 text-xs transition-colors",
                                        ativo ? "border-green-200 bg-white" : "border-gray-200 bg-gray-50 opacity-60"
                                      )}>
                                        <label className="flex items-center gap-1.5 cursor-pointer">
                                          <input
                                            type="checkbox"
                                            checked={ativo}
                                            onChange={(e) => setSabadosFic((prev) => ({
                                              ...prev,
                                              [sab]: e.target.checked,
                                            }))}
                                            className="rounded border-green-300 text-green-600 focus:ring-green-500 h-3 w-3"
                                          />
                                          <span className={cn("font-medium", ativo ? "text-green-800" : "text-gray-400")}>
                                            {formatDatePT(sab)} ({DIAS_SEMANA_NOMES[new Date(sab + "T12:00:00").getDay()]})
                                          </span>
                                        </label>
                                        {!ativo && (
                                          <p className="text-[10px] text-gray-400 mt-0.5 ml-4.5">sem aula</p>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        }

                        // ── Fase 3: EaD — Sábados ─────────────────────────────
                        if (grupo === "ead") {
                          const sabados = getSabadosNoPeriodo(dataInicio, dataFim);
                          const nEadAtivos = sabados.filter((s) => (sabadosEad[s]?.ativo ?? true)).length;
                          return (
                            <div className="rounded-lg border border-purple-200 bg-purple-50 p-3 space-y-3">
                              <div className="flex items-center justify-between gap-2">
                                <div>
                                  <p className="text-xs font-semibold text-purple-800">Sábados EaD</p>
                                  <p className="text-[10px] text-purple-600 mt-0.5">
                                    {sabados.length} sábados no período · {nEadAtivos} ativos
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setUcsOrdenadas((prev) =>
                                    prev.map((u) =>
                                      (u.tipo === "EaD" || u.tipo?.toLowerCase() === "ead")
                                        ? { ...u, nao_agendar: true }
                                        : u
                                    )
                                  )}
                                  className="text-[11px] text-purple-700 border border-purple-300 bg-white hover:bg-purple-100 px-2 py-0.5 rounded transition-colors"
                                >
                                  Excluir UCs EaD da lista
                                </button>
                              </div>
                              {sabados.length === 0 ? (
                                <p className="text-xs text-purple-600">Configure as datas de início e fim do evento para ver os sábados.</p>
                              ) : (
                                <div className="grid grid-cols-2 gap-2 max-h-52 overflow-y-auto pr-1">
                                  {sabados.map((sab) => {
                                    const cfg = sabadosEad[sab] ?? { ativo: true, h_inicio: "08:00", h_fim: "17:00" };
                                    return (
                                      <div key={sab} className={cn(
                                        "rounded border p-2 text-xs transition-colors",
                                        cfg.ativo ? "border-purple-200 bg-white" : "border-gray-200 bg-gray-50 opacity-60"
                                      )}>
                                        <label className="flex items-center gap-1.5 cursor-pointer">
                                          <input
                                            type="checkbox"
                                            checked={cfg.ativo}
                                            onChange={(e) => setSabadosEad((prev) => ({
                                              ...prev,
                                              [sab]: { ...cfg, ativo: e.target.checked },
                                            }))}
                                            className="rounded border-purple-300 text-purple-600 focus:ring-purple-500 h-3 w-3"
                                          />
                                          <span className={cn("font-medium", cfg.ativo ? "text-purple-800" : "text-gray-400")}>
                                            {formatDatePT(sab)} ({DIAS_SEMANA_NOMES[new Date(sab + "T12:00:00").getDay()]})
                                          </span>
                                        </label>
                                        {cfg.ativo && (
                                          <div className="flex items-center gap-1 mt-1.5">
                                            <input
                                              type="time"
                                              value={cfg.h_inicio}
                                              onChange={(e) => setSabadosEad((prev) => ({
                                                ...prev,
                                                [sab]: { ...cfg, h_inicio: e.target.value },
                                              }))}
                                              className="input text-[11px] py-0.5 px-1 w-20"
                                            />
                                            <span className="text-gray-400">–</span>
                                            <input
                                              type="time"
                                              value={cfg.h_fim}
                                              onChange={(e) => setSabadosEad((prev) => ({
                                                ...prev,
                                                [sab]: { ...cfg, h_fim: e.target.value },
                                              }))}
                                              className="input text-[11px] py-0.5 px-1 w-20"
                                            />
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        }

                        // ── Fase 4: Pós — Encontros quinzenais ────────────────
                        if (grupo === "pos") {
                          const encontros = gerarEncontrosPos(posDataPrimeiro, dataFim);
                          const chTotal = encontros.length * 12;
                          return (
                            <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 space-y-3">
                              <p className="text-xs font-semibold text-rose-800">Encontros Quinzenais — Pós-Graduação</p>
                              <div className="flex items-center gap-3 flex-wrap">
                                <label className="text-[11px] text-rose-700 shrink-0">Primeira sexta-feira:</label>
                                <input
                                  type="date"
                                  value={posDataPrimeiro}
                                  onChange={(e) => setPosDataPrimeiro(e.target.value)}
                                  className="input text-xs py-1 px-2"
                                />
                                {posDataPrimeiro && new Date(posDataPrimeiro + "T12:00:00").getDay() !== 5 && (
                                  <span className="text-[11px] text-red-600">⚠ Deve ser uma sexta-feira</span>
                                )}
                              </div>
                              <div className="text-[10px] text-rose-600 space-y-0.5">
                                <p>Sex: 19h–22h (3h) · Sáb: 8h–18h (9h) = <strong>12h efetivas</strong> por encontro</p>
                                <p>Intervalo de 14 dias (quinzenal) — feriados devem ser ajustados manualmente.</p>
                              </div>
                              {encontros.length > 0 && (
                                <>
                                  <div className="space-y-1 max-h-44 overflow-y-auto border border-rose-200 rounded bg-white p-2">
                                    {encontros.map((enc, i) => (
                                      <div key={i} className="flex items-center gap-2 text-[11px]">
                                        <span className="text-rose-500 font-mono w-5 text-right shrink-0">#{i + 1}</span>
                                        <span className="text-gray-700">
                                          Sex {formatDatePT(enc.sexta)} 19h–22h
                                        </span>
                                        <span className="text-gray-400">+</span>
                                        <span className="text-gray-700">
                                          Sáb {formatDatePT(enc.sabado)} 8h–18h
                                        </span>
                                        <span className="ml-auto text-rose-600 font-medium">12h</span>
                                      </div>
                                    ))}
                                  </div>
                                  <p className="text-[11px] text-rose-700 font-medium">
                                    {encontros.length} encontros · {chTotal}h total
                                    {eventoSelecionado?.carga_horaria_oferta && chTotal < eventoSelecionado.carga_horaria_oferta && (
                                      <span className="text-amber-600 ml-2">
                                        ⚠ {eventoSelecionado.carga_horaria_oferta - chTotal}h abaixo da CH da oferta ({eventoSelecionado.carga_horaria_oferta}h)
                                      </span>
                                    )}
                                    {eventoSelecionado?.carga_horaria_oferta && chTotal >= eventoSelecionado.carga_horaria_oferta && (
                                      <span className="text-green-600 ml-2">✓ CH atendida</span>
                                    )}
                                  </p>
                                </>
                              )}
                              {posDataPrimeiro && new Date(posDataPrimeiro + "T12:00:00").getDay() === 5 && encontros.length === 0 && (
                                <p className="text-[11px] text-amber-600">Nenhum encontro gerado — verifique as datas do evento.</p>
                              )}
                            </div>
                          );
                        }

                        // ── Fase 6: Técnico — modo distribuído ────────────────
                        if (grupo === "tecnico") {
                          return (
                            <div className={cn(
                              "rounded-lg border px-3 py-2.5",
                              modoDistribuido ? "border-blue-300 bg-blue-50" : "border-gray-200 bg-gray-50"
                            )}>
                              <label className="flex items-start gap-2.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={modoDistribuido}
                                  onChange={(e) => setModoDistribuido(e.target.checked)}
                                  className="mt-0.5 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                                />
                                <div>
                                  <p className={cn("text-xs font-semibold", modoDistribuido ? "text-blue-800" : "text-gray-700")}>
                                    Técnico Presencial — Modo Distribuído
                                  </p>
                                  <p className={cn("text-[10px] mt-0.5", modoDistribuido ? "text-blue-600" : "text-gray-400")}>
                                    {modoDistribuido
                                      ? "As UCs são distribuídas em paralelo pelos dias disponíveis — ideal quando módulos ocorrem simultaneamente."
                                      : "Modo padrão: cada UC é concluída antes de iniciar a próxima (sequencial). Ative para distribuição paralela."}
                                  </p>
                                </div>
                              </label>
                            </div>
                          );
                        }

                        // ── SEDUC (35) — 2 dias/semana, N aulas de M min, sem horário vago ──
                        if (grupo === "seduc" && eventoSelecionado) {
                          return (
                            <SeducPlanejamento
                              key={`${eventoSelecionado.id}-${moduloSelecionado ?? ""}`}
                              eventoId={eventoSelecionado.id}
                              eventoNome={eventoSelecionado.nome_turma}
                              ucs={ucsOrdenadas}
                              dataInicioPadrao={moduloDataInicio}
                              horarioPadrao={eventoSelecionado.horario_inicio ?? null}
                              diasEvento={eventoSelecionado.dias_semana ?? []}
                              onConfirmado={() => {
                                qc.invalidateQueries({ queryKey: ["cronograma", eventoSelecionado.id] });
                                qc.invalidateQueries({ queryKey: ["regencia-projetada", eventoSelecionado.id] });
                                qc.invalidateQueries({ queryKey: ["planejamento-snapshot", eventoSelecionado.id] });
                                setAbaAtiva("cronograma");
                              }}
                            />
                          );
                        }

                        return null;
                      })()}

                      {/* Aguardando query de módulos (sucesso ou erro) */}
                      {!modulosResolvido ? (
                        <div className="flex items-center justify-center py-16 text-gray-400">
                          <Loader2 className="h-6 w-6 animate-spin mr-2" /> Carregando...
                        </div>
                      ) : (
                        <>
                          {/* ── Seletor de Módulo/Etapa ── */}
                          {modList.length > 0 && (
                            <div className="flex items-center gap-3 p-3 bg-blue-50 border border-blue-200 rounded-lg">
                              <label className="text-sm font-medium text-blue-800 shrink-0 whitespace-nowrap">
                                Módulo / Etapa:
                              </label>
                              <select
                                className="input flex-1 text-sm"
                                value={moduloSelecionado ?? ""}
                                onChange={(e) => {
                                  const val = e.target.value || null;
                                  if (val !== moduloSelecionado) {
                                    setUcsOrdenadas([]);
                                    setModuloDataInicio("");
                                  }
                                  setModuloSelecionado(val);
                                }}
                              >
                                <option value="">— Selecione o módulo para planejar —</option>
                                {modList.map((m) => (
                                  <option key={m} value={m}>{m}</option>
                                ))}
                              </select>
                            </div>
                          )}

                          {/* Curso sem etapas: todas as UCs aparecem juntas */}
                          {modList.length === 0 && ucsOrdenadas.length > 1 && (
                            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                              <Info className="mt-0.5 h-4 w-4 shrink-0" />
                              <p>
                                As UCs deste curso não têm etapa (período, semestre ou módulo) cadastrada, por isso aparecem todas juntas.
                                Para planejar uma etapa por vez, organize as UCs em <b>Cursos</b> (marque as UCs de cada etapa e use
                                “Mover para a etapa…”). Depois disso, o seletor de etapa aparece aqui.
                              </p>
                            </div>
                          )}

                          {/* Aviso para selecionar módulo */}
                          {modList.length > 0 && !moduloSelecionado && (
                            <p className="text-sm text-center text-gray-400 py-8">
                              Selecione o módulo acima para ver as UCs disponíveis.
                            </p>
                          )}

                          {/* ── Conteúdo de UCs (só mostra com módulo selecionado ou sem módulos) ── */}
                          {(modList.length === 0 || moduloSelecionado !== null) && (
                            loadingUcs ? (
                              <div className="flex items-center justify-center py-16 text-gray-400">
                                <Loader2 className="h-6 w-6 animate-spin mr-2" /> Carregando UCs...
                              </div>
                            ) : (
                              <>
                                {/* Data de início do módulo */}
                                <div className="flex flex-wrap items-center gap-3 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                                  <label className="text-sm font-medium text-amber-900 shrink-0 whitespace-nowrap">
                                    Início do {moduloSelecionado ? `módulo "${moduloSelecionado}"` : "planejamento"}:
                                  </label>
                                  <input
                                    type="date"
                                    className="input text-sm py-1 px-2"
                                    value={moduloDataInicio}
                                    onChange={(e) => setModuloDataInicio(e.target.value)}
                                    title="Data de início do módulo. As UCs serão encadeadas sequencialmente a partir desta data, respeitando o calendário acadêmico."
                                  />
                                  {moduloDataInicio && (
                                    <button
                                      type="button"
                                      onClick={() => setModuloDataInicio("")}
                                      className="text-xs text-amber-700 hover:text-red-600"
                                    >✕ Limpar</button>
                                  )}
                                  <span className="text-xs text-amber-700 ml-auto">
                                    As UCs serão encadeadas automaticamente a partir desta data
                                  </span>
                                </div>

                                {/* Modo Ensino Superior */}
                                {(() => {
                                  const grupo = grupoDoEvento(eventoSelecionado);
                                  const autoSuperior = grupo === "superior";
                                  return (
                                    <div className={cn(
                                      "rounded-lg border px-3 py-2.5",
                                      modoSuperior ? "border-indigo-300 bg-indigo-50" : "border-gray-200 bg-gray-50"
                                    )}>
                                      {autoSuperior ? (
                                        <div>
                                          <div className="flex items-center gap-2">
                                            <span className="text-xs font-semibold text-indigo-800">Ensino Superior — 1 UC por slot de dia</span>
                                            <span className="text-[10px] bg-indigo-200 text-indigo-800 px-1.5 py-0.5 rounded font-medium">Auto</span>
                                          </div>
                                          <p className="text-[10px] text-indigo-600 mt-1">
                                            Cada UC ocupa um dia fixo da semana (Seg–Sex 18h45–22h45). Quando uma UC termina, a próxima UC assume automaticamente o mesmo slot.
                                          </p>
                                          <p className="text-[10px] text-indigo-500 mt-0.5">
                                            Selecione o dia da semana para cada UC na lista abaixo.
                                          </p>
                                        </div>
                                      ) : (
                                        <label className="flex items-start gap-2.5 cursor-pointer">
                                          <input
                                            type="checkbox"
                                            checked={modoSuperior}
                                            onChange={(e) => {
                                              setModoSuperior(e.target.checked);
                                              if (!e.target.checked) setCliparSemestre(false);
                                            }}
                                            className="mt-0.5 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                                          />
                                          <div>
                                            <p className={cn("text-xs font-semibold", modoSuperior ? "text-indigo-800" : "text-gray-700")}>
                                              Ensino Superior — 1 UC por semana
                                            </p>
                                            <p className={cn("text-[10px] mt-0.5", modoSuperior ? "text-indigo-600" : "text-gray-400")}>
                                              Cada UC ocorre sempre no mesmo dia da semana ao longo do semestre. Selecione o dia para cada UC abaixo.
                                            </p>
                                          </div>
                                        </label>
                                      )}

                                      {/* Sub-opção: limitar ao semestre corrente */}
                                      {modoSuperior && (
                                        <label className="flex items-center gap-2 mt-2 pt-2 border-t border-indigo-200 cursor-pointer">
                                          <input
                                            type="checkbox"
                                            checked={cliparSemestre}
                                            onChange={(e) => setCliparSemestre(e.target.checked)}
                                            className="rounded border-indigo-300 text-indigo-600 focus:ring-indigo-500"
                                          />
                                          <span className="text-[11px] text-indigo-700">
                                            Limitar ao semestre corrente
                                            <span className="ml-1 text-indigo-400">(marque para Graduação/Licenciatura)</span>
                                          </span>
                                        </label>
                                      )}
                                    </div>
                                  );
                                })()}

                                {/* Cabeçalho com botão Gerar */}
                                {(() => {
                                  const ucsSemDia = modoSuperior
                                    ? ucsOrdenadas.filter((u) => !u.nao_agendar && (!u.dias_semana || u.dias_semana.length === 0))
                                    : [];
                                  const gerarBloqueado = ucsOrdenadas.length === 0;
                                  return (
                                    <div className="flex justify-between items-center gap-3">
                                      <div className="min-w-0">
                                        <p className="text-xs text-gray-500">
                                          {ucsOrdenadas.length > 0
                                            ? `${ucsOrdenadas.length} UC(s)${moduloSelecionado ? ` do módulo ${moduloSelecionado}` : ""} — reordene e defina professores antes de gerar.`
                                            : "Adicione as unidades curriculares para gerar o planejamento."}
                                        </p>
                                        {ucsSemDia.length > 0 && (() => {
                                          const diasDisponiveis = (eventoSelecionado?.dias_semana ?? []).length;
                                          const ucsAtivas = ucsOrdenadas.filter((u) => !u.nao_agendar).length;
                                          const excedente = ucsAtivas > diasDisponiveis;
                                          return (
                                            <p className={`text-[10px] mt-0.5 ${excedente ? "text-amber-700" : "text-blue-700"}`}>
                                              {excedente
                                                ? `⚠ ${ucsAtivas} UCs para ${diasDisponiveis} dias disponíveis — algumas UCs compartilharão o mesmo dia. Adicione sábado ao evento ou reduza UCs.`
                                                : `${ucsSemDia.length} UC(s) sem dia manual — dias serão distribuídos automaticamente.`}
                                            </p>
                                          );
                                        })()}
                                      </div>
                                      <div className="flex items-center gap-2 shrink-0">
                                        {snapshotInfo?.disponivel && (
                                          <button
                                            onClick={() => setReverterConfirm(true)}
                                            className="btn-secondary flex items-center gap-1.5 text-sm text-amber-700 border-amber-300 hover:bg-amber-50"
                                            title={`Reverter ao planejamento anterior (${snapshotInfo.total_aulas} aulas)`}
                                          >
                                            <ArrowDown className="h-4 w-4" />
                                            Reverter
                                          </button>
                                        )}
                                        {grupoDoEvento(eventoSelecionado) !== "seduc" && <button
                                          onClick={() => setGerarAberto(true)}
                                          disabled={gerarBloqueado}
                                          className="btn-primary flex items-center gap-1.5 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                          <RefreshCw className="h-4 w-4" />
                                          Gerar Planejamento
                                        </button>}
                                      </div>
                                    </div>
                                  );
                                })()}

                                {/* Lista de UCs */}
                                {ucsOrdenadas.length === 0 ? (
                                  <div className="border border-dashed rounded-lg p-6 text-center text-gray-400 text-sm space-y-4">
                                    <p>Nenhuma UC cadastrada{moduloSelecionado ? ` para o módulo "${moduloSelecionado}"` : " para este curso"}.</p>

                                    {/* Evento sem módulos = não vinculado ao curso */}
                                    {modList.length === 0 && (
                                      <div className="text-left space-y-2 bg-amber-50 border border-amber-200 rounded-lg p-3">
                                        <p className="text-xs font-medium text-amber-800">
                                          Digite o código da pasta ou parte do nome do curso:
                                        </p>
                                        <div className="flex gap-2">
                                          <input
                                            className="input flex-1 text-sm"
                                            placeholder="Ex: 18130 ou Eletrotécnica"
                                            value={codigoVincular}
                                            onChange={(e) => { setCodigoVincular(e.target.value); setOfertaBuscada(null); setCursosEncontrados([]); }}
                                            onKeyDown={(e) => e.key === "Enter" && codigoVincular && buscarCurso.mutate(codigoVincular)}
                                          />
                                          <button
                                            onClick={() => buscarCurso.mutate(codigoVincular)}
                                            disabled={!codigoVincular || buscarCurso.isPending}
                                            className="btn-secondary text-sm px-3 flex items-center gap-1 disabled:opacity-50"
                                          >
                                            {buscarCurso.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Buscar"}
                                          </button>
                                        </div>
                                        {buscarCurso.isSuccess && cursosEncontrados.length === 0 && (
                                          <p className="text-xs text-red-600">Nenhum curso encontrado. Tente o nome ou outro código.</p>
                                        )}
                                        {cursosEncontrados.length > 1 && !ofertaBuscada && (
                                          <div className="space-y-1">
                                            <p className="text-xs text-amber-700">{cursosEncontrados.length} cursos encontrados — selecione:</p>
                                            {cursosEncontrados.map((c: any) => (
                                              <button
                                                key={c.id}
                                                onClick={() => setOfertaBuscada(c)}
                                                className="w-full text-left text-xs bg-white border rounded px-2 py-1.5 hover:border-blue-400 hover:bg-blue-50 transition-colors"
                                              >
                                                <span className="font-medium text-gray-800">{c.nome}</span>
                                                <span className="text-gray-400 ml-2">#{c.codigo}</span>
                                              </button>
                                            ))}
                                          </div>
                                        )}
                                        {ofertaBuscada && (
                                          <div className="flex items-center justify-between gap-2 bg-white border border-green-200 rounded p-2">
                                            <div>
                                              <p className="text-xs font-semibold text-gray-700">{ofertaBuscada.nome}</p>
                                              <p className="text-xs text-gray-400">Pasta: {ofertaBuscada.codigo}</p>
                                            </div>
                                            <button
                                              onClick={() => vincularCurso.mutate()}
                                              disabled={vincularCurso.isPending}
                                              className="btn-primary text-xs px-3 py-1.5 flex items-center gap-1 shrink-0"
                                            >
                                              {vincularCurso.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : "Vincular"}
                                            </button>
                                          </div>
                                        )}
                                      </div>
                                    )}

                                    {eventoSelecionado.curso_id && (
                                      <button
                                        onClick={() => {
                                          setUcForm({
                                            nome: eventoSelecionado.disciplina,
                                            carga_horaria: String((eventoSelecionado as any).carga_horaria_total ?? ""),
                                          });
                                          setUcFormAberto(true);
                                        }}
                                        className="text-blue-600 text-xs underline"
                                      >
                                        Usar o curso como UC única
                                      </button>
                                    )}
                                  </div>
                                ) : (
                                  <div className="space-y-2">
                                    {ucsOrdenadas.map((uc, idx) => (
                                      <UCRowWithCandidatos
                                        key={uc.id}
                                        uc={uc}
                                        idx={idx}
                                        total={ucsOrdenadas.length}
                                        eventoId={eventoSelecionado.id}
                                        onMover={moverUc}
                                        onSetPreferido={setPreferidoUc}
                                        onSetNaoAgendar={setNaoAgendarUc}
                                        onSetDiasSemana={setDiasSemanaUc}
                                        modoSuperior={modoSuperior}
                                      />
                                    ))}
                                  </div>
                                )}

                                {/* Botão adicionar UC */}
                                {!ucFormAberto ? (
                                  <button
                                    onClick={() => { setUcForm({ nome: "", carga_horaria: "" }); setUcFormAberto(true); }}
                                    className="w-full border border-dashed rounded-lg py-2 text-xs text-gray-400 hover:text-blue-600 hover:border-blue-400 transition-colors flex items-center justify-center gap-1.5"
                                  >
                                    <Plus className="h-3.5 w-3.5" /> Adicionar UC manualmente
                                  </button>
                                ) : (
                                  <div className="border rounded-lg p-3 bg-gray-50 space-y-2">
                                    <p className="text-xs font-medium text-gray-700">Nova Unidade Curricular</p>
                                    <input
                                      className="input w-full text-sm"
                                      placeholder="Nome da UC"
                                      value={ucForm.nome}
                                      onChange={(e) => setUcForm({ ...ucForm, nome: e.target.value })}
                                      autoFocus
                                    />
                                    <div className="flex gap-2 items-center">
                                      <input
                                        type="number"
                                        className="input w-28 text-sm"
                                        placeholder="Carga (h)"
                                        value={ucForm.carga_horaria}
                                        onChange={(e) => setUcForm({ ...ucForm, carga_horaria: e.target.value })}
                                      />
                                      <span className="text-xs text-gray-400">horas</span>
                                      <div className="flex-1" />
                                      <button onClick={() => setUcFormAberto(false)} className="btn-secondary text-xs py-1.5 px-3">Cancelar</button>
                                      <button
                                        onClick={() => adicionarUcAvulsa.mutate({ nome: ucForm.nome, carga_horaria: Number(ucForm.carga_horaria) })}
                                        disabled={!ucForm.nome || !ucForm.carga_horaria || adicionarUcAvulsa.isPending}
                                        className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1"
                                      >
                                        {adicionarUcAvulsa.isPending && <Loader2 className="h-3 w-3 animate-spin" />}
                                        Adicionar
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </>
                            )
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {/* ── Tab: Regência ── */}
                  {abaAtiva === "regencia" && (
                    <div className="p-5">
                      {loadingRegencia ? (
                        <div className="flex items-center justify-center py-16 text-gray-400">
                          <Loader2 className="h-6 w-6 animate-spin mr-2" /> Calculando...
                        </div>
                      ) : (
                        <>
                          <p className="text-xs text-gray-500 mb-3">
                            Projeção de regência dos professores com base nas aulas agendadas e a meta de 70%.
                          </p>
                          <div className="space-y-2">
                            {(regencias as any[]).map((r) => <RegenciaCard key={r.professor_id} r={r} />)}
                            {(regencias as any[]).length === 0 && (
                              <p className="text-center py-12 text-gray-400 text-sm">Nenhum professor ativo encontrado.</p>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )}

                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* ── Drawers & Modals ─────────────────────────────────────────────────── */}

      {aulaManualData && eventoSelecionado && (
        <AulaManualModal
          eventoId={eventoSelecionado.id}
          data={aulaManualData}
          horarioInicio={eventoSelecionado.horario_inicio ?? null}
          horarioFim={eventoSelecionado.horario_fim ?? null}
          onClose={() => setAulaManualData(null)}
          onSaved={() => {
            setAulaManualData(null);
            qc.invalidateQueries({ queryKey: ["cronograma", eventoSelecionado.id] });
            qc.invalidateQueries({ queryKey: ["pendentes", eventoSelecionado.id] });
          }}
        />
      )}

      <AulaEditDrawer
        aula={aulaEditando}
        eventoId={eventoSelecionado?.id}
        onClose={() => setAulaEditando(null)}
        onSaved={() => qc.invalidateQueries({ queryKey: ["cronograma", eventoSelecionado?.id] })}
        onDeslocarAPartir={podeDeslocar && eventoSelecionado ? (a) => {
          setAulaEditando(null);
          setDeslocar({ aula: { id: a.id, data: a.data ?? "", uc_nome: a.uc_nome,
                                horario: a.horario_inicio ? `${a.horario_inicio}${a.horario_fim ? `–${a.horario_fim}` : ""}` : null } });
        } : undefined}
      />

      {deslocar && eventoSelecionado && (
        <DeslocarPlanejamentoModal
          eventoId={eventoSelecionado.id}
          nomeTurma={eventoSelecionado.nome_turma}
          ucs={ucsInicio}
          inicial={deslocar}
          onFechar={() => setDeslocar(null)}
          onAplicado={(r) => {
            setDeslocar(null);
            setEventoSelecionado((prev) => prev ? { ...prev, data_inicio: r.evento_inicio_depois, data_fim: r.evento_fim_depois } : prev);
            qc.invalidateQueries({ queryKey: ["cronograma"] });
            qc.invalidateQueries({ queryKey: ["eventos"] });
            qc.invalidateQueries({ queryKey: ["planejamento-snapshot", eventoSelecionado.id] });
            qc.invalidateQueries({ queryKey: ["regencia-projetada", eventoSelecionado.id] });
          }}
        />
      )}

      {/* Diálogo de confirmação de reversão */}
      {reverterConfirm && eventoSelecionado && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-xl shadow-xl p-6 max-w-sm w-full mx-4">
            <h3 className="text-base font-semibold text-gray-900 mb-2">Reverter planejamento?</h3>
            <p className="text-sm text-gray-600 mb-1">
              Esta ação irá restaurar o planejamento anterior
              {snapshotInfo?.total_aulas ? ` (${snapshotInfo.total_aulas} aulas)` : ""}.
            </p>
            {snapshotInfo?.descricao?.startsWith("Deslocamento") ? (
              <p className="text-sm text-blue-800 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 mb-4">
                {snapshotInfo.descricao}. As aulas deslocadas voltam para as datas anteriores; nada mais é alterado.
              </p>
            ) : (
            <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4">
              O planejamento atual (não alterado manualmente) será substituído. Esta ação não pode ser desfeita.
            </p>
            )}
            <div className="flex gap-2 justify-end">
              <button
                onClick={() => setReverterConfirm(false)}
                className="btn-secondary text-sm"
                disabled={reverterPlanejamento.isPending}
              >
                Cancelar
              </button>
              <button
                onClick={() => reverterPlanejamento.mutate()}
                disabled={reverterPlanejamento.isPending}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium text-white bg-amber-600 hover:bg-amber-700 transition-colors disabled:opacity-50"
              >
                {reverterPlanejamento.isPending
                  ? <Loader2 className="h-4 w-4 animate-spin" />
                  : <ArrowDown className="h-4 w-4" />}
                Reverter
              </button>
            </div>
          </div>
        </div>
      )}

      {gerarAberto && eventoSelecionado && (
        <PlanejamentoModal
          eventoId={eventoSelecionado.id}
          nomeEvento={eventoSelecionado.nome_turma}
          ucs={ucsParaPlanejar}
          modoSuperior={modoSuperior}
          cliparSemestre={cliparSemestre}
          datasExcluir={Object.entries(sabadosFic).filter(([, ativo]) => !ativo).map(([d]) => d)}
          onClose={() => setGerarAberto(false)}
          onConfirmado={() => {
            qc.invalidateQueries({ queryKey: ["cronograma", eventoSelecionado.id] });
            qc.invalidateQueries({ queryKey: ["regencia-projetada", eventoSelecionado.id] });
            qc.invalidateQueries({ queryKey: ["planejamento-snapshot", eventoSelecionado.id] });
            setAbaAtiva("cronograma");
          }}
        />
      )}

      {ofertaPickerAberto && (
        <OfertaPickerModal
          onClose={() => setOfertaPickerAberto(false)}
          onEventoCriado={handleEventoCriado}
        />
      )}

      {ucsSemProfAberta && (
        <UcsSemProfessorModal
          onClose={() => setUcsSemProfAberta(false)}
          onAtribuido={() => qc.invalidateQueries({ queryKey: ["cronograma"] })}
        />
      )}

      {confirmSenha.aberto && (
        <ConfirmSenhaModal
          titulo={confirmSenha.titulo}
          descricao={confirmSenha.descricao}
          onConfirm={() => { setConfirmSenha(s => ({ ...s, aberto: false })); confirmSenha.callback(); }}
          onCancel={() => setConfirmSenha(s => ({ ...s, aberto: false }))}
        />
      )}
    </>
  );
}
