"use client";

import { useState, useMemo, useEffect } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { dashboardApi, professoresApi, planejamentoApi } from "@/lib/api";
import type { BlocoAtencao, DashboardResumo, ProfFaixa } from "@/lib/api";
import { PageHeader } from "@/components/page-header";
import { cn } from "@/lib/utils";
import {
  AlertTriangle, ArrowDownRight, ArrowUpRight, CalendarDays, CheckCircle2, ChevronDown, DoorOpen,
  ExternalLink, Gauge, TrendingUp, UserX, X,
} from "lucide-react";

// ── Helpers ─────────────────────────────────────────────────────────────────

const MESES_NOME = [
  "Janeiro","Fevereiro","Março","Abril","Maio","Junho",
  "Julho","Agosto","Setembro","Outubro","Novembro","Dezembro",
];
const MESES_PT = ["Jan","Fev","Mar","Abr","Mai","Jun","Jul","Ago","Set","Out","Nov","Dez"];
const DIAS_SEMANA_PT = ["D","S","T","Q","Q","S","S"];

function yyyyMM(ano: number, mes: number) {
  return `${ano}-${String(mes).padStart(2, "0")}`;
}

function mesesNaJanela(inicio: string, fim: string) {
  const [ai, mi] = inicio.split("-").map(Number);
  const [af, mf] = fim.split("-").map(Number);
  const lista: { ano: number; mes: number; label: string; key: string }[] = [];
  let ano = ai, mes = mi;
  while (ano < af || (ano === af && mes <= mf)) {
    lista.push({ ano, mes, label: `${MESES_PT[mes - 1]}/${String(ano).slice(2)}`, key: yyyyMM(ano, mes) });
    if (mes === 12) { mes = 1; ano++; } else mes++;
  }
  return lista;
}

