"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarDays, Download, Loader2, Save, X } from "lucide-react";
import { api, professoresApi } from "@/lib/api";
import { cn } from "@/lib/utils";

// ── Tipos ──────────────────────────────────────────────────────────────────────

export type UCSeducEntrada = { id: number; nome: string; carga_horaria: number; nao_agendar?: boolean };
type CfgUC = { dia: 1 | 2; aulas_dia: number };
type Sessao = { data: string; inicio: string; fim: string; minutos: number };
type AlocSeduc = {
  uc_id: number; uc_nome: string; uc_codigo: string; etapa: string | null; carga_horaria: number;
  professor_id: number | null; professor_nome: string | null; aulas_necessarias: number; datas_aulas: string[];
  sessoes: Sessao[]; justificativa: string; alerta: string | null; score: number;
  dia: 1 | 2; aulas_dia: number; cha: number; chr_minutos: number; minutos_planejados: number;
};
type PropostaSeduc = {
  evento_id: number;
  parametros: { dia1: number; dia2: number; aulas_por_dia: number; minutos_aula: number; horario_inicio: string; data_inicio: string };
  alocacoes: AlocSeduc[];
  datas: string[];
  avisos: string[];
};

const DIAS_NOME = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];
const DIAS_FEIRA = ["Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado", "Domingo"];
const hm = (min: number) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;
const fmtData = (iso: string) => iso.split("-").reverse().join("/");
const diaSemana = (iso: string) => (new Date(iso + "T12:00:00").getDay() + 6) % 7; // 0 = segunda
const erroApi = (e: any) => e?.response?.data?.detail || e?.message || "Erro inesperado";

