-- 0085 — Precificação de precatórios, Etapa 1 (parte 3 de 3): previsões e análises.
--
-- Terceira e última migração da Etapa 1 da Especificação Central (seções 5,
-- 6, 7, 8 e 9). Depende da 0083 (papéis, auditoria, versões de regra) e da
-- 0084 (cadastro).
--
-- O QUE CRIA
--
--   prec_previsao_pagamento   Cada previsão gravada pelo Motor 1 (Radar) para
--                             um crédito: situação normativa, prazo de
--                             liberação, confiança, fontes, versão do motor.
--                             Uma só vigente por crédito; a nova aponta para a
--                             anterior, que fica "desatualizada" e preservada.
--   prec_previsao_parcela     As datas da previsão, por parcela (integral; ou
--                             não atingida e atingida, no incidente parcial):
--                             depósito e disponibilidade nos três cenários.
--   prec_analise_precificacao Cada análise do Motor 2, para um perfil: tipo
--                             (oficial ou simulação), modo, metodologia de
--                             projeção, valor, custos, comissão, emolumento,
--                             status e selos.
--   prec_cenario              Preço de cada cenário da análise: prazo, valor
--                             no resgate, investimento, preço, deságios, TIR.
--   prec_cenario_fluxo        Parcelas do cenário com acordo na câmara de
--                             conciliação (C15).
--   prec_override             Alteração manual de um campo, com valor
--                             anterior, novo, motivo e autor (R11).
--   prec_previsao_vigente     Vista: a previsão vigente de cada crédito.
--   prec_analise_situacao     Vista: se a análise usa previsão desatualizada e
--                             se foi substituída por versão nova.
--   prec_gravar_previsao()    Grava a previsão com as parcelas, numa chamada.
--   prec_gravar_analise()     Grava a análise com cenários e fluxo, numa
--                             chamada.
--
-- O QUE ALTERA
--
--   prec_evento_normativo     previsao_afetada_id passa a ser chave
--   (0084)                    estrangeira para a previsão, do mesmo crédito.
--
-- O QUE O BANCO PRODUZ (o usuário não informa; valor diferente é recusado)
--
--   Na previsão: situação normativa (dos incidentes e eventos abertos do
--   crédito), incidente, prazo de liberação (do tribunal ou premissa de 60
--   dias), datas de disponibilidade (depósito + liberação), previsão anterior
--   e versão da regra.
--   Na análise: TIR-base (do perfil), TIR exigida e mensal, parcela e
--   incidente (da previsão), datas dos cenários (da previsão), prazo em dias
--   e em anos, base de emolumento da tabela local, versão da regra e selos.
--   O banco também confere o valor no resgate (6.2) e o investimento máximo
--   (6.4 e 6.13) com tolerância de R$ 0,01. Preço e deságios são do Motor 2.
--
-- QUEM GRAVA
--   Previsão: analista. Análise oficial: analista. Simulação: operador.
--   Override: aprovador. Leitura: quem tem algum papel no módulo.
--   Previsão e análise só entram pelas duas funções de gravação, que gravam
--   tudo junto ou nada. Nada se edita nem se apaga.
--
-- Segura para rodar mais de uma vez. Roda numa transação única: se qualquer
-- instrução falhar, nada fica aplicado.

begin;


-- ===========================================================================
-- 0. FUNÇÕES DE APOIO
-- ===========================================================================

-- Data de hoje no fuso da operação.
create or replace function public.prec_hoje()
returns date
language sql
stable
as $$
  select (now() at time zone 'America/Sao_Paulo')::date
$$;

-- Recusa campos que a tabela não tem: erro de digitação no JSON enviado pela
-- tela não pode sumir em silêncio.
create or replace function public.prec_confere_chaves(
  p           jsonb,
  p_tabela    regclass,
  p_extras    text[] default '{}',
  p_proibidas text[] default '{}'
)
returns void
language plpgsql
stable
set search_path = public
as $$
declare
  v_desconhecidas text[];
  v_do_banco      text[];
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'Esperado um objeto JSON para %.', p_tabela;
  end if;

  -- Campos que só o banco preenche: identificação, autoria, colunas geradas
  -- e os vínculos que a função de gravação monta.
  select array_agg(k order by k) into v_do_banco
    from jsonb_object_keys(p) as k
   where k = any (array['id', 'criado_por', 'criado_em'] || p_proibidas)
      or exists (
        select 1 from pg_attribute a
         where a.attrelid = p_tabela and a.attname = k and a.attgenerated <> '');
  if v_do_banco is not null then
    raise exception 'Campos preenchidos pelo banco não se enviam (%): %.', p_tabela, array_to_string(v_do_banco, ', ');
  end if;

  select array_agg(k order by k) into v_desconhecidas
    from jsonb_object_keys(p) as k
   where k <> all (p_extras)
     and not exists (
       select 1 from pg_attribute a
        where a.attrelid = p_tabela and a.attname = k
          and a.attnum > 0 and not a.attisdropped);

  if v_desconhecidas is not null then
    raise exception 'Campos desconhecidos para %: %.', p_tabela, array_to_string(v_desconhecidas, ', ');
  end if;
end $$;

