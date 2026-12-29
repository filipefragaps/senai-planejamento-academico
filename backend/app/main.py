from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from app.config import settings
from app.api.v1.router import api_router


async def _aplicar_migracoes(engine) -> None:
    """Aplica ALTER TABLE incrementais compatível com PostgreSQL e SQLite."""
    from sqlalchemy import text

    is_postgres = "postgresql" in str(engine.url)

    def _col_stmt(stmt: str) -> str:
        # PostgreSQL suporta ADD COLUMN IF NOT EXISTS — evita abortar a transação
        if is_postgres:
            return stmt.replace("ADD COLUMN ", "ADD COLUMN IF NOT EXISTS ", 1)
        return stmt

    alter_stmts = [
        "ALTER TABLE nr_afastamentos ADD COLUMN horario_inicio TIME",
        "ALTER TABLE nr_afastamentos ADD COLUMN horario_fim TIME",
        "ALTER TABLE professores ADD COLUMN coordenacao_id INTEGER",
        "ALTER TABLE cursos ADD COLUMN tipo VARCHAR(50) DEFAULT 'Habilitação Técnica'",
        "ALTER TABLE atuacoes ADD COLUMN modalidade VARCHAR(50)",
        "ALTER TABLE ofertas_cursos ADD COLUMN previsao_inicio VARCHAR(100)",
        "ALTER TABLE ofertas_cursos ADD COLUMN execucao VARCHAR(100)",
        "ALTER TABLE ofertas_cursos ADD COLUMN status_cronograma VARCHAR(100)",
        "ALTER TABLE aulas ADD COLUMN unidade_curricular_id INTEGER REFERENCES unidades_curriculares(id) ON DELETE SET NULL",
        "ALTER TABLE aulas ADD COLUMN numero_aula INTEGER",
        "ALTER TABLE aulas ADD COLUMN subturma VARCHAR(20)",
        "ALTER TABLE aulas ADD COLUMN etapa VARCHAR(50)",
        "ALTER TABLE aulas ADD COLUMN turno VARCHAR(20)",
        "ALTER TABLE aulas ADD COLUMN tipo_contrato VARCHAR(20)",
        "ALTER TABLE aulas ADD COLUMN ambiente VARCHAR(100)",
        "ALTER TABLE aulas ADD COLUMN uc_nome_original VARCHAR(300)",
        "ALTER TABLE eventos ADD COLUMN oferta_id INTEGER REFERENCES ofertas_cursos(id) ON DELETE SET NULL",
        "ALTER TABLE eventos ADD COLUMN professores_preferidos JSON",
        "ALTER TABLE eventos ADD COLUMN modulo_etapa_inicial VARCHAR(50)",
        "ALTER TABLE calendario_academico ADD COLUMN letivo BOOLEAN NOT NULL DEFAULT true",
        "ALTER TABLE cursos ALTER COLUMN tipo TYPE VARCHAR(100)",
        "ALTER TABLE ambientes ADD COLUMN sigla VARCHAR(50)",
        "ALTER TABLE ofertas_cursos ADD COLUMN coordenador VARCHAR(150)",
        "ALTER TABLE ofertas_cursos ADD COLUMN desconto_percentual FLOAT",
        "ALTER TABLE ofertas_cursos ALTER COLUMN hora_aula TYPE FLOAT",
        "ALTER TABLE atuacoes ALTER COLUMN modalidade TYPE VARCHAR(200)",
        "ALTER TABLE aulas ADD COLUMN fonte VARCHAR(50)",
        "ALTER TABLE eventos ADD COLUMN tipo_modalidade VARCHAR(100)",
        "ALTER TABLE professores ADD COLUMN foto TEXT",
        "ALTER TABLE aulas ADD COLUMN grupo_aula_id INTEGER REFERENCES grupo_aula(id) ON DELETE SET NULL",
        "ALTER TABLE professores ADD COLUMN area VARCHAR(100)",
        "ALTER TABLE cursos ADD COLUMN plano_curso_nome VARCHAR(300)",
        "ALTER TABLE aulas ADD COLUMN professor2_id INTEGER",
        "ALTER TABLE aulas ADD COLUMN ambiente2 VARCHAR(100)",
        "ALTER TABLE aulas ADD COLUMN criada_por_vinculo BOOLEAN DEFAULT false",
        "ALTER TABLE crm_leads ADD COLUMN vencimento_primeira_parcela DATE",
        "ALTER TABLE crm_leads ADD COLUMN parcela_paga_em DATE",
        "ALTER TABLE crm_campanhas ADD COLUMN nomes_anteriores JSON",
        "ALTER TABLE crm_campanhas ADD COLUMN investimento_manual FLOAT",
        "ALTER TABLE crm_leads ADD COLUMN valor_matricula FLOAT",
        "ALTER TABLE professores ADD COLUMN coordenador BOOLEAN DEFAULT false",
        "ALTER TABLE diario_aulas ADD COLUMN origem VARCHAR(20) DEFAULT 'presencial'",
        "ALTER TABLE contratos_virtuais ALTER COLUMN cpf DROP NOT NULL",
        "ALTER TABLE unidades_curriculares ADD COLUMN pre_requisitos JSON",
        """CREATE TABLE IF NOT EXISTS gp_balances_mensais (
            id SERIAL PRIMARY KEY,
            matricula VARCHAR(50) NOT NULL,
            collaborator VARCHAR(300) NOT NULL,
            month VARCHAR(7) NOT NULL,
            month_label VARCHAR(7) DEFAULT '',
            initial_minutes INTEGER DEFAULT 0,
            credit_minutes INTEGER DEFAULT 0,
            debit_minutes INTEGER DEFAULT 0,
            accumulated_minutes INTEGER DEFAULT 0,
            accumulated_label VARCHAR(20) DEFAULT '',
            critical BOOLEAN DEFAULT false,
            file_name VARCHAR(300) DEFAULT '',
            area VARCHAR(300) DEFAULT '',
            supervisor VARCHAR(300) DEFAULT '',
            supervisor_email VARCHAR(300) DEFAULT '',
            updated_at TIMESTAMPTZ DEFAULT NOW(),
            CONSTRAINT uq_gp_balance_mensal UNIQUE (matricula, month)
        )""",
    ]

    # Cada ALTER TABLE em transação própria — PostgreSQL aborta toda a transação
    # se um comando falha; assim apenas o comando problemático é revertido.
    for stmt in alter_stmts:
        try:
            async with engine.begin() as conn:
                await conn.execute(text(_col_stmt(stmt)))
        except Exception:
            pass

    # Retrocompatibilidade: dados padrão
    for stmt in [
        "UPDATE atuacoes SET modalidade = 'Habilitação Técnica' WHERE modalidade IS NULL OR modalidade = ''",
        # CH total do curso = soma das UCs (presenciais + EaD); a importação gravava só a presencial
        (
            "UPDATE cursos SET carga_horaria_total = (SELECT SUM(u.carga_horaria) FROM unidades_curriculares u "
            "WHERE u.curso_id = cursos.id) "
            "WHERE (SELECT COALESCE(SUM(u.carga_horaria), 0) FROM unidades_curriculares u WHERE u.curso_id = cursos.id) > 0 "
            "AND carga_horaria_total <> (SELECT SUM(u.carga_horaria) FROM unidades_curriculares u WHERE u.curso_id = cursos.id)"
        ),
        (
            "UPDATE calendario_academico SET letivo = 0 "
            "WHERE LOWER(tipo) IN ('feriado','recesso','ferias','férias','folga',"
            "'compensacao','compensação','sem aula') AND letivo = 1"
        ),
        # Popula curso_id via oferta_id (quando a oferta tem curso_id definido)
        (
            "UPDATE eventos SET curso_id = o.curso_id "
            "FROM ofertas_cursos o "
            "WHERE eventos.curso_id IS NULL "
            "AND eventos.oferta_id = o.id "
            "AND o.curso_id IS NOT NULL"
        ),
        # Popula curso_id via código de pasta no final do nome_turma ("... - 20157")
        # ou do campo disciplina ("NOME DO CURSO - 20157")
        (
            "UPDATE eventos SET curso_id = c.id "
            "FROM cursos c "
            "WHERE eventos.curso_id IS NULL "
            "AND c.ativo = true "
            "AND ("
            "  eventos.nome_turma LIKE '% - ' || c.codigo "
            "  OR eventos.disciplina LIKE '% - ' || c.codigo"
            ")"
        ),
        # Popula curso_id via oferta cujo codigo_evento bate com o id do evento
        (
            "UPDATE eventos SET curso_id = o.curso_id "
            "FROM ofertas_cursos o "
            "WHERE eventos.curso_id IS NULL "
            "AND o.codigo_evento = eventos.id::text "
            "AND o.curso_id IS NOT NULL"
        ),
        # Popula tipo_modalidade via oferta_id direto
        (
            "UPDATE eventos SET tipo_modalidade = o.modalidade "
            "FROM ofertas_cursos o "
            "WHERE eventos.tipo_modalidade IS NULL "
            "AND eventos.oferta_id = o.id"
        ),
        # Popula tipo_modalidade via curso_id direto
        (
            "UPDATE eventos SET tipo_modalidade = c.tipo "
            "FROM cursos c "
            "WHERE eventos.tipo_modalidade IS NULL "
            "AND eventos.curso_id = c.id "
            "AND c.tipo IS NOT NULL AND c.tipo <> ''"
        ),
        # Popula tipo_modalidade pelo código da pasta no campo disciplina
        # disciplina tem formato "NOME DO CURSO - PASTA_CODE" (ex: "TECNOLOGIA EM AUTO... - 19043")
        # Curso.codigo = pasta code (ex: "19043")
        (
            "UPDATE eventos SET tipo_modalidade = c.tipo "
            "FROM cursos c "
            "WHERE eventos.tipo_modalidade IS NULL "
            "AND c.tipo IS NOT NULL AND c.tipo <> '' "
            "AND eventos.disciplina LIKE ('% - ' || c.codigo)"
        ),
        # Popula tipo_modalidade pelo nome do curso no início do campo disciplina
        # Cobre eventos cujo disciplina começa com o nome do curso
        (
            "UPDATE eventos SET tipo_modalidade = c.tipo "
            "FROM cursos c "
            "WHERE eventos.tipo_modalidade IS NULL "
            "AND c.tipo IS NOT NULL AND c.tipo <> '' "
            "AND eventos.disciplina ILIKE (c.nome || '%')"
        ),
        # Aulas passadas que não foram remarcadas/canceladas → Realizada
        (
            "UPDATE aulas SET status = 'Realizada' "
            "WHERE data < CURRENT_DATE "
            "AND status NOT IN ('Remarcada', 'Cancelada', 'Realizada')"
        ),
        # Oferta com 'TURMA INICIADA' → evento vinculado vira Ativo
        (
            "UPDATE eventos SET status = 'Ativo' "
            "WHERE status = 'Planejado' "
            "AND oferta_id IN (SELECT id FROM ofertas_cursos WHERE status = 'TURMA INICIADA')"
        ),
        # Fallback data: eventos sem oferta_id que já iniciaram → Ativo
        (
            "UPDATE eventos SET status = 'Ativo' "
            "WHERE status = 'Planejado' "
            "AND oferta_id IS NULL "
            "AND data_inicio <= CURRENT_DATE "
            "AND data_fim >= CURRENT_DATE"
        ),
        # Oferta com 'CONCLUÍDA' → evento vinculado vira Concluído
        (
            "UPDATE eventos SET status = 'Concluído' "
            "WHERE status = 'Ativo' "
            "AND oferta_id IN (SELECT id FROM ofertas_cursos WHERE status = 'CONCLUÍDA')"
        ),
        # Nota: não revertemos automaticamente eventos Concluídos — o status manual do usuário é respeitado.
    ]:
        try:
            async with engine.begin() as conn:
                await conn.execute(text(stmt))
        except Exception:
            pass


