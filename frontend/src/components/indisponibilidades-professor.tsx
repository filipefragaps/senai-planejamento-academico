"use client";

import { useMemo, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  CalendarX, ChevronLeft, ChevronRight, Plus, Pencil, Trash2, Loader2, AlertTriangle, X, Check, ListChecks,
} from "lucide-react";
import {
  professoresApi, type AulaImpactada, type Indisponibilidade, type IndisponibilidadePayload,
} from "@/lib/api";
import { cn } from "@/lib/utils";

const COR: Record<string, string> = {
  "Férias": "bg-sky-100 text-sky-800 border-sky-200",
  "Licença médica": "bg-rose-100 text-rose-800 border-rose-200",
  "Licença maternidade/paternidade": "bg-pink-100 text-pink-800 border-pink-200",
  "Afastamento": "bg-red-100 text-red-800 border-red-200",
  "Capacitação": "bg-emerald-100 text-emerald-800 border-emerald-200",
  "Viagem": "bg-amber-100 text-amber-800 border-amber-200",
  "Compromisso pessoal": "bg-violet-100 text-violet-800 border-violet-200",
  "Outro": "bg-gray-200 text-gray-700 border-gray-300",
};
const cor = (t: string) => COR[t] ?? COR["Outro"];
const SEMANA = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const br = (s: string) => s.split("-").reverse().join("/");
const hojeIso = iso(new Date());
const erroMsg = (e: any) => (typeof e?.response?.data?.detail === "string" ? e.response.data.detail : "Não foi possível salvar");

type Form = IndisponibilidadePayload & { id?: number; diaInteiro: boolean };
const formVazio = (ini: string, fim = ini): Form => ({
  tipo: "Férias", data_inicio: ini, data_fim: fim, horario_inicio: null, horario_fim: null, observacao: "", diaInteiro: true,
});

