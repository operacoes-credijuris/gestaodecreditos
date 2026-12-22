-- 0083 — Precificação de precatórios, Etapa 1 (parte 1 de 3): papéis,
-- auditoria e versões de regra.
--
-- Primeira das três migrações da Etapa 1 da Especificação Central da
-- plataforma de inteligência e precificação de precatórios (seções 7 e 9). As
-- outras duas:
--   0084  cadastro: ente, crédito, valores, eventos normativos, perfis de
--         precificação, custos, prazos de liberação e condições da câmara;
--   0085  previsões e análises: previsão de pagamento, análise de preço,
--         cenários, parcelas e override.
--
-- Esta vem primeiro porque as outras dependem dela: toda tabela nova do
-- módulo usa os papéis para decidir quem lê e quem grava, e registra a
-- própria história na auditoria.
--
-- O QUE CRIA
--
--   prec_papel_usuario   Quem tem qual papel no módulo. Quatro papéis
--                        (decisão de 22/12/2026):
--                          operador       cadastra e simula
--                          analista       o mesmo que o operador e grava
--                                         análise oficial
--                          aprovador      registra decisões, preços
--                                         aprovados e overrides
--                          administrador  configura regras, perfis, TIRs,
--                                         limites, custos e permissões
--                        Um usuário pode ter mais de um papel: cada papel é
--                        uma linha. A única inclusão automática é a que a
--                        decisão diz: analista inclui operador. Aprovador e
--                        administrador não incluem nenhum outro papel e não
--                        vêm de nenhum outro.
--
--   prec_auditoria       Registro imutável de toda alteração nas tabelas
--                        prec_. Só o gatilho escreve; ninguém edita nem apaga.
--
--   prec_regra_versao    Parâmetros de regra versionados. Uma versão nunca é
--                        editada: a regra muda criando a versão seguinte, e a
--                        anterior fica encerrada, consultável.
--
--   Funções              prec_tem_papel(), prec_tem_algum_papel(),
--                        prec_pode_atribuir(), prec_audita(), prec_imutavel()
--                        e prec_nova_versao_regra().
--
-- PRINCÍPIO DE SEGURANÇA (decisão de 22/12/2026)
--   Sem papel explícito, nenhum poder de aprovador ou administrador. O admin
--   da plataforma (is_admin()) PODE ATRIBUIR papéis, porque alguém precisa dar
--   o primeiro, mas NÃO RECEBE nenhum por ser admin: para aprovar ou
--   configurar, precisa atribuir o papel a si mesmo, e isso fica na auditoria
--   como qualquer outra atribuição.
--
--   Diferente das tabelas antigas da plataforma, que liberam tudo a qualquer
--   usuário autenticado (policy "auth_all"): no módulo de precificação, quem
--   não tem papel não lê nem grava nada.
--
-- AUDITORIA QUE NÃO ENGOLE ERRO
--   O histórico de processos (0046) usa "exception when others" para nunca
--   impedir o usuário de salvar. Aqui é o contrário, de propósito: atribuição
--   de papel e mudança de regra sem registro é exatamente o que a decisão
--   proíbe. Se a auditoria falhar, a gravação falha junto.
--
-- Segura para rodar mais de uma vez.


-- ===========================================================================
-- 1. PAPÉIS
-- ===========================================================================

create table if not exists public.prec_papel_usuario (
  id             uuid        primary key default gen_random_uuid(),
  usuario_id     uuid        not null references public.profiles (id) on delete cascade,
  papel          text        not null
                 constraint prec_papel_usuario_papel
                 check (papel in ('operador', 'analista', 'aprovador', 'administrador')),
  ativo          boolean     not null default true,
  motivo         text,                    -- por que foi atribuído ou revogado
  -- Preenchidos pelo gatilho, não pelo cliente: quem deu e quando.
  concedido_por  uuid,
  concedido_em   timestamptz not null default now(),
  revogado_por   uuid,
  revogado_em    timestamptz,
  constraint prec_papel_usuario_revogacao check (ativo or revogado_em is not null)
);