# Coordenadores que ficavam fixos no código das telas de oferta (antes do cadastro em Professores)
_COORDENADORES_LEGADO = [
    "VIRGILIO CAPARELLI FONSECA", "TIAGO ALVES BARROS ROSA", "MARCOS MESSIAS DA CRUZ", "HÉLIA MARIA DE FARIA",
    "WELLINGTON MARIANO DOS PASSOS", "WANDERSON RAINER HILÁRIO DE ARAÚJO", "WILLIAM CARLOS DE ANDRADE",
    "LEANDRA PEREIRA DA SILVA",
]


async def _seed_coordenadores(engine) -> None:
    """Uma única vez: marca como coordenador os professores com os nomes da antiga lista fixa.

    O marcador em crm_config (tabela chave/valor) evita refazer a marcação depois que o usuário editar.
    """
    import logging
    import unicodedata
    from sqlalchemy import text

    def norm(s: str) -> str:
        s = unicodedata.normalize("NFD", s or "")
        return " ".join("".join(c for c in s if unicodedata.category(c) != "Mn").upper().split())

    async with engine.begin() as conn:
        if (await conn.execute(text("SELECT 1 FROM crm_config WHERE chave = 'seed_coordenadores_v1'"))).fetchone():
            return
        alvos = {norm(n) for n in _COORDENADORES_LEGADO}
        profs = (await conn.execute(text("SELECT id, nome FROM professores"))).fetchall()
        ids = [pid for pid, nome in profs if norm(nome) in alvos]
        for pid in ids:
            await conn.execute(text("UPDATE professores SET coordenador = :v WHERE id = :id"), {"v": True, "id": pid})
        await conn.execute(text("INSERT INTO crm_config (chave, valor) VALUES ('seed_coordenadores_v1', :v)"),
                           {"v": f"{len(ids)} marcado(s)"})
    logging.getLogger("app").info("Coordenadores marcados a partir da lista antiga: %s", len(ids))