export function IndisponibilidadesProfessor({ professorId }: { professorId: number }) {
  const qc = useQueryClient();
  const chave = ["indisponibilidades", professorId];
  const { data, isLoading } = useQuery({ queryKey: chave, queryFn: () => professoresApi.indisponibilidades(professorId) });
  const [mes, setMes] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [form, setForm] = useState<Form | null>(null);
  const [selInicio, setSelInicio] = useState<string | null>(null); // 1º clique no calendário
  const [impacto, setImpacto] = useState<{ titulo: string; aulas: AulaImpactada[] } | null>(null);
  const [verPassadas, setVerPassadas] = useState(false);
  const [diaSel, setDiaSel] = useState<string | null>(null); // dia marcado clicado: mostra as ações

  const itens = data?.itens ?? [];
  const podeEditar = !!data?.pode_editar;
  const naoAbatem = new Set(data?.tipos_nao_abatem ?? []);

  // dia → registros
  const porDia = useMemo(() => {
    const m = new Map<string, Indisponibilidade[]>();
    for (const it of itens) {
      const d = new Date(it.data_inicio + "T00:00:00");
      const fim = new Date(it.data_fim + "T00:00:00");
      for (let n = 0; d <= fim && n < 800; n++) {
        const k = iso(d);
        m.set(k, [...(m.get(k) ?? []), it]);
        d.setDate(d.getDate() + 1);
      }
    }
    return m;
  }, [itens]);

  const dias = useMemo(() => {
    const primeiro = new Date(mes);
    const offset = (primeiro.getDay() + 6) % 7; // segunda = 0
    const inicio = new Date(primeiro); inicio.setDate(1 - offset);
    return Array.from({ length: 42 }, (_, i) => { const d = new Date(inicio); d.setDate(inicio.getDate() + i); return d; });
  }, [mes]);

  const invalidar = () => {
    qc.invalidateQueries({ queryKey: chave });
    qc.invalidateQueries({ queryKey: ["indisponibilidade-aulas", professorId] });
    qc.invalidateQueries({ queryKey: ["professores-ocupacao"] });
  };

  const salvar = useMutation({
    mutationFn: (f: Form) => {
      const payload: IndisponibilidadePayload = {
        tipo: f.tipo, data_inicio: f.data_inicio, data_fim: f.data_fim,
        horario_inicio: f.diaInteiro ? null : f.horario_inicio, horario_fim: f.diaInteiro ? null : f.horario_fim,
        observacao: f.observacao?.trim() || null,
      };
      return f.id ? professoresApi.atualizarIndisponibilidade(professorId, f.id, payload)
                  : professoresApi.criarIndisponibilidade(professorId, payload);
    },
    onSuccess: (r, f) => {
      toast.success(f.id ? "Indisponibilidade atualizada" : "Indisponibilidade cadastrada");
      setForm(null);
      setSelInicio(null);
      invalidar();
      // As aulas em choque aparecem no quadro fixo "aulas planejadas em datas indisponíveis"
      if (r.aulas_impactadas.length) toast.warning(`${r.aulas_impactadas.length} aula(s) já planejada(s) nessas datas — veja a lista abaixo`);
    },
    onError: (e) => toast.error(erroMsg(e)),
  });

  const excluir = useMutation({
    mutationFn: (id: number) => professoresApi.excluirIndisponibilidade(professorId, id),
    onSuccess: () => { toast.success("Indisponibilidade excluída"); invalidar(); },
    onError: (e) => toast.error(erroMsg(e)),
  });

  function enviar() {
    if (!form || salvar.isPending) return;
    if (!form.data_inicio || !form.data_fim) { toast.error("Informe as datas de início e fim"); return; }
    if (form.data_fim < form.data_inicio) { toast.error("A data final é anterior à inicial"); return; }
    if (!form.diaInteiro && (!form.horario_inicio || !form.horario_fim)) { toast.error("Informe o horário de início e de fim"); return; }
    salvar.mutate(form);
  }

  const removerDia = useMutation({
    mutationFn: ({ id, dia }: { id: number; dia: string }) => professoresApi.removerDiaIndisponibilidade(professorId, id, dia),
    onSuccess: (r, v) => {
      toast.success(r.resultado === "excluido" ? "Indisponibilidade excluída" : `Dia ${br(v.dia)} removido`);
      setDiaSel(null);
      invalidar();
    },
    onError: (e) => toast.error(erroMsg(e)),
  });

  async function verAulas(it: Indisponibilidade) {
    try {
      const aulas = await professoresApi.aulasDaIndisponibilidade(professorId, it.id);
      setImpacto({ titulo: `${it.tipo} — ${br(it.data_inicio)} a ${br(it.data_fim)}`, aulas });
    } catch (e) { toast.error(erroMsg(e)); }
  }

  function clicarDia(k: string) {
    if (!podeEditar) return;
    if (form?.id) return; // editando um registro: usa os campos de data
    // Dia já marcado e nenhum período sendo escolhido: mostra as ações do dia (remover, editar)
    if (!selInicio && !form && (porDia.get(k)?.length ?? 0) > 0) {
      setDiaSel(diaSel === k ? null : k);
      return;
    }
    setDiaSel(null);
    if (!selInicio || k < selInicio) {
      setSelInicio(k);
      setForm((f) => ({ ...(f ?? formVazio(k)), data_inicio: k, data_fim: k }));
    } else {
      setForm((f) => ({ ...(f ?? formVazio(selInicio)), data_inicio: selInicio, data_fim: k }));
      setSelInicio(null);
    }
  }

  const noForm = (k: string) => !!form && !form.id && k >= form.data_inicio && k <= form.data_fim;
  const futuras = itens.filter((i) => i.data_fim >= hojeIso).sort((a, b) => a.data_inicio.localeCompare(b.data_inicio));
  const passadas = itens.filter((i) => i.data_fim < hojeIso);
  // Choques: aulas já gravadas nas indisponibilidades atuais/futuras (fica sempre visível)
  const choquesQ = useQueries({
    queries: futuras.map((it) => ({
      queryKey: ["indisponibilidade-aulas", professorId, it.id, it.data_inicio, it.data_fim, it.horario_inicio, it.horario_fim],
      queryFn: () => professoresApi.aulasDaIndisponibilidade(professorId, it.id),
      staleTime: 30_000,
    })),
  });
  const choques = futuras.flatMap((it, i) => (choquesQ[i]?.data ?? [])
    .filter((a) => a.data >= hojeIso)
    .map((a) => ({ ...a, motivo: it.tipo })))
    .sort((a, b) => (a.data + a.horario).localeCompare(b.data + b.horario));
  const tiposNoMes = Array.from(new Set(dias.filter((d) => d.getMonth() === mes.getMonth())
    .flatMap((d) => (porDia.get(iso(d)) ?? []).map((x) => x.tipo))));

  return (
    <section className="p-6 border-b">
      <div className="flex items-center justify-between mb-1">
        <div className="flex items-center gap-2">
          <CalendarX className="h-4 w-4 text-primary" />
          <h3 className="text-sm font-semibold text-gray-700 uppercase tracking-wide">Datas indisponíveis</h3>
        </div>
        {podeEditar && !form && (
          <button type="button" onClick={() => setForm(formVazio(hojeIso))}
            className="flex items-center gap-1 text-xs text-primary hover:underline">
            <Plus className="h-3.5 w-3.5" /> Adicionar
          </button>
        )}
      </div>
      <p className="text-xs text-gray-500 mb-3">
        Férias, viagens, licenças e outros compromissos em datas específicas. O planejamento não sugere o professor nesses dias
        e avisa se ele for escolhido manualmente.
        {podeEditar && " Clique no dia inicial e depois no final para marcar um período. Clique num dia já marcado para removê-lo."}
      </p>

      {isLoading ? (
        <div className="py-6 text-center text-gray-400"><Loader2 className="h-4 w-4 animate-spin inline" /></div>
      ) : (
        <>
          {/* Calendário */}
          <div className="rounded-lg border border-gray-200">
            <div className="flex items-center justify-between px-3 py-2 border-b border-gray-100">
              <button type="button" onClick={() => setMes(new Date(mes.getFullYear(), mes.getMonth() - 1, 1))}
                className="p-1 rounded hover:bg-gray-100 text-gray-500" aria-label="Mês anterior"><ChevronLeft className="h-4 w-4" /></button>
              <span className="text-sm font-medium text-gray-800">{MESES[mes.getMonth()]} {mes.getFullYear()}</span>
              <button type="button" onClick={() => setMes(new Date(mes.getFullYear(), mes.getMonth() + 1, 1))}
                className="p-1 rounded hover:bg-gray-100 text-gray-500" aria-label="Próximo mês"><ChevronRight className="h-4 w-4" /></button>
            </div>
            <div className="grid grid-cols-7 text-center text-[10px] font-medium text-gray-400 py-1">
              {SEMANA.map((s) => <span key={s}>{s}</span>)}
            </div>
            <div className="grid grid-cols-7 gap-px bg-gray-100 border-t border-gray-100">
              {dias.map((d) => {
                const k = iso(d);
                const regs = porDia.get(k) ?? [];
                const fora = d.getMonth() !== mes.getMonth();
                const r0 = regs[0];
                const parcial = r0 && r0.horario_inicio;
                return (
                  <button type="button" key={k} onClick={() => clicarDia(k)}
                    title={regs.map((r) => `${r.tipo}${r.horario_inicio ? ` ${r.horario_inicio}–${r.horario_fim}` : ""}${r.observacao ? ` · ${r.observacao}` : ""}`).join("\n") || undefined}
                    className={cn("relative h-12 bg-white text-left px-1 py-0.5 text-[11px] transition-colors",
                      podeEditar && !form?.id && "hover:bg-blue-50",
                      fora && "text-gray-300",
                      k === hojeIso && "font-bold",
                      noForm(k) && "ring-2 ring-inset ring-blue-400 bg-blue-50",
                      diaSel === k && "ring-2 ring-inset ring-red-400",
                      selInicio === k && "bg-blue-100")}>
                    <span>{d.getDate()}</span>
                    {r0 && (
                      <span className={cn("absolute inset-x-0.5 bottom-0.5 rounded border px-0.5 text-[9px] leading-tight truncate",
                        cor(r0.tipo), parcial && "border-dashed", fora && "opacity-50")}>
                        {parcial ? `${r0.horario_inicio}–${r0.horario_fim}` : r0.tipo}
                        {regs.length > 1 && ` +${regs.length - 1}`}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {tiposNoMes.length > 0 && (
              <div className="flex flex-wrap gap-1.5 px-3 py-2 border-t border-gray-100">
                {tiposNoMes.map((t) => <span key={t} className={cn("text-[10px] rounded border px-1.5 py-0.5", cor(t))}>{t}</span>)}
                <span className="text-[10px] text-gray-400">borda tracejada = só parte do dia</span>
              </div>
            )}
          </div>

          {/* Ações do dia marcado */}
          {diaSel && podeEditar && !form && (
            <div className="mt-3 rounded-lg border border-red-200 bg-red-50/40 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-gray-700">{br(diaSel)}</span>
                <button type="button" onClick={() => setDiaSel(null)} className="text-gray-400 hover:text-gray-700"><X className="h-4 w-4" /></button>
              </div>
              {(porDia.get(diaSel) ?? []).map((it) => (
                <div key={it.id} className="flex flex-wrap items-center gap-2">
                  <span className={cn("text-[10px] rounded border px-1.5 py-0.5", cor(it.tipo))}>{it.tipo}</span>
                  <span className="text-xs text-gray-600 tabular-nums flex-1 min-w-0">
                    {it.data_inicio === it.data_fim ? "só este dia" : `período ${br(it.data_inicio)} a ${br(it.data_fim)}`}
                    {it.horario_inicio && ` · ${it.horario_inicio}–${it.horario_fim}`}
                  </span>
                  <button type="button" disabled={removerDia.isPending}
                    onClick={() => removerDia.mutate({ id: it.id, dia: diaSel })}
                    className="flex items-center gap-1 px-2 py-1 text-xs rounded-md border border-red-200 bg-white text-red-700 hover:bg-red-50 disabled:opacity-50">
                    {removerDia.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                    Remover este dia
                  </button>
                  <button type="button" onClick={() => { setDiaSel(null); setForm({ ...it, observacao: it.observacao ?? "", diaInteiro: !it.horario_inicio }); }}
                    className="flex items-center gap-1 px-2 py-1 text-xs rounded-md border bg-white text-gray-700 hover:bg-gray-50">
                    <Pencil className="h-3 w-3" /> Editar período
                  </button>
                </div>
              ))}
              <button type="button" onClick={() => { const k = diaSel; setDiaSel(null); setSelInicio(k); setForm(formVazio(k)); }}
                className="text-[11px] text-primary hover:underline">+ Marcar outro motivo a partir deste dia</button>
            </div>
          )}

          {/* Formulário */}
          {form && (
            // Não é <form>: este bloco fica dentro do formulário do cadastro do professor, e formulário
            // dentro de formulário faz o navegador enviar o de fora (recarregando a página sem salvar).
            <div onKeyDown={(e) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") { e.preventDefault(); enviar(); } }}
              className="mt-3 rounded-lg border border-blue-200 bg-blue-50/40 p-3 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-gray-700">{form.id ? "Editar indisponibilidade" : "Nova indisponibilidade"}</span>
                <button type="button" onClick={() => { setForm(null); setSelInicio(null); }} className="text-gray-400 hover:text-gray-700"><X className="h-4 w-4" /></button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label className="text-xs text-gray-600 sm:col-span-1">Motivo
                  <select value={form.tipo} onChange={(e) => setForm({ ...form, tipo: e.target.value })} className="input text-sm mt-0.5">
                    {(data?.tipos ?? []).map((t) => <option key={t}>{t}</option>)}
                  </select>
                </label>
                <label className="text-xs text-gray-600">De
                  <input type="date" required value={form.data_inicio}
                    onChange={(e) => setForm({ ...form, data_inicio: e.target.value, data_fim: form.data_fim < e.target.value ? e.target.value : form.data_fim })}
                    className="input text-sm mt-0.5" />
                </label>
                <label className="text-xs text-gray-600">Até
                  <input type="date" required min={form.data_inicio} value={form.data_fim}
                    onChange={(e) => setForm({ ...form, data_fim: e.target.value })} className="input text-sm mt-0.5" />
                </label>
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex rounded-lg border border-gray-200 overflow-hidden text-xs bg-white">
                  <button type="button" onClick={() => setForm({ ...form, diaInteiro: true })}
                    className={cn("px-3 py-1.5", form.diaInteiro ? "bg-primary text-white" : "text-gray-600")}>Dia inteiro</button>
                  <button type="button" onClick={() => setForm({ ...form, diaInteiro: false, horario_inicio: form.horario_inicio || "13:00", horario_fim: form.horario_fim || "17:00" })}
                    className={cn("px-3 py-1.5 border-l border-gray-200", !form.diaInteiro ? "bg-primary text-white" : "text-gray-600")}>Só um horário</button>
                </div>
                {!form.diaInteiro && (
                  <>
                    <label className="text-xs text-gray-600">Das
                      <input type="time" required value={form.horario_inicio ?? ""} onChange={(e) => setForm({ ...form, horario_inicio: e.target.value })} className="input text-sm mt-0.5 w-28" />
                    </label>
                    <label className="text-xs text-gray-600">Às
                      <input type="time" required value={form.horario_fim ?? ""} onChange={(e) => setForm({ ...form, horario_fim: e.target.value })} className="input text-sm mt-0.5 w-28" />
                    </label>
                  </>
                )}
              </div>
              <label className="block text-xs text-gray-600">Observação
                <input value={form.observacao ?? ""} onChange={(e) => setForm({ ...form, observacao: e.target.value })}
                  placeholder="Ex.: congresso em Brasília" className="input text-sm mt-0.5" maxLength={500} />
              </label>
              <p className="text-[11px] text-gray-500">
                {!form.diaInteiro || naoAbatem.has(form.tipo)
                  ? "Bloqueia aula nesses dias, mas não reduz a carga esperada de Não Regência."
                  : "Bloqueia aula e também reduz a carga esperada de Não Regência nesses dias (afastamento)."}
              </p>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => { setForm(null); setSelInicio(null); }} className="px-3 py-1.5 text-xs border rounded-md bg-white hover:bg-gray-50">Cancelar</button>
                <button type="button" onClick={enviar} disabled={salvar.isPending} className="btn-primary text-xs flex items-center gap-1 disabled:opacity-50">
                  {salvar.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />} Salvar
                </button>
              </div>
            </div>
          )}

          {/* Aulas já gravadas que caem no período */}
          {impacto && (
            <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-amber-900">
                    {impacto.aulas.length === 0 ? "Nenhuma aula gravada neste período." : `${impacto.aulas.length} aula(s) já gravada(s) neste período`}
                  </p>
                  <p className="text-[11px] text-amber-800">{impacto.titulo}{impacto.aulas.length > 0 && " · nada foi alterado: troque o professor dessas aulas no planejamento ou pelo Otimizar regência."}</p>
                  {impacto.aulas.length > 0 && (
                    <ul className="mt-2 max-h-48 overflow-y-auto divide-y divide-amber-200 text-[11px] text-amber-900">
                      {impacto.aulas.map((a) => (
                        <li key={a.aula_id} className="py-1 flex gap-2">
                          <span className="tabular-nums shrink-0">{br(a.data)} {a.horario}</span>
                          <span className="truncate">{a.turma}{a.uc ? ` — ${a.uc}` : ""}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <button type="button" onClick={() => setImpacto(null)} className="text-amber-700 hover:text-amber-900"><X className="h-4 w-4" /></button>
              </div>
            </div>
          )}

          {/* Choques com aulas já planejadas (sempre visível enquanto houver) */}
          {choques.length > 0 && (
            <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-amber-900">
                    {choques.length} aula(s) planejada(s) em datas indisponíveis
                  </p>
                  <p className="text-[11px] text-amber-800">Nada foi alterado: troque o professor dessas aulas no planejamento ou pelo Otimizar regência. Clique para abrir o evento.</p>
                  <ul className="mt-2 max-h-56 overflow-y-auto divide-y divide-amber-200 text-[11px] text-amber-900">
                    {choques.map((a) => (
                      <li key={a.aula_id}>
                        <a href={`/eventos?evento=${a.evento_id}`} className="py-1 flex gap-2 hover:bg-amber-100 rounded px-1 -mx-1">
                          <span className="tabular-nums shrink-0">{br(a.data)} {a.horario}</span>
                          <span className="truncate flex-1">{a.turma}{a.uc ? ` — ${a.uc}` : ""}</span>
                          <span className={cn("shrink-0 text-[10px] rounded border px-1", cor(a.motivo))}>{a.motivo}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}

          {/* Lista */}
          <div className="mt-3 space-y-1.5">
            {futuras.length === 0 && <p className="text-xs text-gray-400 italic">Nenhuma indisponibilidade atual ou futura.</p>}
            {[...futuras, ...(verPassadas ? passadas : [])].map((it) => (
              <div key={it.id} className={cn("flex items-center gap-2 rounded-lg border px-2.5 py-1.5", it.data_fim < hojeIso ? "border-gray-100 opacity-60" : "border-gray-200")}>
                <span className={cn("text-[10px] rounded border px-1.5 py-0.5 shrink-0", cor(it.tipo))}>{it.tipo}</span>
                <div className="min-w-0 flex-1 text-xs text-gray-700">
                  <span className="tabular-nums">{it.data_inicio === it.data_fim ? br(it.data_inicio) : `${br(it.data_inicio)} a ${br(it.data_fim)}`}</span>
                  {it.horario_inicio && <span className="text-gray-500"> · {it.horario_inicio}–{it.horario_fim}</span>}
                  {it.observacao && <span className="text-gray-400"> · {it.observacao}</span>}
                </div>
                <button type="button" onClick={() => verAulas(it)} title="Ver aulas gravadas no período" className="p-1 rounded text-gray-400 hover:text-gray-700"><ListChecks className="h-3.5 w-3.5" /></button>
                {podeEditar && (
                  <>
                    <button type="button" title="Editar" className="p-1 rounded text-gray-400 hover:text-gray-700"
                      onClick={() => { setSelInicio(null); setForm({ ...it, observacao: it.observacao ?? "", diaInteiro: !it.horario_inicio }); setMes(new Date(+it.data_inicio.slice(0, 4), +it.data_inicio.slice(5, 7) - 1, 1)); }}>
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" title="Excluir" disabled={excluir.isPending} className="p-1 rounded text-gray-400 hover:text-red-600"
                      onClick={() => { if (confirm(`Excluir ${it.tipo} de ${br(it.data_inicio)} a ${br(it.data_fim)}?`)) excluir.mutate(it.id); }}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </div>
            ))}
            {passadas.length > 0 && (
              <button type="button" onClick={() => setVerPassadas(!verPassadas)} className="text-[11px] text-gray-500 hover:text-gray-800">
                {verPassadas ? "Ocultar anteriores" : `Mostrar ${passadas.length} anterior(es)`}
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
