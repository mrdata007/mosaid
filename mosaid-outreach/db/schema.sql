-- Mosaid outreach database (any PostgreSQL 14+, for example Neon). Safe to run more than once.
-- Use a separate database from the Mosaid product: this one holds prospects, not customers.

begin;

create table if not exists companies (
  id               bigint generated always as identity primary key,
  name             text not null,
  name_key         text not null,              -- normalised name, used to spot duplicates
  rc_number        text,
  ice_number       text,
  city             text,
  city_key         text not null default '',   -- normalised city, used to spot duplicates
  source           text not null check (source in ('apify_gmaps','apollo','marchespublics','directory')),
  website          text,
  domain           text,
  phone            text,                       -- always stored as +212XXXXXXXXX
  whatsapp_valid   boolean not null default false, -- true = Moroccan mobile number (06 / 07)
  raw_category     text,
  segment_hint     text check (segment_hint in ('btp','trading','general_sme','fiduciaire')),
  employee_count   integer,
  source_notes     text,                       -- e.g. the object of a public contract that was won
  scraped_text     text,
  outreach_mode    text check (outreach_mode in ('email','whatsapp_only','none')),
  pipeline_status  text not null default 'new'
                   check (pipeline_status in ('new','processing','drafted','needs_review','unreachable','failed')),
  attempts         integer not null default 0,
  claimed_at       timestamptz,
  last_error       text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create unique index if not exists companies_ice_uq       on companies (ice_number) where ice_number is not null;
create unique index if not exists companies_domain_uq    on companies (domain) where domain is not null;
create unique index if not exists companies_phone_uq     on companies (phone) where phone is not null;
create unique index if not exists companies_name_city_uq on companies (name_key, city_key);
create index if not exists companies_pipeline_ix         on companies (pipeline_status, created_at);

create table if not exists contacts (
  id                  bigint generated always as identity primary key,
  company_id          bigint not null references companies(id) on delete cascade,
  full_name           text,
  role                text not null default 'unknown' check (role in ('gerant','daf','comptable','unknown')),
  email               text check (email = lower(email)),
  email_status        text not null default 'unverified'
                      check (email_status in ('verified','catchall','invalid','unverified')),
  email_source        text,                    -- website, fullenrich, csv
  is_company_address  boolean not null default false, -- contact@, info@ ... not a named person
  phone               text,
  linkedin_url        text,
  consent_at          timestamptz,             -- when this person agreed to be contacted
  consent_source      text,                    -- proof: form, call, fair, existing customer ...
  whatsapp_opt_in_at  timestamptz,             -- Meta requires this before a business message
  opted_out           boolean not null default false,
  opted_out_at        timestamptz,
  created_at          timestamptz not null default now()
);
create unique index if not exists contacts_email_uq on contacts (email) where email is not null;
create index if not exists contacts_company_ix on contacts (company_id);

create table if not exists ai_classifications (
  company_id                  bigint primary key references companies(id) on delete cascade,
  sector                      text not null check (sector in ('btp','trading','general_sme','fiduciaire','other')),
  language                    text not null check (language in ('fr','ar')),
  pain_point_angle            text not null,
  personalized_email_subject  text,
  personalized_email_body     text,
  personalized_whatsapp_msg   text,
  model_used                  text not null,
  rule_violations             text[] not null default '{}',
  review_status               text not null default 'pending' check (review_status in ('pending','approved','rejected')),
  reviewed_at                 timestamptz,
  created_at                  timestamptz not null default now()
);

create table if not exists outreach_logs (
  id                   bigint generated always as identity primary key,
  contact_id           bigint not null references contacts(id) on delete cascade,
  channel              text not null check (channel in ('email','whatsapp','linkedin')),
  campaign_id          text not null,
  status               text not null default 'queued'
                       check (status in ('queued','sent','replied','bounced','unsubscribed','failed')),
  reply_category       text check (reply_category in ('interested','question','not_now','unsubscribe')),
  provider_message_id  text,
  error                text,
  created_at           timestamptz not null default now(),
  sent_at              timestamptz,
  updated_at           timestamptz not null default now(),
  unique (contact_id, channel, campaign_id)    -- one person is never messaged twice by one campaign
);
create index if not exists outreach_logs_provider_ix on outreach_logs (provider_message_id);

-- Incoming replies, and the suggested answer waiting for a human.
create table if not exists replies (
  id               bigint generated always as identity primary key,
  external_id      text not null unique,        -- stops the same webhook being counted twice
  contact_id       bigint references contacts(id) on delete set null,
  channel          text not null check (channel in ('email','whatsapp')),
  sender           text not null,
  body             text not null,
  category         text check (category in ('interested','question','not_now','unsubscribe')),
  suggested_reply  text,
  final_reply      text,
  approval_status  text not null default 'pending' check (approval_status in ('pending','approved','rejected','none')),
  model_used       text,
  error            text,
  received_at      timestamptz not null default now(),
  decided_at       timestamptz
);
create index if not exists replies_pending_ix on replies (approval_status, received_at);

-- The permanent "never contact again" list. It survives deletes and new imports.
create table if not exists suppressions (
  kind        text not null check (kind in ('email','phone')),
  value       text not null,
  reason      text not null,
  created_at  timestamptz not null default now(),
  primary key (kind, value)
);

-- Any contact on that list is marked opted out, whichever script wrote it.
create or replace function apply_suppression() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if not new.opted_out and exists (
    select 1 from suppressions s
    where (s.kind = 'email' and s.value = new.email)
       or (s.kind = 'phone' and s.value = new.phone)
       or (s.kind = 'phone' and s.value = (select c.phone from companies c where c.id = new.company_id))
  ) then
    new.opted_out := true;
    new.opted_out_at := now();
  end if;
  return new;
end $$;

drop trigger if exists contacts_suppression on contacts;
create trigger contacts_suppression before insert or update on contacts
  for each row execute function apply_suppression();

-- Opt out one email and/or phone, plus every contact of the same company.
create or replace function opt_out(p_email text, p_phone text, p_reason text) returns integer
language plpgsql set search_path = public, pg_temp as $$
declare v_companies bigint[]; v_count integer;
begin
  insert into suppressions (kind, value, reason)
  select k, v, p_reason
  from (values ('email', lower(nullif(trim(p_email), ''))), ('phone', nullif(trim(p_phone), ''))) t(k, v)
  where v is not null
  on conflict do nothing;

  select array_agg(distinct c.id) into v_companies
  from companies c left join contacts ct on ct.company_id = c.id
  where ct.email = lower(nullif(trim(p_email), ''))
     or ct.phone = nullif(trim(p_phone), '')
     or c.phone  = nullif(trim(p_phone), '');

  insert into suppressions (kind, value, reason)
  select 'email', email, p_reason from contacts where company_id = any(v_companies) and email is not null
  union
  select 'phone', phone, p_reason from contacts where company_id = any(v_companies) and phone is not null
  union
  select 'phone', phone, p_reason from companies where id = any(v_companies) and phone is not null
  on conflict do nothing;

  update contacts set opted_out = true, opted_out_at = coalesce(opted_out_at, now())
  where company_id = any(v_companies) and not opted_out;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- Take the next leads. Two workers (Python and n8n) can run together without sharing a lead.
create or replace function claim_companies(
  p_limit integer, p_city_key text default null, p_segment text default null, p_source text default null
) returns setof companies
language sql set search_path = public, pg_temp as $$
  update companies set pipeline_status = 'processing', claimed_at = now(),
                       attempts = attempts + 1, updated_at = now()
  where id in (
    select id from companies
    where (pipeline_status = 'new'
           or (pipeline_status = 'failed' and attempts < 3)
           or (pipeline_status = 'processing' and claimed_at < now() - interval '2 hours' and attempts < 3))
      and (nullif(p_city_key, '') is null or city_key = p_city_key)
      and (nullif(p_segment, '')  is null or segment_hint = p_segment)
      and (nullif(p_source, '')   is null or source = p_source)
    order by created_at, id
    limit p_limit
    for update skip locked)
  returning *;
$$;

-- Save everything the pipeline found for one lead, all or nothing. Used by Python and by n8n.
create or replace function save_lead_result(p jsonb) returns text
language plpgsql set search_path = public, pg_temp as $$
declare
  v_id bigint := (p->>'company_id')::bigint;
  v_status text := p->>'pipeline_status';
  c jsonb;
begin
  update companies set
    scraped_text    = coalesce(nullif(p->>'scraped_text', ''), scraped_text),
    outreach_mode   = p->>'outreach_mode',
    pipeline_status = v_status,
    last_error      = p->>'error',
    claimed_at      = null,
    updated_at      = now()
  where id = v_id;
  if not found then raise exception 'company % not found', v_id; end if;

  for c in select * from jsonb_array_elements(coalesce(p->'contacts', '[]'::jsonb)) loop
    if nullif(c->>'email', '') is not null then
      insert into contacts (company_id, full_name, role, email, email_status, email_source,
                            is_company_address, linkedin_url)
      values (v_id, nullif(c->>'full_name', ''), coalesce(c->>'role', 'unknown'), lower(c->>'email'),
              c->>'email_status', c->>'email_source',
              coalesce((c->>'is_company_address')::boolean, false), nullif(c->>'linkedin_url', ''))
      on conflict (email) where email is not null do update set
        full_name    = coalesce(contacts.full_name, excluded.full_name),
        role         = case when contacts.role = 'unknown' then excluded.role else contacts.role end,
        email_status = case when excluded.email_status = 'unverified' then contacts.email_status
                            else excluded.email_status end,
        linkedin_url = coalesce(contacts.linkedin_url, excluded.linkedin_url);
    end if;
  end loop;

  -- A lead with only a phone still needs a contact row, so that sends and opt-outs can be logged.
  if p->>'outreach_mode' = 'whatsapp_only' then
    insert into contacts (company_id, phone, email_source)
    select v_id, phone, null from companies
    where id = v_id and whatsapp_valid
      and not exists (select 1 from contacts where company_id = v_id and phone = companies.phone);
  end if;

  if p->'draft' is not null and p->'draft' <> 'null'::jsonb then
    insert into ai_classifications (company_id, sector, language, pain_point_angle,
      personalized_email_subject, personalized_email_body, personalized_whatsapp_msg, model_used, rule_violations)
    values (v_id, p#>>'{draft,sector}', p#>>'{draft,language}', p#>>'{draft,pain_point_angle}',
      p#>>'{draft,email_subject}', p#>>'{draft,email_body}', p#>>'{draft,whatsapp_msg}', p->>'model_used',
      array(select jsonb_array_elements_text(coalesce(p->'rule_violations', '[]'::jsonb))))
    on conflict (company_id) do update set
      sector = excluded.sector, language = excluded.language, pain_point_angle = excluded.pain_point_angle,
      personalized_email_subject = excluded.personalized_email_subject,
      personalized_email_body = excluded.personalized_email_body,
      personalized_whatsapp_msg = excluded.personalized_whatsapp_msg,
      model_used = excluded.model_used, rule_violations = excluded.rule_violations,
      review_status = 'pending', reviewed_at = null, created_at = now();
  end if;
  return v_status;
end $$;

-- Some hosts (Supabase) open the public schema to a web API. These tables hold personal data, so close them:
-- no policy = no access with the public keys. The database owner used by the scripts still has access.
alter table companies          enable row level security;
alter table contacts           enable row level security;
alter table ai_classifications enable row level security;
alter table outreach_logs      enable row level security;
alter table replies            enable row level security;
alter table suppressions       enable row level security;
revoke execute on function opt_out(text, text, text), save_lead_result(jsonb),
  claim_companies(integer, text, text, text) from public;
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on companies, contacts, ai_classifications, outreach_logs, replies, suppressions from %I', r);
      execute format('revoke execute on function opt_out(text, text, text), save_lead_result(jsonb), claim_companies(integer, text, text, text) from %I', r);
    end if;
  end loop;
end $$;

commit;
