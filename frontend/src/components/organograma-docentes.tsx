"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Plus, Search, X, Pencil, Trash2, Users, Loader2, GripVertical, Building2, UserCheck, GraduationCap,
} from "lucide-react";
import {
  organogramaApi, type Organograma, type OrgCoordenacao, type OrgDocente, type CoordenacaoPayload,
} from "@/lib/api";
import { cn } from "@/lib/utils";

const TIPO_LABEL: Record<OrgCoordenacao["tipo"], string> = {
  coordenador: "Coordenação",
  instrutor_orientador: "Instrutor Orientador",
};
const TIPO_COR: Record<OrgCoordenacao["tipo"], { borda: string; topo: string; badge: string }> = {
  coordenador: { borda: "border-blue-200", topo: "bg-blue-50", badge: "bg-blue-100 text-blue-700" },
  instrutor_orientador: { borda: "border-violet-200", topo: "bg-violet-50", badge: "bg-violet-100 text-violet-700" },
};
const SEM = "sem";

function iniciais(nome: string) {
  return nome.trim().split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
}
function normalizar(s: string) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}
function erroMsg(e: any) {
  const d = e?.response?.data?.detail;
  return typeof d === "string" ? d : "Não foi possível salvar";
}

function Avatar({ nome, foto, tamanho = "h-7 w-7 text-[10px]" }: { nome: string; foto?: string | null; tamanho?: string }) {
  if (foto) return <img src={foto} alt="" className={cn("rounded-full object-cover shrink-0", tamanho)} />;
  return (
    <span className={cn("rounded-full bg-gray-200 text-gray-600 font-semibold flex items-center justify-center shrink-0", tamanho)}>
      {iniciais(nome)}
    </span>
  );
}

