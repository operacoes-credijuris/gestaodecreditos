-- 0084 — Precificação de precatórios, Etapa 1 (parte 2 de 3): cadastro.
--
-- Segunda das três migrações da Etapa 1 da Especificação Central (seções 7,
-- 9, 13 e 14). Depende da 0083 (papéis, auditoria e versões de regra).
--
-- O QUE CRIA
--
--   prec_ente                    Entidade devedora: União, Estado, DF,
--                                Município, autarquia ou fundação.
--   prec_credito                 O crédito, ligado ao card do Kommo
--                                (kommo_leads) e, quando houver operação, à
--                                linha de processos.
--   prec_valor_credito           Cada valor do crédito, um por linha, com
--                                data-base, fonte e origem: valor atualizado,
--                                deduções do art. 2º, VI, da Res. CNJ 705,
--                                valor líquido disponível e fração cedida.
--   prec_evento_normativo        Fatos da EC 143 no crédito: câmara de
--                                conciliação, compensação do § 5º-F, janela de
--                                transição, lista reapresentada.
--   prec_incidente_conformidade  O incidente de conformidade da Res. CNJ 716,
--                                total ou parcial, com efeito e situação.
--   prec_incidente_evento        Os passos do incidente, com o prazo de
--                                acompanhamento de cinco dias úteis.
--   prec_perfil_precificacao     Para quem se precifica (C13): TIR-base,
--                                prêmio de risco e limites, por versão.
--   prec_tabela_custos           Outros custos (comissão fixa, taxas), por
--                                vigência. Emolumentos não ficam aqui.
--   prec_prazo_liberacao         Prazo entre depósito e disponibilidade, por
--                                tribunal (C4).
--   prec_condicao_camara         Condições oficiais da câmara de conciliação,
--                                versionadas por exercício (C15).
--   prec_valor_credito_vigente   Vista (só leitura) com o valor vigente de
--                                cada cadeia de correções.
--
-- O QUE ALTERA
--
--   emolumentos_uf (0053)        Ganha a BASE DE PRECATÓRIO da regra local
--                                (C21), em colunas próprias. O campo de base
--                                que o motor de RPV já usa, dentro de
--                                "tabela", não é tocado: valor novo ali seria
--                                lido como "preco" pelo motor de RPV, e o
--                                cálculo de RPV mudaria sem ninguém pedir.
--
-- O QUE SEMEIA
--
--   Perfil-base interno, versão 1: TIR de 35,28% a.a. para desenvolvimento e
--   testes, sem custos. Configurável; não é política da empresa.
--   Regra "res_cnj_716_prazos", versão 1: os prazos intermediários do
--   incidente. Só acompanhamento: nenhum prazo final, nenhuma duração.
--
-- QUEM LÊ E QUEM GRAVA
--   Leitura: quem tem algum papel no módulo.
--   Cadastro (ente, crédito, valores, eventos, incidente): operador e
--   analista.
--   Configuração (perfis, custos, prazos de liberação, condições da câmara,
--   base de emolumento): só o administrador do módulo.
--   Nada se apaga. Valores, passos do incidente e condições da câmara nem se
--   editam: corrigir é gravar registro novo que aponta para o anterior. Cada
--   registro tem no máximo uma correção, e só o vigente pode ser corrigido.
--
-- Segura para rodar mais de uma vez. Roda numa transação única: se qualquer
-- instrução falhar, nada fica aplicado.

begin;


-- ===========================================================================
-- 0. FUNÇÕES DE APOIO
-- ===========================================================================

-- Protege linhas de configuração versionadas (perfis, custos, prazos): na
-- gravação, quem e quando vêm do banco; depois disso, a única mudança é
-- encerrar a vigência, uma vez. Mesmo princípio de prec_regra_versao (0083).
create or replace function public.prec_vigencia_protege()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if TG_OP = 'INSERT' then
    new.criado_por := auth.uid();
    new.criado_em  := now();
    return new;
  end if;

  if (to_jsonb(new) - 'vigente_ate') is distinct from (to_jsonb(old) - 'vigente_ate') then
    raise exception
      '% não se edita: encerre a vigência e grave a versão seguinte.', TG_TABLE_NAME;
  end if;

  if old.vigente_ate is not null then
    raise exception
      '% já encerrado não muda.', TG_TABLE_NAME;
  end if;

  return new;
end $$;

-- Carimba quem gravou e quando, nas tabelas de cadastro que podem ser
-- atualizadas, e impede trocar o autor original.
create or replace function public.prec_carimba()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if TG_OP = 'INSERT' then
    new.criado_por    := auth.uid();
    new.criado_em     := now();
    new.atualizado_em := now();
    return new;
  end if;

  new.id            := old.id;
  new.criado_por    := old.criado_por;
  new.criado_em     := old.criado_em;
  new.atualizado_em := now();
  return new;
end $$;

-- Só carimba quem gravou, nas tabelas que não se editam.
create or replace function public.prec_carimba_insercao()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.criado_por := auth.uid();
  new.criado_em  := now();
  return new;
end $$;

-- Recusa DELETE nas tabelas que não se apagam (crédito e ente se arquivam;
-- configuração encerra a vigência). Vale até para o SQL Editor.
create or replace function public.prec_sem_apagar()
returns trigger
language plpgsql
as $$
begin
  raise exception
    '% não se apaga: arquive ou encerre a vigência.', TG_TABLE_NAME;
end $$;

-- Soma dias úteis contando só segunda a sexta. Feriados e recesso NÃO são
-- descontados: por isso todo prazo calculado com ela é gravado como estimado.
create or replace function public.prec_soma_dias_uteis(p_inicio date, p_dias int)
returns date
language plpgsql
immutable
as $$
declare
  d date := p_inicio;
  n int  := 0;
begin
  if p_inicio is null or p_dias is null or p_dias <= 0 then
    return p_inicio;
  end if;
  while n < p_dias loop
    d := d + 1;
    if extract(isodow from d) < 6 then
      n := n + 1;
    end if;
  end loop;
  return d;
end $$;


-- ===========================================================================
-- 1. ENTE DEVEDOR
-- ===========================================================================

create table if not exists public.prec_ente (
  id              uuid        primary key default gen_random_uuid(),
  nome            text        not null,
  esfera          text        not null
                  constraint prec_ente_esfera
                  check (esfera in ('federal', 'estadual', 'distrital', 'municipal')),
  tipo            text        not null default 'direta'
                  constraint prec_ente_tipo
                  check (tipo in ('direta', 'autarquia', 'fundacao', 'outro')),
  uf              char(2)
                  constraint prec_ente_uf check (uf is null or uf = upper(uf)),
  id_siconfi      bigint,                 -- id do ente no SICONFI (Radar)
  regime_pagamento text
                  constraint prec_ente_regime check (regime_pagamento in ('comum', 'especial')),
  tribunais       text[]      not null default '{}',
  arquivado       boolean     not null default false,  -- ente não se apaga
  observacao      text,
  criado_por      uuid,
  criado_em       timestamptz not null default now(),
  atualizado_em   timestamptz not null default now()
);

create unique index if not exists prec_ente_siconfi
  on public.prec_ente (id_siconfi, tipo)
  where id_siconfi is not null;

