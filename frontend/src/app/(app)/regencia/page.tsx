"use client";

import { useState, useMemo, useRef, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { professoresApi, organogramaApi, planejamentoApi, relatoriosApi, diarioApi, pontoApi, downloadBlob } from "@/lib/api";
import { PageHeader } from "@/components/page-header";
import { RegenciaBar } from "@/components/regencia-bar";
import { RegenciaFinanceiroModal } from "@/components/regencia-financeiro";
import { StatusBadge } from "@/components/status-badge";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { getCurrentUser } from "@/lib/auth";
import {
  Search, X, TrendingUp, CheckCircle, AlertTriangle, Zap, Download, ArrowUpDown, Info, ChevronDown, EyeOff, Eye,
  Upload, BookOpen, CalendarCheck, FileQuestion, Clock, Maximize2, Coins, SlidersHorizontal,
} from "lucide-react";

// ── helpers ───────────────────────────────────────────────────────────────────

function getInitials(nome: string) {
  return nome.trim().split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
}

function yyyyMM(ano: number, mes: number) {
  return `${ano}-${String(mes).padStart(2, "0")}`;
}
function ultimoDiaMes(yyyymm: string) {
  const [y, m] = yyyymm.split("-").map(Number);
  return `${yyyymm}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
}
function horasAula(ini?: string | null, fim?: string | null) {
  if (!ini || !fim) return 0;
  const [hi, mi] = ini.split(":").map(Number);
  const [hf, mf] = fim.split(":").map(Number);
  const d = (hf * 60 + mf) - (hi * 60 + mi);
  return d > 0 ? d / 60 : 0;
}
function fmtData(d: string | null) {
  if (!d) return "—";
  const [y, m, day] = d.split("-");
  return `${day}/${m}/${y}`;
}

const MESES_PT = ["Jan","Fev","Mar","Abr","Mai","Jun","Jul","Ago","Set","Out","Nov","Dez"];
const DIAS_ABREV = ["D","S","T","Q","Q","S","S"];
const MESES_NOME = ["Janeiro","Fevereiro","Março","Abril","Maio","Junho","Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"];

const STATUS_CHIP: Record<string, string> = {
  Realizada: "bg-green-100 text-green-800", Agendada: "bg-blue-100 text-blue-800",
  Cancelada: "bg-red-100 text-red-800", Substituída: "bg-purple-100 text-purple-800",
  Remarcada: "bg-orange-100 text-orange-800",
};

function mesesNaJanela(inicio: string, fim: string) {
  const [ai, mi] = inicio.split("-").map(Number);
  const [af, mf] = fim.split("-").map(Number);
  const lista: { ano: number; mes: number }[] = [];
  let ano = ai, mes = mi;
  while (ano < af || (ano === af && mes <= mf)) {
    lista.push({ ano, mes });
    if (mes === 12) { mes = 1; ano++; } else mes++;
  }
  return lista;
}

// ── Turnos ────────────────────────────────────────────────────────────────────

const TURNOS = [
  { key: "todos", label: "Todos", color: "", dot: "" },
  { key: "manha", label: "Manhã",  color: "bg-amber-500",  dot: "bg-amber-400"  },
  { key: "tarde", label: "Tarde",  color: "bg-blue-500",   dot: "bg-blue-400"   },
  { key: "noite", label: "Noite",  color: "bg-indigo-600", dot: "bg-indigo-500" },
];

function getTurnoKey(horario_inicio: string | null | undefined): string {
  if (!horario_inicio) return "manha";
  const h = parseInt(horario_inicio.split(":")[0], 10);
  if (h < 12) return "manha";
  if (h < 18) return "tarde";
  return "noite";
}

function semanasUteis(iniISO: string, fimISO: string): number {
  const d = new Date(iniISO + "T12:00:00");
  const fim = new Date(fimISO + "T12:00:00");
  let dias = 0;
  while (d <= fim) {
    const dow = d.getDay();
    if (dow >= 1 && dow <= 5) dias++;
    d.setDate(d.getDate() + 1);
  }
  return Math.max(1, dias) / 5;
}

// ── RegenciaLineChart ────────────────────────────────────────────────────────

interface MesData { mes: string; label: string; profPerc: number | null; geralPerc: number | null }
interface LinhaExtra { dados: (number | null)[]; color: string }

function RegenciaLineChart({ dados, meta = 70, linhaExtra, expanded = false }: {
  dados: MesData[]; meta?: number; linhaExtra?: LinhaExtra; expanded?: boolean;
}) {
  if (dados.length < 2) return null;

  const W = 600;
  const H = expanded ? 300 : 145;
  const PAD_L = 32;
  const PAD_R = 16;
  const PAD_T = 20;
  const PAD_B = 24;
  const innerW = W - PAD_L - PAD_R;
  const innerH = H - PAD_T - PAD_B;

  const n = dados.length;
  const xPos = (i: number) => PAD_L + (i / (n - 1)) * innerW;
  const yPos = (v: number) => PAD_T + innerH - (Math.min(100, Math.max(0, v)) / 100) * innerH;

  function buildPath(points: (number | null)[], color: string, dashed = false, width = 2) {
    let path = "";
    for (let i = 0; i < points.length; i++) {
      const v = points[i];
      if (v === null) { path = ""; continue; }
      const x = xPos(i); const y = yPos(v);
      path = path ? path + ` L ${x} ${y}` : `M ${x} ${y}`;
    }
    if (!path) return null;
    return (
      <path d={path} fill="none" stroke={color} strokeWidth={width}
        strokeLinecap="round" strokeLinejoin="round"
        strokeDasharray={dashed ? "5 3" : undefined} />
    );
  }

  const hasProf = dados.some(d => d.profPerc !== null);
  const yMeta = yPos(meta);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: "block", maxHeight: expanded ? undefined : 145 }}>
      {/* Grid lines */}
      {[0, 25, 50, 75, 100].map((v) => {
        const y = yPos(v);
        return (
          <g key={v}>
            <line x1={PAD_L} y1={y} x2={W - PAD_R} y2={y} stroke="#e5e7eb" strokeWidth="1" />
            <text x={PAD_L - 3} y={y + 3.5} textAnchor="end" fontSize="8" fill="#9ca3af">{v}%</text>
          </g>
        );
      })}

      {/* Meta line */}
      <line x1={PAD_L} y1={yMeta} x2={W - PAD_R} y2={yMeta} stroke="#f59e0b" strokeWidth="1" strokeDasharray="4 3" />
      <text x={W - PAD_R + 2} y={yMeta + 3.5} fontSize="7.5" fill="#f59e0b">meta</text>

      {/* Geral line (gray, dashed) */}
      {buildPath(dados.map(d => d.geralPerc), "#94a3b8", true)}

      {/* Linha extra — modalidade (solid, cor própria) */}
      {linhaExtra && buildPath(linhaExtra.dados, linhaExtra.color)}

      {/* Professor line (blue, solid) */}
      {buildPath(dados.map(d => d.profPerc), "#3b82f6")}

      {/* Dots + labels — geral (mostrado quando não há linha de professor) */}
      {dados.map((d, i) => {
        if (d.geralPerc === null) return null;
        const x = xPos(i); const y = yPos(d.geralPerc);
        return (
          <g key={`dot-g-${i}`}>
            <circle cx={x} cy={y} r="3" fill="#94a3b8" />
            {!hasProf && (
              <text x={x} y={y - 6} textAnchor="middle" fontSize="8" fill="#64748b" fontWeight="600">
                {d.geralPerc.toFixed(0)}%
              </text>
            )}
          </g>
        );
      })}

      {/* Dots + labels — linha extra (modalidade), abaixo dos dots */}
      {linhaExtra && dados.map((d, i) => {
        const v = linhaExtra.dados[i];
        if (v === null) return null;
        const x = xPos(i); const y = yPos(v);
        return (
          <g key={`dot-e-${i}`}>
            <circle cx={x} cy={y} r="3.5" fill={linhaExtra.color} />
            <text x={x} y={y + 14} textAnchor="middle" fontSize="8" fill={linhaExtra.color} fontWeight="600">
              {v.toFixed(0)}%
            </text>
          </g>
        );
      })}

      {/* Dots + labels — professor (azul, acima) */}
      {dados.map((d, i) => {
        if (d.profPerc === null) return null;
        const x = xPos(i); const y = yPos(d.profPerc);
        return (
          <g key={`dot-p-${i}`}>
            <circle cx={x} cy={y} r="3.5" fill="#3b82f6" />
            <text x={x} y={y - 6} textAnchor="middle" fontSize="8" fill="#3b82f6" fontWeight="600">
              {d.profPerc.toFixed(0)}%
            </text>
          </g>
        );
      })}

      {/* X axis labels */}
      {dados.map((d, i) => (
        <text key={`lbl-${i}`} x={xPos(i)} y={H - 4} textAnchor="middle" fontSize="8.5" fill="#6b7280">
          {d.label}
        </text>
      ))}
    </svg>
  );
}

// ── CalendarioMes ─────────────────────────────────────────────────────────────

function CalendarioMes({ ano, mes, dateMap, turnoFiltro }: {
  ano: number; mes: number; dateMap: Map<string, any[]>; turnoFiltro: string;
}) {
  const hoje = new Date();
  const primeiroDia = new Date(ano, mes - 1, 1).getDay();
  const ultimoDia = new Date(ano, mes, 0).getDate();
  const cells: (number | null)[] = Array(primeiroDia).fill(null);
  for (let d = 1; d <= ultimoDia; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    <div className="bg-white border rounded-lg p-3">
      <p className="text-xs font-semibold text-center text-gray-600 mb-2">{MESES_NOME[mes - 1]} {ano}</p>
      <div className="grid grid-cols-7 gap-0.5">
        {DIAS_ABREV.map((d, i) => (
          <div key={i} className="h-5 flex items-center justify-center text-[10px] text-gray-400 font-medium">{d}</div>
        ))}
        {cells.map((d, i) => {
          if (!d) return <div key={i} className="h-8" />;
          const key = `${ano}-${String(mes).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
          const todasAulas = dateMap.get(key) ?? [];
          const aulas = turnoFiltro === "todos" ? todasAulas : todasAulas.filter((a: any) => getTurnoKey(a.horario_inicio) === turnoFiltro);
          const temAula = aulas.length > 0;
          const todasCanceladas = temAula && aulas.every((a: any) => a.status === "Cancelada");
          const temRealizada = aulas.some((a: any) => a.status === "Realizada");
          const isHoje = hoje.getFullYear() === ano && hoje.getMonth()+1 === mes && hoje.getDate() === d;

          // Turnos presentes no dia (para dots)
          const turnosNoDia = turnoFiltro === "todos"
            ? Array.from(new Set(todasAulas.map((a: any) => getTurnoKey(a.horario_inicio))))
            : [];

          let cls = "text-gray-500";
          if (todasCanceladas) cls = "bg-red-100 text-red-500";
          else if (temRealizada) cls = "bg-green-500 text-white font-semibold";
          else if (temAula) cls = "bg-blue-500 text-white font-semibold";
          else if (isHoje) cls = "ring-2 ring-blue-400 text-blue-600 font-semibold";

          const turnoInfo = TURNOS.find(t => t.key !== "todos" && todasAulas.some((a: any) => getTurnoKey(a.horario_inicio) === t.key));
          const title = temAula
            ? `${aulas.length} aula(s) · ${aulas.map((a: any) => `${a.horario_inicio?.slice(0,5)} ${a.status}`).join(", ")}`
            : undefined;

          return (
            <div key={i} className="flex flex-col items-center h-8 gap-0.5">
              <span className={cn("h-6 w-6 flex items-center justify-center rounded-full text-[11px]", cls)} title={title}>
                {d}
              </span>
              {/* Dots de turno (só quando filtro = todos) */}
              {turnoFiltro === "todos" && turnosNoDia.length > 0 && (
                <div className="flex gap-0.5">
                  {turnosNoDia.map(tk => {
                    const t = TURNOS.find(x => x.key === tk);
                    return t ? <span key={tk} className={cn("w-1.5 h-1.5 rounded-full", t.dot)} /> : null;
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── ProfessorModal ────────────────────────────────────────────────────────────

function ProfessorModal({ prof, defaultInicio, defaultFim, onClose, importarDiario: importarDiaroProp, importando: importandoProp, diarioInfoGlobal, podeComandar }: {
  prof: any; defaultInicio: string; defaultFim: string; onClose: () => void;
  importarDiario: (file: File) => void;
  importando: boolean;
  diarioInfoGlobal: any;
  podeComandar: boolean;
}) {
  const [inicio, setInicio] = useState(defaultInicio);
  const [fim, setFim] = useState(defaultFim);
  const [turnoFiltro, setTurnoFiltro] = useState("todos");
  const [aba, setAba] = useState<"planejado" | "diario" | "ponto">("planejado");
  const dataInicio = `${inicio}-01`;
  const dataFim = ultimoDiaMes(fim);

  const { data: aulasRaw = [], isLoading } = useQuery({
    queryKey: ["prof-aulas-reg", prof.professor_id, inicio, fim],
    queryFn: () => planejamentoApi.cronograma({ professor_id: prof.professor_id, data_inicio: dataInicio, data_fim: dataFim, limit: 2000 }),
    staleTime: 60_000,
  });
  const { data: regencia } = useQuery({
    queryKey: ["prof-regencia-reg", prof.professor_id, inicio, fim],
    queryFn: () => professoresApi.regencia(prof.professor_id, { data_inicio: dataInicio, data_fim: dataFim }),
    staleTime: 60_000,
  });

  const { data: comparacao, isLoading: loadingComp } = useQuery({
    queryKey: ["diario-comp", prof.professor_id, inicio, fim],
    queryFn: () => diarioApi.comparacao(prof.professor_id, dataInicio, dataFim),
    enabled: aba === "diario" || aba === "ponto",
    staleTime: 60_000,
  });

  // Mesmos professores retirados da média na lista de Regência
  const excluirGeral = useMemo(() => {
    try {
      const ids = JSON.parse(localStorage.getItem("regencia-excluidos") || "[]") as number[];
      return ids.sort((a, b) => a - b).join(",") || undefined;
    } catch { return undefined; }
  }, []);
  const { data: geralMensal = [] } = useQuery({
    queryKey: ["regencia-mensal-geral", dataInicio, dataFim, excluirGeral],
    queryFn: () => professoresApi.regenciaMensal({ data_inicio: dataInicio, data_fim: dataFim, excluir: excluirGeral }),
    staleTime: 120_000,
  });

  const { data: pontoInfo } = useQuery({
    queryKey: ["ponto-info"],
    queryFn: () => pontoApi.info(),
    staleTime: 300_000,
  });
  const { data: pontoProfessor, isLoading: loadingPonto } = useQuery({
    queryKey: ["ponto-prof", prof.professor_id, inicio, fim],
    queryFn: () => pontoApi.professor(prof.professor_id, dataInicio, dataFim),
    enabled: aba === "ponto",
    staleTime: 60_000,
  });
  const qc = useQueryClient();

  function handleFileDiario(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) importarDiaroProp(file);
    e.target.value = "";
  }

  const meses = useMemo(() => mesesNaJanela(inicio, fim), [inicio, fim]);

  // Regência mensal do professor — calculada a partir das aulas já carregadas
  const lineChartDados = useMemo((): MesData[] => {
    if (meses.length < 2) return [];
    const geralByMes = Object.fromEntries((geralMensal as any[]).map((g: any) => [g.mes, g.media_percentual]));
    return meses.map(({ ano, mes }) => {
      const mesKey = `${ano}-${String(mes).padStart(2, "0")}`;
      const mesInicio = `${mesKey}-01`;
      const ultimo = new Date(ano, mes, 0).getDate();
      const mesFim = `${mesKey}-${String(ultimo).padStart(2, "0")}`;
      // Deduplica slots do professor neste mês
      const slots = new Map<string, any>();
      for (const a of aulasRaw as any[]) {
        if (!a.data?.startsWith(mesKey)) continue;
        const k = `${a.data}|${a.horario_inicio}|${a.horario_fim}`;
        if (!slots.has(k)) slots.set(k, a);
      }
      const horasMin = [...slots.values()].reduce((s, a) => s + horasAula(a.horario_inicio, a.horario_fim), 0);
      const semanas = semanasUteis(mesInicio, mesFim);
      const horasPer = (prof.horas_contratadas || 0) * semanas;
      const profPerc = horasPer > 0 ? Math.min(100, (horasMin / horasPer) * 100) : 0;
      return {
        mes: mesKey,
        label: `${MESES_PT[mes - 1]}/${String(ano).slice(2)}`,
        profPerc,
        geralPerc: geralByMes[mesKey] ?? null,
      };
    });
  }, [meses, aulasRaw, geralMensal, prof.horas_contratadas]);

  const dateMap = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const a of aulasRaw as any[]) {
      if (!a.data) continue;
      const existing = map.get(a.data) ?? [];
      existing.push(a);
      map.set(a.data, existing);
    }
    return map;
  }, [aulasRaw]);

  // Aulas filtradas pelo turno selecionado
  const aulasFiltered = useMemo(() =>
    turnoFiltro === "todos"
      ? (aulasRaw as any[])
      : (aulasRaw as any[]).filter(a => getTurnoKey(a.horario_inicio) === turnoFiltro),
    [aulasRaw, turnoFiltro]
  );

  // Quantos turnos distintos o professor tem aulas (Realizada ou Agendada)?
  const turnosAtivos = useMemo(() => {
    const aptas = (aulasRaw as any[]).filter(a => a.status === "Realizada" || a.status === "Agendada");
    return new Set(aptas.map(a => getTurnoKey(a.horario_inicio)));
  }, [aulasRaw]);

  // Horas do turno selecionado (aulas aptas)
  const horasTurno = useMemo(() =>
    aulasFiltered
      .filter(a => a.status === "Realizada" || a.status === "Agendada")
      .reduce((s: number, a: any) => s + horasAula(a.horario_inicio, a.horario_fim), 0),
    [aulasFiltered]
  );

  // Base proporcional: divide horas_periodo pelo nº de turnos ativos quando filtrando por turno
  const horasPeriodo = (regencia as any)?.horas_periodo ?? 0;
  const numTurnos = turnosAtivos.size || 1;
  const periodoEfetivo = turnoFiltro === "todos" ? horasPeriodo : horasPeriodo / numTurnos;
  const percentualTurno = periodoEfetivo > 0 ? (horasTurno / periodoEfetivo) * 100 : 0;

  const totalHoras = aulasFiltered.reduce((s: number, a: any) => s + horasAula(a.horario_inicio, a.horario_fim), 0);
  const totalAulas = aulasFiltered.length;
  const gridCols = meses.length <= 1 ? "grid-cols-1" : meses.length <= 2 ? "grid-cols-2" : meses.length <= 4 ? "grid-cols-2" : "grid-cols-3";

  const turnoAtivo = TURNOS.find(t => t.key === turnoFiltro)!;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-6xl mx-4 max-h-[95vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-6 py-4 border-b shrink-0">
          <div className="flex items-center gap-4 min-w-0">
            {prof.foto ? (
              <img src={prof.foto} alt={prof.nome} className="w-24 h-24 rounded-lg object-cover object-top shrink-0 border-2 border-gray-200 shadow-sm" />
            ) : (
              <div className="w-24 h-24 rounded-lg bg-primary/10 flex items-center justify-center shrink-0 border-2 border-primary/10">
                <span className="text-3xl font-bold text-primary select-none">{getInitials(prof.nome)}</span>
              </div>
            )}
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-gray-900 truncate">{prof.nome}</h2>
              <p className="text-sm text-gray-500">{prof.tipo} · {prof.horas_contratadas}h/semana contratadas</p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-full hover:bg-gray-100 text-gray-500"><X className="h-5 w-5" /></button>
        </div>

        {/* Abas */}
        <div className="flex border-b px-6 shrink-0">
          {([
            { key: "planejado", label: "Planejado", icon: CalendarCheck },
            { key: "diario",    label: "Diário / Executado", icon: BookOpen },
            { key: "ponto",     label: "Ponto Batido", icon: Clock },
          ] as const).map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              onClick={() => setAba(key)}
              className={cn(
                "flex items-center gap-1.5 px-4 py-3 text-sm font-medium border-b-2 transition-colors",
                aba === key
                  ? "border-blue-600 text-blue-600"
                  : "border-transparent text-gray-500 hover:text-gray-700"
              )}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </div>

        <div className="overflow-y-auto flex-1 p-6 space-y-5">
        {aba === "ponto" ? (
          <PontoTab
            prof={prof}
            dataInicio={dataInicio}
            dataFim={dataFim}
            inicio={inicio}
            fim={fim}
            setInicio={setInicio}
            setFim={setFim}
            pontoInfo={pontoInfo}
            pontoProfessor={pontoProfessor}
            loadingPonto={loadingPonto}
            regencia={regencia}
            comparacao={comparacao}
          />
        ) : aba === "diario" ? (
          <DiarioTab
            prof={prof}
            dataInicio={dataInicio}
            dataFim={dataFim}
            inicio={inicio}
            fim={fim}
            setInicio={setInicio}
            setFim={setFim}
            diarioInfo={diarioInfoGlobal}
            comparacao={comparacao}
            loadingComp={loadingComp}
            importando={importandoProp}
            handleFileDiario={handleFileDiario}
            regencia={regencia}
            podeComandar={podeComandar}
          />
        ) : (<>
          {/* Período + filtro de turno */}
          <div className="flex items-center gap-4 flex-wrap">
            <span className="text-sm text-gray-600 font-medium">Período:</span>
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-500">De</span>
              <input type="month" value={inicio} onChange={e => setInicio(e.target.value)} className="border rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400" />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-500">Até</span>
              <input type="month" value={fim} onChange={e => setFim(e.target.value)} className="border rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400" />
            </div>
            {/* Botões de turno */}
            <div className="flex items-center gap-1 ml-auto bg-gray-100 rounded-lg p-1">
              {TURNOS.map(t => (
                <button
                  key={t.key}
                  onClick={() => setTurnoFiltro(t.key)}
                  className={cn(
                    "px-3 py-1 rounded-md text-xs font-medium transition-all",
                    turnoFiltro === t.key
                      ? t.key === "todos"
                        ? "bg-white shadow text-gray-800"
                        : cn("text-white shadow", t.color)
                      : "text-gray-500 hover:text-gray-800"
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Stats */}
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-lg bg-blue-50 border border-blue-100 p-4 text-center">
              <p className="text-xs text-blue-600 font-medium">CH no Período</p>
              <p className="text-2xl font-bold text-blue-800 mt-1">{totalHoras.toFixed(1)}h</p>
              {turnoFiltro !== "todos" && <p className="text-[10px] text-blue-400 mt-0.5">{turnoAtivo.label}</p>}
              {turnoFiltro === "todos" && regencia && (() => {
                const dedup = (regencia as any).horas_ministradas ?? 0;
                return Math.abs(totalHoras - dedup) > 0.1 ? (
                  <p className="text-[10px] text-blue-400 mt-0.5">{dedup.toFixed(1)}h únicas (exclui simultâneas)</p>
                ) : null;
              })()}
            </div>
            <div className="rounded-lg bg-green-50 border border-green-100 p-4 text-center">
              <p className="text-xs text-green-600 font-medium">Total de Aulas</p>
              <p className="text-2xl font-bold text-green-800 mt-1">{totalAulas}</p>
              {turnoFiltro !== "todos" && <p className="text-[10px] text-green-400 mt-0.5">{turnoAtivo.label}</p>}
            </div>
            <div className="rounded-lg bg-indigo-50 border border-indigo-100 p-4 text-center relative group">
              <p className="text-xs text-indigo-600 font-medium">Regência do Período</p>
              <p className="text-2xl font-bold text-indigo-800 mt-1">
                {turnoFiltro === "todos"
                  ? (regencia ? `${(regencia as any).percentual_regencia?.toFixed(1)}%` : "—")
                  : `${percentualTurno.toFixed(1)}%`
                }
              </p>
              {turnoFiltro !== "todos" && (
                <p className="text-[10px] text-indigo-400 mt-0.5">
                  {horasTurno.toFixed(1)}h / {periodoEfetivo.toFixed(0)}h ({numTurnos} turno{numTurnos > 1 ? "s" : ""})
                </p>
              )}
              {turnoFiltro === "todos" && (regencia as any)?.horas_excedentes > 0 && (
                <p className="text-[10px] text-amber-500 mt-0.5">
                  +{(regencia as any).horas_excedentes.toFixed(1)}h acima da CH mínima
                </p>
              )}
              {turnoFiltro === "todos" && regencia && (
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-20 hidden group-hover:block pointer-events-none">
                  <div className="bg-gray-900 text-white text-xs rounded-lg px-3 py-2 whitespace-nowrap shadow-lg">
                    <div className="flex justify-between gap-4">
                      <span className="text-gray-400">CH de produção</span>
                      <span className="font-semibold">{((regencia as any).horas_ministradas ?? 0).toFixed(1)}h</span>
                    </div>
                    <div className="flex justify-between gap-4 mt-1">
                      <span className="text-gray-400">CH de trabalho</span>
                      <span className="font-semibold">{((regencia as any).horas_periodo ?? 0).toFixed(1)}h</span>
                    </div>
                    <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-gray-900" />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Gráfico de linha mensal */}
          {lineChartDados.length >= 2 && (
            <div className="border rounded-lg p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-gray-700">Evolução da Regência por Mês</h3>
                <div className="flex items-center gap-4 text-xs text-gray-500">
                  <span className="flex items-center gap-1.5">
                    <span className="w-5 border-t-2 border-blue-500 inline-block" />
                    {prof.nome.split(" ")[0]}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-5 border-t-2 border-slate-400 border-dashed inline-block" />
                    Média geral
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-5 border-t border-amber-400 border-dashed inline-block" />
                    Meta 70%
                  </span>
                </div>
              </div>
              <RegenciaLineChart dados={lineChartDados} />
            </div>
          )}

          {/* Observação Horista — horas excedentes */}
          {(regencia as any)?.observacao && (
            <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              <Info className="h-4 w-4 mt-0.5 shrink-0 text-amber-500" />
              <div>
                <span className="font-semibold">Horas excedentes registradas · </span>
                {(regencia as any).observacao}
              </div>
            </div>
          )}

          {/* Calendário */}
          <div className="border rounded-lg p-4">
            <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
              <h3 className="text-sm font-semibold text-gray-700">Calendário de Aulas</h3>
              <div className="flex items-center gap-3 text-xs text-gray-500 flex-wrap">
                <span className="flex items-center gap-1"><span className="w-3 h-3 rounded-full bg-green-500 inline-block" />Realizada</span>
                <span className="flex items-center gap-1"><span className="w-3 h-3 rounded-full bg-blue-500 inline-block" />Agendada</span>
                <span className="flex items-center gap-1"><span className="w-3 h-3 rounded-full bg-red-100 border border-red-200 inline-block" />Cancelada</span>
                {turnoFiltro === "todos" && (
                  <>
                    <span className="text-gray-300">|</span>
                    <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-amber-400 inline-block" />Manhã</span>
                    <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-blue-400 inline-block" />Tarde</span>
                    <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-indigo-500 inline-block" />Noite</span>
                  </>
                )}
              </div>
            </div>
            {isLoading ? <div className="text-center text-gray-400 py-8 text-sm">Carregando...</div> : (
              <div className={cn("grid gap-3", gridCols)}>
                {meses.map(({ ano, mes }) => (
                  <CalendarioMes key={`${ano}-${mes}`} ano={ano} mes={mes} dateMap={dateMap} turnoFiltro={turnoFiltro} />
                ))}
              </div>
            )}
          </div>

          {/* Tabela de aulas */}
          <div>
            <h3 className="text-sm font-semibold text-gray-700 mb-2">
              Aulas no Período ({totalAulas}{turnoFiltro !== "todos" ? ` · ${turnoAtivo.label}` : ""})
            </h3>
            {isLoading ? (
              <div className="text-center text-gray-400 py-6 text-sm">Carregando...</div>
            ) : totalAulas === 0 ? (
              <div className="text-center text-gray-400 py-8 text-sm border rounded-lg">Nenhuma aula encontrada.</div>
            ) : (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-gray-50 border-b">
                      {["Data","Turno","Horário","Evento / Turma","UC / Disciplina","Ambiente","Status"].map(h => (
                        <th key={h} className="px-3 py-2 text-left font-semibold text-gray-600 whitespace-nowrap">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {aulasFiltered.slice().sort((a: any, b: any) => a.data > b.data ? 1 : -1).map((a: any, i: number) => {
                      const tk = getTurnoKey(a.horario_inicio);
                      const turnoInfo = TURNOS.find(t => t.key === tk);
                      return (
                        <tr key={a.id ?? i} className={cn("border-b last:border-0", i % 2 === 0 ? "bg-white" : "bg-gray-50")}>
                          <td className="px-3 py-2 whitespace-nowrap">{fmtData(a.data)}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span className={cn("px-1.5 py-0.5 rounded text-[10px] font-semibold text-white", turnoInfo?.color ?? "bg-gray-400")}>
                              {turnoInfo?.label ?? "—"}
                            </span>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-gray-500">{a.horario_inicio?.slice(0,5)} – {a.horario_fim?.slice(0,5)}</td>
                          <td className="px-3 py-2 max-w-[180px] truncate">{a.nome_evento || "—"}</td>
                          <td className="px-3 py-2 max-w-[150px] truncate text-gray-500">{a.uc_nome || "—"}</td>
                          <td className="px-3 py-2 whitespace-nowrap text-gray-500">{a.ambiente || "—"}</td>
                          <td className="px-3 py-2">
                            <span className={cn("px-2 py-0.5 rounded text-xs font-medium", STATUS_CHIP[a.status] ?? "bg-gray-100 text-gray-600")}>{a.status}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>)}
        </div>
      </div>
    </div>
  );
}

// ── PontoTab ──────────────────────────────────────────────────────────────────

/**
 * Regência exibida no card (e usada na ordenação), na mesma regra do detalhe do professor:
 * real = horas do diário ÷ horas batidas no ponto do período; sem ponto, diário ÷ CH de trabalho;
 * sem diário, a regência planejada.
 */
function regenciaDoCard(p: any, diarioStats?: Record<string, number>, pontoStats?: Record<string, number>) {
  const id = String(p.professor_id);
  const dioH = diarioStats?.[id];
  const pontoH = pontoStats?.[id];
  const hp = p.horas_periodo ?? 0;
  if (dioH != null && pontoH != null && pontoH > 0) {
    return { perc: (dioH / pontoH) * 100, tipo: "real" as const, detalhe: `${dioH.toFixed(1)}h diário ÷ ${fmtHoras(pontoH)} ponto` };
  }
  if (dioH != null && hp > 0) {
    return { perc: (dioH / hp) * 100, tipo: "diário" as const, detalhe: `${dioH.toFixed(1)}h diário ÷ ${hp.toFixed(1)}h CH trabalho` };
  }
  return { perc: p.percentual_regencia ?? 0, tipo: null, detalhe: `${(p.horas_ministradas ?? 0).toFixed(1)}h ministradas` };
}

function fmtHoras(h: number): string {
  const neg = h < 0;
  const abs = Math.abs(h);
  const hh = Math.floor(abs);
  const mm = Math.round((abs - hh) * 60);
  return `${neg ? "-" : ""}${hh}:${String(mm).padStart(2, "0")}`;
}

function PontoTab({ prof, dataInicio, dataFim, inicio, fim, setInicio, setFim, pontoInfo, pontoProfessor, loadingPonto, regencia, comparacao }: {
  prof: any; dataInicio: string; dataFim: string; inicio: string; fim: string;
  setInicio: (v: string) => void; setFim: (v: string) => void;
  pontoInfo: any; pontoProfessor: any; loadingPonto: boolean;
  regencia: any; comparacao: any;
}) {
  const registros: any[] = pontoProfessor?.registros ?? [];
  const totais = pontoProfessor?.totais ?? { horas_efetivas: 0, horas_extras: 0, horas_total: 0 };

  // Regências para o dashboard
  const chPlan  = (regencia as any)?.horas_ministradas ?? 0;
  const chTrab  = (regencia as any)?.horas_periodo ?? 0;
  const percPlan = (regencia as any)?.percentual_regencia ?? 0;

  // Horas executadas (diário dedup) — recalcula igual ao DiarioTab
  const planejadas: any[] = comparacao?.planejadas ?? [];
  const soDiario: any[]   = comparacao?.somente_diario ?? [];
  const horasExec = useMemo(() => {
    // Calculado no backend (mesma conta do cartão): turmas no mesmo horário contam uma vez
    if (comparacao?.horas_executadas != null) return comparacao.horas_executadas as number;
    const slotsVistos = new Set<string>();
    let total = 0;
    for (const a of planejadas) {
      if (!a.diario) continue;
      const chave = `${a.data}|${a.horario_inicio ?? ""}`;
      if (slotsVistos.has(chave)) continue;
      slotsVistos.add(chave);
      const d = a.diario;
      if (d.qtde_horas != null && d.qtde_horas > 0) total += d.qtde_horas;
      else if (d.hora_inicio && d.hora_termino) total += horasAula(d.hora_inicio, d.hora_termino);
      else total += horasAula(a.horario_inicio, a.horario_fim);
    }
    for (const d of soDiario) {
      const chave = `${d.data}|${d.hora_inicio ?? ""}`;
      if (slotsVistos.has(chave)) continue;
      slotsVistos.add(chave);
      if (d.qtde_horas != null && d.qtde_horas > 0) total += d.qtde_horas;
      else if (d.hora_inicio && d.hora_termino) total += horasAula(d.hora_inicio, d.hora_termino);
    }
    return total;
  }, [comparacao, planejadas, soDiario]);

  const percDiario = chTrab > 0 ? (horasExec / chTrab) * 100 : null;
  const percReal   = totais.horas_total > 0 ? (horasExec / totais.horas_total) * 100 : null;

  const semPonto = registros.length === 0 && !loadingPonto;

  return (
    <div className="space-y-5">
      {/* Controles */}
      <div className="flex items-center gap-4 flex-wrap">
        <span className="text-sm text-gray-600 font-medium">Período:</span>
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-500">De</span>
          <input type="month" value={inicio} onChange={e => setInicio(e.target.value)} className="border rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400" />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-500">Até</span>
          <input type="month" value={fim} onChange={e => setFim(e.target.value)} className="border rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400" />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-xs text-gray-400">
            {pontoInfo?.importado_em
              ? <>Horas da Gestão de Ponto · atualizada em {new Date(pontoInfo.importado_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</>
              : "Horas da Gestão de Ponto · ainda sem TXT mensais importados"}
          </span>
        </div>
      </div>

      {/* Dashboard de regência */}
      <div className="rounded-xl border border-gray-200 bg-gray-50 p-5">
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-4">Dashboard de Regência</p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {/* Planejada */}
          <div className="rounded-lg bg-blue-50 border border-blue-100 p-4 text-center">
            <p className="text-[10px] text-blue-500 font-medium uppercase tracking-wide">Regência Planejada</p>
            <p className="text-2xl font-bold text-blue-700 mt-1">{percPlan.toFixed(1)}%</p>
            <p className="text-[10px] text-blue-400 mt-1">{chPlan.toFixed(1)}h prod. / {chTrab.toFixed(1)}h trab.</p>
          </div>
          {/* Diário */}
          <div className={cn("rounded-lg border p-4 text-center",
            percDiario === null ? "bg-gray-50 border-gray-200" :
            percDiario >= 70 ? "bg-indigo-50 border-indigo-100" :
            percDiario >= 50 ? "bg-yellow-50 border-yellow-100" : "bg-red-50 border-red-100"
          )}>
            <p className={cn("text-[10px] font-medium uppercase tracking-wide",
              percDiario === null ? "text-gray-400" :
              percDiario >= 70 ? "text-indigo-500" :
              percDiario >= 50 ? "text-yellow-600" : "text-red-500"
            )}>Regência do Diário</p>
            <p className={cn("text-2xl font-bold mt-1",
              percDiario === null ? "text-gray-400" :
              percDiario >= 70 ? "text-indigo-700" :
              percDiario >= 50 ? "text-yellow-700" : "text-red-700"
            )}>{percDiario !== null ? `${percDiario.toFixed(1)}%` : "—"}</p>
            <p className="text-[10px] text-gray-400 mt-1">{horasExec.toFixed(1)}h exec. / {chTrab.toFixed(1)}h trab.</p>
          </div>
          {/* Ponto */}
          <div className="rounded-lg bg-slate-50 border border-slate-200 p-4 text-center">
            <p className="text-[10px] text-slate-500 font-medium uppercase tracking-wide">Horas no Ponto</p>
            <p className="text-2xl font-bold text-slate-700 mt-1">
              {totais.horas_total > 0 ? fmtHoras(totais.horas_total) : "—"}
            </p>
            <p className="text-[10px] text-slate-400 mt-1">
              {totais.horas_efetivas > 0 ? `${fmtHoras(totais.horas_efetivas)}h ef.` : "—"}
              {totais.horas_extras > 0 ? ` · +${fmtHoras(totais.horas_extras)}h extra` : ""}
            </p>
          </div>
          {/* Regência Real */}
          <div className={cn("rounded-lg border p-4 text-center",
            percReal === null ? "bg-gray-50 border-gray-200" :
            percReal >= 70 ? "bg-green-50 border-green-100" :
            percReal >= 50 ? "bg-yellow-50 border-yellow-100" : "bg-red-50 border-red-100"
          )}>
            <p className={cn("text-[10px] font-medium uppercase tracking-wide",
              percReal === null ? "text-gray-400" :
              percReal >= 70 ? "text-green-600" :
              percReal >= 50 ? "text-yellow-600" : "text-red-600"
            )}>Regência Real</p>
            <p className={cn("text-2xl font-bold mt-1",
              percReal === null ? "text-gray-400" :
              percReal >= 70 ? "text-green-700" :
              percReal >= 50 ? "text-yellow-700" : "text-red-700"
            )}>{percReal !== null ? `${percReal.toFixed(1)}%` : "—"}</p>
            <p className="text-[10px] text-gray-400 mt-1">
              {percReal !== null ? `${horasExec.toFixed(1)}h diário ÷ ${fmtHoras(totais.horas_total)} ponto` : "sem dados de ponto"}
            </p>
          </div>
        </div>
        {/* Barra visual comparativa */}
        {totais.horas_total > 0 && (
          <div className="mt-4 space-y-2">
            {[
              { label: "Planejada", valor: chPlan, total: chTrab, cor: "bg-blue-400" },
              { label: "Diário (exec.)", valor: horasExec, total: chTrab, cor: "bg-indigo-500" },
              { label: "Ponto (total)", valor: totais.horas_total, total: Math.max(totais.horas_total, chTrab, horasExec, chPlan) + 1, cor: "bg-slate-400" },
            ].map(({ label, valor, total, cor }) => (
              <div key={label} className="flex items-center gap-3 text-xs">
                <span className="w-28 text-gray-500 shrink-0">{label}</span>
                <div className="flex-1 bg-gray-200 rounded-full h-2">
                  <div className={cn("h-2 rounded-full transition-all", cor)} style={{ width: `${Math.min(100, (valor / total) * 100)}%` }} />
                </div>
                <span className="w-14 text-right font-mono text-gray-700 shrink-0">{fmtHoras(valor)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Tabela mensal de ponto */}
      {loadingPonto ? (
        <div className="text-center text-gray-400 py-8 text-sm">Carregando...</div>
      ) : semPonto ? (
        <div className="flex flex-col items-center gap-3 py-10 text-center text-gray-400 border rounded-lg">
          <Clock className="h-10 w-10 text-gray-300" />
          <p className="text-sm font-medium">Nenhum registro de ponto encontrado para este período.</p>
          <p className="text-xs max-w-md">
            As horas vêm da Gestão de Ponto. Confira se os TXT mensais estão importados lá e se o professor
            tem o mesmo nome (ou e-mail) do cadastro do FPW.
          </p>
        </div>
      ) : (
        <div>
          <h3 className="text-sm font-semibold text-gray-700 mb-2">Registros de Ponto Mensal</h3>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-gray-50 border-b">
                  <th className="px-3 py-2 text-left font-semibold text-gray-600">Período</th>
                  <th className="px-3 py-2 text-right font-semibold text-gray-600">Horas Batidas</th>
                  <th className="px-3 py-2 text-right font-semibold text-gray-600">Banco de Horas</th>
                </tr>
              </thead>
              <tbody>
                {registros.map((r: any, i: number) => (
                  <tr key={r.id ?? i} className={cn("border-b last:border-0", i % 2 === 0 ? "bg-white" : "bg-gray-50/50")}>
                    <td className="px-3 py-2 text-gray-700">
                      {new Date(r.data_inicio + "T12:00:00").toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" })}
                      {" – "}
                      {new Date(r.data_fim + "T12:00:00").toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" })}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-gray-800 font-semibold">{fmtHoras(r.horas_total)}</td>
                    <td className={cn("px-3 py-2 text-right font-mono font-semibold",
                      r.horas_extras == null ? "text-gray-300" :
                      r.horas_extras > 0 ? "text-amber-600" : "text-red-500"
                    )}>
                      {r.horas_extras == null ? "—" : `${r.horas_extras > 0 ? "+" : ""}${fmtHoras(r.horas_extras)}`}
                    </td>
                  </tr>
                ))}
              </tbody>
              {registros.length > 1 && (
                <tfoot>
                  <tr className="bg-slate-50 border-t-2 border-slate-200">
                    <td className="px-3 py-2 font-semibold text-gray-700">Total acumulado</td>
                    <td className="px-3 py-2 text-right font-mono font-bold text-slate-800">{fmtHoras(totais.horas_total)}</td>
                    <td className={cn("px-3 py-2 text-right font-mono font-semibold",
                      totais.horas_extras === 0 ? "text-gray-300" :
                      totais.horas_extras > 0 ? "text-amber-600" : "text-red-500"
                    )}>
                      {totais.horas_extras === 0 ? "—" : `${totais.horas_extras > 0 ? "+" : ""}${fmtHoras(totais.horas_extras)}`}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ── DiarioTab ─────────────────────────────────────────────────────────────────

function DiarioTab({ prof, dataInicio, dataFim, inicio, fim, setInicio, setFim, diarioInfo, comparacao, loadingComp, importando, handleFileDiario, regencia, podeComandar }: {
  prof: any; dataInicio: string; dataFim: string; inicio: string; fim: string;
  setInicio: (v: string) => void; setFim: (v: string) => void;
  diarioInfo: any; comparacao: any; loadingComp: boolean;
  importando: boolean; handleFileDiario: (e: React.ChangeEvent<HTMLInputElement>) => void;
  regencia: any; podeComandar: boolean;
}) {
  const planejadas: any[] = comparacao?.planejadas ?? [];
  const soDiario: any[] = comparacao?.somente_diario ?? [];

  const comMatch = planejadas.filter(a => a.diario).length;
  const semMatch = planejadas.filter(a => !a.diario).length;

  // Regência executada: soma de horas do diário, deduplica por (data, horario_inicio)
  // para não contar aulas simultâneas de eventos diferentes mais de uma vez.
  const horasExec = useMemo(() => {
    // Calculado no backend (mesma conta do cartão): turmas no mesmo horário contam uma vez
    if (comparacao?.horas_executadas != null) return comparacao.horas_executadas as number;
    const slotsVistos = new Set<string>();
    let total = 0;
    for (const a of planejadas) {
      if (!a.diario) continue;
      const chave = `${a.data}|${a.horario_inicio ?? ""}`;
      if (slotsVistos.has(chave)) continue;
      slotsVistos.add(chave);
      const d = a.diario;
      if (d.qtde_horas != null && d.qtde_horas > 0) total += d.qtde_horas;
      else if (d.hora_inicio && d.hora_termino) total += horasAula(d.hora_inicio, d.hora_termino);
      else total += horasAula(a.horario_inicio, a.horario_fim);
    }
    for (const d of soDiario) {
      const chave = `${d.data}|${d.hora_inicio ?? ""}`;
      if (slotsVistos.has(chave)) continue;
      slotsVistos.add(chave);
      if (d.qtde_horas != null && d.qtde_horas > 0) total += d.qtde_horas;
      else if (d.hora_inicio && d.hora_termino) total += horasAula(d.hora_inicio, d.hora_termino);
    }
    return total;
  }, [comparacao, planejadas, soDiario]);

  const horasPeriodo = (regencia as any)?.horas_periodo ?? 0;
  const percentualExec = horasPeriodo > 0 ? (horasExec / horasPeriodo) * 100 : null;

  return (
    <div className="space-y-5">
      {/* Controles de período + import */}
      <div className="flex items-center gap-4 flex-wrap">
        <span className="text-sm text-gray-600 font-medium">Período:</span>
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-500">De</span>
          <input type="month" value={inicio} onChange={e => setInicio(e.target.value)} className="border rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400" />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-500">Até</span>
          <input type="month" value={fim} onChange={e => setFim(e.target.value)} className="border rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400" />
        </div>
        <div className="ml-auto flex items-center gap-2">
          {diarioInfo?.importado_em && (
            <span className="text-xs text-gray-400">
              Importado em {new Date(diarioInfo.importado_em).toLocaleDateString("pt-BR")} · {diarioInfo.total} registros
            </span>
          )}
          {podeComandar && (
            <label className={cn(
              "flex items-center gap-1.5 cursor-pointer px-3 py-2 rounded-lg border text-sm font-medium transition-colors",
              importando
                ? "bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed"
                : "bg-white border-blue-200 text-blue-700 hover:bg-blue-50"
            )}>
              <Upload className="h-4 w-4" />
              {importando ? "Importando..." : "Importar Excel do Diário"}
              <input type="file" accept=".xlsx,.xls" className="hidden" onChange={handleFileDiario} disabled={importando} />
            </label>
          )}
        </div>
      </div>

      {/* Painel comparativo planejado × executado */}
      {(planejadas.length > 0 || soDiario.length > 0) && regencia && (() => {
        const chPlan = (regencia as any).horas_ministradas ?? 0;
        const chTrab = horasPeriodo;
        const percPlan = (regencia as any).percentual_regencia ?? 0;
        const delta = horasExec - chPlan;
        const deltaPP = percentualExec !== null ? percentualExec - percPlan : null;
        const soDiarioH = soDiario.reduce((s: number, d: any) => {
          if (d.qtde_horas != null && d.qtde_horas > 0) return s + d.qtde_horas;
          if (d.hora_inicio && d.hora_termino) return s + horasAula(d.hora_inicio, d.hora_termino);
          return s;
        }, 0);
        return (
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-4">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">Comparativo CH</p>
            <div className="grid grid-cols-4 gap-3 text-center">
              <div>
                <p className="text-[10px] text-gray-400 mb-1">CH de trabalho</p>
                <p className="text-lg font-bold text-gray-700">{chTrab.toFixed(1)}h</p>
                <p className="text-[10px] text-gray-400 mt-0.5">base de cálculo</p>
              </div>
              <div>
                <p className="text-[10px] text-blue-500 mb-1">CH planejada</p>
                <p className="text-lg font-bold text-blue-700">{chPlan.toFixed(1)}h</p>
                <p className="text-[10px] text-blue-400 mt-0.5">{percPlan.toFixed(1)}% regência</p>
              </div>
              <div>
                <p className="text-[10px] text-indigo-500 mb-1">CH executada</p>
                <p className="text-lg font-bold text-indigo-700">{horasExec.toFixed(1)}h</p>
                <p className="text-[10px] text-indigo-400 mt-0.5">{percentualExec !== null ? `${percentualExec.toFixed(1)}%` : "—"} regência</p>
              </div>
              <div>
                <p className="text-[10px] text-gray-400 mb-1">Diferença</p>
                <p className={cn("text-lg font-bold", delta > 0.05 ? "text-amber-600" : delta < -0.05 ? "text-red-600" : "text-green-600")}>
                  {delta > 0.05 ? "+" : ""}{delta.toFixed(1)}h
                </p>
                {deltaPP !== null && (
                  <p className="text-[10px] text-gray-400 mt-0.5">{deltaPP > 0 ? "+" : ""}{deltaPP.toFixed(1)} p.p.</p>
                )}
                {Math.abs(delta) > 0.5 && soDiarioH > 0.1 && (
                  <p className="text-[10px] text-amber-500 mt-0.5">{soDiarioH.toFixed(1)}h só no diário</p>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Stats de conciliação */}
      {(planejadas.length > 0 || soDiario.length > 0) && (
        <div className="grid grid-cols-5 gap-3">
          <div className="rounded-lg bg-gray-50 border p-3 text-center">
            <p className="text-xs text-gray-500">Aulas Planejadas</p>
            <p className="text-xl font-bold text-gray-800">{planejadas.length}</p>
          </div>
          <div className="rounded-lg bg-green-50 border border-green-100 p-3 text-center">
            <p className="text-xs text-green-600">Com Registro</p>
            <p className="text-xl font-bold text-green-700">{comMatch}</p>
          </div>
          <div className="rounded-lg bg-red-50 border border-red-100 p-3 text-center">
            <p className="text-xs text-red-600">Sem Registro</p>
            <p className="text-xl font-bold text-red-700">{semMatch}</p>
          </div>
          <div className="rounded-lg bg-amber-50 border border-amber-100 p-3 text-center">
            <p className="text-xs text-amber-600">Só no Diário</p>
            <p className="text-xl font-bold text-amber-700">{soDiario.length}</p>
          </div>
          <div className={cn(
            "rounded-lg border p-3 text-center relative group",
            percentualExec === null ? "bg-gray-50" :
            percentualExec >= 70 ? "bg-indigo-50 border-indigo-100" :
            percentualExec >= 50 ? "bg-yellow-50 border-yellow-100" : "bg-red-50 border-red-100"
          )}>
            <p className={cn("text-xs font-medium",
              percentualExec === null ? "text-gray-500" :
              percentualExec >= 70 ? "text-indigo-600" :
              percentualExec >= 50 ? "text-yellow-600" : "text-red-600"
            )}>Regência Executada</p>
            <p className={cn("text-xl font-bold",
              percentualExec === null ? "text-gray-400" :
              percentualExec >= 70 ? "text-indigo-700" :
              percentualExec >= 50 ? "text-yellow-700" : "text-red-700"
            )}>
              {percentualExec !== null ? `${percentualExec.toFixed(1)}%` : "—"}
            </p>
            {horasExec > 0 && (
              <p className="text-[10px] text-gray-400 mt-0.5">{horasExec.toFixed(1)}h executadas</p>
            )}
            {percentualExec !== null && (
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-20 hidden group-hover:block pointer-events-none">
                <div className="bg-gray-900 text-white text-xs rounded-lg px-3 py-2 whitespace-nowrap shadow-lg">
                  <div className="flex justify-between gap-4">
                    <span className="text-gray-400">CH de produção</span>
                    <span className="font-semibold">{horasExec.toFixed(1)}h</span>
                  </div>
                  <div className="flex justify-between gap-4 mt-1">
                    <span className="text-gray-400">CH de trabalho</span>
                    <span className="font-semibold">{horasPeriodo.toFixed(1)}h</span>
                  </div>
                  <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-gray-900" />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tabela de comparação */}
      {loadingComp ? (
        <div className="text-center text-gray-400 py-10 text-sm">Carregando comparação...</div>
      ) : !diarioInfo?.total ? (
        <div className="flex flex-col items-center gap-3 py-12 text-center text-gray-400 border rounded-lg">
          <FileQuestion className="h-10 w-10 text-gray-300" />
          <p className="text-sm font-medium">Nenhum dado do diário importado ainda.</p>
          <p className="text-xs">Use o botão "Importar Diário" no topo da página para carregar a planilha (uma importação vale para todos os docentes).</p>
        </div>
      ) : planejadas.length === 0 ? (
        <div className="text-center text-gray-400 py-8 text-sm border rounded-lg">
          Nenhuma aula planejada para este professor no período.
        </div>
      ) : (
        <div className="space-y-4">
          {/* Tabela principal: Planejado × Diário */}
          <div>
            <h3 className="text-sm font-semibold text-gray-700 mb-2">Aulas Planejadas × Diário</h3>
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-gray-50 border-b">
                    <th className="px-3 py-2 text-left font-semibold text-gray-600 whitespace-nowrap">Data</th>
                    <th className="px-3 py-2 text-left font-semibold text-gray-600 whitespace-nowrap">Horário</th>
                    <th className="px-3 py-2 text-left font-semibold text-gray-600 whitespace-nowrap">Evento</th>
                    <th className="px-3 py-2 text-left font-semibold text-gray-600">Curso</th>
                    <th className="px-3 py-2 text-left font-semibold text-gray-600">Disciplina</th>
                    <th className="px-3 py-2 text-left font-semibold text-gray-600 whitespace-nowrap">Status</th>
                    <th className="px-3 py-2 text-left font-semibold text-gray-600 whitespace-nowrap">Situação</th>
                    <th className="px-3 py-2 text-left font-semibold text-gray-600">Diário — Evento</th>
                    <th className="px-3 py-2 text-left font-semibold text-gray-600">Diário — Componente</th>
                  </tr>
                </thead>
                <tbody>
                  {planejadas.map((a: any, i: number) => {
                    const d = a.diario;
                    // Situação: compara evento do diário com evento planejado
                    const semEvento = !a.evento_codigo;
                    const eventoDiv = d && a.evento_codigo && d.evento_codigo && a.evento_codigo !== d.evento_codigo;
                    let situacao: { label: string; cls: string };
                    if (!d) situacao = { label: "Não registrado", cls: "bg-red-100 text-red-700" };
                    else if (eventoDiv) situacao = { label: "Evento divergente", cls: "bg-orange-100 text-orange-700" };
                    else situacao = { label: "OK", cls: "bg-green-100 text-green-700" };

                    return (
                      <tr key={a.aula_id ?? i} className={cn("border-b last:border-0", i % 2 === 0 ? "bg-white" : "bg-gray-50/60")}>
                        <td className="px-3 py-2 whitespace-nowrap">{fmtData(a.data)}</td>
                        <td className="px-3 py-2 whitespace-nowrap text-gray-500 font-mono">{a.horario_inicio} – {a.horario_fim}</td>
                        {/* Evento planejado */}
                        <td className="px-3 py-2 whitespace-nowrap">
                          {a.evento_codigo ? (
                            <span className="font-mono font-semibold text-gray-700">{a.evento_codigo}</span>
                          ) : (
                            <span className="text-amber-500 flex items-center gap-1" title="Evento não vinculado ao planejamento">
                              <AlertTriangle className="h-3 w-3 inline" />
                              sem vínculo
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 min-w-[160px]">
                          <span className="text-gray-700">{a.evento_nome || (semEvento ? "—" : "—")}</span>
                        </td>
                        <td className="px-3 py-2 min-w-[180px]">
                          <span className="text-gray-800">{a.uc_nome || "—"}</span>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className={cn("px-1.5 py-0.5 rounded text-[10px] font-semibold", STATUS_CHIP[a.status] ?? "bg-gray-100 text-gray-600")}>
                            {a.status}
                          </span>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className={cn("px-2 py-0.5 rounded text-[10px] font-semibold", situacao.cls)}>{situacao.label}</span>
                        </td>
                        {/* Diário */}
                        <td className="px-3 py-2 whitespace-nowrap">
                          {d?.evento_codigo ? (
                            <span className={cn("font-mono font-semibold", eventoDiv ? "text-orange-600" : "text-gray-500")}>
                              {d.evento_codigo}
                            </span>
                          ) : <span className="text-gray-300">—</span>}
                          {d?.origem === "ead" && (
                            <span className="ml-1.5 rounded bg-teal-50 px-1.5 py-0.5 text-[9px] font-bold text-teal-700" title={`Diário EaD · ${d.hora_inicio ?? ""}–${d.hora_termino ?? ""}`}>EaD</span>
                          )}
                        </td>
                        <td className="px-3 py-2 min-w-[160px] text-gray-500">
                          {d?.componente_nome || <span className="text-gray-300">—</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Somente no diário */}
          {soDiario.length > 0 && (() => {
            // Agrupa por evento para facilitar análise
            const grupos = new Map<string, { codigo: string | null; nome: string | null; aulas: any[]; chTotal: number }>();
            for (const d of soDiario) {
              const key = d.evento_codigo ?? `sem-${d.evento_nome ?? "sem-evento"}`;
              if (!grupos.has(key)) grupos.set(key, { codigo: d.evento_codigo, nome: d.evento_nome, aulas: [], chTotal: 0 });
              const g = grupos.get(key)!;
              g.aulas.push(d);
              const ch = d.qtde_horas != null && d.qtde_horas > 0 ? d.qtde_horas
                : (d.hora_inicio && d.hora_termino ? horasAula(d.hora_inicio, d.hora_termino) : 0);
              g.chTotal += ch;
            }
            const totalSoH = Array.from(grupos.values()).reduce((s, g) => s + g.chTotal, 0);
            return (
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-semibold text-amber-700 flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4" />
                    Executado sem planejamento ({soDiario.length} registros · {totalSoH.toFixed(1)}h)
                  </h3>
                  <span className="text-[10px] text-gray-400">{grupos.size} evento{grupos.size !== 1 ? "s" : ""} distintos</span>
                </div>
                <div className="space-y-2">
                  {Array.from(grupos.entries()).map(([key, g]) => (
                    <div key={key} className="rounded-lg border border-amber-100 overflow-hidden">
                      {/* Cabeçalho do evento */}
                      <div className="bg-amber-50 px-3 py-2 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 min-w-0">
                          {g.codigo
                            ? <span className="font-mono font-bold text-amber-800 shrink-0">{g.codigo}</span>
                            : <span className="text-gray-400 text-xs italic shrink-0">Sem código</span>}
                          <span className="text-xs text-gray-600 truncate">{g.nome || "—"}</span>
                        </div>
                        <div className="flex items-center gap-3 shrink-0 text-xs">
                          <span className="text-amber-600">{g.aulas.length} aula{g.aulas.length !== 1 ? "s" : ""}</span>
                          <span className="font-semibold text-amber-800">{g.chTotal.toFixed(1)}h</span>
                        </div>
                      </div>
                      {/* Linhas de aulas */}
                      <table className="w-full text-xs border-collapse">
                        <tbody>
                          {g.aulas.map((d: any, i: number) => {
                            const ch = d.qtde_horas != null && d.qtde_horas > 0 ? d.qtde_horas
                              : (d.hora_inicio && d.hora_termino ? horasAula(d.hora_inicio, d.hora_termino) : 0);
                            return (
                              <tr key={d.id ?? i} className={cn("border-t border-amber-50", i % 2 === 0 ? "bg-white" : "bg-amber-50/20")}>
                                <td className="px-3 py-1.5 whitespace-nowrap text-gray-700">{fmtData(d.data)}</td>
                                <td className="px-3 py-1.5 whitespace-nowrap text-gray-500 font-mono">{d.hora_inicio} – {d.hora_termino}</td>
                                <td className="px-3 py-1.5 text-gray-500 min-w-[160px]">{d.componente_nome || "—"}</td>
                                <td className="px-3 py-1.5 text-gray-400 whitespace-nowrap">{d.ambiente || ""}</td>
                                <td className="px-3 py-1.5 text-right font-mono text-amber-700 whitespace-nowrap">{ch > 0 ? `${ch.toFixed(1)}h` : "—"}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}

// ── Constantes de modalidade ──────────────────────────────────────────────────

const MODALIDADES = [
  "11 - APRENDIZAGEM INDUSTRIAL BÁSICA - FORM. INICIAL",
  "3 - INICIAÇÃO PROFISSIONAL - FORM. INICIAL E CONTINUADA",
  "21 - QUALIFICAÇÃO PROFISSIONAL BÁSICA - FORM. INICIAL E CONTINUADA",
  "31 - HABILITAÇÃO TÉCNICA - EDUC. PROF. TÉCNICA",
  "33 - HABILITAÇÃO TÉCNICA A DISTÂNCIA - EDUC. PROF. TÉCNICA",
  "35 - TÉCNICO ENSINO MÉDIO - SEDUC",
  "41 - GRADUAÇÃO TECNOLÓGICA - EDUCAÇÃO SUPERIOR",
  "51 - APERFEIÇOAMENTO PROFISSIONAL - FORM. INICIAL E CONTINUADA",
  "53 - APERFEIÇOAMENTO PROFISSIONAL - EDU. PROF. TEC",
  "54 - APERFEIÇOAMENTO PROFISSIONAL - AÇÕES MÓVEIS",
  "81 - GRADUAÇÃO - BACHARELADO (SUPERIOR)",
  "91 - PÓS-GRADUAÇÃO LATO SENSU ESPECIALIZAÇÃO",
];

const TIPOS_QUADRO = new Set(["Mensalista", "Horista", "Inclusão em Folha"]);

// ── Constantes de status ──────────────────────────────────────────────────────

const FILTROS_STATUS = [
  { key: "todos", label: "Todos" },
  { key: "OK", label: "OK ≥70%", icon: CheckCircle, color: "text-green-700 bg-green-50 border-green-200" },
  { key: "Alerta", label: "Alerta 60–70%", icon: AlertTriangle, color: "text-yellow-700 bg-yellow-50 border-yellow-200" },
  { key: "Critico", label: "Crítico <60%", icon: AlertTriangle, color: "text-red-700 bg-red-50 border-red-200" },
  { key: "Sobrecarga", label: "Sobrecarga >90%", icon: Zap, color: "text-orange-700 bg-orange-50 border-orange-200" },
];

const STATUS_CARD_STYLE: Record<string, { bg: string; text: string; border: string; icon: any }> = {
  OK:         { bg: "bg-green-50",  text: "text-green-700",  border: "border-green-200",  icon: CheckCircle },
  Alerta:     { bg: "bg-yellow-50", text: "text-yellow-700", border: "border-yellow-200", icon: AlertTriangle },
  Critico:    { bg: "bg-red-50",    text: "text-red-700",    border: "border-red-200",    icon: AlertTriangle },
  Sobrecarga: { bg: "bg-orange-50", text: "text-orange-700", border: "border-orange-200", icon: Zap },
};

const STATUS_LABEL: Record<string, string> = { OK: "OK", Alerta: "Alerta", Critico: "Crítico", Sobrecarga: "Sobrecarga" };
const BAR_COLOR: Record<string, string> = { OK: "bg-green-500", Alerta: "bg-yellow-400", Critico: "bg-red-400", Sobrecarga: "bg-orange-400" };

function calcDisplayStatus(perc: number, _meta: number): string {
  if (perc >= 70) return "OK";
  if (perc >= 60) return "Alerta";
  return "Critico";
}

// ── RegenciaDiffTooltip ───────────────────────────────────────────────────────

function RegenciaDiffTooltip({ planejadoProfs, executadoProfs, children }: {
  planejadoProfs: { id: number; nome: string }[];
  executadoProfs: { id: number; nome: string }[];
  children: React.ReactNode;
}) {
  const [show, setShow] = useState(false);
  const executadoIds = new Set(executadoProfs.map(p => p.id));
  const planejadoIds = new Set(planejadoProfs.map(p => p.id));
  const apenasNoPlanejado = planejadoProfs.filter(p => !executadoIds.has(p.id));
  const apenasNoExecutado = executadoProfs.filter(p => !planejadoIds.has(p.id));

  if (apenasNoPlanejado.length === 0 && apenasNoExecutado.length === 0) return <>{children}</>;

  return (
    <div
      className="relative inline-flex items-center cursor-help"
      onMouseEnter={() => setShow(true)}
      onMouseLeave={() => setShow(false)}
    >
      {children}
      {show && (
        <div className="absolute z-50 top-full left-1/2 -translate-x-1/2 mt-2 w-72 bg-white border border-gray-200 rounded-xl shadow-2xl p-4 text-left pointer-events-none">
          <p className="text-xs font-bold text-gray-700 mb-3 border-b pb-2">Diferença planejado × executado</p>
          {apenasNoPlanejado.length > 0 && (
            <div className={apenasNoExecutado.length > 0 ? "mb-3" : ""}>
              <p className="text-[11px] font-semibold text-blue-600 mb-1.5 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-blue-500 inline-block shrink-0" />
                Sem diário — apenas planejado ({apenasNoPlanejado.length})
              </p>
              <ul className="space-y-0.5 max-h-48 overflow-y-auto">
                {apenasNoPlanejado.slice().sort((a, b) => a.nome.localeCompare(b.nome)).map(p => (
                  <li key={p.id} className="text-xs text-gray-700 truncate pl-3">{p.nome}</li>
                ))}
              </ul>
            </div>
          )}
          {apenasNoExecutado.length > 0 && (
            <div>
              <p className="text-[11px] font-semibold text-purple-600 mb-1.5 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-purple-500 inline-block shrink-0" />
                Apenas no executado ({apenasNoExecutado.length})
              </p>
              <ul className="space-y-0.5 max-h-48 overflow-y-auto">
                {apenasNoExecutado.slice().sort((a, b) => a.nome.localeCompare(b.nome)).map(p => (
                  <li key={p.id} className="text-xs text-gray-700 truncate pl-3">{p.nome}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Página principal ──────────────────────────────────────────────────────────

export default function RegenciaPage() {
  const me = getCurrentUser();
  const podeComandar = me?.perfil === "admin" || me?.perfil === "coordenador";

  const hoje = new Date();
  const mesAtual = yyyyMM(hoje.getFullYear(), hoje.getMonth() + 1);

  const [regInicio, setRegInicio] = useState("");
  const [regFim, setRegFim] = useState("");
  const [busca, setBusca] = useState("");
  const [filtroStatus, setFiltroStatus] = useState("todos");
  const [filtroQuadro, setFiltroQuadro] = useState<"todos" | "quadro" | "extraquadro">("quadro");
  const [filtroModalidades, setFiltroModalidades] = useState<string[]>([]);
  const [filtroArea, setFiltroArea] = useState<string>("");
  const [filtroCoord, setFiltroCoord] = useState<string>("");
  const [modalidadeOpen, setModalidadeOpen] = useState(false);
  const modalidadeRef = useRef<HTMLDivElement>(null);
  const [modalidadeGraficoOpen, setModalidadeGraficoOpen] = useState(false);
  const modalidadeGraficoRef = useRef<HTMLDivElement>(null);
  const [ordem, setOrdem] = useState<"asc" | "desc">("desc"); // desc = maior primeiro

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (modalidadeRef.current && !modalidadeRef.current.contains(e.target as Node)) {
        setModalidadeOpen(false);
      }
      if (modalidadeGraficoRef.current && !modalidadeGraficoRef.current.contains(e.target as Node)) {
        setModalidadeGraficoOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);
  const [profSelecionado, setProfSelecionado] = useState<any | null>(null);
  const [excluidos, setExcluidos] = useState<Set<number>>(new Set());
  // Os retirados da média também saem do gráfico mensal (enviados ao backend)
  const excluirParam = useMemo(
    () => Array.from(excluidos).sort((x, y) => x - y).join(",") || undefined,
    [excluidos],
  );

  useEffect(() => {
    try {
      const raw = localStorage.getItem("regencia-excluidos");
      if (raw) setExcluidos(new Set(JSON.parse(raw) as number[]));
    } catch {}
  }, []);

  function toggleExcluido(id: number) {
    setExcluidos(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try { localStorage.setItem("regencia-excluidos", JSON.stringify(Array.from(next))); } catch {}
      return next;
    });
  }

  const anoAtual = hoje.getFullYear();
  const regDataInicio = regInicio ? `${regInicio}-01` : `${anoAtual}-01-01`;
  const regDataFim = regFim ? ultimoDiaMes(regFim) : `${anoAtual}-12-31`;

  const { data: regencias = [], isLoading } = useQuery<any[]>({
    queryKey: ["regencias-pagina", regInicio, regFim],
    queryFn: () => professoresApi.regencias({ data_inicio: regDataInicio, data_fim: regDataFim }),
    staleTime: 60_000,
  });

  const { data: organograma } = useQuery({ queryKey: ["organograma"], queryFn: organogramaApi.obter, staleTime: 60_000 });
  const coordenacoes = organograma?.coordenacoes ?? [];
  const passaCoord = (p: any) =>
    !filtroCoord || (filtroCoord === "__sem_coord__"
      ? !coordenacoes.some(c => c.id === p.coordenacao_id)
      : String(p.coordenacao_id ?? "") === filtroCoord);

  const { data: diarioInfo } = useQuery({
    queryKey: ["diario-info"],
    queryFn: () => diarioApi.info(),
    staleTime: 30_000,
  });

  const { data: diarioStats } = useQuery<Record<string, number>>({
    queryKey: ["diario-stats", regDataInicio, regDataFim],
    queryFn: () => diarioApi.stats(regDataInicio, regDataFim),
    staleTime: 60_000,
    enabled: !!(diarioInfo as any)?.total,
  });

  const { data: pontoStats } = useQuery<Record<string, number>>({
    queryKey: ["ponto-stats", regDataInicio, regDataFim],
    queryFn: () => pontoApi.stats(regDataInicio, regDataFim),
    staleTime: 60_000,
  });

  const periodoMultiMes = !regInicio || !regFim || regInicio !== regFim;
  const { data: geralMensalReal = [] } = useQuery<{ mes: string; media_percentual: number; n_professores: number }[]>({
    queryKey: ["regencia-mensal-real-pagina", regDataInicio, regDataFim, excluirParam],
    queryFn: () => professoresApi.regenciaMensalReal({ data_inicio: regDataInicio, data_fim: regDataFim, excluir: excluirParam }),
    enabled: periodoMultiMes,
    staleTime: 120_000,
  });
  const { data: geralMensalPlane = [] } = useQuery<{ mes: string; media_percentual: number; n_professores: number }[]>({
    queryKey: ["regencia-mensal-geral-pagina", regDataInicio, regDataFim, excluirParam],
    queryFn: () => professoresApi.regenciaMensal({ data_inicio: regDataInicio, data_fim: regDataFim, excluir: excluirParam }),
    enabled: periodoMultiMes && geralMensalReal.length < 2,
    staleTime: 120_000,
  });
  // usa regência real se disponível, senão fallback para planejada
  const geralMensalPagina = geralMensalReal.length >= 2 ? geralMensalReal : geralMensalPlane;
  const usandoDadosReais = geralMensalReal.length >= 2;

  const [areaGrafico, setAreaGrafico] = useState<string>("");
  const [chartExpandido, setChartExpandido] = useState(false);
  const [financeiroAberto, setFinanceiroAberto] = useState(false);
  const { data: geralMensalRealArea = [] } = useQuery<{ mes: string; media_percentual: number; n_professores: number }[]>({
    queryKey: ["regencia-mensal-real-pagina-area", regDataInicio, regDataFim, areaGrafico, excluirParam],
    queryFn: () => professoresApi.regenciaMensalReal({ data_inicio: regDataInicio, data_fim: regDataFim, excluir: excluirParam, area: areaGrafico }),
    enabled: periodoMultiMes && !!areaGrafico,
    staleTime: 120_000,
  });
  const { data: geralMensalPlaneArea = [] } = useQuery<{ mes: string; media_percentual: number; n_professores: number }[]>({
    queryKey: ["regencia-mensal-geral-pagina-area", regDataInicio, regDataFim, areaGrafico, excluirParam],
    queryFn: () => professoresApi.regenciaMensal({ data_inicio: regDataInicio, data_fim: regDataFim, excluir: excluirParam, area: areaGrafico }),
    enabled: periodoMultiMes && !!areaGrafico && geralMensalRealArea.length < 2,
    staleTime: 120_000,
  });
  const areaMensal = geralMensalRealArea.length >= 2 ? geralMensalRealArea : geralMensalPlaneArea;

  const [modalidadeGrafico, setModalidadeGrafico] = useState<string[]>([]);
  const { data: modalidadeMensalReal = [] } = useQuery<{ mes: string; media_percentual: number; n_professores: number }[]>({
    queryKey: ["regencia-mensal-real-modal", regDataInicio, regDataFim, modalidadeGrafico.join(","), excluirParam],
    queryFn: () => professoresApi.regenciaMensalReal({ data_inicio: regDataInicio, data_fim: regDataFim, excluir: excluirParam, modalidade: modalidadeGrafico.join(",") }),
    enabled: periodoMultiMes && modalidadeGrafico.length > 0,
    staleTime: 120_000,
  });
  const { data: modalidadeMensalPlane = [] } = useQuery<{ mes: string; media_percentual: number; n_professores: number }[]>({
    queryKey: ["regencia-mensal-modal-plane", regDataInicio, regDataFim, modalidadeGrafico.join(","), excluirParam],
    queryFn: () => professoresApi.regenciaMensal({ data_inicio: regDataInicio, data_fim: regDataFim, excluir: excluirParam, modalidade: modalidadeGrafico.join(",") }),
    enabled: periodoMultiMes && modalidadeGrafico.length > 0 && modalidadeMensalReal.length < 2,
    staleTime: 120_000,
  });
  const modalidadeMensal = modalidadeMensalReal.length >= 2 ? modalidadeMensalReal : modalidadeMensalPlane;

  // Filtro + busca + ordem
  const lista = useMemo(() => {
    let r = regencias.map((p: any) => ({
      ...p,
      professor_id: p.professor_id,
      status_regencia: p.status ?? p.status_regencia,
    }));
    if (filtroStatus !== "todos") r = r.filter(p => p.status_regencia === filtroStatus);
    if (filtroQuadro === "quadro")      r = r.filter(p => TIPOS_QUADRO.has(p.tipo));
    if (filtroQuadro === "extraquadro") r = r.filter(p => !TIPOS_QUADRO.has(p.tipo));
    if (filtroModalidades.length > 0) {
      r = r.filter(p =>
        (p.modalidades as string[] ?? []).some((m: string) =>
          filtroModalidades.some(fm => m.toLowerCase().includes(fm.toLowerCase()))
        )
      );
    }
    if (filtroArea === "__sem_area__") r = r.filter(p => !p.area);
    else if (filtroArea) r = r.filter(p => p.area === filtroArea);
    r = r.filter(passaCoord);
    if (busca) r = r.filter(p => p.nome.toLowerCase().includes(busca.toLowerCase()));
    const perc = (p: any) => regenciaDoCard(p, diarioStats, pontoStats).perc;
    r.sort((a, b) => ordem === "asc" ? perc(a) - perc(b) : perc(b) - perc(a));
    return r;
  }, [regencias, filtroStatus, filtroQuadro, filtroModalidades, filtroArea, filtroCoord, coordenacoes, busca, ordem, pontoStats, diarioStats]);

  const modalidadesDisponiveis = useMemo(() => {
    const set = new Set<string>();
    (regencias as any[])
      .filter(p => p.tipo === "Mensalista" || p.tipo === "Horista")
      .forEach(p => (p.modalidades as string[] ?? []).forEach((m: string) => { if (m) set.add(m); }));
    return Array.from(set).sort();
  }, [regencias]);

  const areasDisponiveis = useMemo(() => {
    const set = new Set<string>();
    for (const p of regencias as any[]) { if (p.area) set.add(p.area); }
    return Array.from(set).sort();
  }, [regencias]);

  // Contagem recalculada sobre a lista já filtrada por quadro+modalidade (ignora filtroStatus)
  const contagem = useMemo(() => {
    const c: Record<string, number> = { OK: 0, Alerta: 0, Critico: 0, Sobrecarga: 0 };
    let base = regencias.map((p: any) => ({ ...p, status_regencia: p.status ?? p.status_regencia }));
    if (filtroQuadro === "quadro")      base = base.filter(p => TIPOS_QUADRO.has(p.tipo));
    if (filtroQuadro === "extraquadro") base = base.filter(p => !TIPOS_QUADRO.has(p.tipo));
    if (filtroModalidades.length > 0) {
      base = base.filter(p =>
        (p.modalidades as string[] ?? []).some((m: string) =>
          filtroModalidades.some(fm => m.toLowerCase().includes(fm.toLowerCase()))
        )
      );
    }
    if (filtroArea === "__sem_area__") base = base.filter(p => !p.area);
    else if (filtroArea) base = base.filter(p => p.area === filtroArea);
    base = base.filter(passaCoord);
    for (const p of base) c[p.status_regencia] = (c[p.status_regencia] ?? 0) + 1;
    return c;
  }, [regencias, filtroQuadro, filtroModalidades, filtroArea, filtroCoord, coordenacoes]);

  const mediaRegencia = useMemo(() => {
    let base = (regencias as any[]).map((p: any) => ({ ...p, status_regencia: p.status ?? p.status_regencia }));
    if (filtroQuadro === "quadro")      base = base.filter(p => TIPOS_QUADRO.has(p.tipo));
    if (filtroQuadro === "extraquadro") base = base.filter(p => !TIPOS_QUADRO.has(p.tipo));
    if (filtroModalidades.length > 0) {
      base = base.filter(p =>
        (p.modalidades as string[] ?? []).some((m: string) =>
          filtroModalidades.some(fm => m.toLowerCase().includes(fm.toLowerCase()))
        )
      );
    }
    if (filtroArea === "__sem_area__") base = base.filter(p => !p.area);
    else if (filtroArea) base = base.filter(p => p.area === filtroArea);
    base = base.filter(passaCoord);
    const total = base.length;
    const incluidos = base.filter(p => !excluidos.has(p.professor_id));
    if (incluidos.length === 0) return null;
    const soma = incluidos.reduce((s: number, p: any) => s + (p.percentual_regencia ?? 0), 0);
    return {
      media: soma / incluidos.length,
      count: incluidos.length,
      total,
      profs: incluidos.map((p: any) => ({ id: p.professor_id as number, nome: p.nome as string })),
    };
  }, [regencias, excluidos, filtroQuadro, filtroModalidades, filtroArea, filtroCoord, coordenacoes]);

  const qc = useQueryClient();

  const mediaReal = useMemo(() => {
    if (!diarioStats || !pontoStats || Object.keys(pontoStats).length === 0) return null;
    let base = (regencias as any[]).map(p => ({ ...p, status_regencia: p.status ?? p.status_regencia }));
    if (filtroQuadro === "quadro")      base = base.filter(p => TIPOS_QUADRO.has(p.tipo));
    if (filtroQuadro === "extraquadro") base = base.filter(p => !TIPOS_QUADRO.has(p.tipo));
    if (filtroModalidades.length > 0)   base = base.filter(p => (p.modalidades as string[] ?? []).some((m: string) => filtroModalidades.some(fm => m.toLowerCase().includes(fm.toLowerCase()))));
    if (filtroArea === "__sem_area__") base = base.filter(p => !p.area);
    else if (filtroArea) base = base.filter(p => p.area === filtroArea);
    base = base.filter(passaCoord);
    const incluidos = base.filter(p => !excluidos.has(p.professor_id));
    const comAmbos = incluidos.filter(p => {
      const id = String(p.professor_id);
      return diarioStats[id] != null && (pontoStats as any)[id] != null && (pontoStats as any)[id] > 0;
    });
    if (comAmbos.length === 0) return null;
    const soma = comAmbos.reduce((s: number, p: any) => {
      const id = String(p.professor_id);
      return s + ((diarioStats[id] ?? 0) / ((pontoStats as any)[id] ?? 1)) * 100;
    }, 0);
    return { media: soma / comAmbos.length, count: comAmbos.length };
  }, [diarioStats, pontoStats, regencias, excluidos, filtroQuadro, filtroModalidades, filtroArea, filtroCoord, coordenacoes]);

  const mediaExecutada = useMemo(() => {
    if (!diarioStats || Object.keys(diarioStats).length === 0) return null;
    let base = (regencias as any[]).map(p => ({ ...p, status_regencia: p.status ?? p.status_regencia }));
    if (filtroQuadro === "quadro")      base = base.filter(p => TIPOS_QUADRO.has(p.tipo));
    if (filtroQuadro === "extraquadro") base = base.filter(p => !TIPOS_QUADRO.has(p.tipo));
    if (filtroModalidades.length > 0)   base = base.filter(p => (p.modalidades as string[] ?? []).some((m: string) => filtroModalidades.some(fm => m.toLowerCase().includes(fm.toLowerCase()))));
    if (filtroArea === "__sem_area__") base = base.filter(p => !p.area);
    else if (filtroArea) base = base.filter(p => p.area === filtroArea);
    base = base.filter(passaCoord);
    const incluidos = base.filter(p => !excluidos.has(p.professor_id));
    const comDiario = incluidos.filter(p => diarioStats[String(p.professor_id)] != null);
    if (comDiario.length === 0) return null;
    const soma = comDiario.reduce((s: number, p: any) => {
      const h = diarioStats[String(p.professor_id)] ?? 0;
      const periodo = p.horas_periodo ?? 0;
      return s + (periodo > 0 ? (h / periodo) * 100 : 0);
    }, 0);
    return {
      media: soma / comDiario.length,
      count: comDiario.length,
      profs: comDiario.map((p: any) => ({ id: p.professor_id as number, nome: p.nome as string })),
    };
  }, [diarioStats, regencias, excluidos, filtroQuadro, filtroModalidades, filtroArea, filtroCoord, coordenacoes]);

  const importarDiario = useMutation({
    mutationFn: (file: File) => diarioApi.importar(file),
    onSuccess: (data: any) => {
      toast.success(data.mensagem);
      qc.invalidateQueries({ queryKey: ["diario-info"] });
      qc.invalidateQueries({ queryKey: ["diario-stats"] });
      qc.invalidateQueries({ queryKey: ["diario-comp"] });
    },
    onError: (err: any) => {
      const raw = err?.response?.data?.detail;
      toast.error(typeof raw === "string" ? raw : "Erro ao importar diário");
    },
  });

  const { data: pontoInfoGlobal } = useQuery<any>({
    queryKey: ["ponto-info"],
    queryFn: () => pontoApi.info(),
    staleTime: 300_000,
  });

  function handleFileDiarioGlobal(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) importarDiario.mutate(file);
    e.target.value = "";
  }

  // Diário EaD (sábados, preenchido à mão): importação própria, vinculada pelo evento + turno
  const importarDiarioEad = useMutation({
    mutationFn: (file: File) => diarioApi.importar(file, "ead"),
    onSuccess: (data: any) => {
      toast.success(data.mensagem);
      qc.invalidateQueries({ queryKey: ["diario-info"] });
      qc.invalidateQueries({ queryKey: ["diario-comp"] });
      qc.invalidateQueries({ queryKey: ["diario-stats"] });
    },
    onError: (err: any) => {
      const raw = err?.response?.data?.detail;
      toast.error(typeof raw === "string" ? raw : "Erro ao importar diário EaD");
    },
  });

  function handleFileDiarioEad(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) importarDiarioEad.mutate(file);
    e.target.value = "";
  }

  async function exportarExcel() {
    try {
      const res = await relatoriosApi.regencia();
      downloadBlob(res.data as Blob, `regencia_${regInicio || `${anoAtual}-01`}_${regFim || `${anoAtual}-12`}.xlsx`);
    } catch {
      alert("Erro ao exportar");
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Regência Docente" description="Mensalistas: meta 70% da CH contratada · Horistas: meta 100% da CH mínima contratada">
        {podeComandar && (
          <label className={cn(
            "flex items-center gap-1.5 cursor-pointer rounded-lg border px-3 py-2 text-sm font-medium transition-colors",
            importarDiario.isPending
              ? "bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed"
              : "bg-white border-purple-200 text-purple-700 hover:bg-purple-50"
          )}>
            <Upload className="h-4 w-4" />
            {importarDiario.isPending ? "Importando..." : "Importar Diário"}
            {(diarioInfo as any)?.importado_em && !importarDiario.isPending && (
              <span className="text-[10px] text-gray-400 ml-1 hidden lg:inline">
                · {new Date((diarioInfo as any).importado_em).toLocaleDateString("pt-BR")} · {(diarioInfo as any).total}reg
              </span>
            )}
            <input type="file" accept=".xlsx,.xls" className="hidden" onChange={handleFileDiarioGlobal} disabled={importarDiario.isPending} />
          </label>
        )}
        {podeComandar && (
          <label title="Diário dos eventos EaD (sábados, manhã e tarde). Substitui só o diário EaD anterior." className={cn(
            "flex items-center gap-1.5 cursor-pointer rounded-lg border px-3 py-2 text-sm font-medium transition-colors",
            importarDiarioEad.isPending
              ? "bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed"
              : "bg-white border-teal-200 text-teal-700 hover:bg-teal-50"
          )}>
            <Upload className="h-4 w-4" />
            {importarDiarioEad.isPending ? "Importando..." : "Importar Diário EaD"}
            {(diarioInfo as any)?.ead?.importado_em && !importarDiarioEad.isPending && (
              <span className="text-[10px] text-gray-400 ml-1 hidden lg:inline">
                · {new Date((diarioInfo as any).ead.importado_em).toLocaleDateString("pt-BR")} · {(diarioInfo as any).ead.total}reg
              </span>
            )}
            <input type="file" accept=".xlsx,.xls" className="hidden" onChange={handleFileDiarioEad} disabled={importarDiarioEad.isPending} />
          </label>
        )}
        <span className="text-xs text-gray-400 flex items-center gap-1" title="As horas de ponto vêm direto da Gestão de Ponto">
          <Clock className="h-3.5 w-3.5" />
          Ponto: {pontoInfoGlobal?.importado_em
            ? `Gestão de Ponto · ${new Date(pontoInfoGlobal.importado_em).toLocaleDateString("pt-BR")}`
            : "Gestão de Ponto sem dados"}
        </span>
        {!podeComandar && (diarioInfo as any)?.importado_em && (
          <span className="text-xs text-gray-400 flex items-center gap-1">
            <BookOpen className="h-3.5 w-3.5" />
            Diário: {new Date((diarioInfo as any).importado_em).toLocaleDateString("pt-BR")} · {(diarioInfo as any).total} reg.
          </span>
        )}
        <button onClick={exportarExcel}
          className="flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-600 hover:bg-green-50 hover:border-green-300 hover:text-green-700 transition-colors">
          <Download className="h-4 w-4" /> Exportar Excel
        </button>
      </PageHeader>

      {/* Seletor de período */}
      <div className="card px-5 py-4 flex flex-col gap-3">
        <div className="flex items-center gap-4 flex-wrap">
          <TrendingUp className="h-4 w-4 text-gray-400 shrink-0" />
          <span className="text-sm font-medium text-gray-700">Período:</span>
          <input type="month" value={regInicio} onChange={e => setRegInicio(e.target.value)}
            className="border rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-300" />
          <span className="text-xs text-gray-400">até</span>
          <input type="month" value={regFim} onChange={e => setRegFim(e.target.value)}
            className="border rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-300" />
          {(regInicio || regFim) && (
            <button onClick={() => { setRegInicio(""); setRegFim(""); }}
              className="flex items-center gap-1 text-xs text-gray-500 hover:text-red-600 border border-gray-200 rounded px-2 py-1 hover:border-red-300 transition-colors">
              <X className="h-3 w-3" /> Limpar
            </button>
          )}
          <div className="flex items-center gap-1 ml-auto">
            {[
              { label: "Este mês", ini: mesAtual, fim: mesAtual },
              { label: "Semestre", ini: yyyyMM(anoAtual, hoje.getMonth() < 6 ? 1 : 7), fim: yyyyMM(anoAtual, hoje.getMonth() < 6 ? 6 : 12) },
              { label: "Este ano", ini: yyyyMM(anoAtual, 1), fim: yyyyMM(anoAtual, 12) },
            ].map(({ label, ini, fim }) => (
              <button key={label}
                onClick={() => { setRegInicio(ini); setRegFim(fim); }}
                className={cn(
                  "text-xs px-2 py-1 rounded border transition-colors",
                  regInicio === ini && regFim === fim
                    ? "bg-blue-600 text-white border-blue-600"
                    : "border-gray-200 text-gray-600 hover:bg-gray-50"
                )}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Gráfico de linha geral */}
        {geralMensalPagina.length >= 2 && (
          <div className="pt-2 border-t">
            <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide">
                  {usandoDadosReais ? "Regência Real — Evolução Mensal" : "Regência — Evolução Mensal"}
                  {!usandoDadosReais && <span className="normal-case font-normal text-gray-400 ml-1">(sem ponto importado)</span>}
                </p>
                <button
                  onClick={() => setChartExpandido(true)}
                  title="Ampliar gráfico"
                  className="p-1 rounded text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => setFinanceiroAberto(true)}
                  title="Ganho financeiro com a melhoria da regência e oportunidade até a meta"
                  className="flex items-center gap-1 rounded border border-green-200 bg-green-50 px-2 py-0.5 text-xs font-medium text-green-800 hover:bg-green-100 transition-colors"
                >
                  <Coins className="h-3.5 w-3.5" /> Impacto financeiro
                </button>
              </div>
              <div className="flex items-center gap-3 flex-wrap">
                {/* Filtro de área do gráfico */}
                {areasDisponiveis.length > 0 && (
                  <select
                    value={areaGrafico}
                    onChange={e => setAreaGrafico(e.target.value)}
                    className={cn(
                      "border rounded px-2 py-1 text-xs bg-white text-gray-700 hover:bg-gray-50 transition-colors",
                      areaGrafico && "border-indigo-400 bg-indigo-50 text-indigo-800"
                    )}
                  >
                    <option value="">Todas as áreas</option>
                    {areasDisponiveis.map(a => (
                      <option key={a} value={a}>{a}</option>
                    ))}
                  </select>
                )}
                {/* Dropdown multi-checkbox de modalidade */}
                {modalidadesDisponiveis.length > 0 && (
                  <div ref={modalidadeGraficoRef} className="relative">
                    <button onClick={() => setModalidadeGraficoOpen(o => !o)}
                      className={cn(
                        "border rounded px-2 py-1 text-xs flex items-center gap-1.5 bg-white text-gray-700 hover:bg-gray-50 transition-colors",
                        modalidadeGrafico.length > 0 && "border-teal-400 bg-teal-50 text-teal-800"
                      )}>
                      <span>
                        {modalidadeGrafico.length === 0
                          ? "Comparar modalidade"
                          : modalidadeGrafico.length === 1
                          ? modalidadeGrafico[0]
                          : `${modalidadeGrafico.length} modalidades`}
                      </span>
                      <ChevronDown className={cn("h-3 w-3 shrink-0 transition-transform", modalidadeGraficoOpen && "rotate-180")} />
                    </button>
                    {modalidadeGraficoOpen && (
                      <div className="absolute top-full right-0 mt-1 z-30 bg-white border rounded-lg shadow-lg w-64 py-1 max-h-60 overflow-y-auto">
                        <div className="flex items-center justify-between px-3 py-1.5 border-b sticky top-0 bg-white">
                          <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Modalidades</span>
                          {modalidadeGrafico.length > 0 && (
                            <button onClick={() => setModalidadeGrafico([])} className="text-xs text-teal-600 hover:text-teal-800">
                              Limpar
                            </button>
                          )}
                        </div>
                        {modalidadesDisponiveis.map(m => (
                          <label key={m} className="flex items-center gap-2.5 px-3 py-2 hover:bg-gray-50 cursor-pointer">
                            <input type="checkbox"
                              checked={modalidadeGrafico.includes(m)}
                              onChange={e => setModalidadeGrafico(prev =>
                                e.target.checked ? [...prev, m] : prev.filter(x => x !== m)
                              )}
                              className="rounded border-gray-300 text-teal-600 h-3.5 w-3.5 shrink-0" />
                            <span className="text-xs text-gray-700">{m}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {/* Legenda */}
                <div className="flex items-center gap-3 text-[11px] text-gray-500">
                  <span className="flex items-center gap-1">
                    <span className="inline-block w-6 border-t-2 border-dashed border-gray-400" />
                    Geral
                  </span>
                  {areaGrafico && (
                    <span className="flex items-center gap-1">
                      <span className="inline-block w-6 border-t-2 border-solid border-indigo-500" />
                      {areaGrafico}
                    </span>
                  )}
                  {!areaGrafico && modalidadeGrafico.length > 0 && (
                    <span className="flex items-center gap-1">
                      <span className="inline-block w-6 border-t-2 border-solid border-teal-600" />
                      {modalidadeGrafico.length === 1 ? modalidadeGrafico[0] : `${modalidadeGrafico.length} modal.`}
                    </span>
                  )}
                  <span className="flex items-center gap-1">
                    <span className="inline-block w-6 border-t-2 border-dashed border-amber-400" />
                    Meta 70%
                  </span>
                </div>
              </div>
            </div>
            <RegenciaLineChart
              dados={geralMensalPagina.map((g) => ({
                mes: g.mes,
                label: `${MESES_PT[parseInt(g.mes.split("-")[1]) - 1]}/${g.mes.slice(2, 4)}`,
                profPerc: null,
                geralPerc: g.media_percentual,
              }))}
              linhaExtra={
                areaGrafico && areaMensal.length >= 2 ? {
                  color: "#6366f1",
                  dados: geralMensalPagina.map(g => {
                    const m = areaMensal.find(x => x.mes === g.mes);
                    return m ? m.media_percentual : null;
                  }),
                } : modalidadeGrafico.length > 0 && modalidadeMensal.length >= 2 ? {
                  color: "#0d9488",
                  dados: geralMensalPagina.map(g => {
                    const m = modalidadeMensal.find(x => x.mes === g.mes);
                    return m ? m.media_percentual : null;
                  }),
                } : undefined
              }
            />
          </div>
        )}
      </div>

      {/* Modal — gráfico ampliado */}
      {financeiroAberto && (
        <RegenciaFinanceiroModal dataInicio={regDataInicio} dataFim={regDataFim} area={areaGrafico}
                                 modalidade={modalidadeGrafico.join(",")} onClose={() => setFinanceiroAberto(false)} />
      )}
      {chartExpandido && geralMensalPagina.length >= 2 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setChartExpandido(false)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl p-6"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <div>
                <p className="font-semibold text-gray-800">
                  {usandoDadosReais ? "Regência Real — Evolução Mensal" : "Regência — Evolução Mensal"}
                </p>
                <p className="text-xs text-gray-400 mt-0.5">
                  {regDataInicio} a {regDataFim}
                  {areaGrafico && <span className="ml-2 text-indigo-600 font-medium">{areaGrafico}</span>}
                  {!areaGrafico && modalidadeGrafico.length > 0 && (
                    <span className="ml-2 text-teal-600 font-medium">{modalidadeGrafico.join(", ")}</span>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-4">
                <div className="flex items-center gap-3 text-xs text-gray-500">
                  <span className="flex items-center gap-1">
                    <span className="inline-block w-6 border-t-2 border-dashed border-gray-400" /> Geral
                  </span>
                  {areaGrafico && (
                    <span className="flex items-center gap-1">
                      <span className="inline-block w-6 border-t-2 border-solid border-indigo-500" /> {areaGrafico}
                    </span>
                  )}
                  {!areaGrafico && modalidadeGrafico.length > 0 && (
                    <span className="flex items-center gap-1">
                      <span className="inline-block w-6 border-t-2 border-solid border-teal-600" />
                      {modalidadeGrafico.length === 1 ? modalidadeGrafico[0] : `${modalidadeGrafico.length} modal.`}
                    </span>
                  )}
                  <span className="flex items-center gap-1">
                    <span className="inline-block w-6 border-t-2 border-dashed border-amber-400" /> Meta 70%
                  </span>
                </div>
                <button onClick={() => setChartExpandido(false)} className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors">
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <RegenciaLineChart
              expanded
              dados={geralMensalPagina.map((g) => ({
                mes: g.mes,
                label: `${MESES_PT[parseInt(g.mes.split("-")[1]) - 1]}/${g.mes.slice(2, 4)}`,
                profPerc: null,
                geralPerc: g.media_percentual,
              }))}
              linhaExtra={
                areaGrafico && areaMensal.length >= 2 ? {
                  color: "#6366f1",
                  dados: geralMensalPagina.map(g => {
                    const m = areaMensal.find(x => x.mes === g.mes);
                    return m ? m.media_percentual : null;
                  }),
                } : modalidadeGrafico.length > 0 && modalidadeMensal.length >= 2 ? {
                  color: "#0d9488",
                  dados: geralMensalPagina.map(g => {
                    const m = modalidadeMensal.find(x => x.mes === g.mes);
                    return m ? m.media_percentual : null;
                  }),
                } : undefined
              }
            />
          </div>
        </div>
      )}

      {/* Cards de regência média: planejada + executada */}
      {mediaRegencia && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Planejada */}
          <div className="card px-5 py-4 flex items-center gap-4">
            <div className="h-10 w-10 rounded-xl bg-blue-100 flex items-center justify-center shrink-0">
              <TrendingUp className="h-5 w-5 text-blue-600" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Regência Planejada</p>
              <div className="flex items-baseline gap-2 mt-0.5">
                <span className={cn(
                  "text-3xl font-bold",
                  mediaRegencia.media >= 70 ? "text-green-700" : mediaRegencia.media >= 50 ? "text-yellow-700" : "text-red-700"
                )}>
                  {mediaRegencia.media.toFixed(1)}%
                </span>
                <RegenciaDiffTooltip
                  planejadoProfs={mediaRegencia.profs}
                  executadoProfs={mediaExecutada?.profs ?? []}
                >
                  <span className="text-sm text-gray-400 underline decoration-dotted decoration-gray-300">{mediaRegencia.count} prof.</span>
                </RegenciaDiffTooltip>
              </div>
            </div>
            <div className="shrink-0 text-right space-y-1">
              <p className="text-xs text-gray-400">Meta: 70%</p>
              <span className={cn(
                "text-xs font-semibold px-2 py-0.5 rounded-full",
                mediaRegencia.media >= 70 ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"
              )}>
                {mediaRegencia.media >= 70 ? "Atingida" : "Abaixo da meta"}
              </span>
              {excluidos.size > 0 && (
                <p className="text-[10px] text-amber-600 flex items-center gap-1 justify-end">
                  <EyeOff className="h-3 w-3" />{excluidos.size} excluído(s)
                </p>
              )}
            </div>
          </div>

          {/* Real */}
          <div className="card px-5 py-4 flex items-center gap-4">
            <div className="h-10 w-10 rounded-xl bg-slate-100 flex items-center justify-center shrink-0">
              <Clock className="h-5 w-5 text-slate-600" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Regência Real</p>
              {mediaReal ? (
                <div className="flex items-baseline gap-2 mt-0.5">
                  <span className={cn(
                    "text-3xl font-bold",
                    mediaReal.media >= 70 ? "text-green-700" : mediaReal.media >= 50 ? "text-yellow-700" : "text-red-700"
                  )}>
                    {mediaReal.media.toFixed(1)}%
                  </span>
                  <span className="text-sm text-gray-400">{mediaReal.count} prof. c/ ponto</span>
                </div>
              ) : (
                <p className="text-sm text-gray-400 mt-1">
                  {pontoStats && Object.keys(pontoStats).length > 0 ? "Calculando..." : "Sem ponto importado"}
                </p>
              )}
            </div>
            {mediaReal && (
              <div className="shrink-0 text-right">
                <p className="text-xs text-gray-400">Meta: 70%</p>
                <span className={cn(
                  "text-xs font-semibold px-2 py-0.5 rounded-full",
                  mediaReal.media >= 70 ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"
                )}>
                  {mediaReal.media >= 70 ? "Atingida" : "Abaixo da meta"}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Cards de resumo */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {Object.entries(STATUS_CARD_STYLE).map(([status, style]) => {
          const Icon = style.icon;
          return (
            <button key={status}
              onClick={() => setFiltroStatus(filtroStatus === status ? "todos" : status)}
              className={cn(
                "card p-4 text-left transition-all hover:shadow-md border-2",
                filtroStatus === status ? `${style.bg} ${style.border}` : "border-transparent hover:border-gray-200"
              )}>
              <div className="flex items-center justify-between mb-2">
                <Icon className={cn("h-5 w-5", style.text)} />
                <span className={cn("text-2xl font-bold", style.text)}>{contagem[status] ?? 0}</span>
              </div>
              <p className={cn("text-xs font-semibold", style.text)}>
                {status === "OK" && "Regência OK"}
                {status === "Alerta" && "Em Alerta"}
                {status === "Critico" && "Crítico"}
                {status === "Sobrecarga" && "Sobrecarga"}
              </p>
              <p className="text-xs text-gray-400 mt-0.5">
                {status === "OK" && "≥ 70% da meta"}
                {status === "Alerta" && "60–70%"}
                {status === "Critico" && "< 60%"}
                {status === "Sobrecarga" && "> 90% da carga"}
              </p>
            </button>
          );
        })}
      </div>

      {/* Filtros */}
      {(() => {
        const ativos = (filtroQuadro !== "quadro" ? 1 : 0) + (filtroModalidades.length > 0 ? 1 : 0) + (filtroArea ? 1 : 0) + (filtroCoord ? 1 : 0);
        const campo = "h-9 w-full rounded-lg border bg-white px-3 text-sm text-gray-700 outline-none transition-colors focus:border-blue-400 focus:ring-2 focus:ring-blue-100";
        const ativo = "border-blue-300 bg-blue-50 text-blue-800";
        return (
          <div className="card px-4 py-3">
            <div className="mb-2.5 flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-gray-400" />
              <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">Filtros</span>
              {ativos > 0 && (
                <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-medium text-blue-700">{ativos} ativo{ativos > 1 ? "s" : ""}</span>
              )}
              {ativos > 0 && (
                <button
                  onClick={() => { setFiltroQuadro("quadro"); setFiltroModalidades([]); setFiltroArea(""); setFiltroCoord(""); }}
                  className="ml-auto flex items-center gap-1 text-xs text-gray-400 hover:text-gray-700"
                >
                  <X className="h-3.5 w-3.5" /> Limpar filtros
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {/* Vínculo */}
              <div>
                <label className="mb-1 block text-[11px] font-medium text-gray-500">Vínculo</label>
                <div className="grid h-9 grid-cols-3 gap-1 rounded-lg bg-gray-100 p-1">
                  {([
                    { key: "todos",       label: "Todos" },
                    { key: "quadro",      label: "Quadro" },
                    { key: "extraquadro", label: "Extraquadro" },
                  ] as const).map(({ key, label }) => (
                    <button
                      key={key}
                      onClick={() => setFiltroQuadro(key)}
                      className={cn(
                        "rounded-md text-xs font-medium transition-all",
                        filtroQuadro === key
                          ? key === "quadro" ? "bg-blue-600 text-white shadow-sm"
                            : key === "extraquadro" ? "bg-amber-500 text-white shadow-sm"
                            : "bg-white text-gray-800 shadow-sm"
                          : "text-gray-500 hover:text-gray-800"
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Modalidade — multi-select */}
              <div>
                <label className="mb-1 block text-[11px] font-medium text-gray-500">Modalidade</label>
                <div ref={modalidadeRef} className="relative">
                  <button
                    onClick={() => setModalidadeOpen(o => !o)}
                    className={cn(campo, "flex items-center justify-between gap-2 text-left", filtroModalidades.length > 0 && ativo)}
                  >
                    <span className="truncate">
                      {filtroModalidades.length === 0
                        ? "Todas as modalidades"
                        : filtroModalidades.length === 1
                        ? filtroModalidades[0]
                        : `${filtroModalidades.length} modalidades`}
                    </span>
                    <ChevronDown className={cn("h-4 w-4 shrink-0 text-gray-400 transition-transform", modalidadeOpen && "rotate-180")} />
                  </button>
          {modalidadeOpen && (
            <div className="absolute top-full left-0 mt-1 z-30 bg-white border rounded-lg shadow-lg w-[min(360px,90vw)] py-1 max-h-72 overflow-y-auto">
              <div className="flex items-center justify-between px-3 py-1.5 border-b sticky top-0 bg-white">
                <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Modalidades</span>
                {filtroModalidades.length > 0 && (
                  <button onClick={() => setFiltroModalidades([])} className="text-xs text-blue-600 hover:text-blue-800">
                    Limpar seleção
                  </button>
                )}
              </div>
              {MODALIDADES.map(m => (
                <label key={m} className="flex items-center gap-2.5 px-3 py-2 hover:bg-gray-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={filtroModalidades.includes(m)}
                    onChange={e => {
                      setFiltroModalidades(prev =>
                        e.target.checked ? [...prev, m] : prev.filter(x => x !== m)
                      );
                    }}
                    className="rounded border-gray-300 text-blue-600 h-4 w-4 shrink-0"
                  />
                  <span className="text-sm text-gray-700 leading-tight">{m}</span>
                </label>
              ))}
            </div>
          )}
                </div>
              </div>

              {/* Área */}
              <div>
                <label className="mb-1 block text-[11px] font-medium text-gray-500">Área</label>
                <select
                  value={filtroArea}
                  onChange={e => setFiltroArea(e.target.value)}
                  disabled={areasDisponiveis.length === 0}
                  className={cn(campo, filtroArea && ativo, "disabled:opacity-50")}
                >
                  <option value="">Todas as áreas</option>
                  {areasDisponiveis.map(a => (
                    <option key={a} value={a}>{a}</option>
                  ))}
                  <option value="__sem_area__">Sem área</option>
                </select>
              </div>

              {/* Coordenação (organograma em Professores) */}
              <div>
                <label className="mb-1 block text-[11px] font-medium text-gray-500">Coordenação</label>
                <select
                  value={filtroCoord}
                  onChange={e => setFiltroCoord(e.target.value)}
                  disabled={coordenacoes.length === 0}
                  className={cn(campo, filtroCoord && ativo, "disabled:opacity-50")}
                  title={coordenacoes.length === 0 ? "Cadastre coordenações em Professores → Organograma" : undefined}
                >
                  <option value="">{coordenacoes.length === 0 ? "Nenhuma cadastrada" : "Todas as coordenações"}</option>
                  {coordenacoes.map(c => (
                    <option key={c.id} value={String(c.id)}>
                      {c.nome}{c.responsavel ? ` — ${c.responsavel.nome}` : ""}
                    </option>
                  ))}
                  <option value="__sem_coord__">Sem coordenação</option>
                </select>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Barra de busca + controles */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input className="input pl-9 w-full" placeholder="Buscar professor..."
            value={busca} onChange={e => setBusca(e.target.value)} />
        </div>
        <button onClick={() => setOrdem(o => o === "asc" ? "desc" : "asc")}
          className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-600 hover:bg-gray-50 transition-colors">
          <ArrowUpDown className="h-4 w-4" />
          {ordem === "asc" ? "Menor % primeiro" : "Maior % primeiro"}
        </button>
        {(filtroStatus !== "todos" || busca) && (
          <button onClick={() => { setFiltroStatus("todos"); setBusca(""); }}
            className="flex items-center gap-1 text-xs text-gray-400 hover:text-gray-700">
            <X className="h-3.5 w-3.5" /> Limpar busca
          </button>
        )}
        <span className="text-xs text-gray-400 ml-auto">{lista.length} professor(es)</span>
      </div>

      {/* Lista de professores */}
      {isLoading ? (
        <div className="card p-12 text-center text-gray-400">Carregando...</div>
      ) : lista.length === 0 ? (
        <div className="card p-12 text-center text-gray-400">Nenhum professor encontrado.</div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {lista.map((p: any) => {
            const isExcluido = excluidos.has(p.professor_id);
            const reg = regenciaDoCard(p, diarioStats, pontoStats);
            const displayPerc = reg.perc;
            const meta = p.meta_regencia ?? 70;
            const displayStatus = calcDisplayStatus(displayPerc, meta);
            const statusStyle = STATUS_CARD_STYLE[displayStatus] ?? STATUS_CARD_STYLE.Alerta;
            const Icon = statusStyle.icon;
            return (
              <button
                key={p.professor_id}
                onClick={() => setProfSelecionado(p)}
                className={cn(
                  "card p-4 text-left hover:shadow-md hover:border-blue-200 transition-all focus:outline-none focus:ring-2 focus:ring-blue-300",
                  isExcluido && "opacity-60"
                )}
              >
                {/* Cabeçalho */}
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {p.foto ? (
                      <img src={p.foto} alt={p.nome} className="w-9 h-9 rounded-full object-cover shrink-0 border border-gray-200" />
                    ) : (
                      <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center shrink-0 border border-primary/10">
                        <span className="text-xs font-bold text-primary select-none">{getInitials(p.nome)}</span>
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="font-semibold text-gray-900 text-sm leading-tight truncate">{p.nome}</p>
                      <p className="text-xs text-gray-400 mt-0.5">
                        {p.tipo} · {p.horas_contratadas}h/sem
                        {p.area && <span className="ml-1.5 text-indigo-600 font-medium">{p.area}</span>}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={e => { e.stopPropagation(); toggleExcluido(p.professor_id); }}
                      title={isExcluido ? "Incluir na regência média" : "Excluir da regência média"}
                      className={cn(
                        "p-1 rounded-full transition-colors",
                        isExcluido
                          ? "bg-amber-100 text-amber-500 hover:bg-amber-200"
                          : "text-gray-300 hover:text-amber-400 hover:bg-amber-50"
                      )}
                    >
                      {isExcluido ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                    <span className={cn(
                      "shrink-0 flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold border",
                      statusStyle.bg, statusStyle.text, statusStyle.border
                    )}>
                      <Icon className="h-3 w-3" />
                      {STATUS_LABEL[displayStatus] ?? displayStatus}
                    </span>
                  </div>
                </div>

                {/* Barra de regência com marcador de meta */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className={cn("font-bold text-base", statusStyle.text)}>
                      {displayPerc.toFixed(1)}%
                      {reg.tipo && (
                        <span className="ml-1 text-[10px] font-normal text-slate-400">{reg.tipo}</span>
                      )}
                    </span>
                    <span className="text-gray-400" title={reg.tipo === "diário" ? "Sem ponto importado no período: diário ÷ CH de trabalho" : undefined}>
                      {reg.detalhe}
                    </span>
                  </div>

                  {/* Barra dupla: preenchida = atual, linha tracejada = meta */}
                  <div className="relative h-3 w-full rounded-full bg-gray-100 overflow-hidden">
                    <div
                      className={cn("h-3 rounded-full transition-all", BAR_COLOR[displayStatus] ?? "bg-yellow-400")}
                      style={{ width: `${Math.min(displayPerc, 100)}%` }}
                    />
                    {/* Marcador da meta na posição correta por tipo */}
                    <div className="absolute top-0 h-3 w-0.5 bg-gray-500/60" style={{ left: `${p.meta_regencia ?? 70}%` }} />
                  </div>

                  <div className="flex items-center justify-between text-[10px] text-gray-400">
                    <span>0%</span>
                    <span className="font-medium text-gray-500 flex items-center gap-1">
                      ▲ Meta {p.meta_regencia ?? 70}%
                      {p.observacao && (
                        <span title={p.observacao} className="text-amber-500 cursor-help">
                          <Info className="h-3 w-3" />
                        </span>
                      )}
                    </span>
                    <span>100%</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Modal de detalhe */}
      {profSelecionado && (
        <ProfessorModal
          prof={profSelecionado}
          defaultInicio={regInicio}
          defaultFim={regFim}
          onClose={() => setProfSelecionado(null)}
          importarDiario={(file) => importarDiario.mutate(file)}
          importando={importarDiario.isPending}
          diarioInfoGlobal={diarioInfo}
          podeComandar={podeComandar}
        />
      )}
    </div>
  );
}