async def _seed_admin(engine) -> None:
    """Cria o usuário admin inicial se não existir (via env vars ADMIN_EMAIL e ADMIN_SENHA)."""
    admin_email = getattr(settings, "ADMIN_EMAIL", None)
    admin_senha = getattr(settings, "ADMIN_SENHA", None)
    if not admin_email or not admin_senha:
        return
    from sqlalchemy import text
    from app.core.security import hash_password
    async with engine.begin() as conn:
        row = await conn.execute(text("SELECT id FROM usuarios WHERE email = :e"), {"e": admin_email})
        if row.fetchone():
            return
        await conn.execute(
            text("INSERT INTO usuarios (nome, email, hashed_password, perfil, ativo) VALUES (:n, :e, :h, 'admin', :a)"),
            {"n": "Administrador", "e": admin_email, "h": hash_password(admin_senha), "a": True},
        )


async def _loop_sincronizacao_meta() -> None:
    """Sincronização de segurança dos leads da Meta (cobre avisos de webhook perdidos)."""
    import asyncio
    import logging
    from app.database import AsyncSessionLocal
    from app.services import meta_leads

    log = logging.getLogger("crm.meta")
    await asyncio.sleep(60)  # deixa o servidor terminar de subir
    while True:
        if meta_leads.configurado():
            async with AsyncSessionLocal() as db:
                try:
                    res = await meta_leads.sincronizar(db)
                    await db.commit()
                    log.info("Sincronização Meta: %s novo(s), %s já existente(s)", res["inseridos"], res["duplicados"])
                except Exception as e:  # noqa: BLE001 — a rotina nunca pode derrubar o servidor
                    await db.rollback()
                    msg = str(e) if isinstance(e, meta_leads.MetaErro) else f"{type(e).__name__}"
                    log.warning("Sincronização Meta falhou: %s", msg)
                    try:
                        await meta_leads.registrar_erro(db, f"Sincronização automática: {msg}")
                        await db.commit()
                    except Exception:  # noqa: BLE001
                        await db.rollback()
            # Investimento das campanhas (Insights): falha aqui não afeta os leads
            async with AsyncSessionLocal() as db:
                try:
                    await meta_leads.sincronizar_gastos(db, forcar=False)
                    await db.commit()
                except Exception as e:  # noqa: BLE001
                    await db.rollback()
                    msg = str(e) if isinstance(e, meta_leads.MetaErro) else f"{type(e).__name__}"
                    log.warning("Leitura do investimento na Meta falhou: %s", msg)
                    try:
                        await meta_leads._registrar(db, "meta_gastos_erro", {"em": meta_leads.svc.agora().isoformat(), "mensagem": msg})
                        await db.commit()
                    except Exception:  # noqa: BLE001
                        await db.rollback()
        await asyncio.sleep(settings.META_SYNC_MINUTOS * 60)