comment on table public.prec_ente is
  'Entidade devedora dos créditos do módulo de precificação. Não se apaga: arquivado = true.';


-- ===========================================================================
-- 2. CRÉDITO
-- ===========================================================================

create table if not exists public.prec_credito (
  id                      uuid        primary key default gen_random_uuid(),
  -- Origem do cadastro: o card do Kommo. A operação, quando existir, é a
  -- linha de processos (C20, validado antes da Etapa 5).
  kommo_lead_id           bigint      references public.kommo_leads (kommo_lead_id) on delete set null,
  processo_id             uuid        references public.processos (id) on delete set null,
  ente_id                 uuid        references public.prec_ente (id),
  processo_cnj            text,               -- processo de origem
  numero_precatorio       text,
  tribunal                text,
  -- C22: precatório ou RPV. A Res. CNJ 705 só alcança precatório.
  tipo_requisicao         text        not null default 'precatorio'
                          constraint prec_credito_tipo_requisicao
                          check (tipo_requisicao in ('precatorio', 'rpv')),
  -- C22: antes da apresentação, é negócio pré-precatório (Res. 705, art. 19).
  -- Obrigatório no precatório e vazio na RPV.
  situacao_apresentacao   text
                          constraint prec_credito_situacao_apresentacao
                          check (situacao_apresentacao in ('pre_precatorio', 'apresentado')),
  data_apresentacao       date,               -- define a LOA pelo corte de 1º/02
  loa                     int
                          constraint prec_credito_loa check (loa is null or loa between 2000 and 2100),
  natureza                text
                          constraint prec_credito_natureza check (natureza in ('alimentar', 'comum')),
  -- De quem é o crédito: o principal ou honorários destacados, que têm
  -- titularidade própria (Res. 705, art. 4º, § 3º; EC 143, art. 100, § 5º-E, IV).
  objeto                  text
                          constraint prec_credito_objeto
                          check (objeto in ('principal', 'honorarios_contratuais',
                                            'honorarios_sucumbenciais', 'outro')),
  superpreferencia        boolean,            -- do cedente; não passa ao cessionário (C14)
  titular_ente_federativo boolean     not null default false,  -- EC 143, § 5º-F (C17)
  natureza_previdenciaria boolean     not null default false,  -- art. 195, §§ 20 a 25
  obrigacao_concessao     boolean     not null default false,  -- art. 175-A: fora do art. 100
  -- C22: liga o negócio pré-precatório ao precatório expedido depois, quando
  -- forem registros diferentes. A cadeia fica preservada.
  credito_origem_id       uuid        references public.prec_credito (id),
  arquivado               boolean     not null default false,  -- crédito não se apaga
  observacao              text,
  criado_por              uuid,
  criado_em               timestamptz not null default now(),
  atualizado_em           timestamptz not null default now(),

  constraint prec_credito_apresentacao_precatorio check (
    (tipo_requisicao = 'precatorio' and situacao_apresentacao is not null)
    or (tipo_requisicao = 'rpv' and situacao_apresentacao is null)
  ),
  constraint prec_credito_origem_outro check (credito_origem_id is distinct from id)
);

create index if not exists prec_credito_kommo   on public.prec_credito (kommo_lead_id);
create index if not exists prec_credito_ente    on public.prec_credito (ente_id);
create index if not exists prec_credito_cnj     on public.prec_credito (processo_cnj);
create index if not exists prec_credito_origem  on public.prec_credito (credito_origem_id);

comment on table public.prec_credito is
  'Crédito do módulo de precificação, ligado ao card do Kommo. Não se apaga: arquivado = true.';


-- ===========================================================================
-- 3. VALORES DO CRÉDITO
-- ===========================================================================
-- Um valor por linha, nunca editado. Corrigir = gravar linha nova com
-- substitui_id apontando para a anterior.
--
-- Cadeia = crédito + tipo + item. Em cada cadeia há UM valor vigente: o que
-- nenhum outro substituiu. O banco garante:
--   - uma linha é substituída no máximo uma vez (índice único em substitui_id);
--   - só o valor vigente pode ser substituído;
--   - não se grava um segundo valor "do zero" numa cadeia que já tem vigente.
-- Quando o mesmo tipo tem mesmo mais de um valor ao mesmo tempo (duas
-- penhoras, duas cessões anteriores), a intenção é explícita: cada um leva um
-- item diferente e forma a própria cadeia.

create table if not exists public.prec_valor_credito (
  id              uuid        primary key default gen_random_uuid(),
  credito_id      uuid        not null references public.prec_credito (id),
  tipo            text        not null
                  constraint prec_valor_credito_tipo check (tipo in (
                    'valor_requisitado',
                    'valor_atualizado',               -- Res. 705, art. 8º, II, a
                    -- Deduções do valor líquido disponível (Res. 705, art. 2º, VI)
                    'deducao_tributos',
                    'deducao_contribuicoes',
                    'deducao_honorarios',             -- inclui contratuais destacados
                    'deducao_penhora',
                    'deducao_bloqueio',
                    'deducao_cessao_anterior',
                    'deducao_pagamento_parcial',
                    'deducao_preferencia_satisfeita',
                    'deducao_valor_utilizado',
                    'deducao_deposito_liberado',
                    'deducao_outra_constricao',
                    'valor_liquido_disponivel',       -- Res. 705, art. 2º, VI, e art. 8º, II, b
                    'fracao_cedida',                  -- Res. 705, art. 8º, IV
                    'valor_adquirido'
                  )),
  -- Vazio = valor único do tipo. Preenchido = um de vários valores do mesmo
  -- tipo ao mesmo tempo (ex.: "penhora proc. 0001234-..."). Não muda na
  -- correção.
  item            text
                  constraint prec_valor_credito_item check (item is null or btrim(item) <> ''),
  valor           numeric
                  constraint prec_valor_credito_valor check (valor is null or valor >= 0),
  -- Fração cedida também em % do valor líquido disponível (art. 8º, IV).
  percentual      numeric
                  constraint prec_valor_credito_percentual check (percentual is null or (percentual > 0 and percentual <= 1)),
  data_base       date,
  -- Origem do número: confirmado em documento, informado pela equipe,
  -- calculado ou estimado. Texto livre do card do Kommo entra como 'informado'.
  origem          text        not null
                  constraint prec_valor_credito_origem
                  check (origem in ('confirmado', 'informado', 'calculado', 'estimado')),
  fonte           text,       -- documento, link ou tabela
  observacao      text,
  substitui_id    uuid        references public.prec_valor_credito (id),
  criado_por      uuid,
  criado_em       timestamptz not null default now(),

  constraint prec_valor_credito_tem_numero check (
    valor is not null or (tipo = 'fracao_cedida' and percentual is not null)
  ),
  constraint prec_valor_credito_percentual_so_fracao check (
    percentual is null or tipo = 'fracao_cedida'
  ),
  constraint prec_valor_credito_nao_substitui_a_si check (substitui_id is distinct from id)
);

create index if not exists prec_valor_credito_credito
  on public.prec_valor_credito (credito_id, tipo, criado_em desc);

-- Uma linha é substituída no máximo uma vez: a cadeia não se ramifica. Vale
-- mesmo se o gatilho abaixo for desligado.
create unique index if not exists prec_valor_credito_substituicao_unica
  on public.prec_valor_credito (substitui_id)
  where substitui_id is not null;