export function OrganogramaDocentes() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["organograma"], queryFn: organogramaApi.obter });
  const [busca, setBusca] = useState("");
  const [filtroArea, setFiltroArea] = useState("");
  const [selecionados, setSelecionados] = useState<Set<number>>(new Set());
  const [destinoLote, setDestinoLote] = useState("");
  const [sobre, setSobre] = useState<string | null>(null); // alvo do arraste
  const [modal, setModal] = useState<null | "nova" | OrgCoordenacao>(null);

  const podeEditar = !!data?.pode_editar;

  const todos = useMemo<OrgDocente[]>(() => {
    if (!data) return [];
    return [...data.sem_coordenacao, ...data.coordenacoes.flatMap((c) => c.docentes)]
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  }, [data]);
  const areas = useMemo(
    () => Array.from(new Set(todos.map((d) => d.area).filter(Boolean) as string[])).sort(),
    [todos],
  );
  const passa = (d: OrgDocente) =>
    (!busca || normalizar(d.nome).includes(normalizar(busca))) &&
    (!filtroArea || (filtroArea === "__sem__" ? !d.area : d.area === filtroArea));

  const vincular = useMutation({
    mutationFn: ({ ids, coord }: { ids: number[]; coord: number | null }) => organogramaApi.vincular(ids, coord),
    onMutate: async ({ ids, coord }) => {
      await qc.cancelQueries({ queryKey: ["organograma"] });
      const anterior = qc.getQueryData<Organograma>(["organograma"]);
      if (anterior) {
        const mover = new Set(ids);
        const movidos = todos.filter((d) => mover.has(d.id)).map((d) => ({ ...d, coordenacao_id: coord }));
        const ordenar = (l: OrgDocente[]) => l.sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
        qc.setQueryData<Organograma>(["organograma"], {
          ...anterior,
          sem_coordenacao: ordenar([
            ...anterior.sem_coordenacao.filter((d) => !mover.has(d.id)),
            ...(coord === null ? movidos : []),
          ]),
          coordenacoes: anterior.coordenacoes.map((c) => ({
            ...c,
            docentes: ordenar([
              ...c.docentes.filter((d) => !mover.has(d.id)),
              ...(coord === c.id ? movidos : []),
            ]),
          })),
        });
      }
      return { anterior };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.anterior) qc.setQueryData(["organograma"], ctx.anterior);
      toast.error(erroMsg(e));
    },
    onSuccess: () => setSelecionados(new Set()),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["organograma"] });
      qc.invalidateQueries({ queryKey: ["professores"] });
      qc.invalidateQueries({ queryKey: ["regencias-pagina"] });
    },
  });

  function soltar(alvo: string, e: React.DragEvent) {
    e.preventDefault();
    setSobre(null);
    if (!podeEditar) return;
    let ids: number[] = [];
    try { ids = JSON.parse(e.dataTransfer.getData("text/plain")); } catch { return; }
    const coord = alvo === SEM ? null : Number(alvo);
    const efetivos = ids.filter((id) => (todos.find((d) => d.id === id)?.coordenacao_id ?? null) !== coord);
    if (efetivos.length) vincular.mutate({ ids: efetivos, coord });
  }
  function iniciarArraste(d: OrgDocente, e: React.DragEvent) {
    const ids = selecionados.has(d.id) && selecionados.size > 1 ? Array.from(selecionados) : [d.id];
    e.dataTransfer.setData("text/plain", JSON.stringify(ids));
    e.dataTransfer.effectAllowed = "move";
  }
  const alvoProps = (alvo: string) =>
    podeEditar
      ? {
          onDragOver: (e: React.DragEvent) => { e.preventDefault(); if (sobre !== alvo) setSobre(alvo); },
          onDragLeave: (e: React.DragEvent) => {
            if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setSobre(null);
          },
          onDrop: (e: React.DragEvent) => soltar(alvo, e),
        }
      : {};

  function alternar(id: number) {
    setSelecionados((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  }

  if (isLoading || !data) {
    return <div className="flex items-center justify-center py-20 text-gray-400"><Loader2 className="h-5 w-5 animate-spin" /></div>;
  }

  const semFiltrado = data.sem_coordenacao.filter(passa);
  const totalVinculados = data.coordenacoes.reduce((s, c) => s + c.docentes.length, 0);

  return (
    <div className="space-y-4">
      {/* Barra superior */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar docente..." className="input pl-9 text-sm" />
        </div>
        {areas.length > 0 && (
          <select value={filtroArea} onChange={(e) => setFiltroArea(e.target.value)}
            className={cn("input text-sm py-1.5 w-auto", filtroArea && "border-indigo-400 bg-indigo-50 text-indigo-800")}>
            <option value="">Todas as áreas</option>
            {areas.map((a) => <option key={a} value={a}>{a}</option>)}
            <option value="__sem__">Sem área</option>
          </select>
        )}
        <span className="text-xs text-gray-500">
          {data.coordenacoes.length} coordenaç{data.coordenacoes.length === 1 ? "ão" : "ões"} · {totalVinculados} vinculado(s) · {data.sem_coordenacao.length} sem coordenação
        </span>
        <div className="flex-1" />
        {podeEditar && (
          <button onClick={() => setModal("nova")} className="btn-primary flex items-center gap-2 text-sm">
            <Plus className="h-4 w-4" /> Nova coordenação
          </button>
        )}
      </div>
      {podeEditar && (
        <p className="text-xs text-gray-500">
          Arraste o docente para a coordenação. Para mover vários, marque-os e arraste um deles, ou use “Vincular selecionados”.
        </p>
      )}

      <div className="flex flex-col lg:flex-row gap-4 items-start">
        {/* Sem coordenação */}
        <aside
          {...alvoProps(SEM)}
          className={cn("w-full lg:w-72 shrink-0 rounded-xl border bg-white lg:sticky lg:top-4 transition-colors",
            sobre === SEM ? "border-amber-400 ring-2 ring-amber-200" : "border-gray-200")}
        >
          <div className="px-3 py-2.5 border-b border-gray-100 flex items-center gap-2">
            <Users className="h-4 w-4 text-amber-600" />
            <span className="text-sm font-semibold text-gray-800">Sem coordenação</span>
            <span className="ml-auto text-xs rounded-full bg-amber-100 text-amber-700 px-2 py-0.5">{data.sem_coordenacao.length}</span>
          </div>
          {podeEditar && selecionados.size > 0 && (
            <div className="px-3 py-2 border-b border-gray-100 bg-gray-50 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-gray-600">
                <span>{selecionados.size} selecionado(s)</span>
                <button onClick={() => setSelecionados(new Set())} className="text-gray-400 hover:text-gray-700">limpar</button>
              </div>
              <div className="flex gap-1.5">
                <select value={destinoLote} onChange={(e) => setDestinoLote(e.target.value)} className="input text-xs py-1 flex-1">
                  <option value="">Vincular a…</option>
                  {data.coordenacoes.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                  <option value={SEM}>— Remover da coordenação</option>
                </select>
                <button
                  disabled={!destinoLote || vincular.isPending}
                  onClick={() => {
                    vincular.mutate({ ids: Array.from(selecionados), coord: destinoLote === SEM ? null : Number(destinoLote) });
                    setDestinoLote("");
                  }}
                  className="btn-primary text-xs px-2.5 py-1 disabled:opacity-50"
                >OK</button>
              </div>
            </div>
          )}
          <ul className="max-h-[65vh] overflow-y-auto p-2 space-y-1">
            {semFiltrado.length === 0 && (
              <li className="text-xs text-gray-400 text-center py-6">
                {data.sem_coordenacao.length === 0 ? "Todos os docentes estão vinculados." : "Nenhum docente encontrado."}
              </li>
            )}
            {semFiltrado.map((d) => (
              <DocenteChip key={d.id} d={d} podeEditar={podeEditar} selecionado={selecionados.has(d.id)}
                onSelecionar={() => alternar(d.id)} onArrastar={(e) => iniciarArraste(d, e)} />
            ))}
          </ul>
        </aside>

        {/* Organograma */}
        <div className="flex-1 min-w-0 w-full">
          <div className="flex flex-col items-center">
            <div className="rounded-xl border border-gray-300 bg-gray-800 text-white px-5 py-2.5 flex items-center gap-2 shadow-sm">
              <Building2 className="h-4 w-4" />
              <span className="text-sm font-semibold">Corpo docente</span>
              <span className="text-xs text-gray-300">· {todos.length} docentes</span>
            </div>
            {data.coordenacoes.length > 0 && <div className="w-px h-5 bg-gray-300" />}
          </div>

          {data.coordenacoes.length === 0 ? (
            <div className="mt-6 rounded-xl border-2 border-dashed border-gray-200 py-12 text-center text-sm text-gray-500">
              Nenhuma coordenação cadastrada.
              {podeEditar && (
                <div className="mt-3">
                  <button onClick={() => setModal("nova")} className="btn-primary inline-flex items-center gap-2 text-sm">
                    <Plus className="h-4 w-4" /> Criar a primeira
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="border-t border-gray-300 pt-5 grid gap-4 grid-cols-1 md:grid-cols-2 2xl:grid-cols-3">
              {data.coordenacoes.map((c) => {
                const cor = TIPO_COR[c.tipo] ?? TIPO_COR.coordenador;
                const visiveis = c.docentes.filter(passa);
                const horas = c.docentes.reduce((s, d) => s + (d.horas_contratadas || 0), 0);
                const alvo = String(c.id);
                return (
                  <section key={c.id} {...alvoProps(alvo)}
                    className={cn("relative rounded-xl border bg-white transition-all", cor.borda,
                      sobre === alvo && "ring-2 ring-blue-300 border-blue-400 shadow-md")}>
                    <span className="absolute -top-5 left-1/2 w-px h-5 bg-gray-300" aria-hidden />
                    <header className={cn("rounded-t-xl px-3 py-2.5 border-b", cor.topo, cor.borda)}>
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <span className={cn("inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide rounded px-1.5 py-0.5", cor.badge)}>
                            {c.tipo === "instrutor_orientador" ? <GraduationCap className="h-3 w-3" /> : <UserCheck className="h-3 w-3" />}
                            {TIPO_LABEL[c.tipo] ?? c.tipo}
                          </span>
                          <h3 className="mt-1 text-sm font-semibold text-gray-900 truncate" title={c.nome}>{c.nome}</h3>
                          {c.area && <p className="text-[11px] text-gray-500">Área: {c.area}</p>}
                        </div>
                        {podeEditar && (
                          <button onClick={() => setModal(c)} className="p-1 rounded text-gray-400 hover:text-gray-700 hover:bg-white" title="Editar coordenação">
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        {c.responsavel ? (
                          <>
                            <Avatar nome={c.responsavel.nome} foto={c.responsavel.foto} />
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-gray-800 truncate">{c.responsavel.nome}</p>
                              <p className="text-[10px] text-gray-500">Responsável{!c.responsavel.ativo && " · inativo"}</p>
                            </div>
                          </>
                        ) : (
                          <p className="text-xs text-gray-400 italic">Sem responsável definido</p>
                        )}
                      </div>
                    </header>
                    <div className="px-3 py-1.5 text-[11px] text-gray-500 flex justify-between border-b border-gray-50">
                      <span>{c.docentes.length} docente(s)</span>
                      <span>{horas.toLocaleString("pt-BR")} h/sem contratadas</span>
                    </div>
                    <ul className="p-2 space-y-1 max-h-80 overflow-y-auto min-h-[56px]">
                      {c.docentes.length === 0 && (
                        <li className="text-xs text-gray-400 text-center py-4 border border-dashed border-gray-200 rounded-lg">
                          {podeEditar ? "Arraste docentes para cá" : "Nenhum docente vinculado"}
                        </li>
                      )}
                      {c.docentes.length > 0 && visiveis.length === 0 && (
                        <li className="text-xs text-gray-400 text-center py-3">Nenhum docente no filtro.</li>
                      )}
                      {visiveis.map((d) => (
                        <DocenteChip key={d.id} d={d} podeEditar={podeEditar} selecionado={selecionados.has(d.id)}
                          onSelecionar={() => alternar(d.id)} onArrastar={(e) => iniciarArraste(d, e)}
                          onRemover={() => vincular.mutate({ ids: [d.id], coord: null })} />
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {modal && (
        <ModalCoordenacao
          coord={modal === "nova" ? null : modal}
          docentes={todos}
          areas={areas}
          onFechar={() => setModal(null)}
        />
      )}
    </div>
  );
}

function DocenteChip({
  d, podeEditar, selecionado, onSelecionar, onArrastar, onRemover,
}: {
  d: OrgDocente; podeEditar: boolean; selecionado: boolean;
  onSelecionar: () => void; onArrastar: (e: React.DragEvent) => void; onRemover?: () => void;
}) {
  return (
    <li
      draggable={podeEditar}
      onDragStart={onArrastar}
      className={cn("group flex items-center gap-2 rounded-lg border px-2 py-1.5 bg-white text-sm",
        podeEditar && "cursor-grab active:cursor-grabbing hover:border-gray-300",
        selecionado ? "border-blue-400 bg-blue-50" : "border-gray-100")}
    >
      {podeEditar && (
        <>
          <GripVertical className="h-3.5 w-3.5 text-gray-300 shrink-0" />
          <input type="checkbox" checked={selecionado} onChange={onSelecionar}
            className="rounded border-gray-300 text-blue-600 h-3.5 w-3.5 shrink-0" aria-label={`Selecionar ${d.nome}`} />
        </>
      )}
      <Avatar nome={d.nome} foto={d.foto} tamanho="h-6 w-6 text-[9px]" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-gray-800 truncate" title={d.nome}>{d.nome}</p>
        <p className="text-[10px] text-gray-400 truncate">
          {d.tipo}{d.horas_contratadas ? ` · ${d.horas_contratadas}h` : ""}{d.area ? ` · ${d.area}` : ""}
        </p>
      </div>
      {podeEditar && onRemover && (
        <button onClick={onRemover} title="Remover da coordenação"
          className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-gray-400 hover:text-red-600 hover:bg-red-50">
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </li>
  );
}

function ModalCoordenacao({
  coord, docentes, areas, onFechar,
}: { coord: OrgCoordenacao | null; docentes: OrgDocente[]; areas: string[]; onFechar: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<CoordenacaoPayload>({
    nome: coord?.nome ?? "",
    tipo: coord?.tipo ?? "coordenador",
    responsavel_id: coord?.responsavel?.id ?? null,
    area: coord?.area ?? "",
    ordem: coord?.ordem ?? 0,
  });
  const [confirmarExclusao, setConfirmarExclusao] = useState(false);
  const coordenadores = docentes.filter((d) => d.coordenador);
  const outros = docentes.filter((d) => !d.coordenador);
  const respInativo = coord?.responsavel && !docentes.some((d) => d.id === coord.responsavel!.id) ? coord.responsavel : null;

  const atualizar = () => {
    qc.invalidateQueries({ queryKey: ["organograma"] });
  };
  const salvar = useMutation({
    mutationFn: () => {
      const payload = { ...form, nome: form.nome.trim(), area: form.area?.trim() || null };
      return coord ? organogramaApi.atualizar(coord.id, payload) : organogramaApi.criar(payload);
    },
    onSuccess: () => { toast.success(coord ? "Coordenação atualizada" : "Coordenação criada"); atualizar(); onFechar(); },
    onError: (e) => toast.error(erroMsg(e)),
  });
  const excluir = useMutation({
    mutationFn: () => organogramaApi.excluir(coord!.id),
    onSuccess: () => {
      toast.success("Coordenação excluída; os docentes voltaram para “Sem coordenação”");
      atualizar();
      qc.invalidateQueries({ queryKey: ["professores"] });
      qc.invalidateQueries({ queryKey: ["regencias-pagina"] });
      onFechar();
    },
    onError: (e) => toast.error(erroMsg(e)),
  });

  return (
    <>
      <div className="fixed inset-0 bg-black/40 z-[60]" onClick={onFechar} />
      <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 pointer-events-none">
        <form
          onSubmit={(e) => { e.preventDefault(); if (form.nome.trim()) salvar.mutate(); }}
          className="pointer-events-auto w-full max-w-md rounded-xl bg-white shadow-xl"
        >
          <div className="flex items-center justify-between px-5 py-3 border-b">
            <h2 className="text-base font-semibold text-gray-900">{coord ? "Editar coordenação" : "Nova coordenação"}</h2>
            <button type="button" onClick={onFechar} className="p-1 rounded text-gray-400 hover:text-gray-700"><X className="h-4 w-4" /></button>
          </div>
          <div className="px-5 py-4 space-y-4">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Tipo</label>
              <div className="grid grid-cols-2 gap-2">
                {(["coordenador", "instrutor_orientador"] as const).map((t) => (
                  <button key={t} type="button" onClick={() => setForm({ ...form, tipo: t })}
                    className={cn("rounded-lg border px-3 py-2 text-sm text-left",
                      form.tipo === t ? "border-blue-500 bg-blue-50 text-blue-800" : "border-gray-200 text-gray-600 hover:border-gray-300")}>
                    {TIPO_LABEL[t]}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Nome da coordenação / área *</label>
              <input autoFocus value={form.nome} onChange={(e) => setForm({ ...form, nome: e.target.value })}
                placeholder="Ex.: Coordenação de Mecânica" className="input text-sm" maxLength={200} />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">
                {form.tipo === "instrutor_orientador" ? "Instrutor orientador" : "Coordenador"} responsável
              </label>
              <select value={form.responsavel_id ?? ""} className="input text-sm"
                onChange={(e) => setForm({ ...form, responsavel_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">— Sem responsável —</option>
                {respInativo && <option value={respInativo.id}>{respInativo.nome} (inativo)</option>}
                {coordenadores.length > 0 && (
                  <optgroup label="Marcados como coordenador">
                    {coordenadores.map((d) => <option key={d.id} value={d.id}>{d.nome}</option>)}
                  </optgroup>
                )}
                <optgroup label="Demais professores">
                  {outros.map((d) => <option key={d.id} value={d.id}>{d.nome}</option>)}
                </optgroup>
              </select>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="block text-xs font-medium text-gray-600 mb-1">Área (opcional)</label>
                <input list="org-areas" value={form.area ?? ""} onChange={(e) => setForm({ ...form, area: e.target.value })}
                  className="input text-sm" placeholder="Ex.: Mecânica" />
                <datalist id="org-areas">{areas.map((a) => <option key={a} value={a} />)}</datalist>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Ordem</label>
                <input type="number" value={form.ordem ?? 0} onChange={(e) => setForm({ ...form, ordem: Number(e.target.value) || 0 })}
                  className="input text-sm" />
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-xl">
            {coord && (
              confirmarExclusao ? (
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-red-700">Excluir? {coord.docentes.length} docente(s) ficarão sem coordenação.</span>
                  <button type="button" onClick={() => excluir.mutate()} disabled={excluir.isPending}
                    className="rounded bg-red-600 text-white px-2 py-1 hover:bg-red-700 disabled:opacity-50">Sim</button>
                  <button type="button" onClick={() => setConfirmarExclusao(false)} className="text-gray-500">Não</button>
                </div>
              ) : (
                <button type="button" onClick={() => setConfirmarExclusao(true)}
                  className="flex items-center gap-1 text-xs text-red-600 hover:text-red-700">
                  <Trash2 className="h-3.5 w-3.5" /> Excluir
                </button>
              )
            )}
            <div className="flex-1" />
            <button type="button" onClick={onFechar} className="btn-secondary text-sm">Cancelar</button>
            <button type="submit" disabled={!form.nome.trim() || salvar.isPending} className="btn-primary text-sm disabled:opacity-50 flex items-center gap-1.5">
              {salvar.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Salvar
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
