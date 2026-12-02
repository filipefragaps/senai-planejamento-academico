"use client";

import { Fragment, useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, ChevronDown, ChevronRight, Info } from "lucide-react";
import { cn } from "@/lib/utils";

// ── Tipos (espelham backend/app/services/remanejamento_analise.py) ────────────

export type ResumoDatas = { inicio: string | null; fim: string | null; aulas: number; dias: string; horario: string; horas: number };
export type Candidato = { professor_id: number; nome: string; tipo: string; impedimento: string | null };
export type Alteracao = {
  id: string; tipo: "docente" | "datas" | "docente e datas"; evento_id: number; turma: string; curso: string;
  uc_id: number; uc: string; carga_horaria: number;
  prof_atual: { id: number | null; nome: string | null; tipo: string | null };
  prof_novo: { id: number | null; nome: string | null; tipo: string | null };
  antes: ResumoDatas; depois: ResumoDatas; candidatos: Candidato[]; justificativa: string;
};
export type Docente = {
  professor_id: number; nome: string; tipo: string; horas_contratadas: number; horas_base: number;
  horas_antes: number; horas_depois: number; pct_antes: number; pct_depois: number; variacao_pp: number;
  meta_pct: number; distancia_antes: number; distancia_depois: number; situacao_depois: string; alterado: boolean;
  mensal: Record<string, [number, number]>; nr_semanal_media: number;
  afastamentos: { inicio: string; fim: string; tipo: string }[]; sem_disponibilidade_cadastrada: boolean;
};
export type LinhaTurma = {
  uc_id: number; uc: string; estado: string; motivo: string; carga_horaria: number;
  prof_antes: string | null; prof_depois: string | null; antes: ResumoDatas; depois: ResumoDatas;
};
export type Turma = { evento_id: number; turma: string; curso: string; afetada: boolean; ucs: LinhaTurma[];
  conclusao_antes: string | null; conclusao_depois: string | null };
export type Conflito = { professor: string | null; data: string; horario: string; a: string; b: string };
export type EntradaCal = [string, string, string, string, string, string]; // data, início, fim, UC, docente, turma
export type Resultado = {
  criterios: { periodo: { inicio: string; fim: string; semanas_uteis: number; alteravel_a_partir_de: string };
    regencia: string; teto_semanal: string; solver: string; parametros: Record<string, unknown> };
  resumo: { turmas: number; ucs_analisadas: number; ucs_alteraveis: number; ucs_preservadas: number; alteracoes: number;
    trocas_docente: number; reordenacoes: number; turmas_afetadas: number; docentes_afetados: number;
    mensalistas_na_meta_antes: number; mensalistas_na_meta_depois: number; conflitos_antes: number; conflitos_depois: number;
    horas_movimentadas: number; abaixo_da_meta_depois: string[]; acima_do_limite_depois: string[] };
  validacao: { status: "validada" | "ressalvas" | "bloqueada"; bloqueios: string[]; ressalvas: string[] };
  alteracoes: Alteracao[]; docentes: Docente[]; turmas: Turma[];
  preservadas: { evento_id: number; turma: string; uc: string; motivo: string; docente: string | null }[];
  nao_regencia: { professor: string | null; descricao: string; horas_semanais: number; inicio: string; fim: string | null; origem: string }[];
  conflitos: { resolvidos: Conflito[]; novos: Conflito[]; remanescentes: Conflito[] };
  pendencias: { tipo: string; bloqueante: boolean; texto: string }[];
  limitacoes: string[];
  sem_alteracao: { docentes: string[]; turmas: string[] };
  calendario: { turmas: Record<string, { antes: EntradaCal[]; depois: EntradaCal[] }>;
    docentes: Record<string, { antes: EntradaCal[]; depois: EntradaCal[] }> };
};
export type PropostaDetalhe = {
  id: number; codigo: string; status: string; versao: number; validacao: string; desatualizada: boolean;
  criado_em: string | null; criado_por: string | null; periodo: [string, string]; hash_proposta: string; hash_dados: string;
  aplicado_em: string | null; aplicado_por: string | null; ponto_restauracao: { id: number; codigo: string; situacao: string } | null;
  resultado: Resultado; resultado_aplicacao: any; erro: string | null; total_aulas_plano: number;
  historico: { acao: string; usuario: string | null; detalhe: any; em: string | null }[];
};

export type Ajustes = { manter: Set<string>; travas: Record<string, number | "">; };

// ── Utilidades ────────────────────────────────────────────────────────────────

