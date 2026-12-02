"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import Cookies from "js-cookie";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle, ArrowLeft, BarChart3, CheckCircle2, Download, History, KeyRound, Loader2, Printer, RefreshCw,
  RotateCcw, ShieldCheck, Trash2, X,
} from "lucide-react";
import { api, cursosApi, professoresApi } from "@/lib/api";
import { PageHeader } from "@/components/page-header";
import { cn } from "@/lib/utils";
import {
  Ajustes, PropostaDetalhe, RelatorioRemanejamento, STATUS_PROPOSTA, VALIDACAO, exportarExcel, fmtData, fmtDataHora, imprimir,
} from "@/components/remanejamento-relatorio";

type Aba = "simular" | "propostas" | "pontos";
type PropostaResumo = {
  id: number; codigo: string; status: string; versao: number; validacao: string; desatualizada: boolean;
  criado_em: string | null; criado_por: string | null; periodo: [string, string]; alteracoes: number | null;
  docentes_afetados: number | null; turmas_afetadas: number | null; aplicado_em: string | null; aplicado_por: string | null;
  ponto_restauracao: { id: number; codigo: string; situacao: string } | null;
};
type Ponto = {
  id: number; codigo: string; tipo: string; situacao: string; descricao: string | null; proposta_id: number | null;
  proposta: string | null; registros: number; criado_em: string | null; criado_por: string | null;
  restaurado_em: string | null; restaurado_por: string | null; hash_dados: string; integro: boolean;
};

const PERFIS_APLICAR = ["admin", "coordenador"];
const hojeIso = () => new Date().toISOString().slice(0, 10);
const somarDias = (iso: string, n: number) => { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };

function erroApi(e: any): { mensagem: string; detalhes: string[] } {
  const d = e?.response?.data?.detail;
  if (d && typeof d === "object") return { mensagem: d.mensagem ?? "Erro", detalhes: d.detalhes ?? [] };
  return { mensagem: d || e?.message || "Erro inesperado", detalhes: [] };
}

const ACOES: Record<string, string> = {
  gerada: "Simulação gerada", recalculada: "Simulação recalculada", consultada: "Relatório consultado", descartada: "Descartada",
  confirmacao_etapa1: "1ª confirmação por senha", confirmacao_etapa2: "2ª confirmação por senha",
  falha_autenticacao: "Falha de autenticação", aplicacao_iniciada: "Aplicação iniciada", bloqueada_versao: "Bloqueada: dados mudaram",
  ponto_criado: "Ponto de restauração criado", falha_backup: "Falha no ponto de restauração", aplicada: "Alterações aplicadas",
  verificada: "Resultado conferido", divergencia: "Divergência na conferência", falha_aplicacao: "Falha na aplicação (desfeita)",
  restauracao_previa: "Prévia de restauração", restauracao_iniciada: "Restauração iniciada", restaurada: "Planejamento restaurado",
  falha_restauracao: "Falha na restauração (desfeita)",
};

export default function RemanejamentoPage() {
  const perfil = Cookies.get("user_perfil") ?? "";
  const podeAplicar = PERFIS_APLICAR.includes(perfil);
  const [aba, setAba] = useState<Aba>("simular");
  const [propostaId, setPropostaId] = useState<number | null>(null);

  return (
    <div className="space-y-4">
      <PageHeader title="Otimizar regência"
                  description="Simula uma reorganização das atividades futuras, mostra o antes e depois e só altera o planejamento após revisão, dupla confirmação por senha e ponto de restauração.">
        <Link href="/eventos" className="btn-secondary text-sm">Voltar ao Planejamento</Link>
      </PageHeader>

      <div className="flex gap-1 border-b">
        {([["simular", "Nova simulação", BarChart3], ["propostas", "Propostas e histórico", History],
           ["pontos", "Pontos de restauração", ShieldCheck]] as const).map(([k, rot, Ic]) => (
          (k !== "pontos" || podeAplicar) && (
            <button key={k} onClick={() => { setAba(k); if (k !== "propostas") setPropostaId(null); }}
                    className={cn("-mb-px flex items-center gap-1.5 border-b-2 px-4 py-2 text-sm",
                      aba === k ? "border-blue-600 font-medium text-blue-700" : "border-transparent text-gray-500 hover:text-gray-800")}>
              <Ic className="h-4 w-4" /> {rot}
            </button>
          )
        ))}
      </div>

      {aba === "simular" && <FormSimulacao onGerada={(id) => { setPropostaId(id); setAba("propostas"); }} />}
      {aba === "propostas" && (propostaId
        ? <VisaoProposta id={propostaId} podeAplicar={podeAplicar} onVoltar={() => setPropostaId(null)} />
        : <ListaPropostas onAbrir={setPropostaId} />)}
      {aba === "pontos" && podeAplicar && <ListaPontos />}
    </div>
  );
}