-- Situação normativa do crédito agora, a partir dos incidentes e eventos
-- abertos (C15 a C18; Res. CNJ 716). É o banco que diz a situação; a previsão
-- e a análise oficial gravam o que esta função devolve.
--
--   pagamento_suspenso_incidente     incidente aberto com efeito "suspenso"
--   impedido_apresentacao_incidente  incidente aberto com efeito "impedido"
--   incidente_requerido              incidente aberto, efeito ainda não
--                                    registrado (indício: R26)
--   compensacao_obrigatoria_pendente evento do § 5º-F aberto (C17)
--   potencial_camara_conciliacao     evento de câmara aberto (C15)
--   janela_transicao_ec143           evento de transição aberto (C18)
create or replace function public.prec_situacao_normativa(
  p_credito                  uuid,
  out situacoes              text[],
  out detalhe                jsonb,
  out incidente_id           uuid,
  out incidentes_com_efeito  int
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r record;
  v text;
begin
  situacoes := '{}';
  detalhe := '[]'::jsonb;
  incidentes_com_efeito := 0;

  for r in
    select i.*
      from public.prec_incidente_conformidade i
     where i.credito_id = p_credito
       and i.situacao not in ('inadmitido', 'conformidade_homologada', 'incidente_encerrado')
     order by i.data_requerimento, i.criado_em
  loop
    v := case r.efeito
           when 'suspenso_pagamento'    then 'pagamento_suspenso_incidente'
           when 'impedido_apresentacao' then 'impedido_apresentacao_incidente'
           else 'incidente_requerido'
         end;
    situacoes := situacoes || v;
    if r.efeito is not null then
      incidentes_com_efeito := incidentes_com_efeito + 1;
      incidente_id := r.id;
    end if;
    detalhe := detalhe || jsonb_build_object(
      'situacao', v,
      'dispositivo', 'CF, art. 100, §§ 5º-B e 5º-C (EC 143/2026); Res. CNJ 716/2026, art. 5º',
      'data', r.data_requerimento,
      'incidente_id', r.id,
      'abrangencia', r.abrangencia,
      'efeitos_limitados_parcela', r.efeitos_limitados_parcela);
  end loop;

  for r in
    select e.*
      from public.prec_evento_normativo e
     where e.credito_id = p_credito
       and e.situacao = 'aberto'
       and e.tipo in ('compensacao_5f', 'camara_conciliacao', 'janela_transicao_ec143')
     order by e.data_inicio, e.criado_em
  loop
    v := case r.tipo
           when 'compensacao_5f'         then 'compensacao_obrigatoria_pendente'
           when 'camara_conciliacao'     then 'potencial_camara_conciliacao'
           when 'janela_transicao_ec143' then 'janela_transicao_ec143'
         end;
    situacoes := situacoes || v;
    detalhe := detalhe || jsonb_build_object(
      'situacao', v,
      'dispositivo', r.dispositivo,
      'data', r.data_inicio,
      'evento_id', r.id);
  end loop;

  -- Sem repetição e em ordem fixa, para comparar.
  situacoes := array(select distinct s from unnest(situacoes) s order by s);
end $$;

-- Situações em que o Motor 1 não entrega data (C16, C17; R23, R27).
create or replace function public.prec_situacoes_sem_data()
returns text[]
language sql
immutable
as $$
  select array['compensacao_obrigatoria_pendente', 'impedido_apresentacao_incidente',
               'pagamento_suspenso_incidente']
$$;


-- ===========================================================================
-- 1. PREVISÃO DE PAGAMENTO (saída do Motor 1)
-- ===========================================================================

create table if not exists public.prec_previsao_pagamento (
  id                          uuid        primary key default gen_random_uuid(),
  credito_id                  uuid        not null references public.prec_credito (id),
  -- Produzido pelo banco: a previsão vigente do crédito no momento da gravação.
  previsao_anterior_id        uuid        references public.prec_previsao_pagamento (id),
  -- 'integral': uma parcela, o crédito todo. 'dividida': incidente parcial
  -- com efeitos limitados por decisão (Res. 716, art. 5º, § 2º): parcela não
  -- atingida e parcela atingida.
  abrangencia                 text        not null default 'integral'
                              constraint prec_previsao_abrangencia check (abrangencia in ('integral', 'dividida')),
  -- Produzidos pelo banco (prec_situacao_normativa).
  incidente_id                uuid        references public.prec_incidente_conformidade (id),
  situacoes_normativas        text[]      not null,
  situacao_normativa_detalhe  jsonb       not null,
  -- Precisão da data de depósito vinda do Radar: dia, mês (último dia do mês)
  -- ou só o ano (31/12) — C4, R3.
  precisao_deposito           text
                              constraint prec_previsao_precisao check (precisao_deposito in ('dia', 'mes', 'ano')),
  -- Produzidos pelo banco: prazo vigente do tribunal do crédito ou, sem ele,
  -- a premissa de 60 dias da regra parametros_iniciais (C4, R21).
  prazo_liberacao_dias        int         not null constraint prec_previsao_liberacao_dias check (prazo_liberacao_dias > 0),
  prazo_liberacao_origem      text        not null
                              constraint prec_previsao_liberacao_origem
                              check (prazo_liberacao_origem in ('historico', 'informado', 'premissa_estimada')),
  prazo_liberacao_id          uuid        references public.prec_prazo_liberacao (id),
  -- Confiança e os cinco fatores (C7). Só existe se alguma parcela tem data.
  confianca                   text
                              constraint prec_previsao_confianca check (confianca in ('alta', 'media', 'baixa')),
  confianca_fatores           jsonb,
  data_base_dados             date        not null,
  fontes                      jsonb       not null default '[]'::jsonb
                              constraint prec_previsao_fontes check (jsonb_typeof(fontes) = 'array'),
  premissas                   jsonb       not null default '{}'::jsonb
                              constraint prec_previsao_premissas check (jsonb_typeof(premissas) = 'object'),
  pendencias                  jsonb       not null default '[]'::jsonb   -- "O que falta"
                              constraint prec_previsao_pendencias check (jsonb_typeof(pendencias) = 'array'),
  versao_motor                text        not null
                              constraint prec_previsao_versao_motor check (btrim(versao_motor) <> ''),
  regra_versao_id             uuid        not null references public.prec_regra_versao (id),
  observacao                  text,
  criado_por                  uuid,
  criado_em                   timestamptz not null default now(),

  constraint prec_previsao_situacoes_validas check (
    situacoes_normativas <@ array[
      'pagamento_suspenso_incidente', 'impedido_apresentacao_incidente', 'incidente_requerido',
      'compensacao_obrigatoria_pendente', 'potencial_camara_conciliacao', 'janela_transicao_ec143']
  ),
  constraint prec_previsao_detalhe_lista check (jsonb_typeof(situacao_normativa_detalhe) = 'array'),
  constraint prec_previsao_dividida_incidente check (abrangencia = 'integral' or incidente_id is not null),
  constraint prec_previsao_confianca_par check ((confianca is null) = (confianca_fatores is null)),
  constraint prec_previsao_liberacao_coerente check (
    (prazo_liberacao_origem = 'premissa_estimada') = (prazo_liberacao_id is null)
  ),
  constraint prec_previsao_nao_sucede_a_si check (previsao_anterior_id is distinct from id)
);

create index if not exists prec_previsao_credito
  on public.prec_previsao_pagamento (credito_id, criado_em desc);

-- Cada previsão é sucedida no máximo uma vez: uma só vigente por crédito.
create unique index if not exists prec_previsao_sucessao_unica
  on public.prec_previsao_pagamento (previsao_anterior_id)
  where previsao_anterior_id is not null;

comment on table public.prec_previsao_pagamento is
  'Previsões do Motor 1, imutáveis. Uma vigente por crédito; a anterior fica preservada e '
  'aparece como "Previsão anterior desatualizada" (R30). Grava-se por prec_gravar_previsao().';


create table if not exists public.prec_previsao_parcela (
  id                          uuid        primary key default gen_random_uuid(),
  previsao_id                 uuid        not null references public.prec_previsao_pagamento (id),
  parcela                     text        not null
                              constraint prec_previsao_parcela_tipo
                              check (parcela in ('integral', 'nao_atingida', 'atingida')),
  valor_referencia            numeric     constraint prec_previsao_parcela_valor check (valor_referencia is null or valor_referencia >= 0),
  -- Depósito estimado do ente, nos três cenários do Radar (C6).
  deposito_otimista           date,
  deposito_base               date,
  deposito_conservador        date,
  -- Produzidas pelo banco: depósito + prazo de liberação (C4, R20).
  disponibilidade_otimista    date,
  disponibilidade_base        date,
  disponibilidade_conservador date,
  -- Sem data: o motivo é obrigatório (ex.: "Pagamento suspenso — incidente
  -- de conformidade em andamento").
  motivo_sem_data             text,
  criado_por                  uuid,
  criado_em                   timestamptz not null default now(),

  constraint prec_previsao_parcela_unica unique (previsao_id, parcela),
  constraint prec_previsao_parcela_datas_completas check (
    (deposito_otimista is null and deposito_base is null and deposito_conservador is null)
    or (deposito_otimista is not null and deposito_base is not null and deposito_conservador is not null)
  ),
  constraint prec_previsao_parcela_ordem check (
    deposito_otimista is null
    or (deposito_otimista <= deposito_base and deposito_base <= deposito_conservador)
  ),
  constraint prec_previsao_parcela_motivo check (
    (deposito_base is null) = (nullif(btrim(motivo_sem_data), '') is not null)
  )
);

comment on table public.prec_previsao_parcela is
  'Datas da previsão por parcela e cenário. A parcela atingida pelo incidente e o crédito com '
  'pagamento suspenso ou compensação pendente ficam sem data (R23, R27).';


-- ---------------------------------------------------------------------------
-- Gatilhos da previsão
-- ---------------------------------------------------------------------------

create or replace function public.prec_previsao_confere()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  c          public.prec_credito;
  v_regra    public.prec_regra_versao;
  v_sit      record;
  v_inc      public.prec_incidente_conformidade;
  v_pl       public.prec_prazo_liberacao;
  v_dias     int;
  v_origem   text;
  v_pl_id    uuid;
  v_vigente  uuid;
  v_fatores  text[];
begin
  new.criado_por := auth.uid();
  new.criado_em  := now();

  select * into c from public.prec_credito where id = new.credito_id;
  if c.id is null then
    raise exception 'Crédito % não encontrado.', new.credito_id;
  end if;
  if c.obrigacao_concessao then
    raise exception 'Obrigação de concessão (art. 175-A) não é precatório do art. 100: sem previsão (R25).';
  end if;
  if c.arquivado then
    raise exception 'Crédito arquivado não recebe previsão.';
  end if;

  -- Versão da regra vigente.
  select * into v_regra from public.prec_regra_versao
   where codigo = 'parametros_iniciais' and vigente_ate is null;
  if v_regra.id is null then
    raise exception 'Não há versão vigente da regra parametros_iniciais.';
  end if;
  if new.regra_versao_id is not null and new.regra_versao_id <> v_regra.id then
    raise exception 'A versão da regra é a vigente (%), preenchida pelo banco.', v_regra.versao;
  end if;
  new.regra_versao_id := v_regra.id;

  -- Situação normativa: do banco.
  select * into v_sit from public.prec_situacao_normativa(new.credito_id);
  if new.situacoes_normativas is not null
     and array(select distinct s from unnest(new.situacoes_normativas) s order by s) <> v_sit.situacoes then
    raise exception
      'A situação normativa é produzida pelo banco a partir dos incidentes e eventos do crédito (hoje: %).',
      v_sit.situacoes;
  end if;
  if new.situacao_normativa_detalhe is not null and new.situacao_normativa_detalhe <> v_sit.detalhe then
    raise exception 'O detalhe da situação normativa é produzido pelo banco.';
  end if;
  if new.incidente_id is not null and new.incidente_id is distinct from v_sit.incidente_id then
    raise exception 'O incidente da previsão é o incidente aberto do crédito, preenchido pelo banco.';
  end if;
  new.situacoes_normativas       := v_sit.situacoes;
  new.situacao_normativa_detalhe := v_sit.detalhe;
  new.incidente_id               := v_sit.incidente_id;

  -- Previsão dividida: só com incidente parcial e decisão que limite os
  -- efeitos à parcela atingida (Res. 716, art. 5º, § 2º; R37).
  if new.abrangencia = 'dividida' then
    if v_sit.incidentes_com_efeito <> 1 then
      raise exception
        'Previsão dividida exige exatamente um incidente aberto com efeito registrado (há %).',
        v_sit.incidentes_com_efeito;
    end if;
    select * into v_inc from public.prec_incidente_conformidade where id = v_sit.incidente_id;
    if v_inc.abrangencia <> 'parcial' or not v_inc.efeitos_limitados_parcela then
      raise exception
        'Só há previsão própria da parcela não atingida com decisão que limite os efeitos à parcela atingida (Res. CNJ 716, art. 5º, § 2º; R37).';
    end if;
  end if;

  -- Prazo de liberação: o vigente do tribunal do crédito; sem ele, a premissa.
  select * into v_pl from public.prec_prazo_liberacao
   where upper(btrim(tribunal)) = upper(btrim(c.tribunal)) and vigente_ate is null;
  if v_pl.id is not null then
    v_dias := v_pl.dias; v_origem := v_pl.origem; v_pl_id := v_pl.id;
  else
    v_dias   := (v_regra.parametros -> 'prazo_liberacao_sem_historico' ->> 'dias')::int;
    v_origem := 'premissa_estimada';
    v_pl_id  := null;
  end if;
  if (new.prazo_liberacao_dias   is not null and new.prazo_liberacao_dias   <> v_dias)
     or (new.prazo_liberacao_origem is not null and new.prazo_liberacao_origem <> v_origem)
     or (new.prazo_liberacao_id     is not null and new.prazo_liberacao_id     is distinct from v_pl_id) then
    raise exception
      'O prazo de liberação é produzido pelo banco: % dias, origem % (C4).', v_dias, v_origem;
  end if;
  new.prazo_liberacao_dias   := v_dias;
  new.prazo_liberacao_origem := v_origem;
  new.prazo_liberacao_id     := v_pl_id;

  -- Os cinco fatores da confiança (C7), pelos nomes da regra vigente.
  if new.confianca_fatores is not null then
    v_fatores := array(select jsonb_array_elements_text(v_regra.parametros -> 'confianca_previsao' -> 'fatores'));
    if jsonb_typeof(new.confianca_fatores) <> 'object' or not (new.confianca_fatores ?& v_fatores) then
      raise exception 'Informe os cinco fatores da confiança (C7): %.', array_to_string(v_fatores, ', ');
    end if;
  end if;

  -- Previsão anterior: a vigente do crédito. A trava põe em fila duas
  -- gravações simultâneas do mesmo crédito.
  perform pg_advisory_xact_lock(hashtextextended('prec_previsao|' || new.credito_id::text, 0));
  select p.id into v_vigente
    from public.prec_previsao_pagamento p
   where p.credito_id = new.credito_id
     and not exists (select 1 from public.prec_previsao_pagamento n where n.previsao_anterior_id = p.id)
   limit 1;
  if new.previsao_anterior_id is not null and new.previsao_anterior_id is distinct from v_vigente then
    raise exception 'A previsão anterior é a vigente do crédito (%), preenchida pelo banco.', v_vigente;
  end if;
  new.previsao_anterior_id := v_vigente;

  return new;
end $$;

create or replace function public.prec_previsao_parcela_confere()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  h         public.prec_previsao_pagamento;
  v_d       date;
  v_datas   date[];
  v_disp    date[];
  v_esper   date[];
  i         int;
begin
  new.criado_por := auth.uid();
  new.criado_em  := now();

  select * into h from public.prec_previsao_pagamento where id = new.previsao_id;

  if h.abrangencia = 'integral' and new.parcela <> 'integral' then
    raise exception 'Previsão integral tem só a parcela integral.';
  end if;
  if h.abrangencia = 'dividida' and new.parcela = 'integral' then
    raise exception 'Previsão dividida tem a parcela não atingida e a atingida.';
  end if;

  if new.deposito_base is null then
    if new.disponibilidade_otimista is not null or new.disponibilidade_base is not null
       or new.disponibilidade_conservador is not null then
      raise exception 'Sem data de depósito não há data de disponibilidade.';
    end if;
    return new;
  end if;

  -- Quem fica sem data.
  if new.parcela = 'atingida' then
    raise exception 'A parcela atingida pelo incidente fica sem data (R23).';
  end if;
  if h.situacoes_normativas && public.prec_situacoes_sem_data()
     and (new.parcela = 'integral' or 'compensacao_obrigatoria_pendente' = any (h.situacoes_normativas)) then
    raise exception
      'Crédito com % fica sem data: o Motor 1 não entrega previsão dessa parcela (C16, C17).',
      array(select unnest(h.situacoes_normativas) intersect select unnest(public.prec_situacoes_sem_data()));
  end if;

  v_datas := array[new.deposito_otimista, new.deposito_base, new.deposito_conservador];

  -- Precisão: só o ano = 31/12; mês = último dia do mês (C4).
  foreach v_d in array v_datas loop
    if h.precisao_deposito = 'ano' and (extract(month from v_d) <> 12 or extract(day from v_d) <> 31) then
      raise exception 'Com só o ano, o depósito é 31/12 (R3); veio %.', v_d;
    end if;
    if h.precisao_deposito = 'mes' and extract(day from v_d + 1) <> 1 then
      raise exception 'Com o mês, o depósito é o último dia do mês (C4); veio %.', v_d;
    end if;
  end loop;

  -- Disponibilidade = depósito + prazo de liberação.
  v_disp  := array[new.disponibilidade_otimista, new.disponibilidade_base, new.disponibilidade_conservador];
  v_esper := array[new.deposito_otimista + h.prazo_liberacao_dias,
                   new.deposito_base + h.prazo_liberacao_dias,
                   new.deposito_conservador + h.prazo_liberacao_dias];
  for i in 1..3 loop
    if v_disp[i] is not null and v_disp[i] <> v_esper[i] then
      raise exception
        'A disponibilidade é o depósito mais % dias de liberação, calculada pelo banco (C4).',
        h.prazo_liberacao_dias;
    end if;
  end loop;
  new.disponibilidade_otimista    := v_esper[1];
  new.disponibilidade_base        := v_esper[2];
  new.disponibilidade_conservador := v_esper[3];

  return new;
end $$;

-- Confere se a previsão está completa. Roda no fim da gravação e, de novo,
-- no fim da transação (gatilho adiado), para quem gravar fora da função.
create or replace function public.prec_previsao_confere_completa(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  h          public.prec_previsao_pagamento;
  v_n        int;
  v_integral boolean;
  v_nao      boolean;
  v_ating    boolean;
  v_datas    int;
begin
  select * into h from public.prec_previsao_pagamento where id = p_id;
  if h.id is null then
    return;
  end if;

  select count(*),
         bool_or(parcela = 'integral'),
         bool_or(parcela = 'nao_atingida'),
         bool_or(parcela = 'atingida'),
         count(*) filter (where deposito_base is not null)
    into v_n, v_integral, v_nao, v_ating, v_datas
    from public.prec_previsao_parcela where previsao_id = p_id;

  if h.abrangencia = 'integral' and not (v_n = 1 and v_integral) then
    raise exception 'Previsão integral precisa da parcela integral.';
  end if;
  if h.abrangencia = 'dividida' and not (v_n = 2 and v_nao and v_ating) then
    raise exception 'Previsão dividida precisa da parcela não atingida e da atingida.';
  end if;
  if v_datas > 0 and h.confianca is null then
    raise exception 'Previsão com datas precisa da confiança e dos cinco fatores (C7).';
  end if;
  if v_datas = 0 and h.confianca is not null then
    raise exception 'Previsão sem datas não tem confiança.';
  end if;
end $$;

create or replace function public.prec_previsao_completa_adiado()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.prec_previsao_confere_completa(new.id);
  return null;
end $$;


-- ===========================================================================
-- 2. ANÁLISE DE PRECIFICAÇÃO (saída do Motor 2)
-- ===========================================================================

create table if not exists public.prec_analise_precificacao (
  id                          uuid        primary key default gen_random_uuid(),
  credito_id                  uuid        not null references public.prec_credito (id),
  -- Previsão usada (pelo id, C6). previsao_id, parcela e incidente vêm dela.
  previsao_parcela_id         uuid        references public.prec_previsao_parcela (id),
  previsao_id                 uuid        references public.prec_previsao_pagamento (id),
  parcela                     text        not null
                              constraint prec_analise_parcela
                              check (parcela in ('integral', 'nao_atingida', 'atingida')),
  incidente_id                uuid        references public.prec_incidente_conformidade (id),
  -- Oficial: só analista, só com previsão vigente do Motor 1 com data.
  -- Simulações: operador; data informada (R29) ou pré-precatório (C22).
  tipo                        text        not null
                              constraint prec_analise_tipo
                              check (tipo in ('oficial', 'simulacao_data_informada', 'simulacao_pre_precatorio')),
  perfil_id                   uuid        not null references public.prec_perfil_precificacao (id),
  -- r = TIR-base do perfil + prêmio (6.3). TIR-base vem do perfil.
  tir_base                    numeric     not null,
  premio_risco                numeric     not null,   -- sem valor: o padrão do perfil
  tir_exigida                 numeric     generated always as (tir_base + premio_risco) stored,
  tir_mensal                  numeric     generated always as (power(1 + tir_base + premio_risco, 1.0 / 12) - 1) stored,
  -- TIR zero ou negativa só em simulação marcada.
  simulacao_tir_nao_positiva  boolean     not null default false,
  data_analise                date        not null,
  -- Modo e metodologia (C8, C19, R35).
  modo                        text        not null
                              constraint prec_analise_modo check (modo in ('conservador', 'projetado')),
  metodologia_projecao        text        not null
                              constraint prec_analise_metodologia
                              check (metodologia_projecao in ('sem_projecao', 'composta_motor2', 'legada_inteligencia_economica')),
  indice_projecao             text,       -- ex.: IPCA, SELIC
  taxa_projecao               numeric,    -- fração anual: 0.04 = 4% a.a.
  data_base_projecao          date,
  periodo_projecao            text,       -- período de referência do índice
  valor_ja_projetado          boolean,    -- C8: obrigatório no modo projetado
  -- Valor adquirido (V) e o que ele é, com origem, fonte e data-base.
  valor_adquirido             numeric     not null constraint prec_analise_valor check (valor_adquirido > 0),
  valor_adquirido_tipo        text        not null
                              constraint prec_analise_valor_tipo
                              check (valor_adquirido_tipo in ('total', 'contratuais_destacados', 'tributos_conhecidos', 'liquido_cedivel')),
  valor_adquirido_origem      text        not null
                              constraint prec_analise_valor_origem
                              check (valor_adquirido_origem in ('confirmado', 'informado', 'calculado', 'estimado')),
  valor_adquirido_fonte       text,
  valor_adquirido_data_base   date,
  valor_credito_id            uuid        references public.prec_valor_credito (id),
  valor_total_credito         numeric     constraint prec_analise_total check (valor_total_credito is null or valor_total_credito > 0),
  fracao_cedida_valor         numeric     constraint prec_analise_fracao check (fracao_cedida_valor is null or fracao_cedida_valor > 0),
  valor_economico_negociado   numeric     constraint prec_analise_vlr_econ check (valor_economico_negociado is null or valor_economico_negociado > 0),
  preco_pedido                numeric     constraint prec_analise_preco_pedido check (preco_pedido is null or preco_pedido > 0),
  -- Custos (C9). Sem custos informados: "Preço sem custos — provisório".
  custos_informados           boolean     not null,
  custos_fixos_total          numeric     not null default 0 constraint prec_analise_custos check (custos_fixos_total >= 0),
  custos_detalhe              jsonb       not null default '[]'::jsonb
                              constraint prec_analise_custos_detalhe check (jsonb_typeof(custos_detalhe) = 'array'),
  -- Comissão (C2; 6.5).
  comissao_forma              text        not null default 'nenhuma'
                              constraint prec_analise_comissao_forma
                              check (comissao_forma in ('nenhuma', 'fixa', 'pct_preco', 'pct_credito', 'pct_investimento')),
  comissao_valor              numeric     constraint prec_analise_comissao_valor check (comissao_valor is null or comissao_valor >= 0),
  comissao_percentual         numeric     constraint prec_analise_comissao_pct check (comissao_percentual is null or (comissao_percentual >= 0 and comissao_percentual < 1)),
  intermediacao_nova          boolean,    -- obrigatório com comissão percentual (C2)
  -- Emolumento (C3, C21; Res. 705, art. 63).
  emolumento_uf               char(2),
  emolumento_ano              int,
  emolumento_base_tabela_local text,      -- produzido pelo banco, de emolumentos_uf
  emolumento_base_usada       text,
  emolumento_origem           text
                              constraint prec_analise_emol_origem
                              check (emolumento_origem in ('tabela_local', 'fracao_provisoria', 'orcamento_cartorio', 'escritura')),
  emolumento_fonte            text,
  -- Resultado.
  status                      text        not null
                              constraint prec_analise_status
                              check (status in ('dentro_da_regua', 'acima_da_regua', 'necessita_analise_detalhada')),
  memoria_calculo             jsonb       not null default '{}'::jsonb
                              constraint prec_analise_memoria check (jsonb_typeof(memoria_calculo) = 'object'),
  versao_motor                text        not null constraint prec_analise_versao_motor check (btrim(versao_motor) <> ''),
  regra_versao_id             uuid        not null references public.prec_regra_versao (id),
  -- Nova versão desta análise (ex.: emolumento oficial no lugar do estimado,
  -- C21). A anterior fica preservada.
  analise_anterior_id         uuid        references public.prec_analise_precificacao (id),
  observacao                  text,
  criado_por                  uuid,
  criado_em                   timestamptz not null default now(),

  -- Selos que a tela mostra, produzidos pelo banco (C2, C9, C21, C22, R29).
  selos                       text[]      generated always as (
    array_remove(array[
      case when tipo = 'simulacao_data_informada' then 'simulacao_data_informada' end,
      case when tipo = 'simulacao_pre_precatorio' then 'simulacao_pre_precatorio' end,
      case when not custos_informados or emolumento_origem is null then 'preco_sem_custos_provisorio' end,
      case when emolumento_origem = 'fracao_provisoria' then 'emolumento_estimado' end,
      case when comissao_forma in ('pct_preco', 'pct_credito', 'pct_investimento')
                and intermediacao_nova then 'nao_conforme_res705_art53' end,
      case when simulacao_tir_nao_positiva then 'simulacao_tir_nao_positiva' end
    ], null)
  ) stored,

  constraint prec_analise_tir check (
    tir_base + premio_risco > -1
    and (tir_base + premio_risco > 0 or (tipo <> 'oficial' and simulacao_tir_nao_positiva))
  ),
  constraint prec_analise_tir_marcacao check (
    not simulacao_tir_nao_positiva or tir_base + premio_risco <= 0
  ),
  constraint prec_analise_modo_coerente check (
    (modo = 'conservador' and metodologia_projecao = 'sem_projecao'
       and indice_projecao is null and taxa_projecao is null and data_base_projecao is null
       and valor_ja_projetado is null)
    or (modo = 'projetado' and metodologia_projecao in ('composta_motor2', 'legada_inteligencia_economica')
       and nullif(btrim(indice_projecao), '') is not null and taxa_projecao is not null
       and data_base_projecao is not null and valor_ja_projetado is not null)
  ),
  constraint prec_analise_valor_total check (valor_total_credito is null or valor_adquirido <= valor_total_credito),
  constraint prec_analise_comissao_coerente check (
    (comissao_forma = 'nenhuma' and comissao_valor is null and comissao_percentual is null)
    or (comissao_forma = 'fixa' and comissao_valor is not null and comissao_percentual is null)
    or (comissao_forma in ('pct_preco', 'pct_credito', 'pct_investimento')
        and comissao_percentual is not null and comissao_valor is null and intermediacao_nova is not null)
  ),
  constraint prec_analise_sem_custos check (
    custos_informados or (custos_fixos_total = 0 and comissao_forma = 'nenhuma')
  ),
  constraint prec_analise_emol_uf check ((emolumento_uf is null) = (emolumento_ano is null)),
  constraint prec_analise_emol_base check (
    emolumento_base_usada is null or emolumento_base_usada in (
      'valor_economico_negociado', 'valor_fracao_cedida', 'preco', 'valor_fixo', 'faixa', 'outra')
  ),
  constraint prec_analise_emol_coerente check (
    (emolumento_origem is null and emolumento_base_usada is null)
    or (emolumento_origem is not null and emolumento_base_usada is not null)
  ),
  constraint prec_analise_parcela_incidente check (parcela = 'integral' or incidente_id is not null),
  constraint prec_analise_oficial_previsao check (tipo <> 'oficial' or previsao_parcela_id is not null),
  constraint prec_analise_nao_sucede_a_si check (analise_anterior_id is distinct from id)
);

create index if not exists prec_analise_credito
  on public.prec_analise_precificacao (credito_id, criado_em desc);
create index if not exists prec_analise_previsao
  on public.prec_analise_precificacao (previsao_id);

-- Cada análise é sucedida no máximo uma vez.
create unique index if not exists prec_analise_sucessao_unica
  on public.prec_analise_precificacao (analise_anterior_id)
  where analise_anterior_id is not null;

comment on table public.prec_analise_precificacao is
  'Análises do Motor 2, imutáveis, uma por perfil. Grava-se por prec_gravar_analise(). '
  'Selos: simulacao_data_informada, simulacao_pre_precatorio, preco_sem_custos_provisorio, '
  'emolumento_estimado, nao_conforme_res705_art53, simulacao_tir_nao_positiva.';


create table if not exists public.prec_cenario (
  id                      uuid        primary key default gen_random_uuid(),
  analise_id              uuid        not null references public.prec_analise_precificacao (id),
  -- Os três do Motor 1 (C6); data informada na simulação; e o caminho com
  -- acordo na câmara (C15). Com o crédito sujeito à câmara, os três primeiros
  -- são o caminho sem acordo.
  cenario                 text        not null
                          constraint prec_cenario_tipo
                          check (cenario in ('otimista', 'base', 'conservador', 'data_informada', 'com_acordo_camara')),
  data_deposito           date,
  data_disponibilidade    date,
  prazo_meses_informado   numeric     constraint prec_cenario_meses check (prazo_meses_informado is null or prazo_meses_informado > 0),
  -- Produzidos pelo banco (6.1, R31).
  prazo_dias              int,
  n_anos                  numeric,
  valor_futuro            numeric     not null constraint prec_cenario_vf check (valor_futuro > 0),
  investimento_maximo     numeric     not null constraint prec_cenario_inv check (investimento_maximo > 0),
  preco_maximo            numeric     not null,
  emolumento_base_valor   numeric     constraint prec_cenario_emol_base check (emolumento_base_valor is null or emolumento_base_valor >= 0),
  emolumento_valor        numeric     constraint prec_cenario_emol check (emolumento_valor is null or emolumento_valor >= 0),
  desagio_comercial       numeric     not null,
  desagio_economico       numeric     not null,
  tir_preco_pedido        numeric,
  condicao_camara_id      uuid        references public.prec_condicao_camara (id),
  observacao              text,
  criado_por              uuid,
  criado_em               timestamptz not null default now(),

  constraint prec_cenario_unico unique (analise_id, cenario),
  constraint prec_cenario_preco check (preco_maximo <= investimento_maximo),
  constraint prec_cenario_prazo check (
    (cenario = 'com_acordo_camara'
       and data_disponibilidade is null and prazo_meses_informado is null)
    or (cenario <> 'com_acordo_camara'
       and (data_disponibilidade is null) <> (prazo_meses_informado is null)
       and condicao_camara_id is null)
  )
);

comment on table public.prec_cenario is
  'Preço de cada cenário da análise. Prazo em dias e em anos produzidos pelo banco; '
  'valor no resgate e investimento máximo conferidos pelo banco (6.2, 6.4).';


create table if not exists public.prec_cenario_fluxo (
  id           uuid        primary key default gen_random_uuid(),
  cenario_id   uuid        not null references public.prec_cenario (id),
  ordem        int         not null constraint prec_fluxo_ordem check (ordem > 0),
  data         date        not null,      -- disponibilidade da parcela
  valor        numeric     not null constraint prec_fluxo_valor check (valor > 0),
  origem       text        not null
               constraint prec_fluxo_origem check (origem in ('condicao_oficial', 'informado')),
  criado_por   uuid,
  criado_em    timestamptz not null default now(),
  constraint prec_fluxo_unico unique (cenario_id, ordem)
);

comment on table public.prec_cenario_fluxo is
  'Parcelas do cenário com acordo na câmara (C15; 6.13). Na análise oficial, só condição oficial.';


-- ---------------------------------------------------------------------------
-- Gatilhos da análise
-- ---------------------------------------------------------------------------

create or replace function public.prec_analise_confere()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  c          public.prec_credito;
  v_regra    public.prec_regra_versao;
  v_perfil   public.prec_perfil_precificacao;
  v_parc     public.prec_previsao_parcela;
  v_prev     public.prec_previsao_pagamento;
  v_sit      record;
  v_emol     record;
  v_ant      public.prec_analise_precificacao;
  v_motivos  text[] := '{}';
begin
  new.criado_por := auth.uid();
  new.criado_em  := now();

  select * into c from public.prec_credito where id = new.credito_id;
  if c.id is null then
    raise exception 'Crédito % não encontrado.', new.credito_id;
  end if;

  -- Versão da regra vigente (R13).
  select * into v_regra from public.prec_regra_versao
   where codigo = 'parametros_iniciais' and vigente_ate is null;
  if v_regra.id is null then
    raise exception 'Não há versão vigente da regra parametros_iniciais.';
  end if;
  if new.regra_versao_id is not null and new.regra_versao_id <> v_regra.id then
    raise exception 'A versão da regra é a vigente (%), preenchida pelo banco.', v_regra.versao;
  end if;
  new.regra_versao_id := v_regra.id;

  -- Data da análise: hoje, se não vier; a oficial é sempre de hoje.
  new.data_analise := coalesce(new.data_analise, public.prec_hoje());
  if new.tipo = 'oficial' and new.data_analise <> public.prec_hoje() then
    raise exception 'Análise oficial tem a data de hoje (%).', public.prec_hoje();
  end if;

  -- Crédito ainda não apresentado como precatório (C22, R45).
  if c.tipo_requisicao = 'precatorio' and c.situacao_apresentacao = 'pre_precatorio'
     and new.tipo <> 'simulacao_pre_precatorio' then
    raise exception
      'Crédito ainda não apresentado como precatório: só "SIMULAÇÃO — CRÉDITO AINDA NÃO APRESENTADO COMO PRECATÓRIO" (C22).';
  end if;
  if new.tipo = 'simulacao_pre_precatorio'
     and not (c.tipo_requisicao = 'precatorio' and c.situacao_apresentacao = 'pre_precatorio') then
    raise exception
      'A simulação de pré-precatório só vale para precatório ainda não apresentado; não se aplica a RPV (C22).';
  end if;

  -- Perfil: a versão vigente; TIR-base vem dela (C13).
  select * into v_perfil from public.prec_perfil_precificacao where id = new.perfil_id;
  if v_perfil.id is null or v_perfil.vigente_ate is not null then
    raise exception 'Use a versão vigente do perfil de precificação.';
  end if;
  if new.tir_base is not null and new.tir_base <> v_perfil.tir_base then
    raise exception 'A TIR-base vem do perfil (% a.a.), preenchida pelo banco.', v_perfil.tir_base;
  end if;
  new.tir_base     := v_perfil.tir_base;
  new.premio_risco := coalesce(new.premio_risco, v_perfil.premio_risco_padrao);

  -- Previsão usada.
  if new.previsao_parcela_id is not null then
    select * into v_parc from public.prec_previsao_parcela where id = new.previsao_parcela_id;
    select * into v_prev from public.prec_previsao_pagamento where id = v_parc.previsao_id;
    if v_prev.credito_id is distinct from new.credito_id then
      raise exception 'A previsão usada é de outro crédito.';
    end if;
    if (new.previsao_id is not null and new.previsao_id <> v_prev.id)
       or (new.parcela is not null and new.parcela <> v_parc.parcela)
       or (new.incidente_id is not null and new.incidente_id is distinct from v_prev.incidente_id) then
      raise exception 'Previsão, parcela e incidente da análise vêm da previsão usada, preenchidos pelo banco.';
    end if;
    new.previsao_id  := v_prev.id;
    new.parcela      := v_parc.parcela;
    new.incidente_id := v_prev.incidente_id;
  else
    if new.previsao_id is not null then
      raise exception 'Informe a parcela da previsão (previsao_parcela_id), não só a previsão.';
    end if;
    new.parcela := coalesce(new.parcela, 'integral');
    if new.incidente_id is not null and not exists (
         select 1 from public.prec_incidente_conformidade i
          where i.id = new.incidente_id and i.credito_id = new.credito_id) then
      raise exception 'O incidente informado é de outro crédito.';
    end if;
  end if;

  -- Situação normativa agora.
  select * into v_sit from public.prec_situacao_normativa(new.credito_id);

  -- Análise oficial (R29, R23, R27; validações da seção 9).
  if new.tipo = 'oficial' then
    if new.previsao_parcela_id is null then
      raise exception
        'Análise oficial usa previsão gravada do Motor 1. Com data informada, grave como simulação (R29).';
    end if;
    if exists (select 1 from public.prec_previsao_pagamento n where n.previsao_anterior_id = v_prev.id) then
      raise exception 'Previsão anterior desatualizada: a análise oficial usa a previsão vigente do crédito.';
    end if;
    if v_parc.deposito_base is null then
      raise exception
        'Parcela sem data de previsão (%): não há análise oficial, só simulação (C16, C17).',
        v_parc.motivo_sem_data;
    end if;
    if v_sit.situacoes <> v_prev.situacoes_normativas then
      raise exception
        'A situação normativa do crédito mudou depois da previsão (hoje: %). Grave nova previsão antes da análise oficial.',
        v_sit.situacoes;
    end if;
  end if;

  -- Emolumento: a base vem da tabela local vigente (C21).
  if new.emolumento_uf is not null then
    select base_precatorio into v_emol
      from public.emolumentos_uf where uf = new.emolumento_uf and ano = new.emolumento_ano;
    if not found then
      raise exception 'Não há regra de emolumentos para %/%.', new.emolumento_uf, new.emolumento_ano;
    end if;
    if new.emolumento_base_tabela_local is not null
       and new.emolumento_base_tabela_local is distinct from v_emol.base_precatorio then
      raise exception 'A base da tabela local vem de emolumentos_uf (%), preenchida pelo banco.', v_emol.base_precatorio;
    end if;
    new.emolumento_base_tabela_local := v_emol.base_precatorio;
  elsif new.emolumento_base_tabela_local is not null then
    raise exception 'Informe UF e ano da tabela de emolumentos.';
  end if;

  if new.emolumento_origem in ('tabela_local', 'fracao_provisoria') then
    if new.emolumento_base_tabela_local is null then
      raise exception 'Regra da UF sem base de precatório declarada: o emolumento não é estimado (C21).';
    end if;
  end if;
  if new.emolumento_origem = 'tabela_local' then
    if new.emolumento_base_usada <> new.emolumento_base_tabela_local then
      raise exception 'Estimativa pela tabela local usa a base que ela declara (%).', new.emolumento_base_tabela_local;
    end if;
    if new.emolumento_base_usada = 'valor_economico_negociado' and new.valor_economico_negociado is null then
      raise exception
        'A tabela usa o valor econômico negociado, que ainda não foi informado: use a fração cedida provisória, com o selo (C21).';
    end if;
  end if;
  if new.emolumento_origem = 'fracao_provisoria' then
    if new.emolumento_base_tabela_local <> 'valor_economico_negociado' then
      raise exception 'A fração cedida só entra provisoriamente quando a tabela usa o valor do negócio (C21).';
    end if;
    if new.emolumento_base_usada <> 'valor_fracao_cedida' or new.fracao_cedida_valor is null then
      raise exception 'Na estimativa provisória, a base usada é a fração cedida, que precisa estar informada (C21).';
    end if;
    if new.valor_economico_negociado is not null then
      raise exception 'Com o valor econômico negociado informado, não se usa a fração provisória (C21).';
    end if;
  end if;
  if new.emolumento_origem in ('orcamento_cartorio', 'escritura') and nullif(btrim(new.emolumento_fonte), '') is null then
    raise exception 'Emolumento de orçamento ou escritura precisa da fonte.';
  end if;

  -- Status: quando o banco já sabe que é "Necessita análise detalhada" (seção 9).
  if not new.custos_informados or new.emolumento_origem is null then
    v_motivos := array_append(v_motivos, 'custos não informados (C9)');
  end if;
  if new.valor_adquirido_origem = 'estimado' then
    v_motivos := array_append(v_motivos, 'valor adquirido estimado');
  end if;
  if v_prev.confianca = 'baixa' then
    v_motivos := array_append(v_motivos, 'confiança da previsão baixa');
  end if;
  if v_sit.situacoes && array['incidente_requerido', 'pagamento_suspenso_incidente',
                              'impedido_apresentacao_incidente', 'compensacao_obrigatoria_pendente'] then
    v_motivos := array_append(v_motivos, ('situação normativa: ' || array_to_string(v_sit.situacoes, ', ')));
  end if;
  if cardinality(v_motivos) > 0 and new.status <> 'necessita_analise_detalhada' then
    raise exception 'O status é "Necessita análise detalhada": %.', array_to_string(v_motivos, '; ');
  end if;

  -- Nova versão de uma análise: mesmo crédito, parcela e perfil; só a vigente.
  if new.analise_anterior_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('prec_analise|' || new.analise_anterior_id::text, 0));
    select * into v_ant from public.prec_analise_precificacao where id = new.analise_anterior_id;
    if v_ant.credito_id is distinct from new.credito_id or v_ant.parcela is distinct from new.parcela
       or (select codigo from public.prec_perfil_precificacao where id = v_ant.perfil_id) is distinct from v_perfil.codigo then
      raise exception 'A nova versão precisa ser do mesmo crédito, da mesma parcela e do mesmo perfil.';
    end if;
    if exists (select 1 from public.prec_analise_precificacao n where n.analise_anterior_id = v_ant.id) then
      raise exception 'Essa análise já tem versão nova; parta da vigente.';
    end if;
  end if;

  return new;
end $$;

create or replace function public.prec_cenario_confere()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  a        public.prec_analise_precificacao;
  v_parc   public.prec_previsao_parcela;
  v_prev   public.prec_previsao_pagamento;
  v_dep    date;
  v_disp   date;
  v_dias   int;
  v_n      numeric;
  v_vf     numeric;
  v_inv    numeric;
begin
  new.criado_por := auth.uid();
  new.criado_em  := now();

  select * into a from public.prec_analise_precificacao where id = new.analise_id;

  if a.tipo = 'oficial' and new.cenario = 'data_informada' then
    raise exception 'Análise oficial não tem cenário de data informada (R29).';
  end if;

  -- Cessão parcial: a base do emolumento nunca é o total (Res. 705, art. 63, § 2º).
  if a.valor_total_credito is not null and a.fracao_cedida_valor is not null
     and a.fracao_cedida_valor < a.valor_total_credito
     and new.emolumento_base_valor = a.valor_total_credito then
    raise exception 'Na cessão parcial, a base do emolumento não pode ser o valor total do precatório (Res. 705, art. 63, § 2º).';
  end if;

  -- Caminho com acordo na câmara (C15).
  if new.cenario = 'com_acordo_camara' then
    if a.tipo = 'oficial' then
      if new.condicao_camara_id is null then
        raise exception
          'Cenário com acordo só com condições oficiais publicadas. Sem elas: "Potencialmente sujeito à Câmara de Conciliação — condições ainda não disponíveis" (C15).';
      end if;
      select * into v_prev from public.prec_previsao_pagamento where id = a.previsao_id;
      if not ('potencial_camara_conciliacao' = any (v_prev.situacoes_normativas)) then
        raise exception 'O crédito não está marcado como sujeito à câmara de conciliação.';
      end if;
    end if;
    if new.prazo_dias is not null or new.n_anos is not null then
      raise exception 'No cenário com acordo, o prazo é o de cada parcela do fluxo.';
    end if;
    return new;
  end if;

  -- Datas dos cenários do Motor 1: vêm da previsão usada (C6, R19).
  if new.cenario in ('otimista', 'base', 'conservador') and a.previsao_parcela_id is not null then
    select * into v_parc from public.prec_previsao_parcela where id = a.previsao_parcela_id;
    v_dep  := case new.cenario when 'otimista' then v_parc.deposito_otimista
                               when 'base' then v_parc.deposito_base
                               else v_parc.deposito_conservador end;
    v_disp := case new.cenario when 'otimista' then v_parc.disponibilidade_otimista
                               when 'base' then v_parc.disponibilidade_base
                               else v_parc.disponibilidade_conservador end;
    if v_disp is null then
      raise exception 'A parcela da previsão não tem data para o cenário %.', new.cenario;
    end if;
    if (new.data_deposito is not null and new.data_deposito <> v_dep)
       or (new.data_disponibilidade is not null and new.data_disponibilidade <> v_disp)
       or new.prazo_meses_informado is not null then
      raise exception 'As datas do cenário % vêm da previsão do Motor 1; o Motor 2 não as altera (C6).', new.cenario;
    end if;
    new.data_deposito        := v_dep;
    new.data_disponibilidade := v_disp;
  elsif a.tipo = 'oficial' then
    raise exception 'Análise oficial usa as datas da previsão.';
  end if;

  if new.prazo_meses_informado is not null and a.tipo = 'oficial' then
    raise exception 'Prazo só em meses é de simulação.';
  end if;

  -- Prazo (6.1, R31): com data, dias reais ÷ 365; só meses, meses ÷ 12.
  if new.data_disponibilidade is not null then
    if new.data_disponibilidade <= a.data_analise then
      raise exception 'Data de pagamento igual ou anterior à data da análise (%).', a.data_analise;
    end if;
    v_dias := new.data_disponibilidade - a.data_analise;
    v_n    := v_dias / 365.0;
  else
    v_dias := null;
    v_n    := new.prazo_meses_informado / 12.0;
  end if;
  if (new.prazo_dias is not null and new.prazo_dias is distinct from v_dias)
     or (new.n_anos is not null and abs(new.n_anos - v_n) > 0.000000001) then
    raise exception 'Prazo em dias e em anos são calculados pelo banco (6.1).';
  end if;
  new.prazo_dias := v_dias;
  new.n_anos     := v_n;

  -- Valor no resgate (6.2, C19). Com o valor já projetado (C8), não se confere.
  v_vf := case
            when a.modo = 'conservador' then a.valor_adquirido
            when a.valor_ja_projetado then null
            when a.metodologia_projecao = 'composta_motor2'
              then a.valor_adquirido * power(1 + a.taxa_projecao, v_n)
            when a.metodologia_projecao = 'legada_inteligencia_economica'
              then a.valor_adquirido * (1 + a.taxa_projecao * v_n)
          end;
  if v_vf is not null and abs(new.valor_futuro - v_vf) > 0.01 then
    raise exception 'Valor no resgate não confere com a fórmula (6.2, %): esperado %, veio %.',
      a.metodologia_projecao, round(v_vf, 2), new.valor_futuro;
  end if;

  -- Investimento máximo (6.4).
  v_inv := new.valor_futuro / power(1 + a.tir_exigida, v_n);
  if abs(new.investimento_maximo - v_inv) > 0.01 then
    raise exception 'Investimento máximo não confere com a fórmula (6.4): esperado %, veio %.',
      round(v_inv, 2), new.investimento_maximo;
  end if;

  if new.tir_preco_pedido is not null and a.preco_pedido is null then
    raise exception 'TIR do preço pedido sem preço pedido na análise.';
  end if;

  return new;
end $$;

create or replace function public.prec_cenario_fluxo_confere()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  s  public.prec_cenario;
  a  public.prec_analise_precificacao;
begin
  new.criado_por := auth.uid();
  new.criado_em  := now();

  select * into s from public.prec_cenario where id = new.cenario_id;
  select * into a from public.prec_analise_precificacao where id = s.analise_id;

  if s.cenario <> 'com_acordo_camara' then
    raise exception 'Fluxo em parcelas é só do cenário com acordo na câmara.';
  end if;
  if new.data <= a.data_analise then
    raise exception 'Parcela com data igual ou anterior à data da análise.';
  end if;
  if new.origem = 'condicao_oficial' and s.condicao_camara_id is null then
    raise exception 'Parcela de condição oficial exige a condição da câmara no cenário.';
  end if;
  if new.origem = 'informado' and a.tipo = 'oficial' then
    raise exception 'Na análise oficial, as parcelas vêm da condição oficial publicada (C15).';
  end if;
  return new;
end $$;

-- Confere se a análise está completa: cenários e, no acordo, o fluxo e o
-- investimento pelo valor presente das parcelas (6.13).
create or replace function public.prec_analise_confere_completa(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  a       public.prec_analise_precificacao;
  s       public.prec_cenario;
  v_tipos text[];
  v_n     int;
  v_pv    numeric;
  v_soma  numeric;
begin
  select * into a from public.prec_analise_precificacao where id = p_id;
  if a.id is null then
    return;
  end if;

  select array_agg(cenario order by cenario) into v_tipos
    from public.prec_cenario where analise_id = p_id;
  if v_tipos is null then
    raise exception 'A análise precisa de pelo menos um cenário.';
  end if;
  if a.tipo = 'oficial' and not (v_tipos @> array['otimista', 'base', 'conservador']) then
    raise exception 'Análise oficial precifica os três cenários do Motor 1: otimista, base e conservador (R8, R19).';
  end if;

  for s in select * from public.prec_cenario where analise_id = p_id and cenario = 'com_acordo_camara' loop
    select count(*),
           sum(f.valor / power(1 + a.tir_exigida, (f.data - a.data_analise) / 365.0)),
           sum(f.valor)
      into v_n, v_pv, v_soma
      from public.prec_cenario_fluxo f where f.cenario_id = s.id;
    if v_n = 0 then
      raise exception 'O cenário com acordo precisa das parcelas do fluxo (C15).';
    end if;
    if abs(s.investimento_maximo - v_pv) > 0.01 then
      raise exception 'Investimento do cenário com acordo não confere com o valor presente das parcelas (6.13): esperado %.',
        round(v_pv, 2);
    end if;
    if abs(s.valor_futuro - v_soma) > 0.01 then
      raise exception 'Valor no resgate do cenário com acordo é a soma das parcelas: esperado %.', round(v_soma, 2);
    end if;
  end loop;
end $$;

create or replace function public.prec_analise_completa_adiado()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.prec_analise_confere_completa(new.id);
  return null;
end $$;


-- ===========================================================================
-- 3. OVERRIDE (R11)
-- ===========================================================================
-- Registros de cálculo não mudam. O override é um registro à parte, que diz
-- qual valor passou a valer para um campo, por quê, e quem decidiu. Cada
-- campo tem uma cadeia: o valor anterior precisa ser o que vale hoje.

create table if not exists public.prec_override (
  id                    uuid        primary key default gen_random_uuid(),
  tabela                text        not null
                        constraint prec_override_tabela check (tabela in (
                          'prec_previsao_pagamento', 'prec_previsao_parcela',
                          'prec_analise_precificacao', 'prec_cenario')),
  registro_id           uuid        not null,
  campo                 text        not null,
  valor_anterior        jsonb,
  valor_novo            jsonb,
  motivo                text        not null
                        constraint prec_override_motivo check (btrim(motivo) <> ''),
  -- Produzido pelo banco: o override anterior do mesmo campo.
  override_anterior_id  uuid        references public.prec_override (id),
  criado_por            uuid,
  criado_em             timestamptz not null default now(),
  constraint prec_override_muda check (valor_novo is distinct from valor_anterior),
  constraint prec_override_nao_sucede_a_si check (override_anterior_id is distinct from id)
);

create index if not exists prec_override_registro
  on public.prec_override (tabela, registro_id, campo, criado_em);

create unique index if not exists prec_override_sucessao_unica
  on public.prec_override (override_anterior_id)
  where override_anterior_id is not null;

create or replace function public.prec_override_confere()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reg      jsonb;
  v_ant      public.prec_override;
  v_vigente  jsonb;
begin
  new.criado_por := auth.uid();
  new.criado_em  := now();

  if new.campo in ('id', 'criado_por', 'criado_em') or new.campo like '%\_id' then
    raise exception 'O campo % não aceita override.', new.campo;
  end if;

  execute format('select to_jsonb(t) from public.%I t where t.id = $1', new.tabela)
     into v_reg using new.registro_id;
  if v_reg is null then
    raise exception 'Registro % não encontrado em %.', new.registro_id, new.tabela;
  end if;
  if not (v_reg ? new.campo) then
    raise exception 'O campo % não existe em %.', new.campo, new.tabela;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    'prec_override|' || new.tabela || '|' || new.registro_id::text || '|' || new.campo, 0));

  select * into v_ant
    from public.prec_override o
   where o.tabela = new.tabela and o.registro_id = new.registro_id and o.campo = new.campo
     and not exists (select 1 from public.prec_override n where n.override_anterior_id = o.id);

  v_vigente := case when v_ant.id is null then v_reg -> new.campo else v_ant.valor_novo end;

  if new.valor_anterior is distinct from v_vigente then
    raise exception 'O valor anterior precisa ser o que vale hoje para %: %.', new.campo, v_vigente;
  end if;
  if new.override_anterior_id is not null and new.override_anterior_id is distinct from v_ant.id then
    raise exception 'O override anterior é preenchido pelo banco.';
  end if;
  new.override_anterior_id := v_ant.id;

  return new;
end $$;

comment on table public.prec_override is
  'Alterações manuais (R11): campo, valor anterior, valor novo, motivo, autor e data. '
  'O registro original não muda. Só aprovador grava.';


-- ===========================================================================
-- 4. EVENTO NORMATIVO → PREVISÃO AFETADA (0084)
-- ===========================================================================

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'prec_evento_normativo_previsao_afetada_fk'
                    and conrelid = 'public.prec_evento_normativo'::regclass) then
    alter table public.prec_evento_normativo
      add constraint prec_evento_normativo_previsao_afetada_fk
      foreign key (previsao_afetada_id) references public.prec_previsao_pagamento (id);
  end if;
