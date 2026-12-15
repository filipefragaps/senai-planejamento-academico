"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, aulasApi, professoresApi, planejamentoApi, cursosApi, ambientesApi, eventosApi } from "@/lib/api";
import { Hash } from "lucide-react";
import { toast } from "sonner";
import { X, Save, Loader2, Lock, RefreshCw, UserCheck, Calendar, CalendarClock, ChevronDown, ChevronRight, BookOpen, Link2, Unlink } from "lucide-react";
import type { AulaRow } from "@/components/cronograma-table";
import type { EscopoVinculo, PreviaDesvinculo, PreviaVinculo, VincularBody } from "@/lib/api";

const br = (iso?: string | null) => (iso ? iso.split("-").reverse().join("/") : "—");
const ESCOPOS: { v: EscopoVinculo; label: string }[] = [
  { v: "aula", label: "Esta aula" }, { v: "uc", label: "Esta UC" }, { v: "modulo", label: "Este módulo" }, { v: "evento", label: "Evento inteiro" },
];

function EscopoPicker({ valor, onChange, aPartir, onAPartir, data }: {
  valor: EscopoVinculo; onChange: (v: EscopoVinculo) => void; aPartir: boolean; onAPartir: (v: boolean) => void; data?: string | null;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-[10px] text-gray-400 uppercase tracking-wide font-semibold">Abrangência</p>
      <div className="grid grid-cols-4 gap-1">
        {ESCOPOS.map((e) => (
          <button key={e.v} type="button" onClick={() => onChange(e.v)}
            className={`rounded border px-1 py-1 text-[11px] font-medium ${valor === e.v ? "border-blue-500 bg-blue-50 text-blue-700" : "border-gray-200 bg-white text-gray-600 hover:border-gray-300"}`}>
            {e.label}
          </button>
        ))}
      </div>
      {valor !== "aula" && (
        <label className="flex items-center gap-1.5 text-xs text-gray-600">
          <input type="checkbox" checked={aPartir} onChange={(e) => onAPartir(e.target.checked)} />
          Só a partir desta aula{data ? ` (${br(data)})` : ""} — o que vem antes não é alterado
        </label>
      )}
    </div>
  );
}

const STATUS_OPTIONS = ["Agendada", "Realizada", "Cancelada", "Substituída", "Remarcada"];

function extractErrorMsg(err: any, fallback = "Erro desconhecido"): string {
  const detail = err?.response?.data?.detail;
  if (!detail) return fallback;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((d: any) => d.msg || d.message || "campo inválido").join("; ");
  return fallback;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1">{label}</p>
      {children}
    </div>
  );
}

interface Props {
  aula: AulaRow | null;
  eventoId?: number;
  onClose: () => void;
  onSaved?: () => void;
  /** Abre o "Alterar início" a partir desta aula (ela e tudo o que vem depois no evento) */
  onDeslocarAPartir?: (aula: AulaRow) => void;
}