-- Guarda da cadeia. A trava (advisory lock) põe em fila as gravações da mesma
-- cadeia, para que duas correções ou dois valores "do zero" gravados ao mesmo
-- tempo não deixem dois vigentes.
create or replace function public.prec_valor_credito_confere()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ant     public.prec_valor_credito;
  v_vigente uuid;
begin
  -- Espaços acidentais nas pontas não criam cadeia nova. Item em branco
  -- continua recusado pela constraint prec_valor_credito_item.
  if new.item is not null then
    new.item := btrim(new.item);
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    'prec_valor_credito|' || new.credito_id::text || '|' || new.tipo || '|' || coalesce(new.item, ''), 0));

  select v.id into v_vigente
    from public.prec_valor_credito v
   where v.credito_id = new.credito_id
     and v.tipo = new.tipo
     and v.item is not distinct from new.item
     and not exists (select 1 from public.prec_valor_credito n where n.substitui_id = v.id)
   limit 1;

  if new.substitui_id is null then
    if v_vigente is not null then
      raise exception
        'Já existe valor vigente de % para este crédito (id %). Para corrigir, grave com substitui_id = esse id. Para outro valor do mesmo tipo ao mesmo tempo, informe um item diferente.',
        new.tipo, v_vigente;
    end if;
    return new;
  end if;

  select * into v_ant from public.prec_valor_credito where id = new.substitui_id;

  if v_ant.credito_id is distinct from new.credito_id
     or v_ant.tipo is distinct from new.tipo
     or v_ant.item is distinct from new.item then
    raise exception
      'A substituição precisa ser do mesmo crédito, do mesmo tipo de valor e do mesmo item.';
  end if;

  if v_ant.id is distinct from v_vigente then
    raise exception
      'Só o valor vigente pode ser substituído. O vigente desta cadeia é %.', v_vigente;
  end if;

  return new;
end $$;

-- O valor vigente de cada cadeia. Só leitura; respeita as permissões de quem
-- consulta (security_invoker).
create or replace view public.prec_valor_credito_vigente
  with (security_invoker = true) as
select v.*
  from public.prec_valor_credito v
 where not exists (select 1 from public.prec_valor_credito n where n.substitui_id = v.id);

comment on view public.prec_valor_credito_vigente is
  'Valor vigente de cada cadeia (crédito + tipo + item): o que nenhum outro substituiu.';

comment on table public.prec_valor_credito is
  'Valores do crédito, um por linha, imutáveis. Correção = linha nova com substitui_id. '
  'Um valor vigente por cadeia (crédito + tipo + item): ver prec_valor_credito_vigente.';


-- ===========================================================================
-- 4. EVENTOS NORMATIVOS (EC 143)
-- ===========================================================================
-- O incidente de conformidade tem tabela própria (seção 5).

create table if not exists public.prec_evento_normativo (
  id                    uuid        primary key default gen_random_uuid(),
  credito_id            uuid        not null references public.prec_credito (id),
  tipo                  text        not null
                        constraint prec_evento_normativo_tipo check (tipo in (
                          'camara_conciliacao',        -- art. 100, §§ 5º-D e 5º-E (C15)
                          'compensacao_5f',            -- art. 100, § 5º-F (C17)
                          'janela_transicao_ec143',    -- EC 143, art. 3º (C18)
                          'lista_reapresentada',       -- EC 143, art. 3º, § 1º (C18)
                          'outro'
                        )),
  dispositivo           text        not null,
  data_inicio           date,
  motivo                text,
  situacao              text        not null default 'aberto'
                        constraint prec_evento_normativo_situacao
                        check (situacao in ('aberto', 'encerrado')),
  data_encerramento     date,
  resultado             text,
  -- Qual previsão este evento deixou desatualizada (a chave estrangeira entra
  -- na 0085, junto com a tabela de previsões).
  previsao_afetada_id   uuid,
  fonte                 text,
  criado_por            uuid,
  criado_em             timestamptz not null default now(),
  atualizado_em         timestamptz not null default now(),

  constraint prec_evento_normativo_encerramento check (
    situacao = 'aberto' or data_encerramento is not null
  )
);

create index if not exists prec_evento_normativo_credito
  on public.prec_evento_normativo (credito_id, tipo);

comment on table public.prec_evento_normativo is
  'Fatos da EC 143 no crédito (câmara, compensação do § 5º-F, transição). '
  'O incidente de conformidade fica em prec_incidente_conformidade.';


-- ===========================================================================
-- 5. INCIDENTE DE CONFORMIDADE (Res. CNJ 716/2026)
-- ===========================================================================

create table if not exists public.prec_incidente_conformidade (
  id                        uuid        primary key default gen_random_uuid(),
  credito_id                uuid        not null references public.prec_credito (id),
  numero_cnj                text,               -- número do incidente no CNJ
  -- Só a entidade devedora do precatório requer (Res. 716, art. 2º).
  entidade_requerente_id    uuid        not null references public.prec_ente (id),
  orgao_representacao       text,               -- AGU, PGE, procuradoria municipal...
  -- Hipótese do art. 2º, I a VII.
  hipotese                  text        not null
                            constraint prec_incidente_hipotese check (hipotese in (
                              'fraude_simulacao',                 -- I
                              'irregularidade_expedicao',         -- II
                              'divergencia_titulo',               -- III
                              'erro_calculo_atualizacao',         -- IV
                              'duplicidade_parcela_satisfeita',   -- V
                              'irregularidade_identificacao',     -- VI
                              'falta_comunicacao_cessao'          -- VII
                            )),
  data_requerimento         date        not null,
  -- Questionamento total ou parcial (art. 3º).
  abrangencia               text        not null
                            constraint prec_incidente_abrangencia check (abrangencia in ('total', 'parcial')),
  valor_controvertido       numeric     constraint prec_incidente_valor_contr check (valor_controvertido is null or valor_controvertido >= 0),
  fracao_controvertida      numeric     constraint prec_incidente_fracao_contr check (fracao_controvertida is null or (fracao_controvertida > 0 and fracao_controvertida <= 1)),
  valor_nao_atingido        numeric     constraint prec_incidente_valor_nao   check (valor_nao_atingido is null or valor_nao_atingido >= 0),
  fracao_nao_atingida       numeric     constraint prec_incidente_fracao_nao  check (fracao_nao_atingida is null or (fracao_nao_atingida >= 0 and fracao_nao_atingida < 1)),
  -- Admissibilidade pelo relator (art. 3º, § 1º).
  data_conclusao_relator    date,
  data_admissibilidade      date,
  resultado_admissibilidade text
                            constraint prec_incidente_admissibilidade
                            check (resultado_admissibilidade in ('admitido', 'inadmitido')),
  -- Efeito produzido (art. 5º): registrado como fato, nunca deduzido.
  efeito                    text
                            constraint prec_incidente_efeito
                            check (efeito in ('impedido_apresentacao', 'suspenso_pagamento')),
  -- Limitação dos efeitos à parcela atingida (art. 5º, § 2º): só com decisão
  -- fundamentada do relator ou da Câmara.
  efeitos_limitados_parcela boolean     not null default false,
  decisao_limitacao         text,
  data_decisao_limitacao    date,
  situacao                  text        not null default 'requerido'
                            constraint prec_incidente_situacao check (situacao in (
                              'requerido', 'admitido', 'inadmitido', 'em_instrucao',
                              'em_julgamento', 'em_saneamento',
                              'conformidade_homologada', 'incidente_encerrado'
                            )),
  -- Saneamento pelo juízo (art. 6º).
  data_envio_saneamento     date,
  data_comprovacao_saneamento date,
  decisao_final             text,
  data_decisao_final        date,
  data_encerramento         date,
  resultado_final           text
                            constraint prec_incidente_resultado check (resultado_final in (
                              'prosseguimento_autorizado', 'suspensao_levantada',
                              'inadmitido', 'outro'
                            )),
  fonte                     text,
  observacao                text,
  criado_por                uuid,
  criado_em                 timestamptz not null default now(),
  atualizado_em             timestamptz not null default now(),

  -- Os seis estados da decisão de 22/12/2026, calculados a partir dos campos
  -- acima, para o Motor 1 e a tela lerem direto. Um incidente pode estar em
  -- mais de um ao mesmo tempo (ex.: parcial e em saneamento).
  estados                   text[]      generated always as (
    array_remove(array[
      case when efeito = 'impedido_apresentacao'
            and situacao not in ('conformidade_homologada', 'incidente_encerrado', 'inadmitido')
           then 'impedido_apresentacao' end,
      case when efeito = 'suspenso_pagamento'
            and situacao not in ('conformidade_homologada', 'incidente_encerrado', 'inadmitido')
           then 'suspenso_pagamento' end,
      case when abrangencia = 'parcial' then 'incidente_parcial' end,
      case when situacao = 'em_saneamento'           then 'em_saneamento' end,
      case when situacao = 'conformidade_homologada' then 'conformidade_homologada' end,
      case when situacao = 'incidente_encerrado'     then 'incidente_encerrado' end
    ], null)
  ) stored,

  -- Parcial exige a parcela e o valor controvertidos (art. 3º).
  constraint prec_incidente_parcial_identificado check (
    abrangencia = 'total'
    or valor_controvertido is not null
    or fracao_controvertida is not null
  ),
  -- Efeito limitado à parcela: só em incidente parcial, com a decisão
  -- fundamentada registrada (texto) e a data dela (art. 5º, § 2º).
  constraint prec_incidente_limitacao check (
    not efeitos_limitados_parcela
    or (abrangencia = 'parcial'
        and data_decisao_limitacao is not null
        and nullif(btrim(decisao_limitacao), '') is not null)
  ),
  constraint prec_incidente_encerramento check (
    situacao <> 'incidente_encerrado' or data_encerramento is not null
  )
);