function ultimoDiaMes(yyyymm: string): string {
  const [y, m] = yyyymm.split("-").map(Number);
  return `${yyyymm}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
}

function horasAula(ini: string | null | undefined, fim: string | null | undefined): number {
  if (!ini || !fim) return 0;
  const [hi, mi] = ini.split(":").map(Number);
  const [hf, mf] = fim.split(":").map(Number);
  const diff = (hf * 60 + mf) - (hi * 60 + mi);
  return diff > 0 ? diff / 60 : 0;
}

function fmtData(d: string | null) {
  if (!d) return "—";
  const [y, m, day] = d.split("-");
  return `${day}/${m}/${y}`;
}

const STATUS_CHIP: Record<string, string> = {
  Realizada:   "bg-green-100 text-green-800",
  Agendada:    "bg-blue-100 text-blue-800",
  Cancelada:   "bg-red-100 text-red-800",
  Substituída: "bg-purple-100 text-purple-800",
  Remarcada:   "bg-orange-100 text-orange-800",
};

// ── Calendar components ──────────────────────────────────────────────────────

function CalendarioMes({
  ano,
  mes,
  dateMap,
}: {
  ano: number;
  mes: number;
  dateMap: Map<string, any[]>;
}) {
  const hoje = new Date();
  const primeiroDia = new Date(ano, mes - 1, 1).getDay();
  const ultimoDia = new Date(ano, mes, 0).getDate();

  const cells: (number | null)[] = Array(primeiroDia).fill(null);
  for (let d = 1; d <= ultimoDia; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    <div className="bg-white border rounded-lg p-3">
      <p className="text-xs font-semibold text-center text-gray-600 mb-2">
        {MESES_NOME[mes - 1]} {ano}
      </p>
      <div className="grid grid-cols-7 gap-0.5">
        {DIAS_SEMANA_PT.map((d, i) => (
          <div key={i} className="h-5 flex items-center justify-center text-[10px] text-gray-400 font-medium">
            {d}
          </div>
        ))}
        {cells.map((d, i) => {
          if (!d) return <div key={i} className="h-6" />;
          const key = `${ano}-${String(mes).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
          const aulas = dateMap.get(key) ?? [];
          const temAula = aulas.length > 0;
          const todasCanceladas = temAula && aulas.every((a: any) => a.status === "Cancelada");
          const temRealizada = aulas.some((a: any) => a.status === "Realizada");
          const isHoje =
            hoje.getFullYear() === ano &&
            hoje.getMonth() + 1 === mes &&
            hoje.getDate() === d;

          let cls = "text-gray-500";
          if (todasCanceladas) cls = "bg-red-100 text-red-500";
          else if (temRealizada) cls = "bg-green-500 text-white font-semibold";
          else if (temAula) cls = "bg-blue-500 text-white font-semibold";
          else if (isHoje) cls = "ring-2 ring-blue-400 text-blue-600 font-semibold";

          return (
            <div key={i} className="flex items-center justify-center h-6">
              <span
                className={cn("h-6 w-6 flex items-center justify-center rounded-full text-[11px]", cls)}
                title={
                  temAula
                    ? `${aulas.length} aula(s) · ${aulas.map((a: any) => a.status).join(", ")}`
                    : undefined
                }
              >
                {d}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Professor Detail Modal ───────────────────────────────────────────────────

function ProfessorModal({
  prof,
  defaultInicio,
  defaultFim,
  onClose,
}: {
  prof: any;
  defaultInicio: string;
  defaultFim: string;
  onClose: () => void;
}) {
  const [inicio, setInicio] = useState(defaultInicio);
  const [fim, setFim] = useState(defaultFim);

  const dataInicio = `${inicio}-01`;
  const dataFim = ultimoDiaMes(fim);

  const { data: aulasRaw = [], isLoading: loadingAulas } = useQuery({
    queryKey: ["prof-aulas", prof.professor_id, inicio, fim],
    queryFn: () =>
      planejamentoApi.cronograma({
        professor_id: prof.professor_id,
        data_inicio: dataInicio,
        data_fim: dataFim,
        limit: 2000,
      }),
    enabled: !!prof,
    staleTime: 60_000,
  });

  const { data: regencia } = useQuery({
    queryKey: ["prof-regencia", prof.professor_id, inicio, fim],
    queryFn: () =>
      professoresApi.regencia(prof.professor_id, {
        data_inicio: dataInicio,
        data_fim: dataFim,
      }),
    enabled: !!prof,
    staleTime: 60_000,
  });

  const meses = useMemo(() => mesesNaJanela(inicio, fim), [inicio, fim]);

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

  const totalHoras = useMemo(
    () =>
      (aulasRaw as any[]).reduce(
        (s, a) => s + horasAula(a.horario_inicio, a.horario_fim),
        0
      ),
    [aulasRaw]
  );
  const totalAulas = (aulasRaw as any[]).length;

  const gridCols =
    meses.length <= 1 ? "grid-cols-1" :
    meses.length <= 2 ? "grid-cols-2" :
    meses.length <= 4 ? "grid-cols-2 sm:grid-cols-2" :
    "grid-cols-3";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-xl shadow-2xl w-full max-w-4xl mx-4 max-h-[90vh] flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b shrink-0">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">{prof.nome}</h2>
            <p className="text-sm text-gray-500">
              {prof.tipo} · {prof.horas_contratadas}h/semana contratadas
            </p>
          </div>
          <button onClick={onClose} className="p-2 rounded-full hover:bg-gray-100 text-gray-500">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="overflow-y-auto flex-1 p-6 space-y-5">
          {/* Period selector */}
          <div className="flex items-center gap-4 flex-wrap">
            <span className="text-sm text-gray-600 font-medium">Período:</span>
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-500">De</span>
              <input
                type="month"
                value={inicio}
                onChange={e => setInicio(e.target.value)}
                className="border rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-500">Até</span>
              <input
                type="month"
                value={fim}
                onChange={e => setFim(e.target.value)}
                className="border rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
              />
            </div>
          </div>

          {/* KPIs */}
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-lg bg-blue-50 border border-blue-100 p-4 text-center">
              <p className="text-xs text-blue-600 font-medium">CH no Período</p>
              <p className="text-2xl font-bold text-blue-800 mt-1">{totalHoras.toFixed(1)}h</p>
            </div>
            <div className="rounded-lg bg-green-50 border border-green-100 p-4 text-center">
              <p className="text-xs text-green-600 font-medium">Total de Aulas</p>
              <p className="text-2xl font-bold text-green-800 mt-1">{totalAulas}</p>
            </div>
            <div className="rounded-lg bg-indigo-50 border border-indigo-100 p-4 text-center">
              <p className="text-xs text-indigo-600 font-medium">Regência do Período</p>
              <p className="text-2xl font-bold text-indigo-800 mt-1">
                {regencia ? `${(regencia as any).percentual_regencia?.toFixed(1)}%` : "—"}
              </p>
            </div>
          </div>

          {/* Calendar */}
          <div className="border rounded-lg p-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-gray-700">Calendário de Aulas</h3>
              <div className="flex items-center gap-3 text-xs text-gray-500">
                <span className="flex items-center gap-1">
                  <span className="w-3 h-3 rounded-full bg-green-500 inline-block" />
                  Realizada
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-3 h-3 rounded-full bg-blue-500 inline-block" />
                  Agendada
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-3 h-3 rounded-full bg-red-100 border border-red-200 inline-block" />
                  Cancelada
                </span>
              </div>
            </div>
            {loadingAulas ? (
              <div className="text-center text-gray-400 py-8 text-sm">Carregando...</div>
            ) : (
              <div className={cn("grid gap-3", gridCols)}>
                {meses.map(({ ano, mes }) => (
                  <CalendarioMes key={`${ano}-${mes}`} ano={ano} mes={mes} dateMap={dateMap} />
                ))}
              </div>
            )}
          </div>

          {/* Aulas table */}
          <div>
            <h3 className="text-sm font-semibold text-gray-700 mb-2">
              Aulas no Período ({totalAulas})
            </h3>
            {loadingAulas ? (
              <div className="text-center text-gray-400 py-6 text-sm">Carregando...</div>
            ) : totalAulas === 0 ? (
              <div className="text-center text-gray-400 py-8 text-sm border rounded-lg">
                Nenhuma aula encontrada no período selecionado.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-gray-50 border-b">
                      <th className="px-3 py-2 text-left font-semibold text-gray-600 whitespace-nowrap">Data</th>
                      <th className="px-3 py-2 text-left font-semibold text-gray-600 whitespace-nowrap">Horário</th>
                      <th className="px-3 py-2 text-left font-semibold text-gray-600">Evento / Turma</th>
                      <th className="px-3 py-2 text-left font-semibold text-gray-600">UC / Disciplina</th>
                      <th className="px-3 py-2 text-left font-semibold text-gray-600 whitespace-nowrap">Ambiente</th>
                      <th className="px-3 py-2 text-left font-semibold text-gray-600">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(aulasRaw as any[])
                      .slice()
                      .sort((a: any, b: any) => (a.data > b.data ? 1 : -1))
                      .map((a: any, i: number) => (
                        <tr
                          key={a.id ?? i}
                          className={cn("border-b last:border-0", i % 2 === 0 ? "bg-white" : "bg-gray-50")}
                        >
                          <td className="px-3 py-2 text-gray-700 whitespace-nowrap">{fmtData(a.data)}</td>
                          <td className="px-3 py-2 text-gray-500 whitespace-nowrap">
                            {a.horario_inicio?.slice(0, 5)} – {a.horario_fim?.slice(0, 5)}
                          </td>
                          <td className="px-3 py-2 text-gray-700 max-w-[180px] truncate" title={a.nome_evento}>
                            {a.nome_evento || "—"}
                          </td>
                          <td className="px-3 py-2 text-gray-500 max-w-[150px] truncate" title={a.uc_nome}>
                            {a.uc_nome || "—"}
                          </td>
                          <td className="px-3 py-2 text-gray-500 whitespace-nowrap">
                            {a.ambiente || "—"}
                          </td>
                          <td className="px-3 py-2">
                            <span
                              className={cn(
                                "px-2 py-0.5 rounded text-xs font-medium",
                                STATUS_CHIP[a.status] ?? "bg-gray-100 text-gray-600"
                              )}
                            >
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
        </div>
      </div>
    </div>
  );
}

// ── Peças visuais ─────────────────────────────────────────────────────────────

type Tom = "neutro" | "bom" | "atencao" | "critico";
const TOM_ICONE: Record<Tom, string> = {
  neutro: "bg-blue-50 text-blue-600",
  bom: "bg-green-50 text-green-600",
  atencao: "bg-amber-50 text-amber-600",
  critico: "bg-red-50 text-red-600",
};

function KpiTile({ label, value, sub, icon: Icon, tom = "neutro", delta, href }: {
  label: string; value: React.ReactNode; sub?: React.ReactNode; icon: any; tom?: Tom;
  delta?: number | null; href?: string;
}) {
  const corpo = (
    <div className={cn("card p-4 h-full transition-shadow", href && "hover:shadow-md", tom === "critico" && "ring-1 ring-red-200")}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-medium text-gray-500">{label}</p>
        <span className={cn("rounded-lg p-1.5", TOM_ICONE[tom])}><Icon className="h-4 w-4" /></span>
      </div>
      <div className="mt-1 flex items-baseline gap-2">
        <p className="text-2xl font-bold tabular-nums text-gray-900">{value}</p>
        {delta != null && Math.abs(delta) >= 0.1 && (
          <span className={cn("inline-flex items-center gap-0.5 text-xs font-medium", delta > 0 ? "text-green-700" : "text-red-700")}>
            {delta > 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
            {Math.abs(delta).toFixed(1)}
          </span>
        )}
      </div>
      {sub && <p className="mt-0.5 text-[11px] text-gray-400">{sub}</p>}
    </div>
  );
  return href ? <Link href={href}>{corpo}</Link> : corpo;
}

function Painel({ titulo, sub, acao, children, className }: {
  titulo: string; sub?: string; acao?: React.ReactNode; children: React.ReactNode; className?: string;
}) {
  return (
    <section className={cn("card p-5", className)}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">{titulo}</h2>
          {sub && <p className="mt-0.5 text-xs text-gray-500">{sub}</p>}
        </div>
        {acao}
      </div>
      {children}
    </section>
  );
}

function Segmentado<T extends string>({ valor, opcoes, onChange }: {
  valor: T; opcoes: { v: T; label: string }[]; onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex rounded-lg border bg-gray-50 p-0.5">
      {opcoes.map(o => (
        <button key={o.v} onClick={() => onChange(o.v)}
          className={cn("rounded-md px-3 py-1 text-xs font-medium transition-colors",
            valor === o.v ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-700")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const linkEvento = (id: number) => `/eventos?evento=${id}`;

// ── Precisa de atenção ────────────────────────────────────────────────────────

const SEV: Record<string, { dot: string; badge: string }> = {
  alta: { dot: "bg-red-500", badge: "bg-red-50 text-red-700 border-red-200" },
  media: { dot: "bg-amber-500", badge: "bg-amber-50 text-amber-700 border-amber-200" },
  baixa: { dot: "bg-gray-400", badge: "bg-gray-50 text-gray-700 border-gray-200" },
};

function PainelAtencao({ blocos, janela }: { blocos: BlocoAtencao[]; janela: number }) {
  const [aberto, setAberto] = useState<string | null>(null);
  const pendentes = blocos.filter(b => b.quantidade > 0);
  return (
    <Painel titulo="Precisa de atenção" sub={`Próximos ${janela} dias · clique para ver os casos`}>
      {pendentes.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-10 text-center">
          <CheckCircle2 className="h-8 w-8 text-green-500" />
          <p className="text-sm font-medium text-gray-700">Nada pendente</p>
          <p className="text-xs text-gray-400">Sem choques, aulas descobertas ou indisponibilidades na janela.</p>
        </div>
      ) : (
        <ul className="divide-y">
          {pendentes.map(b => {
            const exp = aberto === b.chave;
            return (
              <li key={b.chave} className="py-1">
                <button onClick={() => setAberto(exp ? null : b.chave)}
                  className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-gray-50">
                  <span className={cn("h-2 w-2 shrink-0 rounded-full", SEV[b.severidade].dot)} />
                  <span className="flex-1 text-sm text-gray-800">{b.titulo}</span>
                  <span className={cn("rounded-full border px-2 py-0.5 text-xs font-semibold tabular-nums", SEV[b.severidade].badge)}>
                    {b.quantidade}
                  </span>
                  <ChevronDown className={cn("h-4 w-4 text-gray-400 transition-transform", exp && "rotate-180")} />
                </button>
                {exp && (
                  <div className="mb-2 ml-7 mr-2 space-y-1">
                    {b.itens.map((it, i) => (
                      <Link key={i} href={linkEvento(it.evento_id)}
                        className="group flex items-center justify-between gap-3 rounded-md border border-transparent px-2 py-1.5 hover:border-gray-200 hover:bg-white">
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium text-gray-700">{it.texto}</p>
                          <p className="truncate text-[11px] text-gray-400">{it.detalhe}</p>
                        </div>
                        <ExternalLink className="h-3.5 w-3.5 shrink-0 text-gray-300 group-hover:text-blue-500" />
                      </Link>
                    ))}
                    {b.quantidade > b.itens.length && (
                      <Link href={b.link} className="block px-2 pt-1 text-[11px] font-medium text-blue-600 hover:underline">
                        e mais {b.quantidade - b.itens.length} · abrir
                      </Link>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Painel>
  );
}

// ── Esta semana ───────────────────────────────────────────────────────────────

function PainelSemana({ semana }: { semana: DashboardResumo["semana"] }) {
  const max = Math.max(1, ...semana.dias.map(d => d.aulas));
  return (
    <Painel titulo="Esta semana" sub={`Semana de ${fmtData(semana.inicio).slice(0, 5)}`}>
      <div className="flex h-28 items-end gap-2">
        {semana.dias.map(d => (
          <div key={d.data} className="group relative flex flex-1 flex-col items-center gap-1">
            <span className="text-[11px] font-medium tabular-nums text-gray-600">{d.aulas || ""}</span>
            <div className="flex w-full max-w-[34px] flex-col justify-end" style={{ height: 72 }}>
              <div className={cn("w-full rounded-t", d.hoje ? "bg-blue-600" : "bg-blue-200")}
                style={{ height: `${Math.max(d.aulas ? 4 : 0, (d.aulas / max) * 72)}px` }} />
            </div>
            <span className={cn("text-[11px]", d.hoje ? "font-semibold text-blue-700" : "text-gray-500")}>{d.dia}</span>
            <div className="pointer-events-none absolute -top-9 z-10 hidden whitespace-nowrap rounded-md bg-gray-900 px-2 py-1 text-[11px] text-white group-hover:block">
              {fmtData(d.data).slice(0, 5)} · {d.aulas} aula(s){d.sem_docente ? ` · ${d.sem_docente} sem docente` : ""}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 border-t pt-4">
        <div>
          <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-gray-500">
            <UserX className="h-3.5 w-3.5" /> Fora nesta semana
          </p>
          {semana.fora.length === 0 ? (
            <p className="text-xs text-gray-400">Ninguém com indisponibilidade.</p>
          ) : (
            <ul className="max-h-32 space-y-1 overflow-y-auto pr-1">
              {semana.fora.map((f, i) => (
                <li key={i} className="text-xs leading-tight">
                  <span className={cn("font-medium", f.hoje ? "text-gray-900" : "text-gray-600")}>{f.nome.split(" ")[0]} {f.nome.split(" ").slice(-1)[0]}</span>
                  {f.hoje && <span className="ml-1 rounded bg-red-50 px-1 text-[10px] font-semibold text-red-700">hoje</span>}
                  <span className="block text-[11px] text-gray-400">
                    {f.tipo} · {f.inicio === f.fim ? fmtData(f.inicio).slice(0, 5) : `${fmtData(f.inicio).slice(0, 5)}–${fmtData(f.fim).slice(0, 5)}`}
                    {f.horario ? ` · ${f.horario}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-gray-500">
            <DoorOpen className="h-3.5 w-3.5" /> Salas e labs
          </p>
          {semana.ocupacao_media == null ? (
            <p className="text-xs text-gray-400">Sem aulas vinculadas a ambientes cadastrados.</p>
          ) : (
            <>
              <p className="text-xl font-bold tabular-nums text-gray-900">{semana.ocupacao_media}%</p>
              <p className="text-[11px] text-gray-400">ocupação média nos turnos com aula ({semana.salas_total} ambientes)</p>
              {semana.pico && (
                <p className="mt-1.5 text-[11px] text-gray-600">
                  Pico: <span className="font-semibold">{semana.pico.dia} · {semana.pico.turno}</span> ({semana.pico.pct}%, {semana.pico.salas} salas)
                </p>
              )}
              <Link href="/ambientes" className="mt-1 inline-block text-[11px] font-medium text-blue-600 hover:underline">Ver grade de ocupação</Link>
            </>
          )}
        </div>
      </div>
    </Painel>
  );
}

// ── Regência por coordenação ──────────────────────────────────────────────────

const META_REGENCIA = 70;

function PainelRegenciaCoord({ dados, onCoord }: {
  dados: DashboardResumo["regencia"]["por_coordenacao"]; onCoord: (id: number) => void;
}) {
  const linhas = dados.filter(d => d.n > 0 && d.media != null).sort((a, b) => (b.media ?? 0) - (a.media ?? 0));
  const escala = Math.max(100, ...linhas.map(l => l.media ?? 0));
  return (
    <Painel titulo="Regência por coordenação" sub={`Só quadro (Mensalista e Horista), sem coordenadores · linha tracejada = meta ${META_REGENCIA}%`}>
      {linhas.length === 0 ? (
        <p className="py-8 text-center text-xs text-gray-400">
          Nenhuma coordenação com docentes vinculados. Monte o organograma em Professores → Organograma.
        </p>
      ) : (
        <div className="space-y-2.5">
          {linhas.map(l => {
            const pct = l.media ?? 0;
            const cor = pct >= META_REGENCIA ? "bg-blue-600" : pct >= 60 ? "bg-amber-500" : "bg-red-500";
            return (
              <button key={l.id ?? "sem"} disabled={l.id == null} onClick={() => l.id != null && onCoord(l.id)}
                title={`${l.nome}: ${pct.toFixed(1)}% · ${l.n} docente(s)`}
                className="group block w-full text-left disabled:cursor-default">
                <div className="mb-1 flex items-baseline justify-between gap-2">
                  <span className="truncate text-xs text-gray-700 group-enabled:group-hover:text-blue-700">{l.nome}</span>
                  <span className="shrink-0 text-xs tabular-nums text-gray-500">
                    <span className="font-semibold text-gray-900">{pct.toFixed(1)}%</span> · {l.n}
                  </span>
                </div>
                <div className="relative h-2 rounded-full bg-gray-100">
                  <div className={cn("h-2 rounded-full", cor)} style={{ width: `${(pct / escala) * 100}%` }} />
                  <div className="absolute -top-1 h-4 border-l border-dashed border-gray-500"
                    style={{ left: `${(META_REGENCIA / escala) * 100}%` }} />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </Painel>
  );
}

// ── Docentes fora da faixa ────────────────────────────────────────────────────

function PainelFaixa({ reg, onProf }: { reg: DashboardResumo["regencia"]; onProf: (p: ProfFaixa) => void }) {
  const c = reg.contagem;
  const Lista = ({ titulo, itens, total, cor }: { titulo: string; itens: ProfFaixa[]; total: number; cor: string }) => (
    <div>
      <p className="mb-1.5 text-xs font-medium text-gray-500">{titulo} <span className="text-gray-400">({total})</span></p>
      {itens.length === 0 ? <p className="text-xs text-gray-400">Ninguém.</p> : (
        <ul className="space-y-0.5">
          {itens.map(p => (
            <li key={p.professor_id}>
              <button onClick={() => onProf(p)} className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left hover:bg-gray-50">
                <span className="truncate text-xs text-gray-700">{p.nome}</span>
                <span className={cn("shrink-0 text-xs font-semibold tabular-nums", cor)}>{p.percentual.toFixed(0)}%</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
  return (
    <Painel titulo="Docentes fora da faixa" sub="Quadro (Mensalista e Horista), sem coordenadores · clique para ver o calendário"
      acao={<Link href="/regencia" className="text-xs font-medium text-blue-600 hover:underline">Regência</Link>}>
      <div className="mb-4 flex h-2 overflow-hidden rounded-full bg-gray-100">
        {([["Critico", "bg-red-500"], ["Alerta", "bg-amber-400"], ["OK", "bg-green-500"], ["Sobrecarga", "bg-purple-500"]] as const).map(([k, cor]) => {
          const tot = (c.Critico ?? 0) + (c.Alerta ?? 0) + (c.OK ?? 0) + (c.Sobrecarga ?? 0);
          return c[k] ? <div key={k} className={cn(cor, "border-r-2 border-white last:border-r-0")} style={{ width: `${(c[k] / tot) * 100}%` }} title={`${k}: ${c[k]}`} /> : null;
        })}
      </div>
      <div className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-gray-500">
        <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-red-500" />Crítico {c.Critico ?? 0}</span>
        <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-amber-400" />Alerta {c.Alerta ?? 0}</span>
        <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-green-500" />OK {c.OK ?? 0}</span>
        <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-purple-500" />Sobrecarga {c.Sobrecarga ?? 0}</span>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <Lista titulo="Mais abaixo" itens={reg.abaixo} total={reg.n_abaixo} cor="text-red-700" />
        <Lista titulo="Sobrecarga" itens={reg.acima} total={reg.n_acima} cor="text-purple-700" />
      </div>
    </Painel>
  );
}

// ── Turmas ────────────────────────────────────────────────────────────────────

function PainelTurmas({ turmas }: { turmas: DashboardResumo["turmas"] }) {
  const [aba, setAba] = useState<"inicios" | "terminos" | "atrasadas">("inicios");
  const lista = turmas[aba];
  const total = { inicios: turmas.n_inicios, terminos: turmas.n_terminos, atrasadas: turmas.n_atrasadas }[aba];
  return (
    <Painel titulo="Turmas" sub="Próximos 30 dias e turmas com aulas além do término"
      acao={
        <Segmentado valor={aba} onChange={setAba} opcoes={[
          { v: "inicios", label: `Inícios ${turmas.n_inicios}` },
          { v: "terminos", label: `Términos ${turmas.n_terminos}` },
          { v: "atrasadas", label: `Atrasadas ${turmas.n_atrasadas}` },
        ]} />
      }>
      {lista.length === 0 ? (
        <p className="py-8 text-center text-xs text-gray-400">Nenhuma turma aqui.</p>
      ) : (
        <ul className="divide-y">
          {lista.map(t => (
            <li key={t.evento_id}>
              <Link href={linkEvento(t.evento_id)} className="group flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm text-gray-800 group-hover:text-blue-700">{t.nome}</p>
                  <p className={cn("text-[11px]", aba === "atrasadas" || t.detalhe.includes("sem planejamento") ? "text-amber-700" : "text-gray-400")}>{t.detalhe}</p>
                </div>
                <ExternalLink className="h-3.5 w-3.5 shrink-0 text-gray-300 group-hover:text-blue-500" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {total > lista.length && <p className="mt-2 text-right text-[11px] text-gray-400">mostrando {lista.length} de {total}</p>}
    </Painel>
  );
}

// ── Eficiência de produção ────────────────────────────────────────────────────

const COR_QUADRO = "#2563eb";
const COR_EXTERNO = "#f59e0b";

function TooltipEficiencia({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="rounded-lg border bg-white px-3 py-2 text-xs shadow-lg">
      <p className="mb-1 font-semibold text-gray-900">{d.label}</p>
      <p className="flex items-center gap-1.5 text-gray-700"><span className="h-2 w-2 rounded-sm" style={{ background: COR_QUADRO }} />Quadro próprio: <b>{Math.round(d.ch_quadro)}h</b></p>
      <p className="flex items-center gap-1.5 text-gray-700"><span className="h-2 w-2 rounded-sm" style={{ background: COR_EXTERNO }} />Externos e sem docente: <b>{Math.round(d.ch_externos)}h</b></p>
      <p className="mt-1 border-t pt-1 text-gray-500">Total {Math.round(d.ch_estimada)}h · eficiência <b className="text-gray-900">{d.eficiencia_pct.toFixed(1)}%</b></p>
    </div>
  );
}

function PainelEficiencia() {
  const anoAtual = new Date().getFullYear();
  const [ano, setAno] = useState(anoAtual);
  const [tabela, setTabela] = useState(false);
  const { data, isLoading } = useQuery({
    queryKey: ["dashboard-eficiencia", ano],
    queryFn: () => dashboardApi.eficiencia(ano),
    staleTime: 120_000,
  });
  const t = data?.total;
  const ef = t?.eficiencia_pct ?? 0;
  const tom = ef >= 70 ? "text-green-700" : ef >= 50 ? "text-amber-700" : "text-red-700";
  const meses = (data?.por_mes ?? []) as any[];

  return (
    <Painel titulo="Eficiência de produção"
      sub="Quanto da carga horária dos eventos é entregue pelo quadro próprio (Mensalista e Horista)"
      acao={
        <div className="flex items-center gap-2">
          <button onClick={() => setTabela(v => !v)} className="rounded-md border px-2 py-1 text-xs text-gray-600 hover:bg-gray-50">
            {tabela ? "Gráfico" : "Tabela"}
          </button>
          <select className="h-7 rounded-md border bg-white px-2 text-xs" value={ano} onChange={e => setAno(+e.target.value)}>
            {[anoAtual - 1, anoAtual, anoAtual + 1].map(a => <option key={a} value={a}>{a}</option>)}
          </select>
        </div>
      }>
      {isLoading || !t ? (
        <div className="flex h-56 items-center justify-center text-sm text-gray-400">Carregando...</div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[220px_1fr]">
          <div className="flex flex-col justify-center gap-4">
            <div>
              <p className="text-xs text-gray-500">Eficiência no ano</p>
              <p className={cn("text-4xl font-bold tabular-nums", tom)}>{ef.toFixed(1)}%</p>
              <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-gray-100">
                <div style={{ width: `${t.ch_estimada ? (t.ch_quadro / t.ch_estimada) * 100 : 0}%`, background: COR_QUADRO }} />
                <div className="border-l-2 border-white" style={{ width: `${t.ch_estimada ? (t.ch_externos / t.ch_estimada) * 100 : 0}%`, background: COR_EXTERNO }} />
              </div>
            </div>
            <dl className="space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <dt className="flex items-center gap-1.5 text-gray-600"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: COR_QUADRO }} />Quadro próprio</dt>
                <dd className="font-semibold tabular-nums text-gray-900">{Math.round(t.ch_quadro).toLocaleString("pt-BR")}h</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="flex items-center gap-1.5 text-gray-600"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: COR_EXTERNO }} />Externos e sem docente</dt>
                <dd className="font-semibold tabular-nums text-gray-900">{Math.round(t.ch_externos).toLocaleString("pt-BR")}h</dd>
              </div>
              <div className="flex items-center justify-between border-t pt-2">
                <dt className="text-gray-500">CH total dos eventos</dt>
                <dd className="font-semibold tabular-nums text-gray-900">{Math.round(t.ch_estimada).toLocaleString("pt-BR")}h</dd>
              </div>
            </dl>
          </div>

          {tabela ? (
            <div className="max-h-64 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-white text-gray-500">
                  <tr><th className="py-1 text-left font-medium">Mês</th><th className="text-right font-medium">Quadro</th><th className="text-right font-medium">Externos</th><th className="text-right font-medium">Total</th><th className="text-right font-medium">Eficiência</th></tr>
                </thead>
                <tbody className="divide-y tabular-nums text-gray-700">
                  {meses.map(m => (
                    <tr key={m.mes}><td className="py-1">{m.label}</td><td className="text-right">{Math.round(m.ch_quadro)}h</td><td className="text-right">{Math.round(m.ch_externos)}h</td><td className="text-right">{Math.round(m.ch_estimada)}h</td><td className="text-right font-medium">{m.ch_estimada ? `${m.eficiencia_pct.toFixed(1)}%` : "—"}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={meses} margin={{ top: 8, right: 4, left: -12, bottom: 0 }} barCategoryGap="28%">
                  <CartesianGrid vertical={false} stroke="#f1f5f9" />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#6b7280" }} />
                  <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#9ca3af" }} tickFormatter={v => `${v}h`} width={48} />
                  <Tooltip content={<TooltipEficiencia />} cursor={{ fill: "#f8fafc" }} />
                  <Bar dataKey="ch_quadro" stackId="ch" fill={COR_QUADRO} name="Quadro próprio" stroke="#fff" strokeWidth={1} />
                  <Bar dataKey="ch_externos" stackId="ch" fill={COR_EXTERNO} name="Externos" radius={[4, 4, 0, 0]} stroke="#fff" strokeWidth={1} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      )}
    </Painel>
  );
}

// ── Página ────────────────────────────────────────────────────────────────────

function lerExcluidos(): string | undefined {
  try {
    const ids = JSON.parse(localStorage.getItem("regencia-excluidos") || "[]") as number[];
    return ids.length ? [...ids].sort((a, b) => a - b).join(",") : undefined;
  } catch { return undefined; }
}

export default function DashboardPage() {
  const [periodo, setPeriodo] = useState<"semana" | "mes">("semana");
  const [coord, setCoord] = useState<number | undefined>(undefined);
  const [prof, setProf] = useState<ProfFaixa | null>(null);
  const [excluir, setExcluir] = useState<string | undefined>(undefined);
  useEffect(() => { setExcluir(lerExcluidos()); }, []);

  const { data, isLoading, error } = useQuery({
    queryKey: ["dashboard-resumo", periodo, coord, excluir],
    queryFn: () => dashboardApi.resumo({ periodo, coordenacao_id: coord, excluir }),
    refetchInterval: 120_000,
    placeholderData: prev => prev,
  });

  const hoje = new Date();
  const mesAtual = yyyyMM(hoje.getFullYear(), hoje.getMonth() + 1);
  const nomeCoord = data?.coordenacoes.find(c => c.id === coord)?.nome;

  if (isLoading && !data) {
    return <div className="flex h-64 items-center justify-center text-gray-400">Carregando dashboard...</div>;
  }
  if (error || !data) {
    return <div className="card p-8 text-center text-red-500">Erro ao carregar o dashboard. Verifique sua conexão com o servidor.</div>;
  }

  const k = data.kpis;
  const delta = k.regencia_media != null && k.regencia_anterior != null ? k.regencia_media - k.regencia_anterior : null;
  const rotulo = periodo === "mes" ? "mês" : "semana";
  const ant = periodo === "mes" ? "mês anterior" : "semana anterior";
  const tomReg: Tom = k.regencia_media == null ? "neutro" : k.regencia_media >= META_REGENCIA ? "bom" : k.regencia_media >= 60 ? "atencao" : "critico";

  return (
    <div>
      <PageHeader title="Dashboard" description="O que pede ação agora e os indicadores principais" />

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmentado valor={periodo} onChange={setPeriodo} opcoes={[{ v: "semana", label: "Esta semana" }, { v: "mes", label: "Este mês" }]} />
        <select value={coord ?? ""} onChange={e => setCoord(e.target.value ? +e.target.value : undefined)}
          disabled={data.coordenacoes.length === 0}
          className={cn("h-8 rounded-lg border bg-white px-3 text-xs disabled:opacity-60", coord && "border-blue-300 bg-blue-50 text-blue-800")}>
          <option value="">{data.coordenacoes.length ? "Todas as coordenações" : "Sem coordenações cadastradas"}</option>
          {data.coordenacoes.map(c => <option key={c.id} value={c.id}>{c.nome}</option>)}
        </select>
        {coord && (
          <button onClick={() => setCoord(undefined)} className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-gray-700">
            <X className="h-3.5 w-3.5" /> Limpar
          </button>
        )}
        <span className="ml-auto text-[11px] text-gray-400">
          {fmtData(data.periodo.inicio)} a {fmtData(data.periodo.fim)}
          {excluir && " · regência sem os docentes excluídos da média"}
        </span>
      </div>

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <KpiTile label="Regência média" icon={TrendingUp} tom={tomReg} delta={delta} href="/regencia"
          value={k.regencia_media != null ? `${k.regencia_media.toFixed(1)}%` : "—"}
          sub={`${k.regencia_n} docentes do quadro${nomeCoord ? ` · ${nomeCoord}` : ""} · vs. ${ant}`} />
        <KpiTile label="Eficiência de produção" icon={Gauge} value={<EficienciaKpi />} sub="Quadro próprio no ano" />
        <KpiTile label={`Aulas da ${rotulo}`} icon={CalendarDays}
          value={<>{k.aulas_ocorridas}<span className="text-base font-medium text-gray-400"> / {k.aulas_previstas}</span></>}
          sub={`já ocorridas · ${k.aulas_proximo_periodo} no próximo período`} />
        <KpiTile label="Docentes fora hoje" icon={UserX} tom={k.docentes_fora_hoje ? "atencao" : "neutro"}
          value={k.docentes_fora_hoje} sub="Férias, licenças e outras indisponibilidades" />
        <KpiTile label="Aulas sem docente" icon={AlertTriangle} tom={k.aulas_sem_docente ? "critico" : "bom"}
          value={k.aulas_sem_docente} sub={`Próximos ${k.janela_dias} dias`} href="/eventos" />
      </div>

      <div className="mb-5 grid gap-5 xl:grid-cols-[3fr_2fr]">
        <PainelAtencao blocos={data.atencao} janela={k.janela_dias} />
        <PainelSemana semana={data.semana} />
      </div>

      <div className="mb-5">
        <PainelEficiencia />
      </div>

      <div className="mb-5 grid gap-5 lg:grid-cols-2">
        <PainelRegenciaCoord dados={data.regencia.por_coordenacao} onCoord={setCoord} />
        <PainelFaixa reg={data.regencia} onProf={setProf} />
      </div>

      <PainelTurmas turmas={data.turmas} />

      {prof && (
        <ProfessorModal prof={prof} defaultInicio={mesAtual} defaultFim={mesAtual} onClose={() => setProf(null)} />
      )}
    </div>
  );
}

function EficienciaKpi() {
  const ano = new Date().getFullYear();
  const { data } = useQuery({
    queryKey: ["dashboard-eficiencia", ano],
    queryFn: () => dashboardApi.eficiencia(ano),
    staleTime: 120_000,
  });
  return <>{data ? `${data.total.eficiencia_pct.toFixed(1)}%` : "—"}</>;
}
