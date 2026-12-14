"use client";

import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, CalendarClock, CheckCircle2, Loader2, X } from "lucide-react";
import { planejamentoApi, type PreviaDeslocamento } from "@/lib/api";
import { cn } from "@/lib/utils";

const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const br = (s?: string | null) => (s ? s.split("-").reverse().join("/") : "—");
const diaSemana = (iso: string) => (iso ? DIAS[new Date(iso + "T00:00:00").getDay()] : "");
const erroMsg = (e: any) => (typeof e?.response?.data?.detail === "string" ? e.response.data.detail : "Não foi possível calcular");

const TIPO_CHOQUE: Record<string, string> = {
  docente: "Docente já alocado",
  indisponivel: "Docente indisponível",
  ambiente: "Ambiente ocupado",
  pre_requisito: "Pré-requisito",
};

export type UCResumo = { id: number; nome: string; inicio: string };
export type AulaPartida = { id: number; data: string; uc_nome?: string | null; horario?: string | null };

export function DeslocarPlanejamentoModal({
  eventoId, nomeTurma, ucs, inicial, onFechar, onAplicado,
}: {
  eventoId: number;
  nomeTurma: string;
  ucs: UCResumo[];
  inicial?: { ucId?: number | null; data?: string; aula?: AulaPartida };
  onFechar: () => void;
  onAplicado: (r: PreviaDeslocamento) => void;
}) {
  const aulaPartida = inicial?.aula;
  const [modo, setModo] = useState<"evento" | "uc" | "aula">(aulaPartida ? "aula" : inicial?.ucId ? "uc" : "evento");
  const [ucId, setUcId] = useState<number | null>(inicial?.ucId ?? ucs[0]?.id ?? null);
  const [data, setData] = useState(inicial?.data ?? "");
  const [previa, setPrevia] = useState<PreviaDeslocamento | null>(null);

  const corpo = { nova_data: data, uc_id: modo === "uc" ? ucId : null, aula_id: modo === "aula" ? aulaPartida?.id ?? null : null };
  const gerar = useMutation({
    mutationFn: () => planejamentoApi.deslocarPrevia(eventoId, corpo),
    onSuccess: setPrevia,
    onError: (e) => toast.error(erroMsg(e)),
  });
  const aplicar = useMutation({
    mutationFn: () => planejamentoApi.deslocarAplicar(eventoId, { ...corpo, assinatura: previa!.assinatura }),
    onSuccess: (r) => {
      toast.success(`Planejamento deslocado: ${r.aulas_deslocadas} aula(s). Use "Reverter" para desfazer.`);
      onAplicado(r);
    },
    onError: (e: any) => {
      toast.error(erroMsg(e));
      if (e?.response?.status === 409) setPrevia(null);
    },
  });

  const choquesPorDocente = useMemo(() => {
    const m = new Map<string, PreviaDeslocamento["choques"]>();
    for (const c of previa?.choques ?? []) {
      const k = c.docente ?? (c.tipo === "ambiente" ? "Ambientes" : "Sequência das UCs");
      m.set(k, [...(m.get(k) ?? []), c]);
    }
    return Array.from(m.entries());
  }, [previa]);

  const ucSel = ucs.find((u) => u.id === ucId);

  return (
    <>
      <div className="fixed inset-0 bg-black/40 z-[60]" onClick={onFechar} />
      <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 pointer-events-none">
        <div className="pointer-events-auto w-full max-w-3xl max-h-[90vh] flex flex-col rounded-xl bg-white shadow-xl">
          <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <CalendarClock className="h-4 w-4 text-blue-600 shrink-0" />
              <h2 className="text-base font-semibold text-gray-900 truncate">Alterar data de início — {nomeTurma}</h2>
            </div>
            <button onClick={onFechar} className="p-1 rounded text-gray-400 hover:text-gray-700"><X className="h-4 w-4" /></button>
          </div>

          <div className="overflow-y-auto px-5 py-4 space-y-4">
            {/* Escolha */}
            <div className="space-y-3">
              <div className={cn("grid grid-cols-1 gap-2", aulaPartida ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
                {((aulaPartida ? ["aula", "evento", "uc"] : ["evento", "uc"]) as ("evento" | "uc" | "aula")[]).map((m) => (
                  <button key={m} type="button" onClick={() => { setModo(m); setPrevia(null); }}
                    className={cn("rounded-lg border px-3 py-2 text-left",
                      modo === m ? "border-blue-500 bg-blue-50" : "border-gray-200 hover:border-gray-300")}>
                    <p className={cn("text-sm font-medium", modo === m ? "text-blue-800" : "text-gray-700")}>
                      {m === "evento" ? "Evento inteiro" : m === "uc" ? "Uma UC e as seguintes" : "Desta aula em diante"}
                    </p>
                    <p className="text-[11px] text-gray-500">
                      {m === "evento" ? "Todas as aulas ainda não realizadas passam a começar na nova data."
                        : m === "uc" ? "A UC começa na nova data e as que vêm depois dela andam junto."
                        : "Esta aula e todas as do evento a partir do mesmo dia, de qualquer UC, andam junto."}
                    </p>
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-end gap-3">
                {modo === "uc" && (
                  <label className="text-xs text-gray-600 flex-1 min-w-[220px]">UC
                    <select value={ucId ?? ""} onChange={(e) => { setUcId(Number(e.target.value)); setPrevia(null); }} className="input text-sm mt-0.5">
                      {ucs.map((u) => <option key={u.id} value={u.id}>{u.nome} — início {br(u.inicio)}</option>)}
                    </select>
                  </label>
                )}
                <label className="text-xs text-gray-600">{modo === "aula" ? "Nova data desta aula" : "Nova data de início"}
                  <input type="date" value={data} onChange={(e) => { setData(e.target.value); setPrevia(null); }} className="input text-sm mt-0.5 w-44" />
                </label>
                {data && <span className="text-xs text-gray-500 pb-2">{diaSemana(data)}</span>}
                <button type="button" disabled={!data || (modo === "uc" && !ucId) || gerar.isPending} onClick={() => gerar.mutate()}
                  className="btn-secondary text-sm flex items-center gap-1.5 disabled:opacity-50">
                  {gerar.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Ver prévia
                </button>
              </div>
              {modo === "aula" && aulaPartida && (
                <p className="text-[11px] text-gray-500">
                  Aula escolhida: <b>{br(aulaPartida.data)}</b> ({diaSemana(aulaPartida.data)}){aulaPartida.horario ? ` ${aulaPartida.horario}` : ""}
                  {aulaPartida.uc_nome ? ` · ${aulaPartida.uc_nome}` : ""}. As aulas antes dessa data ficam onde estão.
                </p>
              )}
              {modo === "uc" && ucSel && <p className="text-[11px] text-gray-500">Hoje {ucSel.nome} começa em {br(ucSel.inicio)} ({diaSemana(ucSel.inicio)}).</p>}
              <p className="text-[11px] text-gray-500">
                Cada aula fica no <b>mesmo dia da semana</b>, na próxima data letiva livre, pulando feriados e recessos. Se todos os
                dias têm a mesma UC, professor e horário, as aulas ocupam as datas em sequência. Professor, horário,
                ambiente e carga horária não mudam. Aulas realizadas, canceladas ou com diário ficam onde estão.
              </p>
            </div>

            {/* Prévia */}
            {previa && (
              <div className="space-y-4 border-t pt-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="rounded-lg bg-gray-50 px-3 py-2">
                    <p className="text-[11px] text-gray-500">Aulas deslocadas</p>
                    <p className="text-lg font-semibold text-gray-900">{previa.aulas_deslocadas}</p>
                  </div>
                  <div className="rounded-lg bg-gray-50 px-3 py-2">
                    <p className="text-[11px] text-gray-500">Primeira aula</p>
                    <p className="text-sm font-medium text-gray-900 flex items-center gap-1">{br(previa.inicio_antes)} <ArrowRight className="h-3 w-3" /> {br(previa.inicio_depois)}</p>
                  </div>
                  <div className="rounded-lg bg-gray-50 px-3 py-2">
                    <p className="text-[11px] text-gray-500">Período do evento</p>
                    <p className="text-xs font-medium text-gray-900">{br(previa.evento_inicio_antes)}–{br(previa.evento_fim_antes)}</p>
                    <p className="text-xs font-medium text-blue-700 flex items-center gap-1"><ArrowRight className="h-3 w-3" /> {br(previa.evento_inicio_depois)}–{br(previa.evento_fim_depois)}</p>
                  </div>
                </div>

                <p className={cn("rounded-lg border px-3 py-2 text-xs",
                  previa.modo === "sequencia" ? "border-blue-200 bg-blue-50 text-blue-900" : "border-gray-200 bg-gray-50 text-gray-700")}>
                  {previa.modo === "sequencia"
                    ? <><b>Em sequência:</b> todos os dias têm a mesma UC, professor e horário, então as aulas ocupam as próximas datas letivas da turma, sem buraco depois de feriado.</>
                    : <><b>Mantendo o dia da semana:</b> cada dia tem UC/professor/horário próprio, então aula de segunda continua na segunda, de terça na terça, e assim por diante.</>}
                </p>

                {previa.avisos.length > 0 && (
                  <ul className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 space-y-0.5">
                    {previa.avisos.map((a, i) => <li key={i}>• {a}</li>)}
                  </ul>
                )}

                <div className="rounded-lg border border-gray-200 overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-gray-50 text-gray-500 text-left">
                      <tr><th className="px-3 py-2">UC</th><th className="px-3 py-2">Antes</th><th className="px-3 py-2">Depois</th><th className="px-3 py-2">Docente(s)</th></tr>
                    </thead>
                    <tbody className="divide-y">
                      {previa.ucs.map((u) => (
                        <tr key={String(u.uc_id)}>
                          <td className="px-3 py-1.5 font-medium text-gray-800">{u.uc_nome} <span className="text-gray-400 font-normal">· {u.aulas} aula(s)</span></td>
                          <td className="px-3 py-1.5 text-gray-500 whitespace-nowrap">{br(u.inicio_antes)} – {br(u.fim_antes)}</td>
                          <td className="px-3 py-1.5 text-blue-700 whitespace-nowrap">{br(u.inicio_depois)} – {br(u.fim_depois)}</td>
                          <td className={cn("px-3 py-1.5", u.professores.some((p) => previa.docentes_com_choque.includes(p)) ? "text-red-600" : "text-gray-600")}>
                            {u.professores.join(", ") || "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {previa.choques.length === 0 ? (
                  <p className="flex items-center gap-1.5 text-sm text-emerald-700"><CheckCircle2 className="h-4 w-4" /> Nenhum choque encontrado nas novas datas.</p>
                ) : (
                  <div className="rounded-lg border border-red-200 bg-red-50/60 p-3 space-y-3">
                    <p className="flex items-center gap-1.5 text-sm font-semibold text-red-800">
                      <AlertTriangle className="h-4 w-4" /> {previa.choques.length} choque(s) nas novas datas
                      {previa.docentes_com_choque.length > 0 && ` · ${previa.docentes_com_choque.length} docente(s) já alocado(s) ou indisponível(is)`}
                    </p>
                    {choquesPorDocente.map(([quem, lista]) => (
                      <div key={quem}>
                        <p className="text-xs font-semibold text-gray-800">{quem}</p>
                        <ul className="mt-0.5 space-y-0.5 max-h-40 overflow-y-auto">
                          {lista.map((c, i) => (
                            <li key={i} className="text-[11px] text-gray-700">
                              <span className="inline-block rounded bg-white border border-red-200 text-red-700 px-1 mr-1">{TIPO_CHOQUE[c.tipo]}</span>
                              <span className="tabular-nums">{br(c.data)}{c.horario && ` ${c.horario}`}</span> · {c.uc}: {c.detalhe}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                    <p className="text-[11px] text-red-800">Você pode aplicar mesmo assim: as aulas ficam gravadas e os choques aparecem na Grade de Docentes para você trocar o docente depois.</p>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-xl shrink-0">
            <button onClick={onFechar} className="btn-secondary text-sm">Cancelar</button>
            <button disabled={!previa || aplicar.isPending} onClick={() => aplicar.mutate()}
              className={cn("text-sm flex items-center gap-1.5 disabled:opacity-50",
                previa?.choques.length ? "rounded-lg bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-700" : "btn-primary")}>
              {aplicar.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {previa?.choques.length ? `Aplicar mesmo assim (${previa.choques.length} choque(s))` : "Aplicar deslocamento"}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