create index if not exists prec_incidente_credito
  on public.prec_incidente_conformidade (credito_id, situacao);

-- Regras que dependem de outra tabela: o requerente é a entidade devedora do
-- crédito (R40), e RPV não tem incidente (art. 100, § 5º-A, é de precatório).
create or replace function public.prec_incidente_confere()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ente uuid;
  v_tipo text;
begin
  select ente_id, tipo_requisicao into v_ente, v_tipo
    from public.prec_credito where id = new.credito_id;

  if v_tipo = 'rpv' then
    raise exception
      'Incidente de conformidade é de precatório; este crédito é RPV.';
  end if;

  if v_ente is null then
    raise exception
      'Cadastre a entidade devedora do crédito antes de registrar o incidente (Res. CNJ 716, art. 2º).';
  end if;

  if new.entidade_requerente_id is distinct from v_ente then
    raise exception
      'Só a entidade devedora do precatório requer o incidente (Res. CNJ 716, art. 2º).';
  end if;

  return new;
end $$;

comment on table public.prec_incidente_conformidade is
  'Incidente de conformidade (Res. CNJ 716/2026), total ou parcial. A coluna estados '
  'traz impedido_apresentacao, suspenso_pagamento, incidente_parcial, em_saneamento, '
  'conformidade_homologada e incidente_encerrado.';


-- ---------------------------------------------------------------------------
-- Passos do incidente
-- ---------------------------------------------------------------------------
-- Cada passo é um fato datado e não se edita.
--
-- Prazo. Nos passos que têm prazo na regra vigente "res_cnj_716_prazos", o
-- banco produz os dias úteis, a data estimada e a versão da regra; valor
-- diferente enviado pelo usuário é recusado. Nos demais passos o usuário pode
-- informar os dias, a data é sempre calculada pelo banco e o prazo fica
-- marcado como "informado". A contagem é de segunda a sexta, sem feriados nem
-- recesso: é estimativa de acompanhamento e alerta (R38), nunca duração do
-- incidente nem data de recebimento. Override de prazo da regra não existe
-- nesta versão; se vier, será explícito, restrito e auditado.
--
-- Correção = passo novo com corrige_id: do mesmo incidente; tipo diferente só
-- com motivo_correcao; cada passo tem no máximo uma correção.

create table if not exists public.prec_incidente_evento (
  id                   uuid        primary key default gen_random_uuid(),
  incidente_id         uuid        not null references public.prec_incidente_conformidade (id),
  tipo                 text        not null
                       constraint prec_incidente_evento_tipo check (tipo in (
                         'requerimento',
                         'conclusao_ao_relator',          -- abre prazo: admissibilidade
                         'admissibilidade',
                         'comunicacao_tribunal_juizo',
                         'pedido_informacoes',            -- abre prazo: informações
                         'informacoes_autoridade',
                         'intimacao_credor',              -- abre prazo: credor
                         'manifestacao_credor',
                         'vista_pgr',                     -- abre prazo: PGR
                         'parecer_pgr',
                         'parecer_oab',
                         'fim_instrucao',
                         'julgamento',
                         'envio_saneamento',
                         'conclusao_saneamento',          -- abre prazo: comprovação
                         'comprovacao_saneamento',
                         'prosseguimento_autorizado',
                         'suspensao_levantada',
                         'encerramento',
                         'outro'
                       )),
  data                 date        not null,
  prazo_dias_uteis     int         constraint prec_incidente_evento_prazo check (prazo_dias_uteis is null or prazo_dias_uteis > 0),
  prazo_estimado_ate   date,       -- estimado: feriados e recesso não descontados
  regra_versao_id      uuid        references public.prec_regra_versao (id),
  -- 'regra' = produzido pelo banco a partir da regra vigente;
  -- 'informado' = dias informados pelo usuário num passo sem prazo na regra.
  prazo_origem         text
                       constraint prec_incidente_evento_prazo_origem
                       check (prazo_origem in ('regra', 'informado')),
  documento            text,
  fonte                text,
  observacao           text,
  corrige_id           uuid        references public.prec_incidente_evento (id),
  motivo_correcao      text,
  criado_por           uuid,
  criado_em            timestamptz not null default now(),

  constraint prec_incidente_evento_prazo_coerente check (
    (prazo_origem is null
       and prazo_dias_uteis is null and prazo_estimado_ate is null and regra_versao_id is null)
    or (prazo_origem = 'regra'
       and prazo_dias_uteis is not null and prazo_estimado_ate is not null and regra_versao_id is not null)
    or (prazo_origem = 'informado'
       and prazo_dias_uteis is not null and prazo_estimado_ate is not null and regra_versao_id is null)
  ),
  constraint prec_incidente_evento_nao_corrige_a_si check (corrige_id is distinct from id)
);