@asynccontextmanager
async def lifespan(app: FastAPI):
    import asyncio
    from app.database import create_tables, engine
    await create_tables()
    await _aplicar_migracoes(engine)
    await _seed_admin(engine)
    try:
        await _seed_coordenadores(engine)
    except Exception:  # noqa: BLE001 — nunca impede o servidor de subir
        import logging
        logging.getLogger("app").exception("Falha ao marcar coordenadores iniciais")
    tarefa = asyncio.create_task(_loop_sincronizacao_meta()) if settings.META_SYNC_MINUTOS > 0 else None
    yield
    if tarefa:
        tarefa.cancel()


app = FastAPI(
    title=settings.PROJECT_NAME,
    description="Sistema Inteligente de Planejamento Acadêmico com IA — SENAI",
    version="1.0.0",
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan,
)

# Respostas grandes (ex.: painel da Gestão de Ponto) vão compactadas
app.add_middleware(GZipMiddleware, minimum_size=2048)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(api_router, prefix=settings.API_V1_STR)


@app.get("/", include_in_schema=False)
async def root():
    return JSONResponse({"sistema": settings.PROJECT_NAME, "versao": "1.0.0", "docs": "/docs"})


@app.get("/health", include_in_schema=False)
async def health():
    return {"status": "ok"}
