import axios from "axios";
import Cookies from "js-cookie";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export const api = axios.create({
  baseURL: `${API_URL}/api/v1`,
  headers: { "Content-Type": "application/json" },
});

api.interceptors.request.use((config) => {
  const token = Cookies.get("access_token");
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (res) => res,
  (error) => {
    if (error.response?.status === 401) {
      Cookies.remove("access_token");
      if (typeof window !== "undefined") {
        localStorage.removeItem("current_user");
        // Preserva a rota atual para redirecionar após novo login
        const redirect = window.location.pathname;
        window.location.href = redirect && redirect !== "/login"
          ? `/login?redirect=${encodeURIComponent(redirect)}`
          : "/login";
      }
    }
    return Promise.reject(error);
  }
);

// Auth
export const authApi = {
  login: (email: string, senha: string) =>
    api.post("/auth/login", { email, senha }).then((r) => r.data),
  me: () => api.get("/auth/me").then((r) => r.data),
};

// Cursos
export const cursosApi = {
  listar: (ativo?: boolean, busca?: string, codigo?: string) =>
    api.get("/cursos/", { params: { ativo, busca, codigo } }).then((r) => r.data),
  criar: (data: any) => api.post("/cursos/", data).then((r) => r.data),
  atualizar: (id: number, data: any) =>
    api.put(`/cursos/${id}`, data).then((r) => r.data),
  deletar: (id: number) => api.delete(`/cursos/${id}`),
  ucs: (id: number) => api.get(`/cursos/${id}/ucs`).then((r) => r.data),
  criarUc: (cursoId: number, data: any) =>
    api.post(`/cursos/${cursoId}/ucs`, data).then((r) => r.data),
  atualizarUc: (cursoId: number, ucId: number, data: any) =>
    api.put(`/cursos/${cursoId}/ucs/${ucId}`, data).then((r) => r.data),
  deletarUc: (cursoId: number, ucId: number) =>
    api.delete(`/cursos/${cursoId}/ucs/${ucId}`),
  reordenarUcs: (cursoId: number, items: { id: number; sequencia: number; modulo_etapa?: string | null }[]) =>
    api.patch(`/cursos/${cursoId}/ucs/reorder`, items),
  uploadPlanoPdf: (cursoId: number, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return api.post(`/cursos/${cursoId}/plano-pdf`, form, {
      headers: { "Content-Type": "multipart/form-data" },
    }).then((r) => r.data);
  },
  downloadPlanoPdf: async (cursoId: number, nomeOriginal: string) => {
    const resp = await api.get(`/cursos/${cursoId}/plano-pdf`, { responseType: "blob" });
    const url = URL.createObjectURL(resp.data);
    const a = document.createElement("a");
    a.href = url;
    a.download = nomeOriginal;
    a.click();
    URL.revokeObjectURL(url);
  },
  abrirPlanoPdf: async (cursoId: number) => {
    const resp = await api.get(`/cursos/${cursoId}/plano-pdf`, { responseType: "blob" });
    const url = URL.createObjectURL(new Blob([resp.data], { type: "application/pdf" }));
    window.open(url, "_blank");
  },
  deletarPlanoPdf: (cursoId: number) =>
    api.delete(`/cursos/${cursoId}/plano-pdf`),
};

// Professores
export type OrgDocente = {
  id: number; nome: string; tipo: string; area: string | null; horas_contratadas: number;
  coordenador: boolean; foto: string | null; coordenacao_id: number | null;
};
export type OrgCoordenacao = {
  id: number; nome: string; tipo: "coordenador" | "instrutor_orientador"; area: string | null; ordem: number;
  responsavel: { id: number; nome: string; foto: string | null; ativo: boolean } | null;
  docentes: OrgDocente[];
};
export type Organograma = { coordenacoes: OrgCoordenacao[]; sem_coordenacao: OrgDocente[]; pode_editar: boolean };
export type CoordenacaoPayload = {
  nome: string; tipo: "coordenador" | "instrutor_orientador"; responsavel_id: number | null; area: string | null; ordem?: number;
};

export const organogramaApi = {
  obter: () => api.get("/organograma").then((r) => r.data as Organograma),
  criar: (data: CoordenacaoPayload) => api.post("/organograma/coordenacoes", data).then((r) => r.data),
  atualizar: (id: number, data: CoordenacaoPayload) => api.put(`/organograma/coordenacoes/${id}`, data).then((r) => r.data),
  excluir: (id: number) => api.delete(`/organograma/coordenacoes/${id}`),
  vincular: (professor_ids: number[], coordenacao_id: number | null) =>
    api.put("/organograma/vinculos", { professor_ids, coordenacao_id }).then((r) => r.data),
};

export type Indisponibilidade = {
  id: number; professor_id: number; tipo: string; data_inicio: string; data_fim: string;
  horario_inicio: string | null; horario_fim: string | null; observacao: string | null; abate_carga: boolean;
};
export type IndisponibilidadePayload = {
  tipo: string; data_inicio: string; data_fim: string;
  horario_inicio: string | null; horario_fim: string | null; observacao: string | null;
};
export type AulaImpactada = { aula_id: number; evento_id: number; turma: string; uc: string | null; data: string; horario: string; status: string };
export type IndisponibilidadesResp = { itens: Indisponibilidade[]; tipos: string[]; tipos_nao_abatem: string[]; pode_editar: boolean };
export type IndisponibilidadeSalva = { item: Indisponibilidade; aulas_impactadas: AulaImpactada[] };

export type EscopoVinculo = "aula" | "uc" | "modulo" | "evento";
export type VincularBody = { evento_id: number; uc_id?: number | null; escopo?: EscopoVinculo; a_partir?: boolean; criar_faltantes?: boolean; toda_uc?: boolean };
export type PreviaVinculo = {
  abrangencia: string; evento_alvo: string; total: number; com_par: number; sem_par: number; ja_vinculadas: number;
  conflitos: number; periodo: [string, string]; sem_par_datas: { data: string; horario: string }[];
  conflito_datas: { data: string; horario: string }[];
};
export type PreviaDesvinculo = {
  abrangencia: string; aulas: number; periodo: [string, string]; eventos_parceiros: string[];
  criadas: { aula_id: number; evento: string; data: string; horario: string; uc: string | null; marcada: boolean }[];
};
export type PreviaDeslocamento = {
  evento_id: number; uc_id: number | null; nova_data: string; assinatura: string; aulas_deslocadas: number;
  modo?: "sequencia" | "dia_semana";
  inicio_antes: string; inicio_depois: string;
  evento_inicio_antes: string | null; evento_fim_antes: string | null; evento_inicio_depois: string; evento_fim_depois: string;
  ucs: { uc_id: number | null; uc_nome: string; aulas: number; inicio_antes: string; fim_antes: string;
         inicio_depois: string; fim_depois: string; professores: string[] }[];
  choques: { tipo: "docente" | "indisponivel" | "ambiente" | "pre_requisito"; docente: string | null; data: string;
             uc: string; horario: string; detalhe: string; aula_id: number | null }[];
  docentes_com_choque: string[];
  avisos: string[];
  aplicado?: boolean;
};

export const professoresApi = {
  listar: (params?: { ativo?: boolean; tipo?: string; coordenador?: boolean }) =>
    api.get("/professores/", { params }).then((r) => r.data),
  coordenadores: () => api.get("/professores/coordenadores").then((r) => r.data),
  obter: (id: number) => api.get(`/professores/${id}`).then((r) => r.data),
  detalhes: (id: number) => api.get(`/professores/${id}/detalhes`).then((r) => r.data),
  criar: (data: any) => api.post("/professores/", data).then((r) => r.data),
  atualizar: (id: number, data: any) =>
    api.put(`/professores/${id}`, data).then((r) => r.data),
  regencias: (params?: { data_inicio?: string; data_fim?: string }) =>
    api.get("/professores/regencia", { params }).then((r) => r.data),
  regenciaMensal: (params: { data_inicio: string; data_fim: string; modalidade?: string; area?: string; apenas_realizadas?: boolean; excluir?: string }) =>
    api.get("/professores/regencia-mensal", { params }).then((r) => r.data) as Promise<
      { mes: string; media_percentual: number; n_professores: number }[]
    >,
  regenciaMensalReal: (params: { data_inicio: string; data_fim: string; modalidade?: string; area?: string; excluir?: string }) =>
    api.get("/professores/regencia-mensal-real", { params }).then((r) => r.data) as Promise<
      { mes: string; media_percentual: number; n_professores: number }[]
    >,
  ocupacao: (params: { data_inicio: string; data_fim: string }) =>
    api.get("/professores/ocupacao", { params }).then((r) => r.data),
  regencia: (id: number, params?: any) =>
    api.get(`/professores/${id}/regencia`, { params }).then((r) => r.data),
  adicionarDisponibilidade: (
    id: number,
    data: { dia_semana: number; horario_inicio: string; horario_fim: string; tipo: string }
  ) => api.post(`/professores/${id}/disponibilidades`, null, { params: data }).then((r) => r.data),
  indisponibilidades: (id: number) =>
    api.get(`/professores/${id}/indisponibilidades`).then((r) => r.data as IndisponibilidadesResp),
  criarIndisponibilidade: (id: number, data: IndisponibilidadePayload) =>
    api.post(`/professores/${id}/indisponibilidades`, data).then((r) => r.data as IndisponibilidadeSalva),
  atualizarIndisponibilidade: (id: number, indId: number, data: IndisponibilidadePayload) =>
    api.put(`/professores/${id}/indisponibilidades/${indId}`, data).then((r) => r.data as IndisponibilidadeSalva),
  excluirIndisponibilidade: (id: number, indId: number) =>
    api.delete(`/professores/${id}/indisponibilidades/${indId}`),
  removerDiaIndisponibilidade: (id: number, indId: number, dia: string) =>
    api.delete(`/professores/${id}/indisponibilidades/${indId}/dia/${dia}`)
      .then((r) => r.data as { resultado: "excluido" | "encurtado" | "dividido" }),
  aulasDaIndisponibilidade: (id: number, indId: number) =>
    api.get(`/professores/${id}/indisponibilidades/${indId}/aulas`).then((r) => r.data as AulaImpactada[]),
  removerDisponibilidade: (id: number, dispId: number) =>
    api.delete(`/professores/${id}/disponibilidades/${dispId}`),
  adicionarAtuacao: (id: number, disciplina: string, cursoId?: number, modalidade = "Habilitação Técnica") =>
    api
      .post(`/professores/${id}/atuacoes`, null, {
        params: { disciplina, curso_id: cursoId, modalidade, nivel: 3 },
      })
      .then((r) => r.data),
  removerAtuacao: (id: number, atuacaoId: number) =>
    api.delete(`/professores/${id}/atuacoes/${atuacaoId}`),
  disponibilidadeBulk: (
    id: number,
    slots: { dia_semana: number; horario_inicio: string; horario_fim: string; tipo: string }[]
  ) => api.put(`/professores/${id}/disponibilidades/bulk`, slots).then((r) => r.data),
  atualizarModalidade: (id: number, atuacaoId: number, modalidade: string) =>
    api
      .patch(`/professores/${id}/atuacoes/${atuacaoId}`, null, { params: { modalidade } })
      .then((r) => r.data),
  vincularCurso: (id: number, atuacaoId: number, cursoId: number) =>
    api
      .patch(`/professores/${id}/atuacoes/${atuacaoId}`, null, { params: { curso_id: cursoId } })
      .then((r) => r.data),
  atualizarFoto: (id: number, foto: string | null) =>
    api.patch(`/professores/${id}/foto`, { foto }).then((r) => r.data),
  deletar: (id: number) => api.delete(`/professores/${id}`),
};

// Eventos
export const eventosApi = {
  listar: (params?: any) =>
    api.get("/eventos/", { params }).then((r) => r.data),
  criar: (data: any) => api.post("/eventos/", data).then((r) => r.data),
  obter: (id: number) => api.get(`/eventos/${id}`).then((r) => r.data),
  atualizar: (id: number, data: any) =>
    api.put(`/eventos/${id}`, data).then((r) => r.data),
  gerarAulas: (id: number, substituir = false) =>
    api.post(`/eventos/${id}/gerar-aulas`, null, { params: { substituir } }).then((r) => r.data),
  deletar: (id: number) => api.delete(`/eventos/${id}`),
};

// Aulas
export const aulasApi = {
  listar: (params?: any) => api.get("/aulas/", { params }).then((r) => r.data),
  alterar: (id: number, data: any) =>
    api.put(`/aulas/${id}`, data).then((r) => r.data),
  alternativas: (id: number) =>
    api.get(`/aulas/${id}/alternativas`).then((r) => r.data),
};

// Dashboard
export const dashboardApi = {
  get: () => api.get("/dashboard/").then((r) => r.data),
  resumo: (params: { periodo: "semana" | "mes"; coordenacao_id?: number; excluir?: string }) =>
    api.get("/dashboard/resumo", { params }).then((r) => r.data as DashboardResumo),
  eficiencia: (ano?: number) =>
    api.get("/dashboard/eficiencia", { params: ano ? { ano } : undefined }).then((r) => r.data),
};

// Ofertas / Eventos SENAI
export const ofertasApi = {
  obter: (id: number) => api.get(`/ofertas/${id}`).then((r) => r.data),
  listar: (params?: {
    semestre?: number; ano?: number; status?: string; modalidade?: string;
    area?: string; turno?: string; coordenador?: string; busca?: string; skip?: number; limit?: number;
  }) => api.get("/ofertas/", { params }).then((r) => r.data),
  stats: (semestre?: number, ano?: number) =>
    api.get("/ofertas/stats", { params: { semestre, ano } }).then((r) => r.data),
  criar: (dados: Record<string, unknown>) =>
    api.post("/ofertas/", dados).then((r) => r.data),
  atualizar: (id: number, dados: Record<string, unknown>) =>
    api.patch(`/ofertas/${id}`, dados).then((r) => r.data),
  atualizarStatus: (id: number, status: string) =>
    api.patch(`/ofertas/${id}/status`, null, { params: { status } }).then((r) => r.data),
  deletar: (id: number) =>
    api.delete(`/ofertas/${id}`).then((r) => r.data),
  importar: (file: File) => {
    const form = new FormData();
    form.append("arquivo", file);
    return api.post("/ofertas/importar", form, {
      transformRequest: (data, headers) => { if (headers) delete headers["Content-Type"]; return data; },
    }).then((r) => r.data);
  },
};

// Planejamento automático
export const planejamentoApi = {
  criarUcAvulsa: (eventoId: number, body: { nome: string; carga_horaria: number; modulo_etapa?: string }) =>
    api.post(`/planejamento/uc-avulsa/${eventoId}`, body).then((r) => r.data),
  fromOferta: (ofertaId: number, body: {
    horario_inicio?: string;
    horario_fim?: string;
    dias_semana?: number[];
    horas_semanais?: number;
  }) => api.post(`/planejamento/from-oferta/${ofertaId}`, body).then((r) => r.data),
  cronograma: (params?: {
    evento_id?: number; professor_id?: number; data_inicio?: string;
    data_fim?: string; status?: string; modalidades?: string; skip?: number; limit?: number;
  }) => api.get("/planejamento/cronograma", { params }).then((r) => r.data),
  modulos: (eventoId: number) =>
    api.get(`/planejamento/modulos/${eventoId}`).then((r) => r.data),
  ucs: (eventoId: number, modulo?: string, todos?: boolean) =>
    api.get(`/planejamento/ucs/${eventoId}`, { params: { ...(modulo ? { modulo } : {}), ...(todos ? { todos: true } : {}) } }).then((r) => r.data),
  candidatos: (eventoId: number, ucId: number) =>
    api.get(`/planejamento/candidatos/${eventoId}/${ucId}`).then((r) => r.data),
  datasBloqueadas: (inicio: string, fim: string, diasSemana = "5") =>
    api.get("/planejamento/datas-bloqueadas", { params: { inicio, fim, dias_semana: diasSemana } }).then((r) => r.data) as Promise<{ datas: string[]; bloqueadas: Record<string, { tipo: string; descricao: string | null }> }>,
  gerar: (eventoId: number, ucs: { uc_id: number; ordem: number; professor_preferido_id?: number; data_inicio?: string }[], modoSuperior = false, cliparSemestre = false, datasExcluir: string[] = []) =>
    api.post(`/planejamento/gerar/${eventoId}`, { ucs, modo_superior: modoSuperior, clipar_semestre: cliparSemestre, datas_excluir: datasExcluir }).then((r) => r.data),
  gerarOtimizado: (eventoId: number, ucs: { uc_id: number; ordem: number; professor_preferido_id?: number; data_inicio?: string; nao_agendar?: boolean; dias_semana?: number[] }[], modoSuperior = false, cliparSemestre = false, datasExcluir: string[] = []) =>
    api.post(`/planejamento/gerar-otimizado/${eventoId}`, { ucs, modo_superior: modoSuperior, clipar_semestre: cliparSemestre, datas_excluir: datasExcluir }).then((r) => r.data),
  confirmar: (eventoId: number, alocacoes: unknown[], substituirFuturas = true) =>
    api.post(`/planejamento/confirmar/${eventoId}`, { alocacoes, substituir_futuras: substituirFuturas }).then((r) => r.data),
  getSnapshot: (eventoId: number) =>
    api.get(`/planejamento/snapshot/${eventoId}`).then((r) => r.data) as Promise<{ disponivel: boolean; snapshot_id?: number; total_aulas?: number; descricao?: string; criado_em?: string }>,
  reverter: (eventoId: number) =>
    api.post(`/planejamento/reverter/${eventoId}`).then((r) => r.data),
  deslocarPrevia: (eventoId: number, body: { nova_data: string; uc_id?: number | null; aula_id?: number | null }) =>
    api.post(`/planejamento/deslocar/${eventoId}/previa`, body).then((r) => r.data as PreviaDeslocamento),
  deslocarAplicar: (eventoId: number, body: { nova_data: string; uc_id?: number | null; aula_id?: number | null; assinatura: string }) =>
    api.post(`/planejamento/deslocar/${eventoId}/aplicar`, body).then((r) => r.data as PreviaDeslocamento),
  regenciaProjetada: (params?: { evento_id?: number; data_inicio?: string; data_fim?: string }) =>
    api.get("/planejamento/regencia-projetada", { params }).then((r) => r.data),
  datasDisponiveis: (aulaId: number) =>
    api.get(`/planejamento/datas-disponiveis/${aulaId}`).then((r) => r.data),
  remanejo: (aulaId: number, body: { tipo: string; professor_id?: number; nova_data?: string }) =>
    api.post(`/planejamento/remanejo/${aulaId}`, body).then((r) => r.data),
  pendentes: (eventoId: number) =>
    api.get(`/planejamento/pendentes/${eventoId}`).then((r) => r.data),
  adicionarAulaManual: (eventoId: number, body: { uc_id: number; data: string; professor_id?: number | null; horario_inicio?: string; horario_fim?: string }) =>
    api.post(`/planejamento/aula-manual/${eventoId}`, body).then((r) => r.data),
  agendarUCPendente: (eventoId: number, body: { uc_id: number; data_inicio: string; professor_id?: number | null; quantidade?: number; horario_inicio?: string; horario_fim?: string }) =>
    api.post(`/planejamento/agendar-uc/${eventoId}`, body).then((r) => r.data),
  removerAula: (aulaId: number) =>
    api.delete(`/planejamento/aula/${aulaId}`),
  numerarAula: (aulaId: number, numero: number) =>
    api.post(`/planejamento/aulas/${aulaId}/numerar`, null, { params: { numero } }).then((r) => r.data),
  vincularAula: (aulaId: number, body: VincularBody) =>
    api.post(`/planejamento/aulas/${aulaId}/vincular`, body).then((r) => r.data as { vinculadas: number; criadas: number; ignoradas: number }),
  vincularPrevia: (aulaId: number, body: VincularBody) =>
    api.post(`/planejamento/aulas/${aulaId}/vincular/previa`, body).then((r) => r.data as PreviaVinculo),
  desvincularPrevia: (aulaId: number, body: { escopo: EscopoVinculo; a_partir: boolean }) =>
    api.post(`/planejamento/aulas/${aulaId}/desvincular/previa`, body).then((r) => r.data as PreviaDesvinculo),
  desvincularLote: (aulaId: number, body: { escopo: EscopoVinculo; a_partir: boolean; apagar_ids: number[] }) =>
    api.post(`/planejamento/aulas/${aulaId}/desvincular`, body).then((r) => r.data as { desvinculadas: number; apagadas: number }),
  desvincularAula: (aulaId: number) =>
    api.delete(`/planejamento/aulas/${aulaId}/vincular`),
  corrigirCursoEvento: (eventoId: number, cursoId: number) =>
    api.patch(`/planejamento/eventos/${eventoId}/curso`, { curso_id: cursoId }).then((r) => r.data),
  transferirAulas: (fromId: number, destId: number) =>
    api.post(`/planejamento/eventos/${fromId}/transferir-aulas`, { destino_evento_id: destId }).then((r) => r.data),
  apagarPlanejamento: (eventoId: number, ucId?: number) =>
    api.delete(`/planejamento/apagar/${eventoId}`, { params: ucId != null ? { uc_id: ucId } : undefined }).then((r) => r.data),
  ucsSemProfessor: () => api.get("/planejamento/ucs-sem-professor").then((r) => r.data),
  atribuirUcSemProfessor: (evento_id: number, uc_id: number, professor_id: number) =>
    api.post("/planejamento/ucs-sem-professor/atribuir", { evento_id, uc_id, professor_id }).then((r) => r.data),
  importarHistorico: (file: File) => {
    const form = new FormData();
    form.append("arquivo", file);
    return api.post("/planejamento/importar-historico", form, {
      transformRequest: (data, headers) => { if (headers) delete headers["Content-Type"]; return data; },
    }).then((r) => r.data);
  },
};

// Importação
export const importacaoApi = {
  importarExcel: (file: File) => {
    const form = new FormData();
    form.append("arquivo", file);
    // transformRequest remove o Content-Type da instância (application/json) para que
    // o browser adicione automaticamente multipart/form-data com o boundary correto
    return api
      .post("/importacao/excel", form, {
        transformRequest: (data, headers) => {
          if (headers) delete headers["Content-Type"];
          return data;
        },
      })
      .then((r) => r.data);
  },
  template: () => api.get("/importacao/template").then((r) => r.data),
  importarSeduc: (file: File) => {
    const form = new FormData();
    form.append("arquivo", file);
    return api
      .post("/importacao/cronograma-seduc", form, {
        transformRequest: (data, headers) => {
          if (headers) delete headers["Content-Type"];
          return data;
        },
      })
      .then((r) => r.data);
  },
  reverterSeduc: () => api.delete("/importacao/cronograma-seduc").then((r) => r.data),
};

// Calendário Acadêmico
export const calendarioApi = {
  listar: (ano?: number) =>
    api.get("/calendario/", { params: ano ? { ano } : {} }).then((r) => r.data) as Promise<
      { id: number; data: string; tipo: string; letivo: boolean; descricao: string | null; periodo: string | null }[]
    >,
  criar: (body: { data: string; tipo: string; descricao?: string | null; letivo?: boolean; periodo?: string | null }) =>
    api.post("/calendario/", body).then((r) => r.data),
  atualizar: (id: number, body: { data: string; tipo: string; descricao?: string | null; letivo?: boolean; periodo?: string | null }) =>
    api.put(`/calendario/${id}`, body).then((r) => r.data),
  deletar: (id: number) =>
    api.delete(`/calendario/${id}`),
};

// Relatórios
export const relatoriosApi = {
  cronogramaProfessor: (id: number, dataInicio: string, dataFim: string) =>
    api.get(`/relatorios/cronograma-professor/${id}`, {
      params: { data_inicio: dataInicio, data_fim: dataFim },
      responseType: "blob",
    }),
  cronogramaContrato: (id: number, dataInicio: string, dataFim: string) =>
    api.get(`/relatorios/cronograma-contrato/${id}`, {
      params: { data_inicio: dataInicio, data_fim: dataFim },
      responseType: "blob",
    }),
  regencia: () =>
    api.get("/relatorios/regencia", { responseType: "blob" }),
  cronogramaTurma: (id: number) =>
    api.get(`/relatorios/cronograma-turma/${id}`, { responseType: "blob" }),
  dadosMestres: () =>
    api.get("/relatorios/dados-mestres", { responseType: "blob" }),
  ofertas: () =>
    api.get("/relatorios/ofertas", { responseType: "blob" }),
  historico: (params?: {
    evento_id?: number;
    professor_id?: number;
    data_inicio?: string;
    data_fim?: string;
  }) =>
    api.get("/relatorios/historico", {
      params,
      responseType: "blob",
    }),
  ucsEvento: (eventoId: number) =>
    api.get(`/relatorios/ucs-evento/${eventoId}`).then((r) => r.data),
  ucsPastas: (pastas: string) =>
    api.get("/relatorios/ucs-pastas", { params: { pastas } }).then((r) => r.data as {
      cursos: { pasta: string; curso: string; ucs: number; ch_presencial: number; ch_ead: number; ch_total: number }[];
      nao_encontradas: string[];
    }),
  ucsPastasExcel: (pastas: string) =>
    api.get("/relatorios/ucs-pastas/excel", { params: { pastas }, responseType: "blob" }),
  ucsEventoExcel: (eventoId: number) =>
    api.get(`/relatorios/ucs-evento/${eventoId}/excel`, { responseType: "blob" }),
};

// Diário de Execução
export const diarioApi = {
  /** origem "ead": diário EaD (sábados) — substitui só os registros EaD, sem apagar o presencial */
  importar: (file: File, origem: "presencial" | "ead" = "presencial") => {
    const form = new FormData();
    form.append("arquivo", file);
    return api.post("/diario/importar", form, {
      params: { origem },
      transformRequest: (data, headers) => { if (headers) delete headers["Content-Type"]; return data; },
    }).then((r) => r.data);
  },
  info: () => api.get("/diario/info").then((r) => r.data),
  comparacao: (professorId: number, dataInicio: string, dataFim: string) =>
    api.get(`/diario/comparacao/${professorId}`, { params: { data_inicio: dataInicio, data_fim: dataFim } }).then((r) => r.data),
  stats: (dataInicio: string, dataFim: string) =>
    api.get("/diario/stats", { params: { data_inicio: dataInicio, data_fim: dataFim } }).then((r) => r.data),
  semDiario: (params?: { professor_id?: number; data_inicio?: string; data_fim?: string }) =>
    api.get("/diario/sem-diario", { params }).then((r) => r.data),
};

export const notificacoesApi = {
  configEmail: () => api.get("/notificacoes/config").then((r) => r.data),
  preview: (body: { data_inicio: string; data_fim: string; ccs: string[] }) =>
    api.post("/notificacoes/diarios-abertos/preview", body).then((r) => r.data),
  notificarDiariosAbertos: (body: { data_inicio: string; data_fim: string; ccs: string[]; professor_ids?: number[] }) =>
    api.post("/notificacoes/diarios-abertos", body).then((r) => r.data),
};

// Horas de ponto lidas da Gestão de Ponto (não há mais planilha de ponto para importar)
export const pontoApi = {
  info: () => api.get("/ponto/info").then((r) => r.data),
  stats: (dataInicio: string, dataFim: string) =>
    api.get("/ponto/stats", { params: { data_inicio: dataInicio, data_fim: dataFim } }).then((r) => r.data),
  professor: (professorId: number, dataInicio: string, dataFim: string) =>
    api.get(`/ponto/professor/${professorId}`, { params: { data_inicio: dataInicio, data_fim: dataFim } }).then((r) => r.data),
};

// Administração / Limpeza de BD
export const adminApi = {
  limpar: (tipo: "aulas" | "planejamento" | "ofertas" | "importacao" | "tudo") =>
    api.delete(`/admin/limpar/${tipo}`).then((r) => r.data),
  normalizarMaiusculas: () =>
    api.post("/admin/normalizar-maiusculas").then((r) => r.data),
};

// IA
export const iaApi = {
  status: () => api.get("/ia/status").then((r) => r.data),
  analisar: (pergunta?: string) =>
    api.post("/ia/analisar", { pergunta }).then((r) => r.data),
  alternativas: (aulaId: number) =>
    api.post(`/ia/alternativas/${aulaId}`).then((r) => r.data),
  relatorio: (tipo = "mensal") =>
    api.get("/ia/relatorio", { params: { tipo } }).then((r) => r.data),
};

// Versões
export const versoesApi = {
  historico: (eventoId: number, params?: { skip?: number; limit?: number }) =>
    api.get(`/versoes/evento/${eventoId}`, { params }).then((r) => r.data),
  recentes: (params?: { evento_id?: number; tipo?: string; skip?: number; limit?: number }) =>
    api.get("/versoes/recentes", { params }).then((r) => r.data),
  comparar: (eventoId: number, antes: number, depois: number) =>
    api.get(`/versoes/comparar/${eventoId}`, { params: { versao_antes_id: antes, versao_depois_id: depois } }).then((r) => r.data),
  historicoAula: (aulaId: number) =>
    api.get(`/versoes/aula/${aulaId}`).then((r) => r.data),
};

// Usuários
export const usuariosApi = {
  listar: () => api.get("/usuarios/").then((r) => r.data),
  criar: (data: { nome: string; email: string; senha: string; perfil: string }) =>
    api.post("/usuarios/", data).then((r) => r.data),
  atualizar: (id: number, data: Partial<{ nome: string; email: string; perfil: string; ativo: boolean }>) =>
    api.put(`/usuarios/${id}`, data).then((r) => r.data),
  resetSenha: (id: number, nova_senha: string) =>
    api.post(`/usuarios/${id}/reset-senha`, { nova_senha }).then((r) => r.data),
  alterarSenha: (senha_atual: string, nova_senha: string) =>
    api.post("/auth/alterar-senha", { senha_atual, nova_senha }).then((r) => r.data),
};

// Ambientes (Salas e Laboratórios)
export const ambientesApi = {
  listar: (params?: { busca?: string; bloco?: string; tipo?: string; tag?: string; ativo?: boolean }) =>
    api.get("/ambientes/", { params }).then((r) => r.data),
  criar: (data: any) => api.post("/ambientes/", data).then((r) => r.data),
  atualizar: (id: number, data: any) => api.put(`/ambientes/${id}`, data).then((r) => r.data),
  deletar: (id: number) => api.delete(`/ambientes/${id}`).then((r) => r.data),
  deletarTodos: (params: { bloco?: string; tipo?: string; confirmar: true }) =>
    api.delete("/ambientes/", { params }).then((r) => r.data),
  template: () => api.get("/ambientes/template/download", { responseType: "blob" }),
  importar: (file: File) => {
    const form = new FormData();
    form.append("arquivo", file);
    return api.post("/ambientes/importar", form, {
      transformRequest: (data, headers) => { if (headers) delete headers["Content-Type"]; return data; },
    }).then((r) => r.data);
  },
  ocupacao: (params: { data_inicio: string; data_fim: string; bloco?: string }) =>
    api.get("/ambientes/ocupacao", { params }).then((r) => r.data),
  debugAulas: (params: { data_inicio: string; data_fim: string }) =>
    api.get("/ambientes/debug-aulas", { params }).then((r) => r.data),
};

// Contratos de Docentes
export type ContratoEventoRef = { id: number; nome_turma: string; nome_curso?: string | null };

export const contratosApi = {
  relatorio: (ativo?: boolean) =>
    api.get("/professores/contratos/relatorio", { params: ativo != null ? { ativo } : undefined }).then((r) => r.data),
  listar: (professorId: number) =>
    api.get(`/professores/${professorId}/contratos`).then((r) => r.data),
  criar: (professorId: number, data: { numero_contrato: string; valor_hora: number; total_horas_previstas: number; descricao?: string; eventos?: ContratoEventoRef[]; ativo?: boolean }) =>
    api.post(`/professores/${professorId}/contratos`, data).then((r) => r.data),
  atualizar: (professorId: number, contratoId: number, data: Partial<{ numero_contrato: string; valor_hora: number; total_horas_previstas: number; descricao: string; eventos: ContratoEventoRef[]; ativo: boolean }>) =>
    api.put(`/professores/${professorId}/contratos/${contratoId}`, data).then((r) => r.data),
  deletar: (professorId: number, contratoId: number) =>
    api.delete(`/professores/${professorId}/contratos/${contratoId}`),
};

// Controle de Pagamentos
export const pagamentosApi = {
  aulas: (params: { professor_id?: number; data_inicio?: string; data_fim?: string; status?: string }) =>
    api.get("/pagamentos/aulas", { params }).then((r) => r.data),
  encaminhar: (data: { aula_ids: number[]; contrato_id: number }) =>
    api.post("/pagamentos/encaminhar", data).then((r) => r.data),
  encaminhados: (params?: { professor_id?: number }) =>
    api.get("/pagamentos/encaminhados", { params }).then((r) => r.data),
  confirmar: (pagamento_ids: number[]) =>
    api.post("/pagamentos/confirmar", { pagamento_ids }).then((r) => r.data),
  reverter: (pagamentoId: number, observacao?: string) =>
    api.post(`/pagamentos/reverter/${pagamentoId}`, { observacao }).then((r) => r.data),
  historico: (params?: { professor_id?: number; pagamento_id?: number; limit?: number }) =>
    api.get("/pagamentos/historico", { params }).then((r) => r.data),
  relatorioExcel: (params: { status?: string; professor_id?: number }) =>
    api.get("/pagamentos/relatorio/excel", { params, responseType: "blob" }),
};

// Gestão de Ponto
export const gestaoPontoApi = {
  dados: () => api.get("/gestao-ponto/dados").then((r) => r.data),
  info: () => api.get("/gestao-ponto/info").then((r) => r.data),
  importarBase: (payload: { contacts: unknown[]; unidade: string; fileName: string }) =>
    api.post("/gestao-ponto/base", payload).then((r) => r.data),
  importarPonto: (payload: unknown) =>
    api.post("/gestao-ponto/importar", payload).then((r) => r.data),
  atualizarStatus: (occurrenceId: string, status: string) =>
    api.patch(`/gestao-ponto/ocorrencias/${encodeURIComponent(occurrenceId)}/status`, { status }).then((r) => r.data),
  atualizarStatusLote: (ids: string[], status: string) =>
    api.patch("/gestao-ponto/ocorrencias/status/lote", { ids, status }).then((r) => r.data),
};

// Contratos Virtuais
export const contratoVirtualApi = {
  listar: (professorId: number) =>
    api.get(`/professores/${professorId}/contratos-virtuais`).then((r) => r.data),
  criar: (professorId: number, data: {
    nome_completo: string; cpf: string; conta_corrente?: string; email?: string;
    telefone?: string; evento_id?: number | null; evento_nome?: string;
    ucs?: { uc_id: number; uc_nome: string }[]; modalidade: string; justificativa: string;
  }) => api.post(`/professores/${professorId}/contratos-virtuais`, data).then((r) => r.data),
  aprovar: (professorId: number, cvId: number, acao: "aprovar" | "rejeitar") =>
    api.patch(`/professores/${professorId}/contratos-virtuais/${cvId}/aprovar`, { acao }).then((r) => r.data),
  pendentes: () =>
    api.get("/professores/contratos-virtuais/pendentes").then((r) => r.data),
};

export function downloadBlob(data: Blob, filename: string) {
  const url = window.URL.createObjectURL(data);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.URL.revokeObjectURL(url);
}

// CRM de Leads
export type CrmFiltros = {
  busca?: string; campanha_id?: number; status?: string; temperatura?: string;
  vendedor_id?: number; oferta_id?: number; data_inicio?: string; data_fim?: string;
  alerta?: string; ordem?: string; page?: number; page_size?: number;
};

export const crmApi = {
  opcoes: () => api.get("/crm/opcoes").then((r) => r.data),
  leads: (params?: CrmFiltros) => api.get("/crm/leads", { params }).then((r) => r.data),
  lead: (id: number) => api.get(`/crm/leads/${id}`).then((r) => r.data),
  criar: (data: any) => api.post("/crm/leads", data).then((r) => r.data),
  atualizar: (id: number, data: any) => api.patch(`/crm/leads/${id}`, data).then((r) => r.data),
  excluir: (id: number) => api.delete(`/crm/leads/${id}`),
  atribuir: (lead_ids: number[], vendedor_id: number | null) =>
    api.post("/crm/leads/atribuir", { lead_ids, vendedor_id }).then((r) => r.data),
  distribuir: () => api.post("/crm/leads/distribuir").then((r) => r.data),
  importarCsv: (arquivo: File) => {
    const form = new FormData();
    form.append("arquivo", arquivo);
    return api.post("/crm/leads/importar-csv", form, { headers: { "Content-Type": "multipart/form-data" } }).then((r) => r.data);
  },
  exportar: (params?: CrmFiltros) => api.get("/crm/leads/exportar", { params, responseType: "blob" }),
  dashboard: (params?: CrmFiltros) => api.get("/crm/dashboard", { params }).then((r) => r.data),
  campanhas: () => api.get("/crm/campanhas").then((r) => r.data),
  criarCampanha: (data: any) => api.post("/crm/campanhas", data).then((r) => r.data),
  atualizarCampanha: (id: number, data: any) => api.put(`/crm/campanhas/${id}`, data).then((r) => r.data),
  excluirCampanha: (id: number, data: { excluir_leads: boolean; senha?: string }) =>
    api.post(`/crm/campanhas/${id}/excluir`, data).then((r) => r.data),
  excluirLeads: (lead_ids: number[], senha: string) =>
    api.post("/crm/leads/excluir", { lead_ids, senha }).then((r) => r.data),
  config: () => api.get("/crm/config").then((r) => r.data),
  salvarConfig: (data: { horas_alerta_novo?: number; dias_alerta_parcela?: number }) => api.put("/crm/config", data).then((r) => r.data),
  limpar: (data: { senha: string; confirmacao: string; incluir_campanhas: boolean }) =>
    api.post("/crm/limpar", data).then((r) => r.data),
  metaStatus: () => api.get("/crm/meta/status").then((r) => r.data),
  metaTestar: () => api.post("/crm/meta/testar").then((r) => r.data),
  metaAssinar: () => api.post("/crm/meta/assinar").then((r) => r.data),
  metaWebhookApp: () => api.post("/crm/meta/webhook-app").then((r) => r.data),
  metaSincronizar: (dias?: number) => api.post("/crm/meta/sincronizar", null, { params: dias ? { dias } : {} }).then((r) => r.data),
  /** Lê o investimento diário das campanhas nos Insights da Meta (exige ads_read no token) */
  metaSincronizarGastos: () => api.post("/crm/meta/gastos/sincronizar").then((r) => r.data),
};

// ── Dashboard: resumo ─────────────────────────────────────────────────────────
export type ItemAtencao = { texto: string; detalhe: string; data: string; evento_id: number };
export type BlocoAtencao = {
  chave: string; titulo: string; severidade: "alta" | "media" | "baixa";
  quantidade: number; link: string; itens: ItemAtencao[];
};
export type ProfFaixa = {
  professor_id: number; nome: string; tipo: string; percentual: number; status: string; horas_contratadas: number | null;
};
export type EventoResumo = { evento_id: number; nome: string; detalhe: string; data_inicio: string; data_fim: string };
export type DashboardResumo = {
  periodo: { tipo: "semana" | "mes"; inicio: string; fim: string; inicio_anterior: string; fim_anterior: string };
  kpis: {
    regencia_media: number | null; regencia_anterior: number | null; regencia_n: number;
    aulas_previstas: number; aulas_ocorridas: number; aulas_proximo_periodo: number;
    docentes_fora_hoje: number; aulas_sem_docente: number; janela_dias: number;
  };
  atencao: BlocoAtencao[];
  semana: {
    inicio: string;
    dias: { data: string; dia: string; aulas: number; sem_docente: number; hoje: boolean }[];
    fora: { professor_id: number; nome: string; tipo: string; inicio: string; fim: string; horario: string | null; hoje: boolean }[];
    salas_total: number; ocupacao_media: number | null;
    pico: { dia: string; turno: string; pct: number; salas: number } | null;
  };
  regencia: {
    por_coordenacao: { id: number | null; nome: string; media: number | null; n: number }[];
    contagem: Record<string, number>;
    abaixo: ProfFaixa[]; acima: ProfFaixa[]; n_abaixo: number; n_acima: number;
  };
  turmas: {
    inicios: EventoResumo[]; terminos: EventoResumo[]; atrasadas: EventoResumo[];
    n_inicios: number; n_terminos: number; n_atrasadas: number;
  };
  coordenacoes: { id: number; nome: string }[];
};