create index if not exists prec_incidente_evento_incidente
  on public.prec_incidente_evento (incidente_id, data);

-- Um passo é corrigido no máximo uma vez: sem correções concorrentes.
create unique index if not exists prec_incidente_evento_correcao_unica
  on public.prec_incidente_evento (corrige_id)
  where corrige_id is not null;

create or replace function public.prec_incidente_evento_confere()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ant   public.prec_incidente_evento;
  v_regra public.prec_regra_versao;
  v_dias  int;
  v_ate   date;
begin
  new.criado_por := auth.uid();
  new.criado_em  := now();

  -- Correção: mesmo incidente; tipo diferente só com motivo.
  if new.corrige_id is not null then
    select * into v_ant from public.prec_incidente_evento where id = new.corrige_id;
    if v_ant.incidente_id is distinct from new.incidente_id then
      raise exception 'A correção precisa ser do mesmo incidente.';
    end if;
    if v_ant.tipo is distinct from new.tipo
       and nullif(btrim(new.motivo_correcao), '') is null then
      raise exception
        'A correção muda o tipo do passo (% para %): informe o motivo em motivo_correcao.',
        v_ant.tipo, new.tipo;
    end if;
  end if;

  select * into v_regra
    from public.prec_regra_versao
   where codigo = 'res_cnj_716_prazos' and vigente_ate is null;
  v_dias := nullif(v_regra.parametros -> 'prazos_dias_uteis' ->> new.tipo, '')::int;

  -- Passo com prazo na regra vigente: o banco produz os três campos.
  if v_dias is not null then
    v_ate := public.prec_soma_dias_uteis(new.data, v_dias);
    if (new.prazo_dias_uteis   is not null and new.prazo_dias_uteis   <> v_dias)
       or (new.prazo_estimado_ate is not null and new.prazo_estimado_ate <> v_ate)
       or (new.regra_versao_id    is not null and new.regra_versao_id    <> v_regra.id)
       or (new.prazo_origem       is not null and new.prazo_origem       <> 'regra') then
      raise exception
        'O prazo de % vem da regra res_cnj_716_prazos, versão % (% dias úteis), e é calculado pelo banco. Não informe outro valor.',
        new.tipo, v_regra.versao, v_dias;
    end if;
    new.prazo_dias_uteis   := v_dias;
    new.prazo_estimado_ate := v_ate;
    new.regra_versao_id    := v_regra.id;
    new.prazo_origem       := 'regra';
    return new;
  end if;

  -- Passo sem prazo na regra: dias informados pelo usuário, data pelo banco.
  if new.regra_versao_id is not null then
    raise exception
      'O passo % não tem prazo na regra vigente: não vincule regra a ele.', new.tipo;
  end if;

  if new.prazo_dias_uteis is null then
    if new.prazo_estimado_ate is not null then
      raise exception
        'Informe o prazo em dias úteis; a data é calculada pelo banco.';
    end if;
    new.prazo_origem := null;
    return new;
  end if;

  v_ate := public.prec_soma_dias_uteis(new.data, new.prazo_dias_uteis);
  if new.prazo_estimado_ate is not null and new.prazo_estimado_ate <> v_ate then
    raise exception
      'A data do prazo é calculada pelo banco a partir dos dias úteis; não informe outra.';
  end if;
  new.prazo_estimado_ate := v_ate;
  new.prazo_origem       := 'informado';
  return new;
end $$;

comment on table public.prec_incidente_evento is
  'Passos do incidente de conformidade, imutáveis. Prazos só para alerta (R38).';

comment on column public.prec_incidente_evento.prazo_origem is
  '''regra'' = prazo da Res. CNJ 716, produzido pelo banco pela regra vigente. '
  '''informado'' = prazo de acompanhamento informado pelo usuário num passo sem prazo '
  'normativo; na interface aparece como "Prazo de acompanhamento informado", nunca como '
  'prazo da Res. 716. Nenhum dos dois alimenta previsão de pagamento, duração estimada do '
  'incidente ou o Motor 1 (decisão de 22/12/2026).';


-- ===========================================================================
-- 6. PERFIS DE PRECIFICAÇÃO (C13)
-- ===========================================================================
-- Versionado como as regras: a TIR de um perfil nunca é editada; muda
-- criando a versão seguinte. Cada análise (0085) guarda a versão usada.

create table if not exists public.prec_perfil_precificacao (
  id                    uuid        primary key default gen_random_uuid(),
  codigo                text        not null,
  versao                int         not null constraint prec_perfil_versao check (versao > 0),
  nome                  text        not null,
  tipo                  text        not null
                        constraint prec_perfil_tipo
                        check (tipo in ('interno', 'fundo', 'investidor', 'carteira_propria', 'outro')),
  tir_base              numeric     not null
                        constraint prec_perfil_tir check (tir_base > 0 and tir_base < 10),  -- fração: 0.3528 = 35,28% a.a.
  premio_risco_padrao   numeric     not null default 0
                        constraint prec_perfil_premio check (premio_risco_padrao >= 0 and premio_risco_padrao < 10),
  limites               jsonb       not null default '{}'::jsonb,
  descricao             text,
  fonte                 text,
  vigente_desde         timestamptz not null default now(),
  vigente_ate           timestamptz,
  criado_por            uuid,
  criado_em             timestamptz not null default now(),
  constraint prec_perfil_unico   unique (codigo, versao),
  constraint prec_perfil_periodo check (vigente_ate is null or vigente_ate >= vigente_desde)
);

create unique index if not exists prec_perfil_um_vigente
  on public.prec_perfil_precificacao (codigo)
  where vigente_ate is null;

comment on table public.prec_perfil_precificacao is
  'Perfis de precificação (C13), versionados. TIR em fração anual (0.3528 = 35,28% a.a.).';

-- Cria a versão seguinte de um perfil e encerra a vigente. SECURITY INVOKER:
-- valem as policies, então só o administrador do módulo consegue usar.
create or replace function public.prec_nova_versao_perfil(
  p_codigo              text,
  p_nome                text,
  p_tipo                text,
  p_tir_base            numeric,
  p_premio_risco_padrao numeric default 0,
  p_limites             jsonb   default '{}'::jsonb,
  p_descricao           text    default null,
  p_fonte               text    default null
)
returns public.prec_perfil_precificacao
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_versao int;
  v_novo   public.prec_perfil_precificacao;
begin
  select coalesce(max(versao), 0) + 1 into v_versao
    from public.prec_perfil_precificacao where codigo = p_codigo;

  update public.prec_perfil_precificacao
     set vigente_ate = now()
   where codigo = p_codigo and vigente_ate is null;

  insert into public.prec_perfil_precificacao
    (codigo, versao, nome, tipo, tir_base, premio_risco_padrao, limites, descricao, fonte)
  values
    (p_codigo, v_versao, p_nome, p_tipo, p_tir_base, coalesce(p_premio_risco_padrao, 0),
     coalesce(p_limites, '{}'::jsonb), p_descricao, p_fonte)
  returning * into v_novo;

  return v_novo;
end $$;