// ── 1. Simulação ──────────────────────────────────────────────────────────────

function Multi({ rotulo, opcoes, valor, onChange, placeholder }: {
  rotulo: string; opcoes: { id: number; nome: string; sub?: string }[]; valor: number[]; onChange: (v: number[]) => void; placeholder: string;
}) {
  const [busca, setBusca] = useState("");
  const filtradas = useMemo(() => {
    const b = busca.trim().toLowerCase();
    return (b ? opcoes.filter((o) => `${o.nome} ${o.sub ?? ""}`.toLowerCase().includes(b)) : opcoes).slice(0, 60);
  }, [busca, opcoes]);
  const nome = (id: number) => opcoes.find((o) => o.id === id)?.nome ?? `#${id}`;
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-gray-700">{rotulo}</p>
      <div className="flex flex-wrap gap-1">
        {valor.length === 0 && <span className="text-[11px] text-gray-400">Todos</span>}
        {valor.map((id) => (
          <span key={id} className="inline-flex items-center gap-1 rounded bg-blue-50 px-2 py-0.5 text-[11px] text-blue-800">
            {nome(id)} <button onClick={() => onChange(valor.filter((x) => x !== id))}><X className="h-3 w-3" /></button>
          </span>
        ))}
      </div>
      <input className="input h-8 w-full text-xs" placeholder={placeholder} value={busca} onChange={(e) => setBusca(e.target.value)} />
      {busca && (
        <div className="max-h-40 overflow-y-auto rounded border bg-white text-xs shadow-sm">
          {filtradas.length === 0 && <p className="p-2 text-gray-400">Nada encontrado.</p>}
          {filtradas.map((o) => (
            <button key={o.id} type="button" disabled={valor.includes(o.id)}
                    onClick={() => { onChange([...valor, o.id]); setBusca(""); }}
                    className="block w-full px-2 py-1 text-left hover:bg-blue-50 disabled:opacity-40">
              {o.nome}{o.sub && <span className="text-gray-400"> · {o.sub}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function FormSimulacao({ onGerada }: { onGerada: (id: number) => void }) {
  const [ini, setIni] = useState(hojeIso());
  const [fim, setFim] = useState(somarDias(hojeIso(), 182));
  const [cursos, setCursos] = useState<number[]>([]);
  const [eventos, setEventos] = useState<number[]>([]);
  const [profs, setProfs] = useState<number[]>([]);
  const [permitirDatas, setPermitirDatas] = useState(true);
  const [rpa, setRpa] = useState(false);
  const [manuais, setManuais] = useState(true);

  const { data: listaCursos = [] } = useQuery({ queryKey: ["rem-cursos"], queryFn: () => cursosApi.listar(true), staleTime: 300_000 });
  const { data: listaProfs = [] } = useQuery({ queryKey: ["rem-profs"], queryFn: () => professoresApi.listar({ ativo: true }), staleTime: 300_000 });
  const { data: listaEventos } = useQuery({
    queryKey: ["rem-eventos"], staleTime: 300_000, retry: 0,
    queryFn: () => api.get("/planejamento-lote/eventos", { timeout: 120_000 }).then((r) => r.data.eventos as any[]),
  });

  const simular = useMutation({
    mutationFn: () => api.post("/remanejamento/simular", {
      periodo_inicio: ini, periodo_fim: fim, curso_ids: cursos, evento_ids: eventos, professor_ids: profs,
      permitir_datas: permitirDatas, incluir_rpa_pj: rpa, respeitar_ajustes_manuais: manuais, tempo_limite: 90,
    }, { timeout: 600_000 }).then((r) => r.data as PropostaDetalhe),
    onSuccess: (p) => { toast.success(`Simulação ${p.codigo} gerada. Nada foi alterado no planejamento.`); onGerada(p.id); },
    onError: (e) => toast.error(erroApi(e).mensagem),
  });

  return (
    <div className="card space-y-4 p-5">
      <div className="rounded-lg border border-blue-100 bg-blue-50 p-3 text-xs text-blue-900">
        A simulação analisa <b>todas as turmas</b> com aulas no período (inclusive as fora do recorte, para evitar choques) e só propõe
        mudanças em UCs <b>ainda não iniciadas</b>. Nenhum dado oficial é alterado nesta etapa.
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs font-medium text-gray-700">Início do período
            <input type="date" className="input mt-1 h-9 w-full text-sm" value={ini} onChange={(e) => setIni(e.target.value)} />
          </label>
          <label className="text-xs font-medium text-gray-700">Fim do período
            <input type="date" className="input mt-1 h-9 w-full text-sm" value={fim} onChange={(e) => setFim(e.target.value)} />
          </label>
        </div>
        <div className="space-y-1.5 text-xs text-gray-700">
          <label className="flex items-center gap-2"><input type="checkbox" checked={permitirDatas} onChange={(e) => setPermitirDatas(e.target.checked)} />
            Permitir reordenar UCs não iniciadas na mesma turma (mesmos encontros, sem mudar CH)</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={manuais} onChange={(e) => setManuais(e.target.checked)} />
            Não mexer em UCs com ajuste manual registrado</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={rpa} onChange={(e) => setRpa(e.target.checked)} />
            Incluir docentes RPA/PJ como candidatos</label>
        </div>
        <Multi rotulo="Cursos (alcance)" placeholder="Buscar curso…" valor={cursos} onChange={setCursos}
               opcoes={(listaCursos as any[]).map((c) => ({ id: c.id, nome: c.nome, sub: c.codigo }))} />
        <Multi rotulo="Turmas / eventos (alcance)" placeholder={listaEventos ? "Buscar turma…" : "Carregando turmas…"} valor={eventos} onChange={setEventos}
               opcoes={(listaEventos ?? []).map((e) => ({ id: e.id, nome: e.nome_turma, sub: e.curso_nome ?? e.disciplina }))} />
        <Multi rotulo="Docentes (alcance)" placeholder="Buscar docente…" valor={profs} onChange={setProfs}
               opcoes={(listaProfs as any[]).map((p) => ({ id: p.id, nome: p.nome, sub: p.tipo }))} />
      </div>
      <div className="flex items-center gap-3">
        <button className="btn-primary inline-flex items-center gap-2" disabled={simular.isPending || !ini || !fim || fim < ini}
                onClick={() => simular.mutate()}>
          {simular.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <BarChart3 className="h-4 w-4" />}
          {simular.isPending ? "Analisando o planejamento…" : "Gerar simulação"}
        </button>
        {simular.isPending && <span className="text-xs text-gray-500">Pode levar até 2 minutos em períodos longos.</span>}
      </div>
    </div>
  );
}

// ── 2. Propostas ──────────────────────────────────────────────────────────────

function ListaPropostas({ onAbrir }: { onAbrir: (id: number) => void }) {
  const { data = [], isLoading } = useQuery({
    queryKey: ["rem-propostas"], queryFn: () => api.get("/remanejamento/propostas").then((r) => r.data as PropostaResumo[]),
  });
  if (isLoading) return <div className="card p-6 text-sm text-gray-500"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Carregando…</div>;
  return (
    <div className="card overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-gray-50 text-left text-xs text-gray-500"><tr>
          <th className="px-4 py-2">Proposta</th><th className="px-4 py-2">Situação</th><th className="px-4 py-2">Período</th>
          <th className="px-4 py-2">Alterações</th><th className="px-4 py-2">Gerada</th><th className="px-4 py-2">Aplicada</th>
          <th className="px-4 py-2">Ponto de restauração</th>
        </tr></thead>
        <tbody className="divide-y">
          {data.length === 0 && <tr><td colSpan={7} className="px-4 py-6 text-center text-gray-400">Nenhuma simulação ainda.</td></tr>}
          {data.map((p) => (
            <tr key={p.id} className="cursor-pointer hover:bg-gray-50" onClick={() => onAbrir(p.id)}>
              <td className="px-4 py-2 font-medium text-blue-700">{p.codigo} <span className="text-xs text-gray-400">v{p.versao}</span></td>
              <td className="px-4 py-2">
                <span className={cn("rounded px-2 py-0.5 text-[11px]", STATUS_PROPOSTA[p.status]?.cor)}>{STATUS_PROPOSTA[p.status]?.rotulo ?? p.status}</span>
                {p.desatualizada && <span className="ml-1 rounded bg-amber-100 px-2 py-0.5 text-[11px] text-amber-800">desatualizada</span>}
              </td>
              <td className="px-4 py-2 text-xs">{fmtData(p.periodo[0])} → {fmtData(p.periodo[1])}</td>
              <td className="px-4 py-2 text-xs">{p.alteracoes ?? 0} · {p.docentes_afetados ?? 0} docente(s) · {p.turmas_afetadas ?? 0} turma(s)</td>
              <td className="px-4 py-2 text-xs">{fmtDataHora(p.criado_em)}<br /><span className="text-gray-500">{p.criado_por}</span></td>
              <td className="px-4 py-2 text-xs">{p.aplicado_em ? <>{fmtDataHora(p.aplicado_em)}<br /><span className="text-gray-500">{p.aplicado_por}</span></> : "—"}</td>
              <td className="px-4 py-2 text-xs">{p.ponto_restauracao ? `${p.ponto_restauracao.codigo} (${p.ponto_restauracao.situacao})` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function VisaoProposta({ id, podeAplicar, onVoltar }: { id: number; podeAplicar: boolean; onVoltar: () => void }) {
  const qc = useQueryClient();
  const { data: p, isLoading, refetch } = useQuery({
    queryKey: ["rem-proposta", id], queryFn: () => api.get(`/remanejamento/propostas/${id}`).then((r) => r.data as PropostaDetalhe),
  });
  const [ajustes, setAjustes] = useState<Ajustes>({ manter: new Set(), travas: {} });
  const [confirmando, setConfirmando] = useState(false);

  const travasAlteradas = useMemo(() => !p ? [] : Object.entries(ajustes.travas).filter(([k, v]) => {
    const a = p.resultado.alteracoes.find((x) => `${x.evento_id}:${x.uc_id}` === k);
    return a && v !== "" && v !== a.prof_novo.id;
  }), [ajustes, p]);
  const temAjustes = ajustes.manter.size > 0 || travasAlteradas.length > 0;

  const recalcular = useMutation({
    mutationFn: () => api.post(`/remanejamento/propostas/${id}/recalcular`, {
      manter_como_esta: [...ajustes.manter],
      travas: travasAlteradas.map(([k, v]) => { const [e, u] = k.split(":").map(Number); return { evento_id: e, uc_id: u, professor_id: v }; }),
    }, { timeout: 600_000 }).then((r) => r.data as PropostaDetalhe),
    onSuccess: (n) => {
      qc.setQueryData(["rem-proposta", id], n); setAjustes({ manter: new Set(), travas: {} });
      qc.invalidateQueries({ queryKey: ["rem-propostas"] });
      toast.success(`Versão ${n.versao} calculada. Revise o relatório atualizado.`);
    },
    onError: (e) => toast.error(erroApi(e).mensagem),
  });
  const descartar = useMutation({
    mutationFn: () => api.post(`/remanejamento/propostas/${id}/descartar`),
    onSuccess: () => { toast.success("Simulação descartada."); qc.invalidateQueries({ queryKey: ["rem-propostas"] }); refetch(); },
    onError: (e) => toast.error(erroApi(e).mensagem),
  });

  if (isLoading || !p) return <div className="card p-6 text-sm text-gray-500"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Carregando relatório…</div>;
  const editavel = p.status === "simulada" && !p.desatualizada;
  const motivoBloqueio = !podeAplicar ? "Seu perfil pode simular e consultar, mas não confirmar."
    : p.status !== "simulada" ? `Situação: ${STATUS_PROPOSTA[p.status]?.rotulo ?? p.status}.`
    : p.desatualizada ? "Os dados mudaram desde a simulação. Recalcule antes de confirmar."
    : p.validacao === "bloqueada" ? "Há bloqueios impeditivos no relatório."
    : temAjustes ? "Há ajustes não recalculados. Recalcule para validar o conjunto."
    : null;

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-center gap-3 p-4">
        <button onClick={onVoltar} className="text-gray-400 hover:text-gray-700"><ArrowLeft className="h-5 w-5" /></button>
        <div>
          <p className="text-lg font-bold text-gray-900">{p.codigo} <span className="text-sm font-normal text-gray-500">versão {p.versao}</span></p>
          <p className="text-xs text-gray-500">
            Gerada em {fmtDataHora(p.criado_em)} por {p.criado_por ?? "—"} · período {fmtData(p.periodo[0])} a {fmtData(p.periodo[1])} ·
            versão do planejamento <code>{(p.hash_dados || "").slice(0, 12)}</code> · proposta <code>{(p.hash_proposta || "").slice(0, 12)}</code>
          </p>
        </div>
        <span className={cn("rounded px-2 py-0.5 text-xs", STATUS_PROPOSTA[p.status]?.cor)}>{STATUS_PROPOSTA[p.status]?.rotulo ?? p.status}</span>
        <span className={cn("rounded px-2 py-0.5 text-xs", VALIDACAO[p.validacao]?.cor)}>{VALIDACAO[p.validacao]?.rotulo ?? p.validacao}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          <button className="btn-secondary inline-flex items-center gap-1 text-xs" onClick={() => exportarExcel(p)}><Download className="h-3.5 w-3.5" /> Excel</button>
          <button className="btn-secondary inline-flex items-center gap-1 text-xs" onClick={() => imprimir(p)}><Printer className="h-3.5 w-3.5" /> Imprimir / PDF</button>
          {p.status === "simulada" && (
            <button className="btn-secondary inline-flex items-center gap-1 text-xs text-red-700" disabled={descartar.isPending}
                    onClick={() => { if (confirm("Descartar esta simulação? Nenhum dado oficial é alterado.")) descartar.mutate(); }}>
              <Trash2 className="h-3.5 w-3.5" /> Descartar
            </button>
          )}
        </div>
      </div>

      {p.desatualizada && p.status === "simulada" && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle className="h-4 w-4" /> O planejamento mudou desde esta simulação (ou alguma UC começou). É preciso recalcular e revisar de novo.
          <button className="btn-primary ml-auto inline-flex items-center gap-1 text-xs" disabled={recalcular.isPending} onClick={() => recalcular.mutate()}>
            {recalcular.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />} Recalcular simulação
          </button>
        </div>
      )}
      {p.resultado_aplicacao && (
        <div className={cn("rounded-lg border p-3 text-sm", p.resultado_aplicacao.verificado ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-red-200 bg-red-50 text-red-900")}>
          <p className="font-semibold">{p.resultado_aplicacao.verificado ? "Remanejamento aplicado e conferido" : "Aplicado com divergência — revise"}</p>
          <p className="text-xs">{p.resultado_aplicacao.aulas_alteradas} aula(s) alterada(s) · ponto de restauração <b>{p.resultado_aplicacao.ponto_restauracao?.codigo}</b>
            {p.ponto_restauracao && ` (${p.ponto_restauracao.situacao})`}</p>
        </div>
      )}
      {p.erro && p.status !== "aplicada" && <p className="rounded border border-red-200 bg-red-50 p-2 text-xs text-red-800">Última falha: {p.erro}</p>}

      <RelatorioRemanejamento proposta={p} editavel={editavel} ajustes={ajustes} setAjustes={setAjustes} />

      <div className="card space-y-2 p-4">
        <p className="text-sm font-semibold text-gray-800">Histórico desta proposta</p>
        <ul className="space-y-0.5 text-xs text-gray-600">
          {p.historico.filter((h) => h.acao !== "consultada").map((h, i) => (
            <li key={i}>{fmtDataHora(h.em)} — <b>{ACOES[h.acao] ?? h.acao}</b> {h.usuario ? `· ${h.usuario}` : ""}
              {h.detalhe?.versao ? ` · v${h.detalhe.versao}` : ""}{h.detalhe?.codigo ? ` · ${h.detalhe.codigo}` : ""}</li>
          ))}
        </ul>
      </div>

      {p.status === "simulada" && (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 rounded-lg border bg-white p-3 shadow-lg">
          {temAjustes && <span className="text-xs text-blue-800">{ajustes.manter.size} mantida(s) como está · {travasAlteradas.length} docente(s) escolhido(s) manualmente</span>}
          <button className="btn-secondary inline-flex items-center gap-1 text-sm" disabled={!temAjustes || recalcular.isPending} onClick={() => recalcular.mutate()}>
            {recalcular.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Recalcular com ajustes
          </button>
          {motivoBloqueio && <span className="text-xs text-gray-500">{motivoBloqueio}</span>}
          <button className="btn-primary ml-auto inline-flex items-center gap-2" disabled={!!motivoBloqueio} onClick={() => setConfirmando(true)}>
            <KeyRound className="h-4 w-4" /> Confirmar remanejamento
          </button>
        </div>
      )}

      {confirmando && (
        <ConfirmacaoDupla
          titulo={`Confirmar remanejamento ${p.codigo} (versão ${p.versao})`}
          aviso="O planejamento oficial será modificado. Antes da primeira alteração o sistema cria um ponto de restauração; se ele falhar, nada é aplicado."
          resumo={[
            `${p.resultado.resumo.alteracoes} alteração(ões): ${p.resultado.resumo.trocas_docente} de docente e ${p.resultado.resumo.reordenacoes} de datas`,
            `${p.total_aulas_plano} aula(s) futura(s) em ${p.resultado.resumo.turmas_afetadas} turma(s)`,
            `${p.resultado.resumo.docentes_afetados} docente(s) afetado(s)`,
            `Mensalistas na meta: ${p.resultado.resumo.mensalistas_na_meta_antes} → ${p.resultado.resumo.mensalistas_na_meta_depois}`,
          ]}
          rotuloFinal="Confirmar e aplicar"
          etapa1={(senha) => api.post(`/remanejamento/propostas/${id}/confirmacao/etapa1`, { senha, versao: p.versao, hash: p.hash_proposta }).then((r) => r.data)}
          etapa2={(token, senha) => api.post(`/remanejamento/propostas/${id}/confirmacao/etapa2`, { token, senha }).then((r) => r.data)}
          executar={(token) => api.post(`/remanejamento/propostas/${id}/aplicar`, { token }, { timeout: 300_000 }).then((r) => r.data)}
          renderResultado={(res) => (
            <div className="space-y-2 text-sm">
              <p className="flex items-center gap-2 font-semibold text-emerald-800"><CheckCircle2 className="h-5 w-5" /> Remanejamento aplicado</p>
              <p>Ponto de restauração: <b>{res.ponto_restauracao?.codigo}</b> — use-o em “Pontos de restauração” para voltar ao estado anterior.</p>
              <p>{res.aulas_alteradas} aula(s) alterada(s). {res.verificado ? "Resultado conferido com a proposta aprovada." : "Atenção: a conferência encontrou divergências."}</p>
              {res.indicadores?.length > 0 && (
                <ul className="text-xs text-gray-600">{res.indicadores.map((i: any) => <li key={i.professor_id}>{i.nome}: regência no período {i.regencia_pct}%</li>)}</ul>
              )}
            </div>
          )}
          onFechar={(ok) => {
            setConfirmando(false);
            qc.invalidateQueries({ queryKey: ["rem-propostas"] }); qc.invalidateQueries({ queryKey: ["rem-pontos"] });
            refetch();
            if (ok) { qc.invalidateQueries({ queryKey: ["cronograma"] }); qc.invalidateQueries({ queryKey: ["regencia"] }); }
          }}
        />
      )}
    </div>
  );
}

// ── Dupla confirmação por senha (proposta ou ponto) ───────────────────────────

function ConfirmacaoDupla({ titulo, aviso, resumo, rotuloFinal, etapa1, etapa2, executar, renderResultado, onFechar }: {
  titulo: string; aviso: string; resumo: string[]; rotuloFinal: string;
  etapa1: (senha: string) => Promise<any>; etapa2: (token: string, senha: string) => Promise<any>;
  executar: (token: string) => Promise<any>; renderResultado: (res: any) => React.ReactNode; onFechar: (ok: boolean) => void;
}) {
  const [passo, setPasso] = useState<0 | 1 | 2 | 3>(0);
  const [senha, setSenha] = useState("");
  const [token1, setToken1] = useState<string | null>(null);
  const [ident, setIdent] = useState<any>(null);
  const [resultado, setResultado] = useState<any>(null);
  const [erro, setErro] = useState<{ mensagem: string; detalhes: string[] } | null>(null);
  const [ocupado, setOcupado] = useState(false);

  async function validar1() {
    setOcupado(true); setErro(null);
    try {
      const r = await etapa1(senha);
      setToken1(r.token); setIdent(r); setPasso(2);
    } catch (e) { setErro(erroApi(e)); } finally { setSenha(""); setOcupado(false); }
  }
  async function validar2() {
    if (!token1) return;
    setOcupado(true); setErro(null);
    try {
      const r2 = await etapa2(token1, senha);
      setToken1(null);
      const res = await executar(r2.token);
      setResultado(res); setPasso(3);
    } catch (e) { setErro(erroApi(e)); setToken1(null); setPasso(0); } finally { setSenha(""); setOcupado(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-lg rounded-xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b px-5 py-3">
          <p className="font-semibold text-gray-900">{titulo}</p>
          <button disabled={ocupado} onClick={() => onFechar(passo === 3)} className="text-gray-400 hover:text-gray-700"><X className="h-5 w-5" /></button>
        </div>
        <div className="space-y-3 p-5">
          {passo < 3 && (
            <div className="flex gap-2 text-[11px]">
              {["Revisão", "1ª senha", "2ª senha"].map((t, i) => (
                <span key={t} className={cn("rounded-full px-2 py-0.5", passo >= i ? "bg-blue-600 text-white" : "bg-gray-100 text-gray-500")}>{i + 1}. {t}</span>
              ))}
            </div>
          )}
          {erro && (
            <div className="rounded border border-red-200 bg-red-50 p-2 text-xs text-red-800">
              <p className="font-semibold">{erro.mensagem}</p>
              {erro.detalhes.slice(0, 8).map((d, i) => <p key={i}>• {d}</p>)}
              <p className="mt-1">Nenhuma alteração foi aplicada.</p>
            </div>
          )}
          {passo === 0 && (
            <>
              <p className="rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900"><AlertTriangle className="mr-1 inline h-3.5 w-3.5" />{aviso}</p>
              <ul className="list-disc space-y-0.5 pl-5 text-sm text-gray-700">{resumo.map((r) => <li key={r}>{r}</li>)}</ul>
              <button className="btn-primary w-full" onClick={() => { setErro(null); setPasso(1); }}>Prosseguir para a 1ª confirmação</button>
            </>
          )}
          {passo === 1 && (
            <form onSubmit={(e) => { e.preventDefault(); if (!ocupado && senha) validar1(); }} className="space-y-2">
              <p className="text-sm text-gray-700">1ª etapa — digite sua senha para registrar a intenção de prosseguir.</p>
              <input type="password" autoComplete="current-password" autoFocus className="input w-full" value={senha} onChange={(e) => setSenha(e.target.value)} placeholder="Senha" />
              <button type="submit" className="btn-primary inline-flex w-full items-center justify-center gap-2" disabled={ocupado || !senha}>
                {ocupado && <Loader2 className="h-4 w-4 animate-spin" />} Validar 1ª senha
              </button>
            </form>
          )}
          {passo === 2 && ident && (
            <form onSubmit={(e) => { e.preventDefault(); if (!ocupado && senha) validar2(); }} className="space-y-2">
              <div className="rounded border bg-gray-50 p-2 text-xs text-gray-700">
                <p><b>Usuário:</b> {ident.usuario?.nome} ({ident.usuario?.email})</p>
                {ident.proposta && <p><b>Proposta:</b> {ident.proposta.codigo} · versão {ident.proposta.versao} · hash {ident.proposta.hash} · {ident.proposta.alteracoes} alteração(ões) · {ident.proposta.aulas} aula(s)</p>}
                {ident.ponto && <p><b>Ponto:</b> {ident.ponto.codigo} · {ident.ponto.registros} registro(s)</p>}
              </div>
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-gray-600">{resumo.map((r) => <li key={r}>{r}</li>)}</ul>
              <p className="text-sm text-gray-700">2ª etapa — confirme novamente com sua senha. Esta é a confirmação definitiva.</p>
              <input type="password" autoComplete="current-password" autoFocus className="input w-full" value={senha} onChange={(e) => setSenha(e.target.value)} placeholder="Senha" />
              <button type="submit" className="btn-primary inline-flex w-full items-center justify-center gap-2 bg-red-600 hover:bg-red-700" disabled={ocupado || !senha}>
                {ocupado && <Loader2 className="h-4 w-4 animate-spin" />} {rotuloFinal}
              </button>
            </form>
          )}
          {passo === 3 && (
            <>
              {renderResultado(resultado)}
              <button className="btn-primary w-full" onClick={() => onFechar(true)}>Concluir</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── 3. Pontos de restauração ──────────────────────────────────────────────────

function ListaPontos() {
  const qc = useQueryClient();
  const { data = [], isLoading } = useQuery({
    queryKey: ["rem-pontos"], queryFn: () => api.get("/remanejamento/pontos").then((r) => r.data as Ponto[]),
  });
  const [previaDe, setPreviaDe] = useState<Ponto | null>(null);
  if (isLoading) return <div className="card p-6 text-sm text-gray-500"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Carregando…</div>;
  return (
    <div className="space-y-3">
      <p className="text-xs text-gray-500">Os pontos ficam gravados no banco de dados e não podem ser editados nem excluídos. Restaurar cria antes um novo ponto do estado atual, para que a restauração também possa ser desfeita.</p>
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs text-gray-500"><tr>
            <th className="px-4 py-2">Ponto</th><th className="px-4 py-2">Origem</th><th className="px-4 py-2">Criado</th>
            <th className="px-4 py-2">Registros</th><th className="px-4 py-2">Situação</th><th className="px-4 py-2" />
          </tr></thead>
          <tbody className="divide-y">
            {data.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-gray-400">Nenhum ponto de restauração.</td></tr>}
            {data.map((p) => (
              <tr key={p.id}>
                <td className="px-4 py-2"><b>{p.codigo}</b>{!p.integro && <span className="ml-1 text-[11px] text-red-700">checksum inválido</span>}
                  <span className="block text-[11px] text-gray-500">{p.descricao}</span></td>
                <td className="px-4 py-2 text-xs">{p.tipo === "remanejamento" ? `Remanejamento ${p.proposta ?? ""}` : `Antes de restauração · ${p.proposta ?? ""}`}</td>
                <td className="px-4 py-2 text-xs">{fmtDataHora(p.criado_em)}<br /><span className="text-gray-500">{p.criado_por}</span></td>
                <td className="px-4 py-2 text-xs tabular-nums">{p.registros}</td>
                <td className="px-4 py-2 text-xs">
                  {p.situacao === "disponivel" ? "Disponível" : p.situacao === "utilizado" ? `Restaurado em ${fmtDataHora(p.restaurado_em)} por ${p.restaurado_por ?? "—"}` : p.situacao}
                </td>
                <td className="px-4 py-2 text-right">
                  {p.situacao === "disponivel" && (
                    <button className="btn-secondary inline-flex items-center gap-1 text-xs" onClick={() => setPreviaDe(p)}>
                      <RotateCcw className="h-3.5 w-3.5" /> Restaurar planejamento anterior
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {previaDe && <PreviaRestauracao ponto={previaDe} onFechar={() => { setPreviaDe(null); qc.invalidateQueries({ queryKey: ["rem-pontos"] }); qc.invalidateQueries({ queryKey: ["rem-propostas"] }); }} />}
    </div>
  );
}

function PreviaRestauracao({ ponto, onFechar }: { ponto: Ponto; onFechar: () => void }) {
  const qc = useQueryClient();
  const { data: prev, isLoading } = useQuery({
    queryKey: ["rem-previa", ponto.id], gcTime: 0,
    queryFn: () => api.get(`/remanejamento/pontos/${ponto.id}/previa`).then((r) => r.data),
  });
  const [confirmar, setConfirmar] = useState(false);
  if (confirmar && prev) {
    return (
      <ConfirmacaoDupla
        titulo={`Restaurar planejamento — ${ponto.codigo}`}
        aviso="As aulas listadas voltam ao estado anterior. Antes disso, o sistema grava um novo ponto com o estado atual (para desfazer esta restauração, se necessário)."
        resumo={[`${prev.resumo.aulas} aula(s)`, `Turmas: ${prev.resumo.turmas.join(", ")}`, `Docentes envolvidos: ${prev.resumo.docentes.join(", ")}`]}
        rotuloFinal="Confirmar e restaurar"
        etapa1={(senha) => api.post(`/remanejamento/pontos/${ponto.id}/confirmacao/etapa1`, { senha, hash: prev.hash }).then((r) => r.data)}
        etapa2={(token, senha) => api.post(`/remanejamento/pontos/${ponto.id}/confirmacao/etapa2`, { token, senha }).then((r) => r.data)}
        executar={(token) => api.post(`/remanejamento/pontos/${ponto.id}/restaurar`, { token }, { timeout: 300_000 }).then((r) => r.data)}
        renderResultado={(res) => (
          <div className="space-y-1 text-sm">
            <p className="flex items-center gap-2 font-semibold text-emerald-800"><CheckCircle2 className="h-5 w-5" /> Planejamento restaurado</p>
            <p>{res.aulas_restauradas} aula(s) voltaram ao estado anterior. Novo ponto do estado substituído: <b>{res.novo_ponto?.codigo}</b>.</p>
          </div>
        )}
        onFechar={(ok) => { if (ok) { qc.invalidateQueries({ queryKey: ["cronograma"] }); } onFechar(); }}
      />
    );
  }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b px-5 py-3">
          <p className="font-semibold text-gray-900">O que será recuperado — {ponto.codigo}</p>
          <button onClick={onFechar} className="text-gray-400 hover:text-gray-700"><X className="h-5 w-5" /></button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-5 text-sm">
          {isLoading || !prev ? <p className="text-gray-500"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Verificando conflitos…</p> : (
            <>
              <p className="text-xs text-gray-600">{ponto.descricao} · criado em {fmtDataHora(ponto.criado_em)} por {ponto.criado_por ?? "—"}</p>
              {prev.pode_restaurar
                ? <p className="rounded border border-emerald-200 bg-emerald-50 p-2 text-xs text-emerald-900">Nenhuma alteração posterior encontrada nas {prev.resumo?.aulas} aula(s) envolvidas. Dados sem relação com o remanejamento não são tocados.</p>
                : <p className="rounded border border-red-200 bg-red-50 p-2 text-xs text-red-900">{prev.motivo}</p>}
              {prev.conflitos?.length > 0 && (
                <div>
                  <p className="mb-1 text-xs font-semibold text-red-800">Conflitos ({prev.conflitos.length}) — precisam ser resolvidos antes</p>
                  <ul className="space-y-0.5 text-xs text-red-800">{prev.conflitos.slice(0, 50).map((c: any) => (
                    <li key={c.aula_id}>{fmtData(c.data)} · {c.turma} · {c.uc_atual}: {c.motivo}</li>
                  ))}</ul>
                </div>
              )}
              {prev.registros?.length > 0 && (
                <table className="w-full text-xs">
                  <thead className="bg-gray-50 text-left text-gray-500"><tr><th className="px-2 py-1">Data</th><th className="px-2 py-1">Turma</th><th className="px-2 py-1">UC atual → restaurada</th><th className="px-2 py-1">Docente atual → restaurado</th></tr></thead>
                  <tbody className="divide-y">{prev.registros.map((r: any) => (
                    <tr key={r.aula_id}><td className="px-2 py-1">{fmtData(r.data)}</td><td className="px-2 py-1">{r.turma}</td>
                      <td className="px-2 py-1">{r.uc_atual}{r.uc_atual !== r.uc_restaurada && <> → <b>{r.uc_restaurada}</b></>}</td>
                      <td className="px-2 py-1">{r.docente_atual ?? "—"}{r.docente_atual !== r.docente_restaurado && <> → <b>{r.docente_restaurado ?? "—"}</b></>}</td></tr>
                  ))}</tbody>
                </table>
              )}
            </>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t px-5 py-3">
          <button className="btn-secondary" onClick={onFechar}>Cancelar</button>
          <button className="btn-primary inline-flex items-center gap-1" disabled={!prev?.pode_restaurar} onClick={() => setConfirmar(true)}>
            <KeyRound className="h-4 w-4" /> Prosseguir com a restauração
          </button>
        </div>
      </div>
    </div>
  );
}
