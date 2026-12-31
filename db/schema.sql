-- Ad Sales Tracker schema for any Postgres (Netlify uses its own copy in netlify/database/migrations).
-- RLS is enabled with no policies so the public anon key can read nothing.

create table if not exists visitors (
  id          text primary key,              -- random id set by t.js in a first-party cookie
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  email       text,
  phone       text,                          -- last 10 digits
  name        text,
  fbp         text,
  fbc         text,
  ip          text,
  ua          text
);

-- email / phone -> visitor. One person can own several visitor ids (phone + laptop).
create table if not exists identities (
  key         text not null,                 -- 'e:<email>' or 'p:<10 digits>'
  visitor_id  text not null,
  source      text,
  created_at  timestamptz not null default now(),
  primary key (key, visitor_id)
);
create index if not exists identities_visitor on identities(visitor_id);

-- every page view / lead / checkout / imported event
create table if not exists touches (
  id           bigserial primary key,
  visitor_id   text not null,
  ts           timestamptz not null default now(),
  type         text not null,                -- pageview | identify | checkout | event
  url          text,
  path         text,
  referrer     text,
  utm_source   text,
  utm_medium   text,
  utm_campaign text,
  utm_term     text,
  utm_content  text,
  campaign_id  text,
  adset_id     text,
  ad_id        text,
  fbclid       text,
  is_paid      boolean not null default false,
  meta         jsonb
);
create index if not exists touches_visitor_ts on touches(visitor_id, ts);
create index if not exists touches_ts on touches(ts);

create table if not exists payments (
  id              text primary key,          -- 'rzp:pay_xxx' | 'tm:<id>' | 'imp:<hash>'
  source          text not null,             -- razorpay | tagmango | import
  status          text not null default 'captured',
  amount          numeric not null,          -- rupees
  currency        text default 'INR',
  created_at      timestamptz not null,
  email           text,
  phone           text,
  name            text,
  product         text,
  method          text,
  raw             jsonb,
  -- attribution (filled by _attribute.js)
  match_method    text,                      -- email | phone | vid | none
  visitor_ids     text[],
  touch_count     int,
  ft_ts           timestamptz,
  ft_campaign_id  text, ft_adset_id text, ft_ad_id text,
  ft_utm_campaign text, ft_utm_term text, ft_utm_content text,
  lt_ts           timestamptz,
  lt_campaign_id  text, lt_adset_id text, lt_ad_id text,
  lt_utm_campaign text, lt_utm_term text, lt_utm_content text,
  first_seen      timestamptz,
  attributed_at   timestamptz
);
create index if not exists payments_created on payments(created_at);
create index if not exists payments_email on payments(email);
create index if not exists payments_phone on payments(phone);

-- daily Meta insights per ad
create table if not exists ad_spend (
  date            date not null,
  account_id      text not null,
  campaign_id     text, campaign_name text,
  adset_id        text, adset_name text,
  ad_id           text not null, ad_name text,
  spend           numeric default 0,
  impressions     bigint default 0,
  clicks          bigint default 0,
  meta_purchases  numeric default 0,
  meta_value      numeric default 0,
  primary key (date, ad_id)
);

create table if not exists kv (
  k text primary key,
  v jsonb,
  updated_at timestamptz default now()
);

alter table visitors   enable row level security;
alter table identities enable row level security;
alter table touches    enable row level security;
alter table payments   enable row level security;
alter table ad_spend   enable row level security;
alter table kv         enable row level security;

-- ad creative media for the dashboard popup (URLs from Meta expire; refreshed when META_ACCESS_TOKEN is set)
create table if not exists ad_creatives (
  ad_id        text primary key,
  creative_id  text,
  kind         text,              -- image | video | carousel | dynamic
  media        jsonb,             -- [{type:'image'|'video', url, thumb, video_id, source}]
  page_id      text,
  body         text,
  title        text,
  link         text,
  cta          text,
  fetched_at   timestamptz default now()
);
alter table ad_creatives enable row level security;

-- funnel metrics from Meta
alter table ad_spend add column if not exists outbound_clicks bigint default 0;
alter table ad_spend add column if not exists lpv bigint default 0;

-- funnel step: frontend (51 bootcamp) | backend (999 offer) | program (1:1, incl. instalments) | other
alter table payments add column if not exists tier text;
create index if not exists payments_tier on payments(tier);

-- Razorpay is the source of truth for money: rows keyed rzp:… count as sales only after Razorpay confirms them.
-- Woo-created rows start as status 'unconfirmed' until a Razorpay sync / lookup sets rzp_confirmed.
alter table payments add column if not exists rzp_confirmed boolean not null default false;

-- ESTIMATED ad for old orders that carry no tracking (matched to Meta's hourly purchases).
-- Kept apart from ft_/lt_ (exact) and never overwrites them.
alter table payments add column if not exists est_ad_id text;
alter table payments add column if not exists est_conf text;   -- high | medium | unclear
alter table payments add column if not exists est_p numeric;
alter table payments add column if not exists est_alt text;    -- other possible ads
create index if not exists touches_fbclid on touches(fbclid) where fbclid is not null;

-- 1:1 consultation sheet: one row per 999 buyer
create table if not exists consults (
  id            text primary key,          -- '<batch date>|<phone or name>'
  batch_date    date not null,
  name          text, phone text, industry text,
  attended      text, meeting_date text, service text, status text,
  paid_text     text, paid numeric,        -- as typed in the sheet, and as a number
  pending_text  text, pending numeric,
  comment       text, followup1 text, followup2 text,
  entry_id      text,                      -- the person's 51 payment
  link_method   text,                      -- phone | email | name
  updated_at    timestamptz default now()
);
create index if not exists consults_batch on consults(batch_date);
create index if not exists consults_phone on consults(phone);
alter table consults enable row level security;
alter table ad_creatives add column if not exists post_id text;