-- ===========================================================================
-- 7. OUTROS CUSTOS
-- ===========================================================================
-- Comissão fixa do intermediário (C2, Res. 705, art. 53), taxas e outros
-- custos. Emolumentos de cartório NÃO ficam aqui: vêm de emolumentos_uf.

create table if not exists public.prec_tabela_custos (
  id              uuid        primary key default gen_random_uuid(),
  perfil_codigo   text,       -- nulo = vale para todos os perfis
  tipo            text        not null
                  constraint prec_tabela_custos_tipo
                  check (tipo in ('comissao_fixa', 'taxa', 'registro_eletronico', 'outro')),
  descricao       text        not null,
  valor           numeric     not null constraint prec_tabela_custos_valor check (valor >= 0),
  uf              char(2)     constraint prec_tabela_custos_uf check (uf is null or uf = upper(uf)),
  fonte           text,
  vigente_desde   timestamptz not null default now(),
  vigente_ate     timestamptz,
  criado_por      uuid,
  criado_em       timestamptz not null default now(),
  constraint prec_tabela_custos_periodo check (vigente_ate is null or vigente_ate >= vigente_desde)
);

create unique index if not exists prec_tabela_custos_um_vigente
  on public.prec_tabela_custos (coalesce(perfil_codigo, ''), tipo, descricao, coalesce(uf, ''))
  where vigente_ate is null;

comment on table public.prec_tabela_custos is
  'Custos padrão por vigência (comissão fixa, taxas). Sem custo cadastrado, o Motor 2 '
  'marca "Preço sem custos — provisório" (C9). Emolumentos vêm de emolumentos_uf.';


-- ===========================================================================
-- 8. PRAZO DE LIBERAÇÃO POR TRIBUNAL (C4)
-- ===========================================================================
-- Sem linha para o tribunal, o Motor 1 usa a premissa de 60 dias da regra
-- "parametros_iniciais" (0083) e marca como estimado.

create table if not exists public.prec_prazo_liberacao (
  id              uuid        primary key default gen_random_uuid(),
  tribunal        text        not null,
  dias            int         not null constraint prec_prazo_liberacao_dias check (dias > 0 and dias < 1000),
  origem          text        not null
                  constraint prec_prazo_liberacao_origem
                  check (origem in ('premissa_estimada', 'historico', 'informado')),
  n_casos         int         constraint prec_prazo_liberacao_casos check (n_casos is null or n_casos >= 0),
  fonte           text,
  vigente_desde   timestamptz not null default now(),
  vigente_ate     timestamptz,
  criado_por      uuid,
  criado_em       timestamptz not null default now(),
  constraint prec_prazo_liberacao_periodo check (vigente_ate is null or vigente_ate >= vigente_desde)
);

create unique index if not exists prec_prazo_liberacao_um_vigente
  on public.prec_prazo_liberacao (tribunal)
  where vigente_ate is null;

comment on table public.prec_prazo_liberacao is
  'Dias entre o depósito do ente e a disponibilidade ao credor, por tribunal (C4).';


-- ===========================================================================
-- 9. CONDIÇÕES DA CÂMARA DE CONCILIAÇÃO (C15)
-- ===========================================================================
-- Uma linha por publicação oficial. Não se edita: condição nova ou corrigida
-- é versão nova. Sem condição publicada, o Motor 2 não calcula o cenário com
-- acordo e mostra "Potencialmente sujeito à Câmara de Conciliação —
-- condições ainda não disponíveis". Nada é semeado aqui.

create table if not exists public.prec_condicao_camara (
  id               uuid        primary key default gen_random_uuid(),
  exercicio        int         not null constraint prec_condicao_camara_exercicio check (exercicio between 2026 and 2100),
  versao           int         not null constraint prec_condicao_camara_versao check (versao > 0),
  data_publicacao  date        not null,
  -- Faixas por valor e natureza, com deságio mínimo, cronograma e parcelas:
  --   [{"valor_de": 0, "valor_ate": null, "natureza": "comum",
  --     "desagio_minimo": 0.20, "parcelas": [{"ordem": 1, "percentual": 1.0, "data": "2028-03-31"}]}]
  faixas           jsonb       not null
                   constraint prec_condicao_camara_faixas check (jsonb_typeof(faixas) = 'array'),
  fonte            text        not null,   -- ato oficial (art. 100, § 5º-E, I)
  observacao       text,
  criado_por       uuid,
  criado_em        timestamptz not null default now(),
  constraint prec_condicao_camara_unica unique (exercicio, versao)
);

comment on table public.prec_condicao_camara is
  'Condições oficiais da câmara de conciliação (EC 143, art. 100, § 5º-E), versionadas '
  'por exercício. Imutável.';


-- ===========================================================================
-- 10. BASE DE PRECATÓRIO EM emolumentos_uf (C21)
-- ===========================================================================
-- Colunas novas, só do módulo de precificação. O que o motor de RPV lê e
-- grava continua igual.

alter table public.emolumentos_uf
  add column if not exists base_precatorio                text,
  add column if not exists base_precatorio_detalhe        text,
  add column if not exists base_precatorio_fonte          text,
  add column if not exists base_precatorio_atualizado_em  timestamptz,
  add column if not exists base_precatorio_atualizado_por uuid;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'emolumentos_uf_base_precatorio'
                    and conrelid = 'public.emolumentos_uf'::regclass) then
    alter table public.emolumentos_uf
      add constraint emolumentos_uf_base_precatorio check (
        base_precatorio is null or base_precatorio in (
          'valor_economico_negociado', 'valor_fracao_cedida', 'preco',
          'valor_fixo', 'faixa', 'outra'));
  end if;

  if not exists (select 1 from pg_constraint
                  where conname = 'emolumentos_uf_base_precatorio_fonte'
                    and conrelid = 'public.emolumentos_uf'::regclass) then
    alter table public.emolumentos_uf
      add constraint emolumentos_uf_base_precatorio_fonte check (
        base_precatorio is null or base_precatorio_fonte is not null);
  end if;
end $$;

comment on column public.emolumentos_uf.base_precatorio is
  'Base que a regra local usa na escritura de cessão de PRECATÓRIO (C21; Res. CNJ 705, art. 63). '
  'Nula = não declarada: o Motor 2 não estima o emolumento. Não confundir com a base do '
  'motor de RPV, dentro de "tabela".';

-- O administrador do módulo de precificação grava a base de precatório pela
-- aplicação; as demais colunas continuam só da Edge Function (service_role).
-- RLS não separa colunas, então quem separa é o gatilho, como em profiles (0025).
--
-- Policies permissivas se somam: se existir (hoje ou no futuro) outra policy
-- de UPDATE nesta tabela, ela abriria a linha para outros usuários. Por isso o
-- gatilho confere o papel por conta própria e recusa qualquer alteração vinda
-- de usuário logado que não seja administrador do módulo. Até 0083, o
-- repositório só tem a policy de leitura "emolumentos_uf_select" (0053), e o
-- motor de RPV grava pela service_role.
create or replace function public.emolumentos_uf_protege_base_precatorio()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  k_base constant text[] := array[
    'base_precatorio', 'base_precatorio_detalhe', 'base_precatorio_fonte',
    'base_precatorio_atualizado_em', 'base_precatorio_atualizado_por'];