end $$;

create or replace function public.prec_evento_normativo_previsao_confere()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.previsao_afetada_id is not null and not exists (
       select 1 from public.prec_previsao_pagamento p
        where p.id = new.previsao_afetada_id and p.credito_id = new.credito_id) then
    raise exception 'A previsão afetada precisa ser do mesmo crédito do evento.';
  end if;
  return new;
end $$;


-- ===========================================================================
-- 5. VISTAS
-- ===========================================================================

-- A previsão vigente de cada crédito: a que nenhuma outra sucedeu.
create or replace view public.prec_previsao_vigente
  with (security_invoker = true) as
select p.*
  from public.prec_previsao_pagamento p
 where not exists (select 1 from public.prec_previsao_pagamento n where n.previsao_anterior_id = p.id);

-- Situação de cada análise: usa previsão desatualizada (R30, seção 8)? foi
-- substituída por versão nova?
create or replace view public.prec_analise_situacao
  with (security_invoker = true) as
select a.id as analise_id,
       a.credito_id,
       a.previsao_id,
       exists (select 1 from public.prec_previsao_pagamento n
                where a.previsao_id is not null and n.previsao_anterior_id = a.previsao_id)
         as previsao_desatualizada,
       exists (select 1 from public.prec_analise_precificacao n where n.analise_anterior_id = a.id)
         as substituida
  from public.prec_analise_precificacao a;