function lerLocal<T>(chave: string): T | null {
  try {
    const v = localStorage.getItem(chave);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}
function gravarLocal(chave: string, valor: unknown) {
  try { localStorage.setItem(chave, JSON.stringify(valor)); } catch { /* ignora */ }
}

// ── Painel de parâmetros ───────────────────────────────────────────────────────

export function SeducPlanejamento({
  eventoId, eventoNome, ucs, dataInicioPadrao, horarioPadrao, diasEvento, onConfirmado,
}: {
  eventoId: number;
  eventoNome: string;
  ucs: UCSeducEntrada[];
  dataInicioPadrao: string;
  horarioPadrao: string | null;
  diasEvento: number[];
  onConfirmado: () => void;
}) {
  const chave = `seduc-cfg-${eventoId}`;
  const salvo = useMemo(() => lerLocal<any>(chave), [chave]);
  const [dia1, setDia1] = useState<number>(salvo?.dia1 ?? diasEvento[0] ?? 2);
  const [dia2, setDia2] = useState<number>(salvo?.dia2 ?? diasEvento[1] ?? 3);
  const [aulasPorDia, setAulasPorDia] = useState<number>(salvo?.aulasPorDia ?? 6);
  const [minutosAula, setMinutosAula] = useState<number>(salvo?.minutosAula ?? 50);
  const [horario, setHorario] = useState<string>(salvo?.horario ?? (horarioPadrao?.slice(0, 5) || "07:00"));
  const [prof1, setProf1] = useState<number | "">(salvo?.prof1 ?? "");
  const [prof2, setProf2] = useState<number | "">(salvo?.prof2 ?? "");
  const [mesmoDocente, setMesmoDocente] = useState<boolean>(salvo?.mesmoDocente ?? true);
  const [cfg, setCfg] = useState<Record<number, CfgUC>>(salvo?.cfg ?? {});
  const [proposta, setProposta] = useState<PropostaSeduc | null>(null);

  const ucsAtivas = ucs.filter((u) => !u.nao_agendar);

  useEffect(() => {
    gravarLocal(chave, { dia1, dia2, aulasPorDia, minutosAula, horario, prof1, prof2, mesmoDocente, cfg });
  }, [chave, dia1, dia2, aulasPorDia, minutosAula, horario, prof1, prof2, mesmoDocente, cfg]);

  const { data: professores = [] } = useQuery({
    queryKey: ["professores-ativos-seduc"],
    queryFn: () => professoresApi.listar({ ativo: true }),
    staleTime: 300_000,
  });

  const cfgDe = (id: number): CfgUC => cfg[id] ?? { dia: 1, aulas_dia: 1 };
  const setUC = (id: number, patch: Partial<CfgUC>) => setCfg((p) => ({ ...p, [id]: { ...cfgDe(id), ...patch } }));
  const soma = (n: 1 | 2) => ucsAtivas.filter((u) => cfgDe(u.id).dia === n).reduce((s, u) => s + cfgDe(u.id).aulas_dia, 0);
  const s1 = soma(1), s2 = soma(2);
  const docente2 = mesmoDocente ? prof1 : prof2;

  const gerar = useMutation({
    mutationFn: () => api.post(`/planejamento/gerar-seduc/${eventoId}`, {
      data_inicio: dataInicioPadrao || null,
      dia1, dia2,
      aulas_por_dia: aulasPorDia,
      minutos_aula: minutosAula,
      horario_inicio: horario,
      professor_dia1: prof1 || null,
      professor_dia2: docente2 || null,
      ucs: ucsAtivas.map((u) => ({ uc_id: u.id, ...cfgDe(u.id) })),
    }, { timeout: 120_000 }).then((r) => r.data as PropostaSeduc),
    onSuccess: setProposta,
    onError: (e) => toast.error(erroApi(e)),
  });

  const Contador = ({ n, s }: { n: 1 | 2; s: number }) => (
    <span className={cn("rounded px-2 py-0.5 text-[11px] font-medium",
      s === aulasPorDia ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-700")}>
      Dia {n} ({DIAS_NOME[n === 1 ? dia1 : dia2]}): {s}/{aulasPorDia} aulas · {hm(s * minutosAula)}
    </span>
  );

  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-3">
      <div>
        <p className="text-xs font-semibold text-amber-800">Planejamento SEDUC — 2 dias por semana</p>
        <p className="text-[10px] text-amber-700 mt-0.5">
          Cada dia tem {aulasPorDia} aulas de {minutosAula} min ({hm(aulasPorDia * minutosAula)}), sem intervalo. Informe o dia e o
          nº de aulas de cada UC; os horários são calculados e, quando uma UC termina, o tempo é completado com as outras.
        </p>
      </div>

      {/* Parâmetros (linhas 1 a 5 da planilha) */}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 text-[11px]">
        <label className="space-y-0.5">
          <span className="text-amber-800 font-medium">Dia 1</span>
          <select className="input h-8 py-0 text-xs w-full" value={dia1} onChange={(e) => setDia1(+e.target.value)}>
            {DIAS_NOME.slice(0, 6).map((d, i) => <option key={i} value={i}>{d}</option>)}
          </select>
        </label>
        <label className="space-y-0.5">
          <span className="text-amber-800 font-medium">Dia 2</span>
          <select className="input h-8 py-0 text-xs w-full" value={dia2} onChange={(e) => setDia2(+e.target.value)}>
            {DIAS_NOME.slice(0, 6).map((d, i) => <option key={i} value={i}>{d}</option>)}
          </select>
        </label>
        <label className="space-y-0.5">
          <span className="text-amber-800 font-medium">Aulas por dia × minutos</span>
          <div className="flex items-center gap-1">
            <input type="number" min={1} max={12} className="input h-8 py-0 text-xs w-14" value={aulasPorDia}
                   onChange={(e) => setAulasPorDia(Math.max(1, +e.target.value || 1))} />
            <span>×</span>
            <input type="number" min={10} max={120} className="input h-8 py-0 text-xs w-16" value={minutosAula}
                   onChange={(e) => setMinutosAula(Math.max(10, +e.target.value || 50))} />
            <span>min</span>
          </div>
        </label>
        <label className="space-y-0.5">
          <span className="text-amber-800 font-medium">Início das aulas</span>
          <input type="time" className="input h-8 py-0 text-xs w-full" value={horario} onChange={(e) => setHorario(e.target.value)} />
        </label>
        <label className="space-y-0.5 col-span-2">
          <span className="text-amber-800 font-medium">Docente Dia 1{mesmoDocente ? " e Dia 2" : ""}</span>
          <select className="input h-8 py-0 text-xs w-full" value={prof1} onChange={(e) => setProf1(e.target.value ? +e.target.value : "")}>
            <option value="">— definir depois —</option>
            {(professores as any[]).map((p) => <option key={p.id} value={p.id}>{p.nome} ({p.tipo})</option>)}
          </select>
        </label>
        <div className="space-y-0.5 col-span-2">
          <label className="flex items-center gap-1.5 text-amber-800 font-medium">
            <input type="checkbox" checked={mesmoDocente} onChange={(e) => setMesmoDocente(e.target.checked)} />
            Mesmo docente nos dois dias
          </label>
          {!mesmoDocente && (
            <select className="input h-8 py-0 text-xs w-full" value={prof2} onChange={(e) => setProf2(e.target.value ? +e.target.value : "")}>
              <option value="">— Docente Dia 2: definir depois —</option>
              {(professores as any[]).map((p) => <option key={p.id} value={p.id}>{p.nome} ({p.tipo})</option>)}
            </select>
          )}
        </div>
      </div>

      {/* UCs */}
      {ucsAtivas.length === 0 ? (
        <p className="text-xs text-amber-700">Nenhuma UC no módulo selecionado.</p>
      ) : (
        <div className="overflow-x-auto rounded border border-amber-200 bg-white">
          <table className="w-full text-[11px]">
            <thead className="bg-amber-100/60 text-left text-amber-900">
              <tr>
                <th className="px-2 py-1.5">UC</th>
                <th className="px-2 py-1.5">Dia</th>
                <th className="px-2 py-1.5 text-center">Aulas/dia</th>
                <th className="px-2 py-1.5 text-right">Tempo/dia</th>
                <th className="px-2 py-1.5 text-right" title="Carga em hora-aula (nº de aulas)">CHA</th>
                <th className="px-2 py-1.5 text-right" title="Carga em hora-relógio (cadastro da UC)">CHR</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {ucsAtivas.map((u) => {
                const c = cfgDe(u.id);
                return (
                  <tr key={u.id}>
                    <td className="px-2 py-1 font-medium text-gray-800">{u.nome}</td>
                    <td className="px-2 py-1">
                      <select className="input h-7 py-0 text-[11px]" value={c.dia}
                              onChange={(e) => setUC(u.id, { dia: +e.target.value as 1 | 2 })}>
                        <option value={1}>Dia 1 · {DIAS_NOME[dia1]}</option>
                        <option value={2}>Dia 2 · {DIAS_NOME[dia2]}</option>
                      </select>
                    </td>
                    <td className="px-2 py-1 text-center">
                      <input type="number" min={1} max={aulasPorDia} className="input h-7 w-14 py-0 text-center text-[11px]"
                             value={c.aulas_dia} onChange={(e) => setUC(u.id, { aulas_dia: Math.max(1, +e.target.value || 1) })} />
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">{hm(c.aulas_dia * minutosAula)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{Math.ceil((u.carga_horaria * 60) / minutosAula - 1e-9)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{u.carga_horaria}h</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Contador n={1} s={s1} />
        <Contador n={2} s={s2} />
        {dia1 === dia2 && <span className="text-[11px] text-red-700">Dia 1 e Dia 2 precisam ser diferentes.</span>}
        <span className="text-[11px] text-amber-700">Início: {dataInicioPadrao ? fmtData(dataInicioPadrao) : "início do evento"}</span>
        <button className="btn-primary ml-auto inline-flex items-center gap-1.5 text-sm"
                disabled={!ucsAtivas.length || dia1 === dia2 || gerar.isPending}
                onClick={() => gerar.mutate()}>
          {gerar.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarDays className="h-4 w-4" />}
          Gerar planejamento SEDUC
        </button>
      </div>

      {proposta && (
        <PropostaSeducModal eventoId={eventoId} eventoNome={eventoNome} proposta={proposta}
                            onClose={() => setProposta(null)}
                            onConfirmado={() => { setProposta(null); onConfirmado(); }} />
      )}
    </div>
  );
}

// ── Proposta no formato da planilha ────────────────────────────────────────────

function PropostaSeducModal({ eventoId, eventoNome, proposta, onClose, onConfirmado }: {
  eventoId: number; eventoNome: string; proposta: PropostaSeduc; onClose: () => void; onConfirmado: () => void;
}) {
  const { parametros: par, alocacoes } = proposta;
  // Colunas: UCs do Dia 1 e depois do Dia 2 (como a planilha), mantendo a ordem da lista
  const colunas = [...alocacoes.filter((a) => a.dia === 1), ...alocacoes.filter((a) => a.dia === 2)];
  const grade = useMemo(() => {
    const m = new Map<string, Map<number, number>>();
    for (const a of alocacoes) {
      for (const s of a.sessoes) {
        const linha = m.get(s.data) ?? new Map<number, number>();
        linha.set(a.uc_id, (linha.get(a.uc_id) ?? 0) + s.minutos);
        m.set(s.data, linha);
      }
    }
    return m;
  }, [alocacoes]);
  const docentes = (n: 1 | 2) => colunas.find((a) => a.dia === n)?.professor_nome ?? "—";
  const ultima = proposta.datas[proposta.datas.length - 1];

  const gravar = useMutation({
    mutationFn: () => api.post(`/planejamento/confirmar/${eventoId}`, {
      alocacoes: alocacoes.map(({ dia, aulas_dia, cha, chr_minutos, minutos_planejados, ...a }) => a),
      substituir_futuras: true,
    }),
    onSuccess: (r: any) => {
      toast.success(`Planejamento SEDUC gravado: ${r.data?.inseridas ?? ""} aula(s).`);
      onConfirmado();
    },
    onError: (e) => toast.error(erroApi(e)),
  });

  async function exportar() {
    const XLSX = await import("xlsx");
    const linhas: (string | number)[][] = [
      ["EVENTO:", eventoNome, "DIA 1:", DIAS_NOME[par.dia1].toUpperCase(), "DOCENTE DIA 1:", docentes(1),
       "DIA 2:", DIAS_NOME[par.dia2].toUpperCase(), "DOCENTE DIA 2:", docentes(2)],
      ["QUANT. AULAS /DIA:", "", ...colunas.map((a) => a.aulas_dia)],
      ["CHA:", "", ...colunas.map((a) => a.cha)],
      ["CHR:", "", ...colunas.map((a) => hm(a.chr_minutos))],
      ["DATA", "Dia da Semana", ...colunas.map((a) => `${a.uc_nome} (${a.carga_horaria}h)`)],
      ...proposta.datas.map((d) => [fmtData(d), DIAS_FEIRA[diaSemana(d)],
        ...colunas.map((a) => { const m = grade.get(d)?.get(a.uc_id); return m ? hm(m) : ""; })]),
      ["TOTAL", "", ...colunas.map((a) => hm(a.minutos_planejados))],
    ];
    const ws = XLSX.utils.aoa_to_sheet(linhas);
    ws["!cols"] = [{ wch: 18 }, { wch: 14 }, ...colunas.map(() => ({ wch: 16 }))];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Planejamento SEDUC");
    XLSX.writeFile(wb, `planejamento-seduc-${eventoNome.replace(/[^\w-]+/g, "_")}.xlsx`);
  }

  const th = "border border-gray-300 px-2 py-1 text-[11px]";
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4" onClick={onClose}>
      <div className="w-full max-w-6xl rounded-lg bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-2 border-b px-5 py-3">
          <CalendarDays className="h-4 w-4 text-amber-600" />
          <div className="mr-auto">
            <h2 className="text-sm font-semibold text-gray-800">Proposta SEDUC — {eventoNome}</h2>
            <p className="text-[11px] text-gray-500">
              {proposta.datas.length} dias de aula · {fmtData(proposta.datas[0] ?? par.data_inicio)} a {ultima ? fmtData(ultima) : "—"} ·
              {" "}{par.aulas_por_dia} × {par.minutos_aula} min a partir das {par.horario_inicio}
            </p>
          </div>
          <button className="btn-secondary inline-flex items-center gap-1 text-xs" onClick={exportar}>
            <Download className="h-3.5 w-3.5" /> Excel
          </button>
          <button className="btn-primary inline-flex items-center gap-1 text-xs" disabled={gravar.isPending}
                  onClick={() => { if (confirm("Gravar este planejamento SEDUC? As aulas futuras destas UCs (não alteradas à mão) serão substituídas.")) gravar.mutate(); }}>
            {gravar.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Gravar planejamento
          </button>
          <button className="text-gray-400 hover:text-gray-700" onClick={onClose} title="Fechar"><X className="h-5 w-5" /></button>
        </div>

        {proposta.avisos.length > 0 && (
          <div className="mx-5 mt-3 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
            {proposta.avisos.map((a, i) => <p key={i}>⚠ {a}</p>)}
          </div>
        )}

        <div className="max-h-[70vh] overflow-auto p-5">
          <table className="border-collapse text-[11px]">
            <thead className="sticky top-0 bg-white">
              <tr className="bg-gray-50">
                <th className={cn(th, "text-left")} colSpan={2}>DOCENTE</th>
                {colunas.map((a) => (
                  <th key={a.uc_id} className={cn(th, a.dia === 1 ? "bg-blue-50" : "bg-amber-50")}>
                    Dia {a.dia} · {DIAS_NOME[a.dia === 1 ? par.dia1 : par.dia2]}
                    <div className="font-normal text-gray-500">{a.professor_nome ?? "sem docente"}</div>
                  </th>
                ))}
              </tr>
              <tr><th className={cn(th, "text-left")} colSpan={2}>QUANT. AULAS/DIA</th>{colunas.map((a) => <th key={a.uc_id} className={th}>{a.aulas_dia}</th>)}</tr>
              <tr><th className={cn(th, "text-left")} colSpan={2}>CHA</th>{colunas.map((a) => <th key={a.uc_id} className={th}>{a.cha}</th>)}</tr>
              <tr><th className={cn(th, "text-left")} colSpan={2}>CHR</th>{colunas.map((a) => <th key={a.uc_id} className={th}>{hm(a.chr_minutos)}</th>)}</tr>
              <tr className="bg-gray-100">
                <th className={cn(th, "text-left")}>DATA</th>
                <th className={cn(th, "text-left")}>Dia da Semana</th>
                {colunas.map((a) => (
                  <th key={a.uc_id} className={cn(th, "max-w-[9rem] whitespace-normal")}>{a.uc_nome} ({a.carga_horaria}h)</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {proposta.datas.map((d) => {
                const linha = grade.get(d);
                const total = colunas.reduce((s, a) => s + (linha?.get(a.uc_id) ?? 0), 0);
                return (
                  <tr key={d} className={diaSemana(d) === par.dia1 ? "" : "bg-gray-50/60"}>
                    <td className={cn(th, "text-right tabular-nums")}>{fmtData(d)}</td>
                    <td className={th}>
                      {DIAS_FEIRA[diaSemana(d)]}
                      {total < par.aulas_por_dia * par.minutos_aula && <span className="ml-1 text-amber-600" title="Último dia: sobra de tempo">· {hm(total)}</span>}
                    </td>
                    {colunas.map((a) => {
                      const m = linha?.get(a.uc_id);
                      const foraDoDia = m && diaSemana(d) !== (a.dia === 1 ? par.dia1 : par.dia2);
                      return (
                        <td key={a.uc_id} className={cn(th, "text-right tabular-nums", foraDoDia && "bg-violet-50 text-violet-800")}
                            title={foraDoDia ? "Completa o tempo livre do dia" : undefined}>
                          {m ? hm(m) : ""}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              <tr className="bg-gray-100 font-semibold">
                <td className={th} colSpan={2}>TOTAL planejado</td>
                {colunas.map((a) => (
                  <td key={a.uc_id} className={cn(th, "text-right tabular-nums", a.minutos_planejados !== a.chr_minutos && "text-red-600")}>
                    {hm(a.minutos_planejados)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
          <p className="mt-2 text-[10px] text-gray-500">
            Em lilás: UC completando o tempo livre de um dia que não é o seu (quando outras UCs já terminaram), para não ficar horário vago.
          </p>
        </div>
      </div>
    </div>
  );
}