begin
  -- auth.uid() nulo = service_role (motor de RPV) ou SQL Editor: segue como antes.
  if auth.uid() is null then
    return new;
  end if;

  if not public.prec_tem_papel('administrador') then
    raise exception
      'Pela aplicação, só o administrador do módulo de precificação altera emolumentos_uf, e só a base de precatório.';
  end if;

  if (to_jsonb(new) - k_base) is distinct from (to_jsonb(old) - k_base) then
    raise exception
      'Pela aplicação, só a base de precatório de emolumentos_uf pode ser alterada.';
  end if;

  if new.base_precatorio      is distinct from old.base_precatorio
     or new.base_precatorio_detalhe is distinct from old.base_precatorio_detalhe
     or new.base_precatorio_fonte   is distinct from old.base_precatorio_fonte then
    new.base_precatorio_atualizado_em  := now();
    new.base_precatorio_atualizado_por := auth.uid();
  else
    new.base_precatorio_atualizado_em  := old.base_precatorio_atualizado_em;
    new.base_precatorio_atualizado_por := old.base_precatorio_atualizado_por;
  end if;

  return new;
end $$;

drop trigger if exists emolumentos_uf_protege_base_precatorio on public.emolumentos_uf;
create trigger emolumentos_uf_protege_base_precatorio
  before update on public.emolumentos_uf
  for each row execute function public.emolumentos_uf_protege_base_precatorio();

drop policy if exists "emolumentos_uf_base_precatorio" on public.emolumentos_uf;
create policy "emolumentos_uf_base_precatorio" on public.emolumentos_uf
  for update to authenticated
  using (public.prec_tem_papel('administrador'))
  with check (public.prec_tem_papel('administrador'));

-- A mudança de base de precatório entra na auditoria do módulo, com o
-- registro identificado por "UF/ano".
create or replace function public.emolumentos_uf_audita_base_precatorio()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_email text;
begin
  if new.base_precatorio      is not distinct from old.base_precatorio
     and new.base_precatorio_detalhe is not distinct from old.base_precatorio_detalhe
     and new.base_precatorio_fonte   is not distinct from old.base_precatorio_fonte then
    return null;
  end if;

  if v_uid is not null then
    select u.email into v_email from auth.users u where u.id = v_uid;
  end if;

  insert into public.prec_auditoria
    (tabela, registro_id, acao, antes, depois, campos, autor, autor_email, origem)
  values
    ('emolumentos_uf', old.uf || '/' || old.ano, 'update',
     jsonb_build_object('base_precatorio', old.base_precatorio,
                        'base_precatorio_detalhe', old.base_precatorio_detalhe,
                        'base_precatorio_fonte', old.base_precatorio_fonte),
     jsonb_build_object('base_precatorio', new.base_precatorio,
                        'base_precatorio_detalhe', new.base_precatorio_detalhe,
                        'base_precatorio_fonte', new.base_precatorio_fonte),
     array['base_precatorio', 'base_precatorio_detalhe', 'base_precatorio_fonte'],
     v_uid, v_email,
     case when v_uid is null then 'sistema' else 'aplicacao' end);

  return null;
end $$;

drop trigger if exists emolumentos_uf_audita_base_precatorio on public.emolumentos_uf;
create trigger emolumentos_uf_audita_base_precatorio
  after update on public.emolumentos_uf
  for each row execute function public.emolumentos_uf_audita_base_precatorio();


-- ===========================================================================
-- 11. GATILHOS: carimbo, proteção, auditoria
-- ===========================================================================

-- Tabelas de cadastro que se atualizam: carimbo + auditoria.
drop trigger if exists prec_ente_carimba on public.prec_ente;
create trigger prec_ente_carimba before insert or update on public.prec_ente
  for each row execute function public.prec_carimba();

drop trigger if exists prec_credito_carimba on public.prec_credito;
create trigger prec_credito_carimba before insert or update on public.prec_credito
  for each row execute function public.prec_carimba();

drop trigger if exists prec_evento_normativo_carimba on public.prec_evento_normativo;
create trigger prec_evento_normativo_carimba before insert or update on public.prec_evento_normativo
  for each row execute function public.prec_carimba();

drop trigger if exists prec_incidente_carimba on public.prec_incidente_conformidade;
create trigger prec_incidente_carimba before insert or update on public.prec_incidente_conformidade
  for each row execute function public.prec_carimba();

drop trigger if exists prec_incidente_confere on public.prec_incidente_conformidade;
create trigger prec_incidente_confere before insert or update on public.prec_incidente_conformidade
  for each row execute function public.prec_incidente_confere();

-- Tabelas que não se editam: carimbo na inserção + recusa de update/delete.
drop trigger if exists prec_valor_credito_carimba on public.prec_valor_credito;
create trigger prec_valor_credito_carimba before insert on public.prec_valor_credito
  for each row execute function public.prec_carimba_insercao();

drop trigger if exists prec_valor_credito_confere on public.prec_valor_credito;
create trigger prec_valor_credito_confere before insert on public.prec_valor_credito
  for each row execute function public.prec_valor_credito_confere();

drop trigger if exists prec_valor_credito_imutavel on public.prec_valor_credito;
create trigger prec_valor_credito_imutavel before update or delete on public.prec_valor_credito
  for each row execute function public.prec_imutavel();

drop trigger if exists prec_incidente_evento_confere on public.prec_incidente_evento;
create trigger prec_incidente_evento_confere before insert on public.prec_incidente_evento
  for each row execute function public.prec_incidente_evento_confere();

drop trigger if exists prec_incidente_evento_imutavel on public.prec_incidente_evento;
create trigger prec_incidente_evento_imutavel before update or delete on public.prec_incidente_evento
  for each row execute function public.prec_imutavel();

drop trigger if exists prec_condicao_camara_carimba on public.prec_condicao_camara;
create trigger prec_condicao_camara_carimba before insert on public.prec_condicao_camara
  for each row execute function public.prec_carimba_insercao();

drop trigger if exists prec_condicao_camara_imutavel on public.prec_condicao_camara;
create trigger prec_condicao_camara_imutavel before update or delete on public.prec_condicao_camara
  for each row execute function public.prec_imutavel();

-- Configuração versionada: só encerra vigência; não se apaga.
drop trigger if exists prec_perfil_protege on public.prec_perfil_precificacao;
create trigger prec_perfil_protege before insert or update on public.prec_perfil_precificacao
  for each row execute function public.prec_vigencia_protege();

drop trigger if exists prec_perfil_sem_apagar on public.prec_perfil_precificacao;
create trigger prec_perfil_sem_apagar before delete on public.prec_perfil_precificacao
  for each row execute function public.prec_sem_apagar();

drop trigger if exists prec_tabela_custos_protege on public.prec_tabela_custos;
create trigger prec_tabela_custos_protege before insert or update on public.prec_tabela_custos
  for each row execute function public.prec_vigencia_protege();

drop trigger if exists prec_tabela_custos_sem_apagar on public.prec_tabela_custos;
create trigger prec_tabela_custos_sem_apagar before delete on public.prec_tabela_custos
  for each row execute function public.prec_sem_apagar();

drop trigger if exists prec_prazo_liberacao_protege on public.prec_prazo_liberacao;
create trigger prec_prazo_liberacao_protege before insert or update on public.prec_prazo_liberacao
  for each row execute function public.prec_vigencia_protege();