export const fmtData = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "—");
export const fmtDataHora = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—";
const pp = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)} p.p.`;
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

export const STATUS_PROPOSTA: Record<string, { rotulo: string; cor: string }> = {
  simulada: { rotulo: "Em simulação", cor: "bg-blue-100 text-blue-800" },
  descartada: { rotulo: "Descartada", cor: "bg-gray-100 text-gray-600" },
  aplicando: { rotulo: "Aplicando…", cor: "bg-amber-100 text-amber-800" },
  aplicada: { rotulo: "Aplicada", cor: "bg-emerald-100 text-emerald-800" },
  aplicada_divergente: { rotulo: "Aplicada com divergência", cor: "bg-red-100 text-red-800" },
  falhou: { rotulo: "Falhou (nada alterado)", cor: "bg-red-100 text-red-800" },
  restaurada: { rotulo: "Restaurada", cor: "bg-purple-100 text-purple-800" },
};
export const VALIDACAO: Record<string, { rotulo: string; cor: string }> = {
  validada: { rotulo: "Plenamente validada", cor: "bg-emerald-100 text-emerald-800" },
  ressalvas: { rotulo: "Validada com ressalvas", cor: "bg-amber-100 text-amber-800" },
  bloqueada: { rotulo: "Bloqueada", cor: "bg-red-100 text-red-800" },
};
const ESTADO_UC: Record<string, string> = {
  livre: "Não iniciada", iniciada: "Em andamento", concluida: "Concluída", fixa: "Fixa", fora_recorte: "Fora do recorte",
};

function Badge({ children, cor }: { children: React.ReactNode; cor: string }) {
  return <span className={cn("inline-flex items-center rounded px-2 py-0.5 text-[11px] font-medium", cor)}>{children}</span>;
}

function Secao({ titulo, children, aberta = true, extra }: { titulo: string; children: React.ReactNode; aberta?: boolean; extra?: React.ReactNode }) {
  const [a, setA] = useState(aberta);
  return (
    <section className="card overflow-hidden">
      <button type="button" onClick={() => setA(!a)} className="flex w-full items-center gap-2 border-b px-4 py-3 text-left">
        {a ? <ChevronDown className="h-4 w-4 text-gray-400" /> : <ChevronRight className="h-4 w-4 text-gray-400" />}
        <h3 className="text-sm font-semibold text-gray-800">{titulo}</h3>
        {extra && <span className="ml-auto text-xs text-gray-500">{extra}</span>}
      </button>
      {a && <div className="p-4">{children}</div>}
    </section>
  );
}

function Datas({ d }: { d: ResumoDatas }) {
  if (!d.inicio) return <span className="text-gray-400">—</span>;
  return (
    <span className="whitespace-nowrap">
      {fmtData(d.inicio)} → {fmtData(d.fim)}
      <span className="block text-[10px] text-gray-500">{d.dias} · {d.horario} · {d.aulas} encontros · {d.horas}h</span>
    </span>
  );
}

const th = "px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500";
const td = "px-3 py-2 align-top";

// ── Relatório ─────────────────────────────────────────────────────────────────

export function RelatorioRemanejamento({ proposta, editavel, ajustes, setAjustes }: {
  proposta: PropostaDetalhe; editavel: boolean; ajustes: Ajustes; setAjustes: (a: Ajustes) => void;
}) {
  const r = proposta.resultado;
  const [abertosDoc, setAbertosDoc] = useState<Set<number>>(new Set());
  const [todasTurmas, setTodasTurmas] = useState(false);
  const turmasVisiveis = r.turmas.filter((t) => todasTurmas || t.afetada);
  const na = (a: number, b: number) => `${a} → ${b}`;

  return (
    <div className="space-y-4">
      {/* Resumo */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-6">
        {[
          ["Alterações", r.resumo.alteracoes, `${r.resumo.trocas_docente} de docente · ${r.resumo.reordenacoes} de datas`],
          ["Turmas afetadas", r.resumo.turmas_afetadas, `de ${r.resumo.turmas} analisadas`],
          ["Docentes afetados", r.resumo.docentes_afetados, `${r.resumo.horas_movimentadas}h redistribuídas`],
          ["Mensalistas na meta", na(r.resumo.mensalistas_na_meta_antes, r.resumo.mensalistas_na_meta_depois), "entre 70% e 90%"],
          ["Choques de horário", na(r.resumo.conflitos_antes, r.resumo.conflitos_depois), `${r.conflitos.resolvidos.length} resolvido(s)`],
          ["UCs preservadas", r.resumo.ucs_preservadas, `${r.resumo.ucs_alteraveis} podiam mudar`],
        ].map(([t, v, s]) => (
          <div key={t as string} className="card p-3">
            <p className="text-[11px] uppercase tracking-wide text-gray-500">{t}</p>
            <p className="mt-1 text-xl font-bold text-gray-900 tabular-nums">{v}</p>
            <p className="text-[11px] text-gray-500">{s}</p>
          </div>
        ))}
      </div>

      {/* Validação */}
      <div className={cn("rounded-lg border p-3 text-sm",
        r.validacao.status === "bloqueada" ? "border-red-200 bg-red-50 text-red-900"
          : r.validacao.status === "ressalvas" ? "border-amber-200 bg-amber-50 text-amber-900" : "border-emerald-200 bg-emerald-50 text-emerald-900")}>
        <p className="flex items-center gap-2 font-semibold">
          {r.validacao.status === "validada" ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
          {VALIDACAO[r.validacao.status]?.rotulo}
        </p>
        {r.validacao.bloqueios.map((b) => <p key={b} className="mt-1">⛔ {b}</p>)}
        {r.validacao.ressalvas.map((b) => <p key={b} className="mt-1 text-xs">• {b}</p>)}
        {(r.resumo.abaixo_da_meta_depois.length > 0 || r.resumo.acima_do_limite_depois.length > 0) && (
          <p className="mt-2 text-xs">
            {r.resumo.abaixo_da_meta_depois.length > 0 && <>Continuam abaixo da meta: <b>{r.resumo.abaixo_da_meta_depois.join(", ")}</b>. </>}
            {r.resumo.acima_do_limite_depois.length > 0 && <>Continuam acima do limite: <b>{r.resumo.acima_do_limite_depois.join(", ")}</b>.</>}
          </p>
        )}
      </div>

      {/* Alterações */}
      <Secao titulo="Alterações propostas" extra={`${r.alteracoes.length} item(ns)`}>
        {r.alteracoes.length === 0 ? <p className="text-sm text-gray-500">Nenhuma alteração.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-gray-50"><tr>
                {editavel && <th className={th} title="Desmarque para manter a UC como está e recalcular">Aplicar</th>}
                <th className={th}>Turma / UC</th><th className={th}>Tipo</th><th className={th}>Docente atual → proposto</th>
                <th className={th}>Antes</th><th className={th}>Depois</th><th className={th}>Justificativa</th>
              </tr></thead>
              <tbody className="divide-y">
                {r.alteracoes.map((a) => {
                  const mantida = ajustes.manter.has(a.id);
                  const trava = ajustes.travas[`${a.evento_id}:${a.uc_id}`];
                  return (
                    <tr key={a.id} className={cn(mantida && "opacity-50")}>
                      {editavel && (
                        <td className={td}>
                          <input type="checkbox" checked={!mantida} onChange={(e) => {
                            const m = new Set(ajustes.manter);
                            if (e.target.checked) m.delete(a.id); else m.add(a.id);
                            setAjustes({ ...ajustes, manter: m });
                          }} />
                        </td>
                      )}
                      <td className={td}>
                        <p className="font-medium text-gray-800">{a.uc}</p>
                        <p className="text-[11px] text-gray-500">{a.turma} · {a.curso} · CH {a.carga_horaria}h</p>
                      </td>
                      <td className={td}><Badge cor="bg-gray-100 text-gray-700">{a.tipo}</Badge></td>
                      <td className={td}>
                        <span className="whitespace-nowrap">{a.prof_atual.nome ?? "(sem docente)"}</span>
                        <ArrowRight className="mx-1 inline h-3 w-3 text-gray-400" />
                        {editavel && !mantida ? (
                          <select className="input mt-1 h-7 py-0 text-[11px]" value={trava ?? a.prof_novo.id ?? ""}
                                  onChange={(e) => setAjustes({ ...ajustes, travas: { ...ajustes.travas,
                                    [`${a.evento_id}:${a.uc_id}`]: e.target.value ? Number(e.target.value) : "" } })}>
                            {a.prof_novo.id && <option value={a.prof_novo.id}>{a.prof_novo.nome} (proposto)</option>}
                            {a.prof_atual.id && a.prof_atual.id !== a.prof_novo.id && <option value={a.prof_atual.id}>{a.prof_atual.nome} (atual)</option>}
                            {a.candidatos.filter((c) => c.professor_id !== a.prof_novo.id && c.professor_id !== a.prof_atual.id).map((c) => (
                              <option key={c.professor_id} value={c.professor_id} disabled={!!c.impedimento}>
                                {c.nome} ({c.tipo}){c.impedimento ? ` — ${c.impedimento}` : ""}
                              </option>
                            ))}
                          </select>
                        ) : <b className="whitespace-nowrap">{a.prof_novo.nome ?? "(sem docente)"}</b>}
                      </td>
                      <td className={td}><Datas d={a.antes} /></td>
                      <td className={td}><Datas d={a.depois} /></td>
                      <td className={cn(td, "max-w-xs text-[11px] text-gray-600")}>{a.justificativa}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Secao>

      {/* Docentes */}
      <Secao titulo="Regência dos docentes — antes e depois" extra={`${r.docentes.length} docente(s) · ${r.criterios.periodo.semanas_uteis} semanas úteis`}>
        <p className="mb-2 text-[11px] text-gray-500">
          Período de referência {fmtData(r.criterios.periodo.inicio)} a {fmtData(r.criterios.periodo.fim)}. {r.criterios.regencia} {r.criterios.teto_semanal}
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-gray-50"><tr>
              <th className={th}>Docente</th><th className={th}>Base</th><th className={th}>Horas antes → depois</th>
              <th className={th}>Regência antes → depois</th><th className={th}>Variação</th><th className={th}>Meta</th>
              <th className={th}>Distância da meta</th><th className={th}>Não regência</th><th className={th}>Situação</th>
            </tr></thead>
            <tbody className="divide-y">
              {r.docentes.map((d) => {
                const aberto = abertosDoc.has(d.professor_id);
                return (
                  <Fragment key={d.professor_id}>
                    <tr className={cn(d.alterado && "bg-blue-50/40")}>
                      <td className={td}>
                        <button type="button" className="flex items-center gap-1 text-left" onClick={() => {
                          const n = new Set(abertosDoc); if (aberto) n.delete(d.professor_id); else n.add(d.professor_id); setAbertosDoc(n);
                        }}>
                          {aberto ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                          <span className="font-medium text-gray-800">{d.nome}</span>
                        </button>
                        <span className="ml-4 text-[10px] text-gray-500">{d.tipo} · {d.horas_contratadas}h/sem{d.sem_disponibilidade_cadastrada ? " · sem disponibilidade cadastrada" : ""}</span>
                      </td>
                      <td className={cn(td, "tabular-nums")}>{d.horas_base}h</td>
                      <td className={cn(td, "tabular-nums")}>{d.horas_antes}h → <b>{d.horas_depois}h</b></td>
                      <td className={cn(td, "tabular-nums")}>{d.pct_antes}% → <b>{d.pct_depois}%</b></td>
                      <td className={cn(td, "tabular-nums", d.variacao_pp > 0 ? "text-emerald-700" : d.variacao_pp < 0 ? "text-red-700" : "text-gray-400")}>{pp(d.variacao_pp)}</td>
                      <td className={cn(td, "tabular-nums")}>{d.meta_pct}%</td>
                      <td className={cn(td, "tabular-nums")}>{pp(d.distancia_antes)} → {pp(d.distancia_depois)}</td>
                      <td className={cn(td, "tabular-nums")}>{d.nr_semanal_media ? `${d.nr_semanal_media}h/sem` : "—"}</td>
                      <td className={td}>
                        <Badge cor={d.situacao_depois === "na meta" ? "bg-emerald-100 text-emerald-800" : d.situacao_depois === "abaixo da meta" ? "bg-amber-100 text-amber-800" : "bg-red-100 text-red-800"}>
                          {d.situacao_depois}
                        </Badge>
                      </td>
                    </tr>
                    {aberto && (
                      <tr><td colSpan={9} className="bg-gray-50 px-6 py-2">
                        <p className="mb-1 text-[11px] font-semibold text-gray-600">Horas por mês (mesma base de cálculo; evidencia transferência entre meses)</p>
                        <div className="flex flex-wrap gap-2">
                          {Object.entries(d.mensal).map(([m, [a, b]]) => (
                            <span key={m} className={cn("rounded border bg-white px-2 py-1 text-[11px] tabular-nums", a !== b && "border-blue-300")}>
                              {MESES[+m.slice(5) - 1]}/{m.slice(0, 4)}: {a}h → <b>{b}h</b>
                            </span>
                          ))}
                        </div>
                        {d.afastamentos.length > 0 && (
                          <p className="mt-1 text-[11px] text-gray-600">Afastamentos: {d.afastamentos.map((x) => `${x.tipo} ${fmtData(x.inicio)}–${fmtData(x.fim)}`).join("; ")}</p>
                        )}
                      </td></tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </Secao>

      {/* Calendário comparativo */}
      <Secao titulo="Calendário comparativo">
        <CalendarioComparativo r={r} />
      </Secao>

      {/* Turmas */}
      <Secao titulo="Planejamento das turmas — antes e depois" extra={`${r.resumo.turmas_afetadas} afetada(s)`}>
        <label className="mb-3 flex items-center gap-2 text-xs text-gray-600">
          <input type="checkbox" checked={todasTurmas} onChange={(e) => setTodasTurmas(e.target.checked)} />
          Mostrar também as {r.turmas.length - r.resumo.turmas_afetadas} turma(s) analisada(s) sem alteração
        </label>
        <div className="space-y-4">
          {turmasVisiveis.map((t) => (
            <div key={t.evento_id} className="rounded border">
              <div className="flex flex-wrap items-center gap-2 border-b bg-gray-50 px-3 py-2 text-xs">
                <b className="text-gray-800">{t.turma}</b><span className="text-gray-500">{t.curso}</span>
                {t.afetada ? <Badge cor="bg-blue-100 text-blue-800">afetada</Badge> : <Badge cor="bg-gray-100 text-gray-600">sem alteração</Badge>}
                <span className="ml-auto text-gray-600">Conclusão prevista: {fmtData(t.conclusao_antes)} → <b>{fmtData(t.conclusao_depois)}</b></span>
              </div>
              <table className="w-full text-xs">
                <thead><tr><th className={th}>UC</th><th className={th}>Situação</th><th className={th}>Docente</th><th className={th}>Antes</th><th className={th}>Depois</th></tr></thead>
                <tbody className="divide-y">
                  {t.ucs.map((u) => {
                    const mudou = u.prof_antes !== u.prof_depois || u.antes.inicio !== u.depois.inicio || u.antes.fim !== u.depois.fim;
                    return (
                      <tr key={u.uc_id} className={cn(mudou && "bg-blue-50/40")}>
                        <td className={td}>{u.uc}<span className="block text-[10px] text-gray-500">CH {u.carga_horaria}h</span></td>
                        <td className={td}>{ESTADO_UC[u.estado] ?? u.estado}{u.estado !== "livre" && <span className="block text-[10px] text-gray-500">{u.motivo}</span>}</td>
                        <td className={td}>{u.prof_antes ?? "—"}{u.prof_antes !== u.prof_depois && <> → <b>{u.prof_depois ?? "—"}</b></>}</td>
                        <td className={td}><Datas d={u.antes} /></td>
                        <td className={td}><Datas d={u.depois} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      </Secao>

      <Secao titulo="UCs preservadas (não alteradas pela otimização)" aberta={false} extra={`${r.preservadas.length}`}>
        <table className="w-full text-xs">
          <thead className="bg-gray-50"><tr><th className={th}>Turma</th><th className={th}>UC</th><th className={th}>Docente</th><th className={th}>Motivo</th></tr></thead>
          <tbody className="divide-y">{r.preservadas.map((p, i) => (
            <tr key={i}><td className={td}>{p.turma}</td><td className={td}>{p.uc}</td><td className={td}>{p.docente ?? "—"}</td><td className={td}>{p.motivo}</td></tr>
          ))}</tbody>
        </table>
      </Secao>

      <Secao titulo="Compromissos de não regência considerados" aberta={false} extra={`${r.nao_regencia.length}`}>
        {r.nao_regencia.length === 0 ? <p className="text-xs text-gray-500">Nenhum compromisso de não regência dos docentes envolvidos no período.</p> : (
          <table className="w-full text-xs">
            <thead className="bg-gray-50"><tr><th className={th}>Docente</th><th className={th}>Atividade</th><th className={th}>Origem</th><th className={th}>Horas/sem</th><th className={th}>Vigência</th></tr></thead>
            <tbody className="divide-y">{r.nao_regencia.map((n, i) => (
              <tr key={i}><td className={td}>{n.professor}</td><td className={td}>{n.descricao}</td><td className={td}>{n.origem}</td>
                <td className={cn(td, "tabular-nums")}>{n.horas_semanais}h</td><td className={td}>{fmtData(n.inicio)} → {n.fim ? fmtData(n.fim) : "sem fim"}</td></tr>
            ))}</tbody>
          </table>
        )}
      </Secao>

      <Secao titulo="Choques de horário" aberta={false} extra={`${r.conflitos.resolvidos.length} resolvido(s) · ${r.conflitos.remanescentes.length} remanescente(s)`}>
        {(["resolvidos", "remanescentes", "novos"] as const).map((k) => r.conflitos[k].length > 0 && (
          <div key={k} className="mb-3">
            <p className="mb-1 text-xs font-semibold capitalize text-gray-700">{k}</p>
            <ul className="space-y-0.5 text-xs text-gray-600">{r.conflitos[k].map((c, i) => (
              <li key={i}>{fmtData(c.data)} {c.horario} — {c.professor}: {c.a} × {c.b}</li>
            ))}</ul>
          </div>
        ))}
        {!r.conflitos.resolvidos.length && !r.conflitos.remanescentes.length && !r.conflitos.novos.length && <p className="text-xs text-gray-500">Nenhum choque antes ou depois.</p>}
      </Secao>

      <Secao titulo="Pendências, restrições e critérios" aberta={r.pendencias.length > 0}>
        {r.pendencias.length > 0 && (
          <ul className="mb-3 space-y-1 text-xs">{r.pendencias.map((p, i) => (
            <li key={i} className={cn("flex gap-1.5", p.bloqueante ? "text-red-700" : "text-amber-800")}><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />{p.texto}</li>
          ))}</ul>
        )}
        <ul className="space-y-1 text-xs text-gray-600">{r.limitacoes.map((l, i) => <li key={i} className="flex gap-1.5"><Info className="mt-0.5 h-3 w-3 shrink-0" />{l}</li>)}</ul>
        <p className="mt-2 text-[11px] text-gray-500">{r.criterios.solver}. Alterações só a partir de {fmtData(r.criterios.periodo.alteravel_a_partir_de)}.</p>
      </Secao>

      <Secao titulo="Sem alteração" aberta={false}>
        <p className="text-xs text-gray-600"><b>Docentes:</b> {r.sem_alteracao.docentes.join(", ") || "—"}</p>
        <p className="mt-1 text-xs text-gray-600"><b>Turmas:</b> {r.sem_alteracao.turmas.join(", ") || "—"}</p>
      </Secao>
    </div>
  );
}

// ── Calendário comparativo (por turma ou por docente) ─────────────────────────

function CalendarioComparativo({ r }: { r: Resultado }) {
  const [modo, setModo] = useState<"turmas" | "docentes">("turmas");
  const opcoes = modo === "turmas"
    ? Object.keys(r.calendario.turmas).map((id) => ({ id, nome: r.turmas.find((t) => String(t.evento_id) === id)?.turma ?? id }))
    : Object.keys(r.calendario.docentes).map((id) => ({ id, nome: r.docentes.find((d) => String(d.professor_id) === id)?.nome ?? id }));
  const [sel, setSel] = useState<string>("");
  const atual = sel && opcoes.some((o) => o.id === sel) ? sel : opcoes[0]?.id;
  const dados = atual ? r.calendario[modo][atual] : null;
  if (!opcoes.length) return <p className="text-xs text-gray-500">Nenhuma turma ou docente afetado.</p>;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <div className="inline-flex rounded border">
          {(["turmas", "docentes"] as const).map((m) => (
            <button key={m} type="button" onClick={() => { setModo(m); setSel(""); }}
                    className={cn("px-3 py-1", modo === m ? "bg-blue-600 text-white" : "bg-white text-gray-700")}>
              Por {m === "turmas" ? "turma" : "docente"}
            </button>
          ))}
        </div>
        <select className="input h-8 py-0 text-xs" value={atual} onChange={(e) => setSel(e.target.value)}>
          {opcoes.map((o) => <option key={o.id} value={o.id}>{o.nome}</option>)}
        </select>
        <span className="text-gray-500">Dias com diferença ficam destacados em azul.</span>
      </div>
      {dados && <GradeComparativa antes={dados.antes} depois={dados.depois} mostrarTurma={modo === "docentes"} />}
    </div>
  );
}

function GradeComparativa({ antes, depois, mostrarTurma }: { antes: EntradaCal[]; depois: EntradaCal[]; mostrarTurma: boolean }) {
  const porDia = (l: EntradaCal[]) => {
    const m = new Map<string, EntradaCal[]>();
    l.forEach((e) => m.set(e[0], [...(m.get(e[0]) ?? []), e]));
    return m;
  };
  const a = useMemo(() => porDia(antes), [antes]);
  const d = useMemo(() => porDia(depois), [depois]);
  const meses = useMemo(() => [...new Set([...antes, ...depois].map((e) => e[0].slice(0, 7)))].sort(), [antes, depois]);
  const txt = (l?: EntradaCal[]) => (l ?? []).map((e) => `${e[1]} ${e[3]} · ${e[4]}${mostrarTurma ? ` · ${e[5]}` : ""}`);
  return (
    <div className="space-y-4">
      {meses.map((m) => {
        const [ano, mes] = m.split("-").map(Number);
        const primeiro = new Date(ano, mes - 1, 1);
        const offset = (primeiro.getDay() + 6) % 7;
        const nDias = new Date(ano, mes, 0).getDate();
        const celulas = [...Array(offset).fill(null), ...Array.from({ length: nDias }, (_, i) => i + 1)];
        return (
          <div key={m}>
            <p className="mb-1 text-xs font-semibold capitalize text-gray-700">{MESES[mes - 1]} {ano}</p>
            <div className="grid grid-cols-7 gap-px rounded border bg-gray-200 text-[10px]">
              {["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"].map((x) => <div key={x} className="bg-gray-50 px-1 py-0.5 font-semibold text-gray-500">{x}</div>)}
              {celulas.map((dia, i) => {
                if (!dia) return <div key={i} className="bg-white" />;
                const iso = `${m}-${String(dia).padStart(2, "0")}`;
                const ta = txt(a.get(iso)), td_ = txt(d.get(iso));
                const dif = JSON.stringify(ta) !== JSON.stringify(td_);
                return (
                  <div key={i} className={cn("min-h-[56px] bg-white p-1", dif && "bg-blue-50 ring-1 ring-inset ring-blue-300")}>
                    <p className="font-semibold text-gray-500">{dia}</p>
                    {dif && ta.length > 0 && ta.map((t, j) => <p key={`a${j}`} className="text-red-700 line-through">{t}</p>)}
                    {td_.map((t, j) => <p key={`d${j}`} className={cn(dif ? "font-medium text-blue-800" : "text-gray-700")}>{t}</p>)}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── Exportação ────────────────────────────────────────────────────────────────

export async function exportarExcel(p: PropostaDetalhe) {
  const XLSX = await import("xlsx");
  const r = p.resultado;
  const wb = XLSX.utils.book_new();
  const add = (nome: string, linhas: (string | number | null)[][]) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(linhas), nome);
  add("Resumo", [
    ["Proposta", p.codigo], ["Versão", p.versao], ["Situação", STATUS_PROPOSTA[p.status]?.rotulo ?? p.status],
    ["Validação", VALIDACAO[p.validacao]?.rotulo ?? p.validacao], ["Gerada em", fmtDataHora(p.criado_em)], ["Responsável", p.criado_por],
    ["Período", `${fmtData(r.criterios.periodo.inicio)} a ${fmtData(r.criterios.periodo.fim)}`],
    ["Versão do planejamento (hash)", p.hash_dados], ["Hash da proposta", p.hash_proposta],
    [], ...Object.entries(r.resumo).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : v as any]),
    [], ["Critério de regência", r.criterios.regencia], ["Teto semanal", r.criterios.teto_semanal], ["Solver", r.criterios.solver],
  ]);
  add("Alterações", [["Turma", "Curso", "UC", "CH", "Tipo", "Docente atual", "Docente proposto", "Início antes", "Fim antes",
    "Dias/horário antes", "Início depois", "Fim depois", "Dias/horário depois", "Encontros", "Justificativa"],
    ...r.alteracoes.map((a) => [a.turma, a.curso, a.uc, a.carga_horaria, a.tipo, a.prof_atual.nome, a.prof_novo.nome,
      fmtData(a.antes.inicio), fmtData(a.antes.fim), `${a.antes.dias} ${a.antes.horario}`, fmtData(a.depois.inicio),
      fmtData(a.depois.fim), `${a.depois.dias} ${a.depois.horario}`, a.depois.aulas, a.justificativa])]);
  const meses = [...new Set(r.docentes.flatMap((d) => Object.keys(d.mensal)))].sort();
  add("Docentes", [["Docente", "Tipo", "CH semanal", "Base (h)", "Horas antes", "Horas depois", "% antes", "% depois", "Variação p.p.",
    "Meta %", "Distância antes", "Distância depois", "Não regência h/sem", "Situação", ...meses.flatMap((m) => [`${m} antes`, `${m} depois`])],
    ...r.docentes.map((d) => [d.nome, d.tipo, d.horas_contratadas, d.horas_base, d.horas_antes, d.horas_depois, d.pct_antes, d.pct_depois,
      d.variacao_pp, d.meta_pct, d.distancia_antes, d.distancia_depois, d.nr_semanal_media, d.situacao_depois,
      ...meses.flatMap((m) => d.mensal[m] ?? [0, 0])])]);
  add("Turmas", [["Turma", "Curso", "UC", "Situação", "CH", "Docente antes", "Docente depois", "Início antes", "Fim antes",
    "Início depois", "Fim depois", "Conclusão antes", "Conclusão depois"],
    ...r.turmas.flatMap((t) => t.ucs.map((u) => [t.turma, t.curso, u.uc, ESTADO_UC[u.estado] ?? u.estado, u.carga_horaria,
      u.prof_antes, u.prof_depois, fmtData(u.antes.inicio), fmtData(u.antes.fim), fmtData(u.depois.inicio), fmtData(u.depois.fim),
      fmtData(t.conclusao_antes), fmtData(t.conclusao_depois)]))]);
  add("Preservadas", [["Turma", "UC", "Docente", "Motivo"], ...r.preservadas.map((x) => [x.turma, x.uc, x.docente, x.motivo])]);
  add("Não regência", [["Docente", "Atividade", "Origem", "Horas/sem", "Início", "Fim"],
    ...r.nao_regencia.map((n) => [n.professor, n.descricao, n.origem, n.horas_semanais, fmtData(n.inicio), n.fim ? fmtData(n.fim) : ""])]);
  add("Choques", [["Situação", "Data", "Horário", "Docente", "Aula A", "Aula B"],
    ...(["resolvidos", "remanescentes", "novos"] as const).flatMap((k) => r.conflitos[k].map((c) => [k, fmtData(c.data), c.horario, c.professor, c.a, c.b]))]);
  add("Pendências", [["Tipo", "Bloqueante", "Descrição"], ...r.pendencias.map((x) => [x.tipo, x.bloqueante ? "sim" : "não", x.texto]),
    [], ["Limitações"], ...r.limitacoes.map((l) => [l])]);
  XLSX.writeFile(wb, `${p.codigo}-v${p.versao}.xlsx`);
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

export function imprimir(p: PropostaDetalhe) {
  const r = p.resultado;
  const tabela = (cab: string[], linhas: unknown[][]) =>
    `<table><thead><tr>${cab.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${linhas.map((l) =>
      `<tr>${l.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(p.codigo)}</title><style>
    body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:24px;font-size:11px}
    h1{font-size:18px;margin:0} h2{font-size:13px;margin:18px 0 6px;border-bottom:1px solid #ccc;padding-bottom:3px}
    table{width:100%;border-collapse:collapse;margin-bottom:8px} th,td{border:1px solid #ccc;padding:3px 5px;text-align:left;vertical-align:top}
    th{background:#f3f4f6} .muted{color:#555}
  </style></head><body>
  <h1>Otimizar regência — ${esc(p.codigo)} (versão ${p.versao})</h1>
  <p class="muted">${esc(STATUS_PROPOSTA[p.status]?.rotulo ?? p.status)} · ${esc(VALIDACAO[p.validacao]?.rotulo ?? p.validacao)} ·
  gerada em ${esc(fmtDataHora(p.criado_em))} por ${esc(p.criado_por)} · período ${esc(fmtData(r.criterios.periodo.inicio))} a ${esc(fmtData(r.criterios.periodo.fim))} ·
  versão do planejamento ${esc((p.hash_dados || "").slice(0, 12))}</p>
  <h2>Resumo</h2>${tabela(["Indicador", "Valor"], Object.entries(r.resumo).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : v]))}
  ${r.validacao.bloqueios.length ? `<p><b>Bloqueios:</b> ${r.validacao.bloqueios.map(esc).join("; ")}</p>` : ""}
  <h2>Alterações</h2>${tabela(["Turma", "UC", "CH", "Tipo", "Docente atual", "Proposto", "Antes", "Depois", "Justificativa"],
    r.alteracoes.map((a) => [a.turma, a.uc, a.carga_horaria, a.tipo, a.prof_atual.nome, a.prof_novo.nome,
      `${fmtData(a.antes.inicio)}–${fmtData(a.antes.fim)} ${a.antes.dias} ${a.antes.horario}`,
      `${fmtData(a.depois.inicio)}–${fmtData(a.depois.fim)} ${a.depois.dias} ${a.depois.horario}`, a.justificativa]))}
  <h2>Regência dos docentes</h2><p class="muted">${esc(r.criterios.regencia)} ${esc(r.criterios.teto_semanal)}</p>
  ${tabela(["Docente", "Tipo", "Base", "Horas antes", "Horas depois", "% antes", "% depois", "Variação", "Meta", "Dist. antes", "Dist. depois", "Situação"],
    r.docentes.map((d) => [d.nome, d.tipo, d.horas_base, d.horas_antes, d.horas_depois, d.pct_antes, d.pct_depois, d.variacao_pp, d.meta_pct,
      d.distancia_antes, d.distancia_depois, d.situacao_depois]))}
  <h2>Turmas afetadas</h2>${r.turmas.filter((t) => t.afetada).map((t) => `<h3>${esc(t.turma)} — conclusão ${esc(fmtData(t.conclusao_antes))} → ${esc(fmtData(t.conclusao_depois))}</h3>` +
    tabela(["UC", "Situação", "Docente antes", "Docente depois", "Antes", "Depois"], t.ucs.map((u) => [u.uc, ESTADO_UC[u.estado] ?? u.estado,
      u.prof_antes, u.prof_depois, `${fmtData(u.antes.inicio)}–${fmtData(u.antes.fim)}`, `${fmtData(u.depois.inicio)}–${fmtData(u.depois.fim)}`]))).join("")}
  <h2>UCs preservadas</h2>${tabela(["Turma", "UC", "Docente", "Motivo"], r.preservadas.map((x) => [x.turma, x.uc, x.docente, x.motivo]))}
  <h2>Não regência considerada</h2>${tabela(["Docente", "Atividade", "Horas/sem", "Vigência"], r.nao_regencia.map((n) => [n.professor, n.descricao, n.horas_semanais, `${fmtData(n.inicio)}–${n.fim ? fmtData(n.fim) : ""}`]))}
  <h2>Choques de horário</h2>${tabela(["Situação", "Data", "Horário", "Docente", "A", "B"],
    (["resolvidos", "remanescentes", "novos"] as const).flatMap((k) => r.conflitos[k].map((c) => [k, fmtData(c.data), c.horario, c.professor, c.a, c.b])))}
  <h2>Pendências e limitações</h2><ul>${[...r.pendencias.map((x) => x.texto), ...r.limitacoes].map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
  <script>window.onload=()=>window.print()</script></body></html>`;
  const w = window.open("", "_blank");
  if (w) { w.document.write(html); w.document.close(); }
}