-- ===========================================================================
-- 6. GRAVAÇÃO: previsão e análise numa chamada só
-- ===========================================================================
-- A tela chama supabase.rpc('prec_gravar_previsao', { p: {...} }). Tudo entra
-- junto ou nada entra. O papel é conferido aqui; os gatilhos fazem o resto.

create or replace function public.prec_gravar_previsao(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id      uuid := gen_random_uuid();
  v_parc    jsonb;
begin
  if not public.prec_tem_papel('analista') then
    raise exception 'Gravar previsão é do analista.';
  end if;

  perform public.prec_confere_chaves(p, 'public.prec_previsao_pagamento', array['parcelas']);
  if jsonb_typeof(p -> 'parcelas') is distinct from 'array' then
    raise exception 'Informe as parcelas da previsão.';
  end if;

  insert into public.prec_previsao_pagamento (
    id, credito_id, previsao_anterior_id, abrangencia, incidente_id, situacoes_normativas,
    situacao_normativa_detalhe, precisao_deposito, prazo_liberacao_dias, prazo_liberacao_origem,
    prazo_liberacao_id, confianca, confianca_fatores, data_base_dados, fontes, premissas,
    pendencias, versao_motor, regra_versao_id, observacao)
  select v_id, r.credito_id, r.previsao_anterior_id, coalesce(r.abrangencia, 'integral'), r.incidente_id,
         r.situacoes_normativas, r.situacao_normativa_detalhe, r.precisao_deposito, r.prazo_liberacao_dias,
         r.prazo_liberacao_origem, r.prazo_liberacao_id, r.confianca, r.confianca_fatores, r.data_base_dados,
         coalesce(r.fontes, '[]'), coalesce(r.premissas, '{}'), coalesce(r.pendencias, '[]'),
         r.versao_motor, r.regra_versao_id, r.observacao
    from jsonb_populate_record(null::public.prec_previsao_pagamento, p - 'parcelas') r;

  for v_parc in select * from jsonb_array_elements(p -> 'parcelas') loop
    perform public.prec_confere_chaves(v_parc, 'public.prec_previsao_parcela', '{}', array['previsao_id']);
    insert into public.prec_previsao_parcela (
      previsao_id, parcela, valor_referencia, deposito_otimista, deposito_base, deposito_conservador,
      disponibilidade_otimista, disponibilidade_base, disponibilidade_conservador, motivo_sem_data)
    select v_id, r.parcela, r.valor_referencia, r.deposito_otimista, r.deposito_base, r.deposito_conservador,
           r.disponibilidade_otimista, r.disponibilidade_base, r.disponibilidade_conservador, r.motivo_sem_data
      from jsonb_populate_record(null::public.prec_previsao_parcela, v_parc) r;
  end loop;

  perform public.prec_previsao_confere_completa(v_id);
  return v_id;
end $$;

create or replace function public.prec_gravar_analise(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id      uuid := gen_random_uuid();
  v_cen     jsonb;
  v_cen_id  uuid;
  v_flx     jsonb;
begin
  if p ->> 'tipo' = 'oficial' then
    if not public.prec_tem_papel('analista') then
      raise exception 'Gravar análise oficial é do analista.';
    end if;
  elsif not public.prec_tem_papel('operador') then
    raise exception 'Gravar simulação é do operador ou do analista.';
  end if;

  perform public.prec_confere_chaves(p, 'public.prec_analise_precificacao', array['cenarios']);
  if jsonb_typeof(p -> 'cenarios') is distinct from 'array' then
    raise exception 'Informe os cenários da análise.';
  end if;

  insert into public.prec_analise_precificacao (
    id, credito_id, previsao_parcela_id, previsao_id, parcela, incidente_id, tipo, perfil_id, tir_base,
    premio_risco, simulacao_tir_nao_positiva, data_analise, modo, metodologia_projecao, indice_projecao,
    taxa_projecao, data_base_projecao, periodo_projecao, valor_ja_projetado, valor_adquirido,
    valor_adquirido_tipo, valor_adquirido_origem, valor_adquirido_fonte, valor_adquirido_data_base,
    valor_credito_id, valor_total_credito, fracao_cedida_valor, valor_economico_negociado, preco_pedido,
    custos_informados, custos_fixos_total, custos_detalhe, comissao_forma, comissao_valor,
    comissao_percentual, intermediacao_nova, emolumento_uf, emolumento_ano, emolumento_base_tabela_local,
    emolumento_base_usada, emolumento_origem, emolumento_fonte, status, memoria_calculo, versao_motor,
    regra_versao_id, analise_anterior_id, observacao)
  select v_id, r.credito_id, r.previsao_parcela_id, r.previsao_id, r.parcela, r.incidente_id, r.tipo,
         r.perfil_id, r.tir_base, r.premio_risco, coalesce(r.simulacao_tir_nao_positiva, false),
         r.data_analise, r.modo, coalesce(r.metodologia_projecao, case r.modo when 'conservador' then 'sem_projecao' end),
         r.indice_projecao, r.taxa_projecao, r.data_base_projecao, r.periodo_projecao, r.valor_ja_projetado,
         r.valor_adquirido, r.valor_adquirido_tipo, r.valor_adquirido_origem, r.valor_adquirido_fonte,
         r.valor_adquirido_data_base, r.valor_credito_id, r.valor_total_credito, r.fracao_cedida_valor,
         r.valor_economico_negociado, r.preco_pedido, r.custos_informados, coalesce(r.custos_fixos_total, 0),
         coalesce(r.custos_detalhe, '[]'), coalesce(r.comissao_forma, 'nenhuma'), r.comissao_valor,
         r.comissao_percentual, r.intermediacao_nova, r.emolumento_uf, r.emolumento_ano,
         r.emolumento_base_tabela_local, r.emolumento_base_usada, r.emolumento_origem, r.emolumento_fonte,
         r.status, coalesce(r.memoria_calculo, '{}'), r.versao_motor, r.regra_versao_id,
         r.analise_anterior_id, r.observacao
    from jsonb_populate_record(null::public.prec_analise_precificacao, p - 'cenarios') r;

  for v_cen in select * from jsonb_array_elements(p -> 'cenarios') loop
    perform public.prec_confere_chaves(v_cen, 'public.prec_cenario', array['fluxo'], array['analise_id']);
    v_cen_id := gen_random_uuid();
    insert into public.prec_cenario (
      id, analise_id, cenario, data_deposito, data_disponibilidade, prazo_meses_informado, prazo_dias,
      n_anos, valor_futuro, investimento_maximo, preco_maximo, emolumento_base_valor, emolumento_valor,
      desagio_comercial, desagio_economico, tir_preco_pedido, condicao_camara_id, observacao)
    select v_cen_id, v_id, r.cenario, r.data_deposito, r.data_disponibilidade, r.prazo_meses_informado,
           r.prazo_dias, r.n_anos, r.valor_futuro, r.investimento_maximo, r.preco_maximo,
           r.emolumento_base_valor, r.emolumento_valor, r.desagio_comercial, r.desagio_economico,
           r.tir_preco_pedido, r.condicao_camara_id, r.observacao
      from jsonb_populate_record(null::public.prec_cenario, v_cen - 'fluxo') r;

    if v_cen ? 'fluxo' then
      if jsonb_typeof(v_cen -> 'fluxo') <> 'array' then
        raise exception 'O fluxo do cenário é uma lista de parcelas.';
      end if;
      for v_flx in select * from jsonb_array_elements(v_cen -> 'fluxo') loop
        perform public.prec_confere_chaves(v_flx, 'public.prec_cenario_fluxo', '{}', array['cenario_id']);
        insert into public.prec_cenario_fluxo (cenario_id, ordem, data, valor, origem)
        select v_cen_id, r.ordem, r.data, r.valor, r.origem
          from jsonb_populate_record(null::public.prec_cenario_fluxo, v_flx) r;
      end loop;
    end if;
  end loop;

  perform public.prec_analise_confere_completa(v_id);
  return v_id;
end $$;


-- ===========================================================================
-- 7. GATILHOS: validação, completude, imutabilidade, auditoria
-- ===========================================================================

drop trigger if exists prec_previsao_confere on public.prec_previsao_pagamento;
create trigger prec_previsao_confere before insert on public.prec_previsao_pagamento
  for each row execute function public.prec_previsao_confere();

drop trigger if exists prec_previsao_completa on public.prec_previsao_pagamento;
create constraint trigger prec_previsao_completa after insert on public.prec_previsao_pagamento
  deferrable initially deferred
  for each row execute function public.prec_previsao_completa_adiado();

drop trigger if exists prec_previsao_parcela_confere on public.prec_previsao_parcela;
create trigger prec_previsao_parcela_confere before insert on public.prec_previsao_parcela
  for each row execute function public.prec_previsao_parcela_confere();

drop trigger if exists prec_analise_confere on public.prec_analise_precificacao;
create trigger prec_analise_confere before insert on public.prec_analise_precificacao
  for each row execute function public.prec_analise_confere();

drop trigger if exists prec_analise_completa on public.prec_analise_precificacao;
create constraint trigger prec_analise_completa after insert on public.prec_analise_precificacao
  deferrable initially deferred
  for each row execute function public.prec_analise_completa_adiado();

drop trigger if exists prec_cenario_confere on public.prec_cenario;
create trigger prec_cenario_confere before insert on public.prec_cenario
  for each row execute function public.prec_cenario_confere();

drop trigger if exists prec_cenario_fluxo_confere on public.prec_cenario_fluxo;
create trigger prec_cenario_fluxo_confere before insert on public.prec_cenario_fluxo
  for each row execute function public.prec_cenario_fluxo_confere();

drop trigger if exists prec_override_confere on public.prec_override;
create trigger prec_override_confere before insert on public.prec_override
  for each row execute function public.prec_override_confere();

drop trigger if exists prec_evento_normativo_previsao_confere on public.prec_evento_normativo;
create trigger prec_evento_normativo_previsao_confere before insert or update on public.prec_evento_normativo
  for each row execute function public.prec_evento_normativo_previsao_confere();

-- Nada se edita nem se apaga, nem pelo SQL Editor.
do $$
declare
  t text;
begin
  foreach t in array array[
    'prec_previsao_pagamento', 'prec_previsao_parcela', 'prec_analise_precificacao',
    'prec_cenario', 'prec_cenario_fluxo', 'prec_override'
  ] loop
    execute format('drop trigger if exists %I on public.%I', t || '_imutavel', t);
    execute format(
      'create trigger %I before update or delete on public.%I '
      'for each row execute function public.prec_imutavel()', t || '_imutavel', t);

    execute format('drop trigger if exists %I on public.%I', t || '_audita', t);
    execute format(
      'create trigger %I after insert or update or delete on public.%I '
      'for each row execute function public.prec_audita()', t || '_audita', t);
  end loop;
end $$;


-- ===========================================================================
-- 8. RLS E PERMISSÕES
-- ===========================================================================

do $$
declare
  t text;
begin
  foreach t in array array[
    'prec_previsao_pagamento', 'prec_previsao_parcela', 'prec_analise_precificacao',
    'prec_cenario', 'prec_cenario_fluxo', 'prec_override'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_leitura', t);
    execute format(
      'create policy %I on public.%I for select to authenticated '
      'using (public.prec_tem_algum_papel())', t || '_leitura', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke update, delete, truncate on public.%I from authenticated', t);
  end loop;

  -- Previsão e análise: só pelas funções de gravação.
  foreach t in array array[
    'prec_previsao_pagamento', 'prec_previsao_parcela', 'prec_analise_precificacao',
    'prec_cenario', 'prec_cenario_fluxo'
  ] loop
    execute format('revoke insert on public.%I from authenticated', t);
  end loop;
end $$;

-- Override: só aprovador.
drop policy if exists prec_override_grava on public.prec_override;
create policy prec_override_grava on public.prec_override
  for insert to authenticated
  with check (public.prec_tem_papel('aprovador'));

-- Vistas: só leitura.
revoke all on public.prec_previsao_vigente, public.prec_analise_situacao from anon;
revoke insert, update, delete, truncate on public.prec_previsao_vigente, public.prec_analise_situacao from authenticated;

-- Funções de gravação: usuário logado (o papel é conferido dentro).
revoke execute on function public.prec_gravar_previsao(jsonb), public.prec_gravar_analise(jsonb) from public, anon;
grant execute on function public.prec_gravar_previsao(jsonb), public.prec_gravar_analise(jsonb) to authenticated;

-- Funções internas: ninguém chama direto pela API.
revoke execute on function
  public.prec_situacao_normativa(uuid),
  public.prec_confere_chaves(jsonb, regclass, text[], text[]),
  public.prec_previsao_confere_completa(uuid),
  public.prec_analise_confere_completa(uuid)
  from public, anon, authenticated;

commit;