drop trigger if exists prec_prazo_liberacao_sem_apagar on public.prec_prazo_liberacao;
create trigger prec_prazo_liberacao_sem_apagar before delete on public.prec_prazo_liberacao
  for each row execute function public.prec_sem_apagar();

-- Cadastro que se atualiza também não se apaga (crédito e ente se arquivam).
drop trigger if exists prec_credito_sem_apagar on public.prec_credito;
create trigger prec_credito_sem_apagar before delete on public.prec_credito
  for each row execute function public.prec_sem_apagar();

drop trigger if exists prec_ente_sem_apagar on public.prec_ente;
create trigger prec_ente_sem_apagar before delete on public.prec_ente
  for each row execute function public.prec_sem_apagar();

drop trigger if exists prec_evento_normativo_sem_apagar on public.prec_evento_normativo;
create trigger prec_evento_normativo_sem_apagar before delete on public.prec_evento_normativo
  for each row execute function public.prec_sem_apagar();

drop trigger if exists prec_incidente_sem_apagar on public.prec_incidente_conformidade;
create trigger prec_incidente_sem_apagar before delete on public.prec_incidente_conformidade
  for each row execute function public.prec_sem_apagar();

-- Auditoria em todas as tabelas novas.
do $$
declare
  t text;
begin
  foreach t in array array[
    'prec_ente', 'prec_credito', 'prec_valor_credito', 'prec_evento_normativo',
    'prec_incidente_conformidade', 'prec_incidente_evento', 'prec_perfil_precificacao',
    'prec_tabela_custos', 'prec_prazo_liberacao', 'prec_condicao_camara'
  ] loop
    execute format('drop trigger if exists %I on public.%I', t || '_audita', t);
    execute format(
      'create trigger %I after insert or update or delete on public.%I '
      'for each row execute function public.prec_audita()', t || '_audita', t);
  end loop;
end $$;


-- ===========================================================================
-- 12. RLS
-- ===========================================================================

do $$
declare
  t text;
begin
  -- Todas: leitura para quem tem papel no módulo; nada para anon; nada se apaga.
  foreach t in array array[
    'prec_ente', 'prec_credito', 'prec_valor_credito', 'prec_evento_normativo',
    'prec_incidente_conformidade', 'prec_incidente_evento', 'prec_perfil_precificacao',
    'prec_tabela_custos', 'prec_prazo_liberacao', 'prec_condicao_camara'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_leitura', t);
    execute format(
      'create policy %I on public.%I for select to authenticated '
      'using (public.prec_tem_algum_papel())', t || '_leitura', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke delete on public.%I from authenticated', t);
  end loop;

  -- Cadastro que se atualiza: operador (analista conta como operador).
  foreach t in array array[
    'prec_ente', 'prec_credito', 'prec_evento_normativo', 'prec_incidente_conformidade'
  ] loop
    execute format('drop policy if exists %I on public.%I', t || '_cadastra', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated '
      'with check (public.prec_tem_papel(''operador''))', t || '_cadastra', t);
    execute format('drop policy if exists %I on public.%I', t || '_atualiza', t);
    execute format(
      'create policy %I on public.%I for update to authenticated '
      'using (public.prec_tem_papel(''operador'')) '
      'with check (public.prec_tem_papel(''operador''))', t || '_atualiza', t);
  end loop;

  -- Cadastro que não se edita: operador só insere.
  foreach t in array array['prec_valor_credito', 'prec_incidente_evento'] loop
    execute format('drop policy if exists %I on public.%I', t || '_cadastra', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated '
      'with check (public.prec_tem_papel(''operador''))', t || '_cadastra', t);
    execute format('revoke update on public.%I from authenticated', t);
  end loop;

  -- Configuração: só o administrador do módulo.
  foreach t in array array[
    'prec_perfil_precificacao', 'prec_tabela_custos', 'prec_prazo_liberacao'
  ] loop
    execute format('drop policy if exists %I on public.%I', t || '_configura', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated '
      'with check (public.prec_tem_papel(''administrador''))', t || '_configura', t);
    execute format('drop policy if exists %I on public.%I', t || '_encerra', t);
    execute format(
      'create policy %I on public.%I for update to authenticated '
      'using (public.prec_tem_papel(''administrador'')) '
      'with check (public.prec_tem_papel(''administrador''))', t || '_encerra', t);
  end loop;

  execute 'drop policy if exists prec_condicao_camara_configura on public.prec_condicao_camara';
  execute 'create policy prec_condicao_camara_configura on public.prec_condicao_camara '
          'for insert to authenticated with check (public.prec_tem_papel(''administrador''))';
  execute 'revoke update on public.prec_condicao_camara from authenticated';
end $$;

revoke execute on function public.prec_nova_versao_perfil(text, text, text, numeric, numeric, jsonb, text, text) from anon;

-- A vista de valores vigentes é só leitura; as permissões da tabela valem
-- para quem consulta (security_invoker).
revoke all on public.prec_valor_credito_vigente from anon;
revoke insert, update, delete, truncate on public.prec_valor_credito_vigente from authenticated;


-- ===========================================================================
-- 13. SEMENTES
-- ===========================================================================

-- Perfil-base interno, versão 1 (decisão de 22/12/2026). Sem custos.
insert into public.prec_perfil_precificacao
  (codigo, versao, nome, tipo, tir_base, premio_risco_padrao, descricao, fonte)
values (
  'perfil_base_interno', 1, 'Perfil-base interno', 'interno', 0.3528, 0,
  'TIR inicial de 35,28% a.a. para desenvolvimento e testes, a dos casos de referência. '
  'Configurável; não é política da empresa. Sem custos padrão: sem custo cadastrado, '
  'vale "Preço sem custos — provisório".',
  'Especificação Central, decisão de 22/12/2026 (perfil econômico inicial)'
)
on conflict (codigo, versao) do nothing;

-- Prazos intermediários do incidente (Res. CNJ 716/2026). A chave é o passo
-- que abre o prazo em prec_incidente_evento.
insert into public.prec_regra_versao (codigo, versao, descricao, parametros, fonte)
values (
  'res_cnj_716_prazos',
  1,
  'Prazos intermediários do incidente de conformidade, em dias úteis, só para '
  'acompanhamento e alerta. A Res. CNJ 716 não fixa prazo final para o julgamento.',
  jsonb_build_object(
    'prazos_dias_uteis', jsonb_build_object(
      'conclusao_ao_relator', 5,   -- admissibilidade (art. 3º, § 1º)
      'pedido_informacoes',   5,   -- informações da autoridade (art. 4º)
      'intimacao_credor',     5,   -- manifestação do credor (art. 4º)
      'vista_pgr',            5,   -- parecer da PGR (art. 4º)
      'conclusao_saneamento', 5    -- comprovação pelo juízo (art. 6º, parágrafo único)
    ),
    'prazo_final_julgamento', null,
    'contagem', 'dias_uteis_segunda_a_sexta_sem_feriados_cadastrados',
    'uso', 'so_alerta_nunca_data_de_recebimento'
  ),
  'Res. CNJ 716/2026, arts. 3º, § 1º, 4º e 6º, parágrafo único; Especificação Central, C16 e R38'
)
on conflict (codigo, versao) do nothing;

commit;