export function AulaEditDrawer({ aula, eventoId, onClose, onSaved, onDeslocarAPartir }: Props) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    professor_id: "" as string | number,
    professor2_id: "" as string | number,
    ambiente: "",
    ambiente2: "",
    subturma: "",
    status: "Agendada",
    observacoes: "",
    motivo: "",
    horario_inicio: "",
    horario_fim: "",
  });
  const [replanejáFuturas, setReplanejáFuturas] = useState(false);

  // Troca de componente curricular (UC)
  const [secaoTrocaUC, setSecaoTrocaUC] = useState(false);
  const [ucTroca, setUcTroca] = useState<string>("");
  const [profTroca, setProfTroca] = useState<string>("");
  const [trocaReplanejáFuturas, setTrocaReplanejáFuturas] = useState(false);
  // Correção manual de curso do evento
  const [cursoManualId, setCursoManualId] = useState<string>("");
  const [cursoBusca, setCursoBusca] = useState<string>("");

  // Remanejo
  const [secaoRemanejo, setSecaoRemanejo] = useState(false);
  const [tipoRemanejo, setTipoRemanejo] = useState<"substituicao" | "remarcacao">("substituicao");
  const [profSubstituto, setProfSubstituto] = useState<string>("");
  const [novaData, setNovaData] = useState<string>("");

  // Numeração de aula EaD
  const [secaoNumeracao, setSecaoNumeracao] = useState(false);
  const [numeroAulaInput, setNumeroAulaInput] = useState<string>("");

  // Vincular eventos
  const [secaoVincular, setSecaoVincular] = useState(false);
  const [eventoVincularId, setEventoVincularId] = useState<string>("");
  const [ucVincularId, setUcVincularId] = useState<string>("");
  const [eventoVincularBusca, setEventoVincularBusca] = useState<string>("");
  const [eventoVincularOpen, setEventoVincularOpen] = useState(false);
  const eventoVincularRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (eventoVincularRef.current && !eventoVincularRef.current.contains(e.target as Node)) {
        setEventoVincularOpen(false);
      }
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  useEffect(() => {
    if (aula) {
      setForm({
        professor_id: aula.professor_id ?? "",
        professor2_id: (aula as any).professor2_id ?? "",
        ambiente: aula.ambiente ?? "",
        ambiente2: (aula as any).ambiente2 ?? "",
        subturma: aula.subturma ?? "",
        status: aula.status,
        observacoes: aula.observacoes ?? "",
        motivo: "",
        horario_inicio: (aula.horario_inicio ?? "").slice(0, 5),
        horario_fim: (aula.horario_fim ?? "").slice(0, 5),
      });
    }
  }, [aula?.id]);

  const remanejo = useMutation({
    mutationFn: () => {
      if (!aula) throw new Error("Sem aula");
      if (tipoRemanejo === "substituicao") {
        if (!profSubstituto) throw new Error("Selecione um professor substituto");
        return planejamentoApi.remanejo(aula.id, { tipo: "substituicao", professor_id: Number(profSubstituto) });
      } else {
        if (!novaData) throw new Error("Selecione a nova data");
        return planejamentoApi.remanejo(aula.id, { tipo: "remarcacao", nova_data: novaData });
      }
    },
    onSuccess: (res) => {
      if (res.tipo === "substituicao") {
        toast.success(`Professor substituído: ${res.professor}`);
      } else {
        toast.success(`Aula remarcada para ${res.nova_data?.split("-").reverse().join("/")}. Cronograma atualizado.`);
      }
      qc.invalidateQueries({ queryKey: ["cronograma"] });
      qc.invalidateQueries({ queryKey: ["aulas"] });
      onSaved?.();
      onClose();
    },
    onError: (err: any) => {
      toast.error(extractErrorMsg(err, "Erro no remanejo"));
    },
  });

  // UCs do evento para troca de componente
  const { data: ucsEvento = [] } = useQuery({
    queryKey: ["ucs-evento-troca", aula?.evento_id],
    queryFn: () => planejamentoApi.ucs(aula!.evento_id, undefined, true),
    enabled: !!aula && secaoTrocaUC,
  });

  // Todos os cursos para seleção manual quando evento não tem curso vinculado
  const { data: todosCursos = [] } = useQuery({
    queryKey: ["todos-cursos-ativos"],
    queryFn: () => cursosApi.listar(true),
    enabled: !!aula && secaoTrocaUC && (ucsEvento as any[]).length === 0,
    staleTime: 300_000,
  });

  // UCs do curso selecionado manualmente
  const { data: ucsCursoManual = [] } = useQuery({
    queryKey: ["ucs-curso-manual", cursoManualId],
    queryFn: () =>
      api.get(`/cursos/${cursoManualId}/ucs`).then((r: any) => r.data),
    enabled: !!cursoManualId,
  });

  const corrigirCursoMutation = useMutation({
    mutationFn: () => {
      if (!aula || !cursoManualId) throw new Error("Selecione um curso");
      return planejamentoApi.corrigirCursoEvento(aula.evento_id, Number(cursoManualId));
    },
    onSuccess: (data: any) => {
      toast.success(`Curso "${data.curso_nome}" vinculado ao evento. Agora selecione a UC.`);
      qc.invalidateQueries({ queryKey: ["ucs-evento-troca", aula?.evento_id] });
    },
    onError: (err: any) => toast.error(extractErrorMsg(err, "Erro ao corrigir curso")),
  });

  const trocaUcMutation = useMutation({
    mutationFn: () => {
      if (!aula) throw new Error("Sem aula");
      if (!ucTroca) throw new Error("Selecione uma UC");
      const alteracoes: Record<string, unknown> = {
        unidade_curricular_id: Number(ucTroca),
      };
      if (profTroca) alteracoes.professor_id = Number(profTroca);
      return aulasApi.alterar(aula.id, {
        alteracoes,
        replaneja_futuras: trocaReplanejáFuturas,
        motivo: trocaReplanejáFuturas
          ? "Troca de componente curricular — propagada para aulas futuras"
          : "Troca pontual de componente curricular",
      });
    },
    onSuccess: () => {
      toast.success("Componente curricular trocado nesta aula.");
      qc.invalidateQueries({ queryKey: ["cronograma"] });
      qc.invalidateQueries({ queryKey: ["aulas"] });
      onSaved?.();
      onClose();
    },
    onError: (err: any) => {
      toast.error(extractErrorMsg(err, "Erro ao trocar componente"));
    },
  });

  // Lista de professores candidatos para esta aula
  const { data: candidatos = [] } = useQuery({
    queryKey: ["candidatos-aula", aula?.evento_id, aula?.unidade_curricular_id],
    queryFn: () =>
      aula?.evento_id && aula?.unidade_curricular_id
        ? planejamentoApi.candidatos(aula.evento_id, aula.unidade_curricular_id)
        : Promise.resolve([]),
    enabled: !!aula,
  });

  // Lista geral de professores como fallback
  const { data: todosProfessores = [] } = useQuery({
    queryKey: ["professores-ativos"],
    queryFn: () => professoresApi.listar({ ativo: true }),
    enabled: !!aula,
  });

  // Ambientes disponíveis para seleção
  const { data: ambientes = [] } = useQuery({
    queryKey: ["ambientes-ativos"],
    queryFn: () => ambientesApi.listar({ ativo: true }),
    staleTime: 60_000,
  });

  // Eventos para vincular
  const { data: todosEventos = [] } = useQuery({
    queryKey: ["todos-eventos-vincular"],
    queryFn: () => eventosApi.listar(),
    enabled: !!aula && secaoVincular,
    staleTime: 300_000,
  });

  // UCs do evento alvo para vincular
  const { data: ucsEventoAlvo = [] } = useQuery({
    queryKey: ["ucs-evento-alvo", eventoVincularId],
    queryFn: () => planejamentoApi.ucs(Number(eventoVincularId), undefined, true),
    enabled: !!eventoVincularId,
  });

  // Abrangência do vínculo / desvínculo
  const [escopoV, setEscopoV] = useState<EscopoVinculo>("uc");
  const [aPartirV, setAPartirV] = useState(false);
  const [criarV, setCriarV] = useState(false);
  const [previaV, setPreviaV] = useState<PreviaVinculo | null>(null);
  const [desvAberto, setDesvAberto] = useState(false);
  const [escopoD, setEscopoD] = useState<EscopoVinculo>("evento");
  const [aPartirD, setAPartirD] = useState(false);
  const [previaD, setPreviaD] = useState<PreviaDesvinculo | null>(null);
  const [apagarSel, setApagarSel] = useState<Set<number>>(new Set());
  useEffect(() => { setPreviaV(null); }, [escopoV, aPartirV, criarV, eventoVincularId, ucVincularId]);
  useEffect(() => { setPreviaD(null); }, [escopoD, aPartirD]);
  useEffect(() => { setDesvAberto(false); setPreviaV(null); setPreviaD(null); }, [aula?.id]);

  const corpoVinculo = (): VincularBody => ({
    evento_id: Number(eventoVincularId),
    uc_id: ucVincularId ? Number(ucVincularId) : null,
    escopo: escopoV, a_partir: escopoV !== "aula" && aPartirV, criar_faltantes: criarV,
  });
  const previaVincularMutation = useMutation({
    mutationFn: () => {
      if (!aula || !eventoVincularId) throw new Error("Selecione um evento");
      return planejamentoApi.vincularPrevia(aula.id, corpoVinculo());
    },
    onSuccess: setPreviaV,
    onError: (err: any) => toast.error(extractErrorMsg(err, "Erro na prévia")),
  });
  const vincularMutation = useMutation({
    mutationFn: () => {
      if (!aula || !eventoVincularId) throw new Error("Selecione um evento");
      return planejamentoApi.vincularAula(aula.id, corpoVinculo());
    },
    onSuccess: (r) => {
      toast.success(`${r.vinculadas} aula(s) vinculada(s)` + (r.criadas ? `, ${r.criadas} criada(s) no outro evento` : "")
        + (r.ignoradas ? ` · ${r.ignoradas} sem par ficaram de fora` : "") + ".");
      qc.invalidateQueries({ queryKey: ["cronograma"] });
      setEventoVincularId("");
      setUcVincularId("");
      setPreviaV(null);
      onSaved?.();
    },
    onError: (err: any) => toast.error(extractErrorMsg(err, "Erro ao vincular")),
  });

  const corpoDesv = () => ({ escopo: escopoD, a_partir: escopoD !== "aula" && aPartirD });
  const previaDesvMutation = useMutation({
    mutationFn: () => {
      if (!aula) throw new Error("Sem aula");
      return planejamentoApi.desvincularPrevia(aula.id, corpoDesv());
    },
    onSuccess: (p) => { setPreviaD(p); setApagarSel(new Set(p.criadas.filter((c) => c.marcada).map((c) => c.aula_id))); },
    onError: (err: any) => toast.error(extractErrorMsg(err, "Erro na prévia")),
  });
  const desvincularMutation = useMutation({
    mutationFn: () => {
      if (!aula) throw new Error("Sem aula");
      return planejamentoApi.desvincularLote(aula.id, { ...corpoDesv(), apagar_ids: Array.from(apagarSel) });
    },
    onSuccess: (r) => {
      toast.success(`${r.desvinculadas} aula(s) desvinculada(s)` + (r.apagadas ? `, ${r.apagadas} aula(s) criada(s) pelo vínculo apagada(s)` : "") + ".");
      qc.invalidateQueries({ queryKey: ["cronograma"] });
      setDesvAberto(false);
      setPreviaD(null);
      onSaved?.();
    },
    onError: (err: any) => toast.error(extractErrorMsg(err, "Erro ao desvincular")),
  });

  const numerarMutation = useMutation({
    mutationFn: () => {
      if (!aula) throw new Error("Sem aula");
      const n = parseInt(numeroAulaInput);
      if (!n || n < 1) throw new Error("Número inválido");
      return planejamentoApi.numerarAula(aula.id, n);
    },
    onSuccess: () => {
      toast.success("Aulas numeradas com sucesso!");
      qc.invalidateQueries({ queryKey: ["cronograma-global"] });
      onSaved?.();
      setSecaoNumeracao(false);
    },
    onError: (err: any) => toast.error(extractErrorMsg(err, "Erro ao numerar aulas")),
  });

  const salvar = useMutation({
    mutationFn: () => {
      if (!aula) throw new Error("Nenhuma aula selecionada");
      const alteracoes: Record<string, unknown> = {};
      // Sempre inclui professor_id para permitir remover (null) ou trocar
      alteracoes.professor_id = form.professor_id !== "" ? Number(form.professor_id) : null;
      // professor2_id: inclui sempre para permitir remover
      alteracoes.professor2_id = form.professor2_id !== "" ? Number(form.professor2_id) : null;
      if (form.ambiente !== aula.ambiente) alteracoes.ambiente = form.ambiente || null;
      // Sem 2º professor não há 2º ambiente
      const ambiente2 = form.professor2_id !== "" ? form.ambiente2 : "";
      if (ambiente2 !== ((aula as any).ambiente2 ?? "")) alteracoes.ambiente2 = ambiente2 || null;
      if (form.subturma !== (aula.subturma ?? "")) alteracoes.subturma = form.subturma || null;
      if (form.status !== aula.status) alteracoes.status = form.status;
      if (form.observacoes !== (aula.observacoes ?? "")) alteracoes.observacoes = form.observacoes || null;
      const iniOriginal = (aula.horario_inicio ?? "").slice(0, 5);
      const fimOriginal = (aula.horario_fim ?? "").slice(0, 5);
      if (form.horario_inicio && form.horario_inicio !== iniOriginal) alteracoes.horario_inicio = form.horario_inicio;
      if (form.horario_fim && form.horario_fim !== fimOriginal) alteracoes.horario_fim = form.horario_fim;

      return aulasApi.alterar(aula.id, {
        alteracoes,
        replaneja_futuras: replanejáFuturas,
        motivo: form.motivo || "Alteração manual",
      });
    },
    onSuccess: (res) => {
      const total = res.aulas_replanejadas?.length ?? 0;
      toast.success(`Aula salva.${total > 0 ? ` ${total} aulas futuras replanejadas.` : ""}`);
      if (res.conflitos_detectados?.length > 0) {
        toast.warning(`${res.conflitos_detectados.length} conflito(s) detectado(s).`);
      }
      qc.invalidateQueries({ queryKey: ["cronograma"] });
      qc.invalidateQueries({ queryKey: ["aulas"] });
      onSaved?.();
      onClose();
    },
    onError: (err: any) => {
      toast.error(extractErrorMsg(err, "Erro ao salvar"));
    },
  });

  function set<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  if (!aula) return null;

  // Candidatos aparecem primeiro (têm atuação vinculada à UC), depois todos os demais
  const candidatoIds = new Set((candidatos as any[]).map((c: any) => c.professor_id));
  const professoresDisponiveis = [
    ...(candidatos as any[]),
    ...(todosProfessores as any[])
      .filter((p: any) => !candidatoIds.has(p.id))
      .map((p: any) => ({
        professor_id: p.id,
        nome: p.nome,
        percentual_regencia: null,
      })),
  ];

  return (
    <>
      <div className="fixed inset-0 bg-black/30 z-40" onClick={onClose} />
      <div className="fixed top-0 right-0 h-full w-[440px] max-w-full bg-white shadow-2xl z-50 flex flex-col">

        {/* Header */}
        <div className="px-5 py-4 border-b shrink-0">
          <div className="flex items-center justify-between mb-1">
            <h2 className="font-semibold text-gray-900 text-sm">Editar Aula</h2>
            <button onClick={onClose} className="p-1.5 rounded hover:bg-gray-100 text-gray-400">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex items-center gap-2 flex-wrap text-xs text-gray-500">
            {aula.alterada_manualmente && (
              <span className="flex items-center gap-1 text-amber-600">
                <Lock className="h-3 w-3" /> Travada
              </span>
            )}
            <span className="font-mono">{aula.data ? `${aula.data.split("-").reverse().join("/")}` : ""}</span>
            {aula.horario_inicio && <span>{aula.horario_inicio}{aula.horario_fim ? ` – ${aula.horario_fim}` : ""}</span>}
            {aula.turno && <span className="badge bg-indigo-50 text-indigo-700">{aula.turno}</span>}
            {(aula as any).tipo_modalidade?.startsWith("33") && (aula as any).numero_aula != null && (
              <span className="flex items-center gap-1 badge bg-violet-100 text-violet-700 font-bold">
                <Hash className="h-3 w-3" /> Aula {(aula as any).numero_aula}
              </span>
            )}
          </div>
          {aula.uc_nome && (
            <p className="text-xs text-gray-700 mt-1 font-medium truncate">{aula.uc_nome}</p>
          )}
          {onDeslocarAPartir && !["Realizada", "Cancelada", "Substituída", "Remarcada"].includes(aula.status) && (
            <button
              type="button"
              onClick={() => onDeslocarAPartir(aula)}
              className="mt-2 inline-flex items-center gap-1.5 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
              title="Muda a data desta aula e de todas as aulas do evento que vêm depois dela, inclusive das outras UCs"
            >
              <CalendarClock className="h-3.5 w-3.5" /> Mudar data daqui em diante
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">

          <Field label="Horário">
            <div className="flex items-center gap-2">
              <div className="flex-1">
                <p className="text-[10px] text-gray-400 mb-1">Início</p>
                <input
                  type="time"
                  className="input w-full text-sm"
                  value={form.horario_inicio}
                  onChange={(e) => set("horario_inicio", e.target.value)}
                />
              </div>
              <span className="text-gray-400 mt-4">–</span>
              <div className="flex-1">
                <p className="text-[10px] text-gray-400 mb-1">Fim</p>
                <input
                  type="time"
                  className="input w-full text-sm"
                  value={form.horario_fim}
                  onChange={(e) => set("horario_fim", e.target.value)}
                />
              </div>
            </div>
          </Field>

          <Field label="Professor">
            <select
              className="input w-full text-sm"
              value={form.professor_id}
              onChange={(e) => set("professor_id", e.target.value)}
            >
              <option value="">— Sem professor —</option>
              {(professoresDisponiveis as any[]).map((c: any) => (
                <option key={c.professor_id ?? c.id} value={c.professor_id ?? c.id}>
                  {c.nome}
                  {c.nivel_competencia ? ` ★${c.nivel_competencia}` : ""}
                  {c.percentual_regencia != null ? ` (reg. ${c.percentual_regencia.toFixed(1)}%)` : ""}
                  {c.disponivel === false ? " ⚠ sem disponib." : ""}
                  {c.is_preferido ? " ✓ preferido" : ""}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Divisão de Turma — 2º Professor">
            <select
              className="input w-full text-sm"
              value={form.professor2_id}
              onChange={(e) => set("professor2_id", e.target.value)}
            >
              <option value="">— Sem divisão —</option>
              {(professoresDisponiveis as any[]).map((c: any) => (
                <option key={c.professor_id ?? c.id} value={c.professor_id ?? c.id}>
                  {c.nome}
                  {c.nivel_competencia ? ` ★${c.nivel_competencia}` : ""}
                  {c.percentual_regencia != null ? ` (reg. ${c.percentual_regencia.toFixed(1)}%)` : ""}
                  {c.disponivel === false ? " ⚠ sem disponib." : ""}
                </option>
              ))}
            </select>
            {form.professor2_id !== "" && form.professor2_id === form.professor_id && (
              <p className="text-xs text-amber-600 mt-1">⚠ Mesmo professor nos dois grupos.</p>
            )}
          </Field>

          <Field label={form.professor2_id !== "" ? "Ambiente / Sala — 1º Professor" : "Ambiente / Sala"}>
            <select
              className="input w-full text-sm"
              value={form.ambiente}
              onChange={(e) => set("ambiente", e.target.value)}
            >
              <option value="">— Sem ambiente —</option>
              {(ambientes as any[]).map((a: any) => {
                const sigla = a.sigla ?? a.nome;
                return (
                  <option key={a.id} value={sigla}>
                    {sigla}
                  </option>
                );
              })}
            </select>
          </Field>

          <Field label="Divisão de Turma — Ambiente / Sala do 2º Professor">
              <select
                className="input w-full text-sm disabled:bg-gray-50 disabled:text-gray-400"
                value={form.professor2_id !== "" ? form.ambiente2 : ""}
                onChange={(e) => set("ambiente2", e.target.value)}
                disabled={form.professor2_id === ""}
                title={form.professor2_id === "" ? "Escolha o 2º professor para definir a sala" : undefined}
              >
                <option value="">
                  {form.professor2_id === "" ? "— Escolha o 2º professor acima —" : "— Mesmo ambiente / não definido —"}
                </option>
                {(ambientes as any[]).map((a: any) => {
                  const sigla = a.sigla ?? a.nome;
                  return (
                    <option key={a.id} value={sigla}>
                      {sigla}
                    </option>
                  );
                })}
              </select>
              {form.professor2_id !== "" && form.ambiente2 !== "" && form.ambiente2 === form.ambiente && (
                <p className="text-xs text-amber-600 mt-1">⚠ Mesmo ambiente nos dois grupos.</p>
              )}
            </Field>

          <Field label="Subturma">
            <input
              className="input w-full text-sm"
              value={form.subturma}
              onChange={(e) => set("subturma", e.target.value)}
              placeholder="Ex: A"
            />
          </Field>

          <Field label="Status">
            {["Remarcada", "Cancelada"].includes(aula.status) ? (
              <div className="input w-full text-sm bg-gray-50 text-gray-500 flex items-center gap-2 cursor-not-allowed">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                {aula.status} <span className="text-xs text-gray-400">(protegido)</span>
              </div>
            ) : (
              <select className="input w-full text-sm" value={form.status} onChange={(e) => set("status", e.target.value)}>
                {STATUS_OPTIONS.filter((s) => !["Remarcada", "Cancelada"].includes(s)).map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            )}
          </Field>

          <Field label="Observações">
            <textarea
              className="input w-full text-sm resize-none"
              rows={3}
              value={form.observacoes}
              onChange={(e) => set("observacoes", e.target.value)}
            />
          </Field>

          <Field label="Motivo da alteração">
            <input
              className="input w-full text-sm"
              value={form.motivo}
              onChange={(e) => set("motivo", e.target.value)}
              placeholder="Descrição da razão da mudança"
            />
          </Field>

          {/* Replanejamento */}
          <div className="border rounded-lg p-3 bg-amber-50">
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={replanejáFuturas}
                onChange={(e) => setReplanejáFuturas(e.target.checked)}
              />
              <div>
                <p className="text-sm font-medium text-amber-800">Recalcular aulas futuras</p>
                <p className="text-xs text-amber-600 mt-0.5">
                  Propaga a troca de professor para todas as aulas com status Agendada posteriores a esta data.
                </p>
              </div>
            </label>
          </div>

          {/* Numeração EaD */}
          {(aula as any).tipo_modalidade?.startsWith("33") && (
            <div className="border border-violet-200 rounded-lg overflow-hidden">
              <button
                type="button"
                className="w-full flex items-center justify-between px-3 py-2.5 bg-violet-50 hover:bg-violet-100 transition-colors"
                onClick={() => {
                  setSecaoNumeracao((v) => !v);
                  if (!secaoNumeracao) {
                    setNumeroAulaInput(String((aula as any).numero_aula ?? ""));
                  }
                }}
              >
                <span className="flex items-center gap-2 text-sm font-medium text-violet-700">
                  <Hash className="h-4 w-4" />
                  Numeração da aula
                  {(aula as any).numero_aula != null && (
                    <span className="ml-1 bg-violet-200 text-violet-800 text-xs px-1.5 py-0.5 rounded-full font-bold">
                      Aula {(aula as any).numero_aula}
                    </span>
                  )}
                </span>
                {secaoNumeracao ? <ChevronDown className="h-4 w-4 text-violet-400" /> : <ChevronRight className="h-4 w-4 text-violet-400" />}
              </button>

              {secaoNumeracao && (
                <div className="p-3 border-t border-violet-200 space-y-3">
                  <p className="text-xs text-gray-500">
                    Defina o número desta aula na UC. As demais aulas da mesma UC neste evento serão numeradas automaticamente em sequência (anterior −1, próxima +1).
                  </p>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      className="input w-24 text-sm text-center font-mono"
                      placeholder="Nº"
                      value={numeroAulaInput}
                      onChange={(e) => setNumeroAulaInput(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && numerarMutation.mutate()}
                    />
                    <button
                      type="button"
                      onClick={() => numerarMutation.mutate()}
                      disabled={numerarMutation.isPending || !numeroAulaInput}
                      className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1"
                    >
                      {numerarMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Hash className="h-3 w-3" />}
                      Numerar sequência
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Trocar componente curricular */}
          <div className="border rounded-lg overflow-hidden">
            <button
              type="button"
              className="w-full flex items-center justify-between px-3 py-2.5 bg-gray-50 hover:bg-gray-100 transition-colors"
              onClick={() => setSecaoTrocaUC((v) => !v)}
            >
              <span className="flex items-center gap-2 text-sm font-medium text-gray-700">
                <BookOpen className="h-4 w-4 text-gray-500" />
                Trocar componente curricular
              </span>
              {secaoTrocaUC ? <ChevronDown className="h-4 w-4 text-gray-400" /> : <ChevronRight className="h-4 w-4 text-gray-400" />}
            </button>

            {secaoTrocaUC && (
              <div className="p-3 space-y-3 border-t">
                <p className="text-xs text-gray-500">
                  Troca a UC e/ou professor <strong>apenas nesta aula</strong>, sem afetar as demais. Útil para remanejamentos pontuais de conteúdo.
                </p>

                {/* Correção de curso quando o evento tem nome errado no BD */}
                {(ucsEvento as any[]).length === 0 && (
                  <div className="rounded-lg border border-orange-200 bg-orange-50 p-3 space-y-2">
                    <p className="text-xs font-medium text-orange-800">
                      Nenhuma UC encontrada para este evento. O curso pode estar errado no banco de dados.
                    </p>
                    <p className="text-[10px] text-orange-600">
                      Selecione o curso correto abaixo para corrigir o vínculo e liberar as UCs.
                    </p>
                    <div>
                      <p className="text-[10px] text-gray-400 mb-1 uppercase tracking-wide font-semibold">Curso correto</p>
                      <select
                        className="input w-full text-sm"
                        value={cursoManualId}
                        onChange={(e) => { setCursoManualId(e.target.value); setUcTroca(""); }}
                      >
                        <option value="">— Selecione o curso —</option>
                        {(todosCursos as any[])
                          .filter((c: any) => {
                            if (!cursoBusca) return true;
                            return (c.nome || "").toLowerCase().includes(cursoBusca.toLowerCase()) ||
                              (c.codigo || "").toLowerCase().includes(cursoBusca.toLowerCase());
                          })
                          .map((c: any) => (
                            <option key={c.id} value={c.id}>
                              {c.codigo ? `${c.codigo} — ` : ""}{c.nome}
                            </option>
                          ))}
                      </select>
                    </div>
                    <button
                      type="button"
                      onClick={() => corrigirCursoMutation.mutate()}
                      disabled={corrigirCursoMutation.isPending || !cursoManualId}
                      className="w-full btn-primary flex items-center justify-center gap-1.5 py-1.5 text-sm bg-orange-600 hover:bg-orange-700"
                    >
                      {corrigirCursoMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                      Corrigir curso do evento
                    </button>
                  </div>
                )}

                {(() => {
                  const ucsDisponiveis = (ucsEvento as any[]).length > 0
                    ? ucsEvento as any[]
                    : ucsCursoManual as any[];
                  const temUcs = ucsDisponiveis.length > 0;
                  return (
                    <div>
                      <p className="text-[10px] text-gray-400 mb-1 uppercase tracking-wide font-semibold">
                        Nova UC / Componente
                        {(ucsEvento as any[]).length === 0 && cursoManualId && (
                          <span className="ml-1 normal-case font-normal text-orange-500">(do curso selecionado)</span>
                        )}
                      </p>
                      <select
                        className="input w-full text-sm"
                        value={ucTroca}
                        onChange={(e) => { setUcTroca(e.target.value); setProfTroca(""); }}
                        disabled={!temUcs}
                      >
                        <option value="">— Selecione —</option>
                        {ucsDisponiveis.map((u: any) => (
                          <option key={u.id} value={u.id}>
                            {u.nome} {u.carga_horaria ? `(${u.carga_horaria}h)` : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })()}

                <div>
                  <p className="text-[10px] text-gray-400 mb-1 uppercase tracking-wide font-semibold">Professor para esta aula</p>
                  <select
                    className="input w-full text-sm"
                    value={profTroca}
                    onChange={(e) => setProfTroca(e.target.value)}
                  >
                    <option value="">— Manter professor atual —</option>
                    {(todosProfessores as any[]).map((p: any) => (
                      <option key={p.id} value={p.id}>{p.nome}</option>
                    ))}
                  </select>
                </div>

                <label className="flex items-start gap-2 cursor-pointer bg-amber-50 border border-amber-200 rounded p-2">
                  <input
                    type="checkbox"
                    checked={trocaReplanejáFuturas}
                    onChange={(e) => setTrocaReplanejáFuturas(e.target.checked)}
                    className="mt-0.5 rounded border-amber-300 text-amber-600 focus:ring-amber-500"
                  />
                  <div>
                    <p className="text-xs font-medium text-amber-800">Recalcular aulas futuras</p>
                    <p className="text-[10px] text-amber-600">
                      Propaga a troca para todas as aulas futuras com o mesmo nome de UC incorreto.
                    </p>
                  </div>
                </label>

                <button
                  type="button"
                  onClick={() => trocaUcMutation.mutate()}
                  disabled={trocaUcMutation.isPending || !ucTroca}
                  className="w-full btn-primary flex items-center justify-center gap-1.5 py-1.5 text-sm"
                >
                  {trocaUcMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <BookOpen className="h-4 w-4" />}
                  Confirmar Troca
                </button>
              </div>
            )}
          </div>

          {/* Vincular eventos */}
          <div className="border rounded-lg overflow-hidden">
            <button
              type="button"
              className="w-full flex items-center justify-between px-3 py-2.5 bg-gray-50 hover:bg-gray-100 transition-colors"
              onClick={() => setSecaoVincular((v) => !v)}
            >
              <span className="flex items-center gap-2 text-sm font-medium text-gray-700">
                <Link2 className="h-4 w-4 text-gray-500" />
                Eventos vinculados
                {(aula as any).grupo_aula_id && (
                  <span className="ml-1 rounded-full bg-indigo-100 text-indigo-700 text-[10px] font-semibold px-1.5 py-px">
                    vinculado
                  </span>
                )}
              </span>
              {secaoVincular ? <ChevronDown className="h-4 w-4 text-gray-400" /> : <ChevronRight className="h-4 w-4 text-gray-400" />}
            </button>

            {secaoVincular && (
              <div className="p-3 space-y-3 border-t">
                <p className="text-xs text-gray-500">
                  Vincule a outro evento que tem aula na mesma data e horário (turmas juntas). Escolha a abrangência: esta aula, a UC, o módulo ou o evento inteiro, e se é só desta aula em diante.
                </p>

                {(aula as any).grupo_aula_id && (
                  <div className="rounded-lg bg-indigo-50 border border-indigo-200 px-3 py-2 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-indigo-700 font-medium flex items-center gap-1.5">
                        <Link2 className="h-3.5 w-3.5" />
                        Esta aula já está vinculada (grupo #{(aula as any).grupo_aula_id})
                      </span>
                      <button type="button" onClick={() => setDesvAberto((v) => !v)}
                        className="flex items-center gap-1 text-xs text-red-600 hover:text-red-800 font-medium">
                        <Unlink className="h-3 w-3" /> Desvincular…
                      </button>
                    </div>
                    {desvAberto && (
                      <div className="space-y-2 border-t border-indigo-200 pt-2">
                        <EscopoPicker valor={escopoD} onChange={setEscopoD} aPartir={aPartirD} onAPartir={setAPartirD} data={aula.data} />
                        <button type="button" onClick={() => previaDesvMutation.mutate()} disabled={previaDesvMutation.isPending}
                          className="btn-secondary w-full text-xs py-1.5 flex items-center justify-center gap-1.5">
                          {previaDesvMutation.isPending && <Loader2 className="h-3 w-3 animate-spin" />} Ver prévia
                        </button>
                        {previaD && (
                          <div className="space-y-2 text-xs text-gray-700">
                            <p>Desvincula <b>{previaD.aulas}</b> aula(s) ({previaD.abrangencia}), de {br(previaD.periodo[0])} a {br(previaD.periodo[1])}
                              {previaD.eventos_parceiros.length > 0 && <> · com {previaD.eventos_parceiros.join(", ")}</>}.</p>
                            {previaD.criadas.length > 0 && (
                              <div className="rounded border border-amber-200 bg-amber-50 p-2 space-y-1">
                                <p className="font-medium text-amber-900">Aulas criadas pelo vínculo no outro evento. Marque as que devem ser apagadas:</p>
                                <div className="max-h-40 overflow-y-auto space-y-0.5">
                                  {previaD.criadas.map((c) => (
                                    <label key={c.aula_id} className="flex items-center gap-1.5 text-[11px]">
                                      <input type="checkbox" checked={apagarSel.has(c.aula_id)}
                                        onChange={(e) => setApagarSel((prev) => { const n = new Set(prev); e.target.checked ? n.add(c.aula_id) : n.delete(c.aula_id); return n; })} />
                                      <span className="tabular-nums">{br(c.data)} {c.horario}</span> · {c.evento}{c.uc ? ` · ${c.uc}` : ""}
                                      {!c.marcada && <span className="text-amber-700">(provável — confira)</span>}
                                    </label>
                                  ))}
                                </div>
                              </div>
                            )}
                            <button type="button" onClick={() => desvincularMutation.mutate()} disabled={desvincularMutation.isPending}
                              className="w-full rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 flex items-center justify-center gap-1.5">
                              {desvincularMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Unlink className="h-3 w-3" />}
                              Desvincular {previaD.aulas} aula(s){apagarSel.size ? ` e apagar ${apagarSel.size}` : ""}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div ref={eventoVincularRef} className="relative">
                  <p className="text-[10px] text-gray-400 mb-1 uppercase tracking-wide font-semibold">Evento a vincular</p>
                  {(() => {
                    const opcoesBase = (todosEventos as any[]).filter((e: any) => e.id !== aula.evento_id);
                    const busca = eventoVincularBusca.toLowerCase();
                    const opcoesFiltradas = busca
                      ? opcoesBase.filter((e: any) =>
                          String(e.id).includes(busca) ||
                          (e.nome_turma || "").toLowerCase().includes(busca) ||
                          (e.disciplina || "").toLowerCase().includes(busca)
                        )
                      : opcoesBase;
                    const selecionado = opcoesBase.find((e: any) => String(e.id) === eventoVincularId);
                    const labelSelecionado = selecionado
                      ? `${selecionado.id} — ${selecionado.disciplina || selecionado.nome_turma || ""}`
                      : "";
                    return (
                      <>
                        <div className="relative">
                          <input
                            type="text"
                            className="input w-full text-sm pr-8"
                            placeholder="Digite o código ou nome do curso..."
                            value={eventoVincularOpen ? eventoVincularBusca : labelSelecionado}
                            onFocus={() => { setEventoVincularOpen(true); setEventoVincularBusca(""); }}
                            onChange={(e) => { setEventoVincularBusca(e.target.value); setEventoVincularId(""); }}
                          />
                          {eventoVincularId && !eventoVincularOpen && (
                            <button
                              type="button"
                              onClick={() => { setEventoVincularId(""); setEventoVincularBusca(""); setUcVincularId(""); }}
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                            >✕</button>
                          )}
                        </div>
                        {eventoVincularOpen && (
                          <div className="absolute z-50 mt-1 w-full bg-white border border-gray-200 rounded-lg shadow-lg max-h-56 overflow-y-auto">
                            {opcoesFiltradas.length === 0 ? (
                              <div className="px-3 py-2 text-xs text-gray-400">Nenhum evento encontrado</div>
                            ) : opcoesFiltradas.slice(0, 50).map((e: any) => (
                              <button
                                key={e.id}
                                type="button"
                                className="w-full text-left px-3 py-2 text-sm hover:bg-blue-50 flex flex-col border-b border-gray-50 last:border-0"
                                onMouseDown={() => {
                                  setEventoVincularId(String(e.id));
                                  setEventoVincularBusca("");
                                  setUcVincularId("");
                                  setEventoVincularOpen(false);
                                }}
                              >
                                <span className="font-mono font-semibold text-blue-700 text-xs">{e.id}</span>
                                <span className="text-gray-600 text-xs truncate">{e.disciplina || e.nome_turma || "—"}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>

                {eventoVincularId && (
                  <div>
                    <p className="text-[10px] text-gray-400 mb-1 uppercase tracking-wide font-semibold">UC das aulas criadas no outro evento <span className="font-normal normal-case text-gray-400">(só se forem criadas)</span></p>
                    <select
                      className="input w-full text-sm"
                      value={ucVincularId}
                      onChange={(e) => setUcVincularId(e.target.value)}
                    >
                      <option value="">Sem UC</option>
                      {(ucsEventoAlvo as any[]).map((u: any) => (
                        <option key={u.id} value={u.id}>
                          {u.nome} {u.carga_horaria ? `(${u.carga_horaria}h)` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {eventoVincularId && (
                  <div className="space-y-2">
                    <EscopoPicker valor={escopoV} onChange={setEscopoV} aPartir={aPartirV} onAPartir={setAPartirV} data={aula.data} />
                    <label className="flex items-start gap-1.5 text-xs text-gray-600">
                      <input type="checkbox" className="mt-0.5" checked={criarV} onChange={(e) => setCriarV(e.target.checked)} />
                      <span>Criar a aula no outro evento quando ele não tiver aula na mesma data e horário</span>
                    </label>
                    <button type="button" onClick={() => previaVincularMutation.mutate()} disabled={previaVincularMutation.isPending}
                      className="btn-secondary w-full text-sm py-1.5 flex items-center justify-center gap-1.5">
                      {previaVincularMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Ver prévia
                    </button>
                  </div>
                )}

                {previaV && (
                  <div className="rounded-lg border border-gray-200 bg-gray-50 p-2.5 space-y-1.5 text-xs text-gray-700">
                    <p>Vincular <b>{previaV.abrangencia}</b> com <b>{previaV.evento_alvo}</b>: {previaV.total} aula(s), de {br(previaV.periodo[0])} a {br(previaV.periodo[1])}.</p>
                    <ul className="space-y-0.5">
                      <li>• <b>{previaV.com_par}</b> com aula no outro evento na mesma data e horário</li>
                      {previaV.sem_par > 0 && <li className="text-amber-800">• <b>{previaV.sem_par}</b> sem par: {criarV ? "serão criadas no outro evento" : "ficam de fora (marque \"Criar a aula\" para incluí-las)"}</li>}
                      {previaV.ja_vinculadas > 0 && <li>• {previaV.ja_vinculadas} já vinculada(s)</li>}
                      {previaV.conflitos > 0 && <li className="text-red-700">• {previaV.conflitos} em outro grupo de vínculo ou grupo cheio: ficam de fora</li>}
                    </ul>
                    {previaV.sem_par > 0 && (
                      <p className="text-[11px] text-gray-500">Sem par: {previaV.sem_par_datas.slice(0, 12).map((d) => br(d.data)).join(", ")}{previaV.sem_par > 12 ? "…" : ""}</p>
                    )}
                    <button type="button" onClick={() => vincularMutation.mutate()}
                      disabled={vincularMutation.isPending || (previaV.com_par === 0 && (!criarV || previaV.sem_par === 0))}
                      className="btn-primary w-full flex items-center justify-center gap-1.5 py-1.5 text-sm disabled:opacity-50">
                      {vincularMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
                      Vincular {previaV.com_par + (criarV ? previaV.sem_par : 0)} aula(s)
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Remanejar */}
          <div className="border rounded-lg overflow-hidden">
            <button
              type="button"
              className="w-full flex items-center justify-between px-3 py-2.5 bg-gray-50 hover:bg-gray-100 transition-colors"
              onClick={() => setSecaoRemanejo((v) => !v)}
            >
              <span className="flex items-center gap-2 text-sm font-medium text-gray-700">
                <RefreshCw className="h-4 w-4 text-gray-500" />
                Remanejar aula
              </span>
              {secaoRemanejo ? <ChevronDown className="h-4 w-4 text-gray-400" /> : <ChevronRight className="h-4 w-4 text-gray-400" />}
            </button>

            {secaoRemanejo && (
              <div className="p-3 space-y-3 border-t">
                <p className="text-xs text-gray-500">
                  Remanejo independente da edição acima. Ao confirmar, será processado imediatamente.
                </p>

                {/* Tipo */}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setTipoRemanejo("substituicao")}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                      tipoRemanejo === "substituicao"
                        ? "bg-blue-600 border-blue-600 text-white"
                        : "bg-white border-gray-200 text-gray-600 hover:bg-gray-50"
                    }`}
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    Substituição
                  </button>
                  <button
                    type="button"
                    onClick={() => setTipoRemanejo("remarcacao")}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                      tipoRemanejo === "remarcacao"
                        ? "bg-blue-600 border-blue-600 text-white"
                        : "bg-white border-gray-200 text-gray-600 hover:bg-gray-50"
                    }`}
                  >
                    <Calendar className="h-3.5 w-3.5" />
                    Remarcação
                  </button>
                </div>

                {/* Substituição */}
                {tipoRemanejo === "substituicao" && (
                  <div>
                    <p className="text-[10px] text-gray-400 mb-1 uppercase tracking-wide font-semibold">Professor substituto</p>
                    <select
                      className="input w-full text-sm"
                      value={profSubstituto}
                      onChange={(e) => setProfSubstituto(e.target.value)}
                    >
                      <option value="">— Selecione —</option>
                      {(professoresDisponiveis as any[]).map((c: any) => (
                        <option key={c.professor_id ?? c.id} value={c.professor_id ?? c.id}>
                          {c.nome}
                          {c.percentual_regencia != null ? ` (reg. ${c.percentual_regencia.toFixed(1)}%)` : ""}
                        </option>
                      ))}
                    </select>
                    <p className="text-[10px] text-gray-400 mt-1">
                      Apenas esta aula será afetada. O professor original permanece nas demais.
                    </p>
                  </div>
                )}

                {/* Remarcação */}
                {tipoRemanejo === "remarcacao" && (
                  <div>
                    <p className="text-[10px] text-gray-400 mb-1 uppercase tracking-wide font-semibold">Nova data</p>
                    <input
                      type="date"
                      className="input w-full text-sm"
                      value={novaData}
                      onChange={(e) => setNovaData(e.target.value)}
                    />
                    <p className="text-[10px] text-gray-400 mt-1">
                      Esta aula será marcada como Remarcada e criada na nova data. As aulas seguintes do evento serão ajustadas.
                    </p>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => remanejo.mutate()}
                  disabled={remanejo.isPending}
                  className="w-full btn-primary flex items-center justify-center gap-1.5 py-1.5 text-sm"
                >
                  {remanejo.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                  Confirmar Remanejo
                </button>
              </div>
            )}
          </div>

        </div>

        {/* Footer */}
        <div className="border-t px-5 py-3 shrink-0 flex justify-end gap-2">
          <button onClick={onClose} className="btn-secondary">Cancelar</button>
          <button
            onClick={() => salvar.mutate()}
            disabled={salvar.isPending}
            className="btn-primary flex items-center gap-1.5"
          >
            {salvar.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Salvar
          </button>
        </div>
      </div>
    </>
  );
}