-- O mesmo papel, ativo, uma vez só por usuário. Revogado não conta: a
-- história de atribuições e revogações fica toda na tabela.
create unique index if not exists prec_papel_usuario_um_ativo
  on public.prec_papel_usuario (usuario_id, papel)
  where ativo;

comment on table public.prec_papel_usuario is
  'Papéis do módulo de precificação (operador, analista, aprovador, administrador). '
  'Uma linha por papel atribuído. Revogar = ativo false; papel revogado não volta, '
  'atribui-se de novo em linha nova.';


-- ---------------------------------------------------------------------------
-- Funções de papel. SECURITY DEFINER pelo mesmo motivo de is_admin() (0001):
-- ler prec_papel_usuario sem cair na RLS da própria tabela.
-- ---------------------------------------------------------------------------

-- O usuário logado tem este papel, ativo? Analista conta como operador.
-- auth.uid() nulo (service_role, SQL Editor) devolve false: quem roda sem
-- usuário não tem papel, e a service_role já ignora RLS de qualquer forma.
create or replace function public.prec_tem_papel(p_papel text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select auth.uid() is not null
     and public.is_ativo()
     and exists (
       select 1
         from public.prec_papel_usuario pu
        where pu.usuario_id = auth.uid()
          and pu.ativo
          and (pu.papel = p_papel
               or (p_papel = 'operador' and pu.papel = 'analista'))
     );
$$;

-- Tem pelo menos um papel ativo? É a condição para LER o módulo.
create or replace function public.prec_tem_algum_papel()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select auth.uid() is not null
     and public.is_ativo()
     and exists (
       select 1
         from public.prec_papel_usuario pu
        where pu.usuario_id = auth.uid()
          and pu.ativo
     );
$$;

-- Pode atribuir e revogar papéis? O administrador do módulo, ou o admin da
-- plataforma (que atribui sem receber).
create or replace function public.prec_pode_atribuir()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select public.is_ativo()
     and (public.is_admin() or public.prec_tem_papel('administrador'));
$$;


-- ---------------------------------------------------------------------------
-- Gatilho que protege a atribuição
-- ---------------------------------------------------------------------------
-- RLS decide QUEM grava; não sabe comparar valor antigo com novo. Por isso a
-- regra do que pode mudar vem por gatilho, como em profiles (0025).
create or replace function public.prec_papel_usuario_protege()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if TG_OP = 'INSERT' then
    -- Quem concedeu e quando vêm do banco. Atribuição nasce ativa.
    new.concedido_por := auth.uid();
    new.concedido_em  := now();
    new.ativo         := true;
    new.revogado_por  := null;
    new.revogado_em   := null;
    return new;
  end if;

  -- UPDATE: a única mudança possível é revogar (e anotar o motivo).
  if new.id            is distinct from old.id
     or new.usuario_id    is distinct from old.usuario_id
     or new.papel         is distinct from old.papel
     or new.concedido_por is distinct from old.concedido_por
     or new.concedido_em  is distinct from old.concedido_em then
    raise exception
      'Papel atribuído não se edita: revogue e atribua de novo.';
  end if;

  if not old.ativo then
    raise exception
      'Papel revogado não volta: atribua de novo, em linha nova.';
  end if;

  if new.ativo then
    new.revogado_por := null;
    new.revogado_em  := null;
  else
    new.revogado_por := auth.uid();
    new.revogado_em  := now();
  end if;

  return new;
end $$;

drop trigger if exists prec_papel_usuario_protege on public.prec_papel_usuario;
create trigger prec_papel_usuario_protege
  before insert or update on public.prec_papel_usuario
  for each row execute function public.prec_papel_usuario_protege();


-- ---------------------------------------------------------------------------
-- RLS de prec_papel_usuario
-- ---------------------------------------------------------------------------
-- Cada um vê os próprios papéis; quem atribui vê todos. Ninguém apaga: o
-- histórico de quem teve qual papel é parte da auditoria.
alter table public.prec_papel_usuario enable row level security;

drop policy if exists "prec_papel_usuario_leitura" on public.prec_papel_usuario;
create policy "prec_papel_usuario_leitura" on public.prec_papel_usuario
  for select to authenticated
  using (usuario_id = auth.uid() or public.prec_pode_atribuir());

drop policy if exists "prec_papel_usuario_atribui" on public.prec_papel_usuario;
create policy "prec_papel_usuario_atribui" on public.prec_papel_usuario
  for insert to authenticated
  with check (public.prec_pode_atribuir());

drop policy if exists "prec_papel_usuario_revoga" on public.prec_papel_usuario;
create policy "prec_papel_usuario_revoga" on public.prec_papel_usuario
  for update to authenticated
  using (public.prec_pode_atribuir())
  with check (public.prec_pode_atribuir());

revoke all    on public.prec_papel_usuario from anon;
revoke delete on public.prec_papel_usuario from authenticated;


-- ===========================================================================
-- 2. AUDITORIA
-- ===========================================================================

create table if not exists public.prec_auditoria (
  id             bigint      generated always as identity primary key,
  tabela         text        not null,
  registro_id    text,
  acao           text        not null
                 constraint prec_auditoria_acao check (acao in ('insert', 'update', 'delete')),
  antes          jsonb,                   -- a linha antes (update e delete)
  depois         jsonb,                   -- a linha depois (insert e update)
  campos         text[],                  -- no update, só os campos que mudaram
  autor          uuid,                    -- auth.uid(); nulo = sem usuário
  autor_email    text,
  -- 'aplicacao' = usuário logado; 'sistema' = service_role ou SQL Editor.
  origem         text        not null
                 constraint prec_auditoria_origem check (origem in ('aplicacao', 'sistema')),
  registrado_em  timestamptz not null default now()
);

create index if not exists prec_auditoria_registro
  on public.prec_auditoria (tabela, registro_id, registrado_em desc);

comment on table public.prec_auditoria is
  'Registro imutável das alterações nas tabelas prec_. Gravado só pelo gatilho '
  'prec_audita(); ninguém insere, edita ou apaga pela aplicação.';


-- Gatilho genérico de auditoria, ligado a cada tabela prec_ (aqui e nas 0084
-- e 0085). AFTER: registra a linha como ficou, depois dos gatilhos BEFORE.
create or replace function public.prec_audita()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid    uuid := auth.uid();
  v_email  text;
  v_antes  jsonb;
  v_depois jsonb;
  v_campos text[];
begin
  if TG_OP in ('UPDATE', 'DELETE') then v_antes  := to_jsonb(OLD); end if;
  if TG_OP in ('INSERT', 'UPDATE') then v_depois := to_jsonb(NEW); end if;

  if TG_OP = 'UPDATE' then
    select array_agg(k order by k)
      into v_campos
      from jsonb_object_keys(v_depois) as k
     where v_depois -> k is distinct from v_antes -> k;
    -- UPDATE que não mudou nada não vira registro.
    if v_campos is null then
      return null;
    end if;
  end if;

  if v_uid is not null then
    select u.email into v_email from auth.users u where u.id = v_uid;
  end if;

  insert into public.prec_auditoria
    (tabela, registro_id, acao, antes, depois, campos, autor, autor_email, origem)
  values
    (TG_TABLE_NAME,
     coalesce(v_depois ->> 'id', v_antes ->> 'id'),
     lower(TG_OP),
     v_antes, v_depois, v_campos,
     v_uid, v_email,
     case when v_uid is null then 'sistema' else 'aplicacao' end);

  return null;
end $$;


-- Gatilho genérico que recusa UPDATE e DELETE. Usado na própria auditoria e,
-- nas próximas migrações, nos registros de cálculo (previsões e análises), que
-- mudam criando registro novo, nunca alterando o antigo.
create or replace function public.prec_imutavel()
returns trigger
language plpgsql
as $$
begin
  raise exception
    '% é imutável: crie um registro novo em vez de alterar ou apagar.', TG_TABLE_NAME;
end $$;

-- A auditoria não muda nem pelo SQL Editor sem que alguém derrube este
-- gatilho de propósito.
drop trigger if exists prec_auditoria_imutavel on public.prec_auditoria;
create trigger prec_auditoria_imutavel
  before update or delete on public.prec_auditoria
  for each row execute function public.prec_imutavel();

-- Leitura: administrador e aprovador do módulo, e o admin da plataforma (que
-- precisa ver as atribuições que fez). Escrita: só o gatilho.
alter table public.prec_auditoria enable row level security;

drop policy if exists "prec_auditoria_leitura" on public.prec_auditoria;
create policy "prec_auditoria_leitura" on public.prec_auditoria
  for select to authenticated
  using (
    public.is_ativo()
    and (public.prec_tem_papel('administrador')
         or public.prec_tem_papel('aprovador')
         or public.is_admin())
  );

revoke all                     on public.prec_auditoria from anon;
revoke insert, update, delete  on public.prec_auditoria from authenticated;


-- Atribuições e revogações de papel entram na auditoria.
drop trigger if exists prec_papel_usuario_audita on public.prec_papel_usuario;
create trigger prec_papel_usuario_audita
  after insert or update or delete on public.prec_papel_usuario
  for each row execute function public.prec_audita();


-- ===========================================================================
-- 3. VERSÕES DE REGRA
-- ===========================================================================

create table if not exists public.prec_regra_versao (
  id             uuid        primary key default gen_random_uuid(),
  codigo         text        not null,    -- qual regra (ex.: 'parametros_iniciais')
  versao         int         not null
                 constraint prec_regra_versao_versao check (versao > 0),
  descricao      text        not null,
  parametros     jsonb       not null default '{}'::jsonb,
  fonte          text,                    -- decisão, norma ou documento que a sustenta
  vigente_desde  timestamptz not null default now(),
  vigente_ate    timestamptz,             -- nulo = em vigor
  criado_por     uuid,
  criado_em      timestamptz not null default now(),
  constraint prec_regra_versao_unica   unique (codigo, versao),
  constraint prec_regra_versao_periodo check (vigente_ate is null or vigente_ate >= vigente_desde)
);

-- Uma versão em vigor por regra.
create unique index if not exists prec_regra_versao_uma_vigente
  on public.prec_regra_versao (codigo)
  where vigente_ate is null;

comment on table public.prec_regra_versao is
  'Parâmetros de regra versionados. Versão não se edita: a regra muda criando a versão '
  'seguinte (prec_nova_versao_regra), e a anterior fica encerrada em vigente_ate.';


-- O que pode mudar numa versão já gravada: só o encerramento, uma vez.
create or replace function public.prec_regra_versao_protege()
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
      'Versão de regra não se edita: crie a versão seguinte.';
  end if;

  if old.vigente_ate is not null then
    raise exception
      'Versão de regra já encerrada não muda.';
  end if;

  return new;
end $$;

drop trigger if exists prec_regra_versao_protege on public.prec_regra_versao;
create trigger prec_regra_versao_protege
  before insert or update on public.prec_regra_versao
  for each row execute function public.prec_regra_versao_protege();

drop trigger if exists prec_regra_versao_sem_apagar on public.prec_regra_versao;
create trigger prec_regra_versao_sem_apagar
  before delete on public.prec_regra_versao
  for each row execute function public.prec_imutavel();

drop trigger if exists prec_regra_versao_audita on public.prec_regra_versao;
create trigger prec_regra_versao_audita
  after insert or update or delete on public.prec_regra_versao
  for each row execute function public.prec_audita();

-- Leitura: quem tem papel no módulo. Escrita: só o administrador do módulo.
alter table public.prec_regra_versao enable row level security;

drop policy if exists "prec_regra_versao_leitura" on public.prec_regra_versao;
create policy "prec_regra_versao_leitura" on public.prec_regra_versao
  for select to authenticated
  using (public.prec_tem_algum_papel());

drop policy if exists "prec_regra_versao_cria" on public.prec_regra_versao;
create policy "prec_regra_versao_cria" on public.prec_regra_versao
  for insert to authenticated
  with check (public.prec_tem_papel('administrador'));

drop policy if exists "prec_regra_versao_encerra" on public.prec_regra_versao;
create policy "prec_regra_versao_encerra" on public.prec_regra_versao
  for update to authenticated
  using (public.prec_tem_papel('administrador'))
  with check (public.prec_tem_papel('administrador'));

revoke all    on public.prec_regra_versao from anon;
revoke delete on public.prec_regra_versao from authenticated;


-- Cria a versão seguinte de uma regra e encerra a que estava em vigor, numa
-- transação só. SECURITY INVOKER: valem as policies acima, então só o
-- administrador do módulo consegue usar.
create or replace function public.prec_nova_versao_regra(
  p_codigo     text,
  p_descricao  text,
  p_parametros jsonb,
  p_fonte      text default null
)
returns public.prec_regra_versao
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_versao int;
  v_nova   public.prec_regra_versao;
begin
  select coalesce(max(versao), 0) + 1
    into v_versao
    from public.prec_regra_versao
   where codigo = p_codigo;

  update public.prec_regra_versao
     set vigente_ate = now()
   where codigo = p_codigo
     and vigente_ate is null;

  insert into public.prec_regra_versao (codigo, versao, descricao, parametros, fonte)
  values (p_codigo, v_versao, p_descricao, coalesce(p_parametros, '{}'::jsonb), p_fonte)
  returning * into v_nova;

  return v_nova;
end $$;

revoke execute on function public.prec_nova_versao_regra(text, text, jsonb, text) from anon;


-- ---------------------------------------------------------------------------
-- Versão 1 dos parâmetros iniciais
-- ---------------------------------------------------------------------------
-- Só o que a Especificação Central já decidiu como ponto de partida
-- configurável. Nenhuma TIR aqui (ela mora no perfil de precificação, 0084) e
-- nenhuma regra que dependa do art. 63 da Res. CNJ 705 (decisão de 22/12/2026).
insert into public.prec_regra_versao (codigo, versao, descricao, parametros, fonte)
values (
  'parametros_iniciais',
  1,
  'Parâmetros iniciais da Etapa 1: contagem de prazo, prazo de liberação sem '
  'histórico, faixas de prazo, confiança da previsão, tier dos parceiros, alerta '
  'de mudança de previsão e metodologias de projeção.',
  jsonb_build_object(
    -- Contagem de prazo (decisão de 22/12/2026): com datas, dias reais ÷ 365;
    -- sem datas, meses ÷ 12; teste abstrato de 24 meses = 730 dias.
    'prazo', jsonb_build_object(
      'com_datas',            'dias_reais_div_365',
      'sem_datas',            'meses_div_12',
      'teste_24_meses_dias',  730),
    -- C4: premissa estimada, usada só quando o tribunal não tem histórico.
    'prazo_liberacao_sem_historico', jsonb_build_object(
      'dias',   60,
      'origem', 'premissa_estimada'),
    -- C5: limites superiores das faixas, em meses; acima do último = "acima de 60".
    'faixas_prazo_meses', jsonb_build_array(6, 12, 18, 24, 36, 48, 60),
    -- C7: distância entre cenários otimista e conservador, em meses.
    'confianca_previsao', jsonb_build_object(
      'alta_ate_meses',   6,
      'media_ate_meses',  12,
      'fatores', jsonb_build_array(
        'qualidade_da_fonte', 'posicao_ou_lista_conhecida', 'atualizacao_dos_dados',
        'distancia_entre_cenarios', 'historico_do_ente')),
    -- C12: algoritmo inicial da tier observada.
    'tier_observada', jsonb_build_object(
      'meia_vida_dias',          90,
      'alta_min_propostas',      5,
      'criterios_de_confianca',  jsonb_build_array('quantidade', 'recencia', 'dispersao')),
    -- Seção 8: alerta quando a previsão de um crédito muda de data.
    'alerta_mudanca_previsao_meses', 6,
    -- C19: valores controlados de metodologia_projecao.
    'metodologias_projecao', jsonb_build_array(
      'sem_projecao', 'composta_motor2', 'legada_inteligencia_economica')
  ),
  'Especificação Central, decisões de 22/12/2026 (C4, C5, C7, C12, C19 e contagem de prazo)'
)
on conflict (codigo, versao) do nothing;
