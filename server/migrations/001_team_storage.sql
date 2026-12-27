-- Every table carries tenant_id, and every foreign key includes it. Foreign key checks ignore
-- row-level security, so this is what stops a row from pointing at another tenant.
-- Money is whole USD micros. No table holds names, e-mail addresses, prompts or answers.

CREATE FUNCTION current_tenant() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE members (
  tenant_id uuid NOT NULL REFERENCES tenants,
  user_id text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 200),
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'viewer')),
  PRIMARY KEY (tenant_id, user_id)
);

CREATE TABLE employees (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- A keyed hash. The key stays outside the database.
  pseudonym text NOT NULL CHECK (pseudonym ~ '^p-[0-9a-f]{16}$'),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, pseudonym)
);

CREATE TABLE teams (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE tasks (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  -- What the task needs, such as "extraction" or "customer text". Similar tasks share traits.
  traits text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE model_fallbacks (
  tenant_id uuid NOT NULL REFERENCES tenants,
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 80),
  fallback text NOT NULL CHECK (length(fallback) BETWEEN 1 AND 80),
  PRIMARY KEY (tenant_id, model, fallback),
  CHECK (model <> fallback)
);

-- One person's task on one pair of models.
CREATE TABLE workloads (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL,
  task_id uuid NOT NULL,
  current_model text NOT NULL CHECK (length(current_model) BETWEEN 1 AND 80),
  candidate_model text NOT NULL CHECK (length(candidate_model) BETWEEN 1 AND 80),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, employee_id, task_id, current_model, candidate_model),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks,
  CHECK (current_model <> candidate_model)
);

CREATE TABLE usage_daily (
  tenant_id uuid NOT NULL,
  workload_id uuid NOT NULL,
  day date NOT NULL,
  team_id uuid NOT NULL,
  requests bigint NOT NULL CHECK (requests > 0),
  cost_micros bigint NOT NULL CHECK (cost_micros >= 0),
  candidate_cost_micros bigint NOT NULL CHECK (candidate_cost_micros >= 0),
  checked bigint NOT NULL,
  passed bigint NOT NULL CHECK (passed >= 0),
  critical bigint NOT NULL CHECK (critical >= 0),
  PRIMARY KEY (tenant_id, workload_id, day),
  FOREIGN KEY (tenant_id, workload_id) REFERENCES workloads ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, team_id) REFERENCES teams,
  CHECK (passed + critical <= checked AND checked <= requests)
);
CREATE INDEX usage_daily_day ON usage_daily (tenant_id, day);

-- Insert-only. The evidence is a copy, so a later import cannot change why a decision was made.
CREATE TABLE decisions (
  tenant_id uuid NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  workload_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('keep', 'test', 'move', 'roll back')),
  evidence jsonb NOT NULL,
  override_reason text CHECK (length(override_reason) BETWEEN 1 AND 500),
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, workload_id) REFERENCES workloads ON DELETE CASCADE
);
CREATE INDEX decisions_latest ON decisions (tenant_id, workload_id, id DESC);

CREATE TABLE imports (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id bigint GENERATED ALWAYS AS IDENTITY,
  file_hash text NOT NULL CHECK (file_hash ~ '^[0-9a-f]{64}$'),
  rows integer NOT NULL,
  changed integer NOT NULL,
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

-- Stops an old file from bringing an erased person back.
CREATE TABLE erasures (
  tenant_id uuid NOT NULL REFERENCES tenants,
  pseudonym text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, pseudonym)
);

CREATE TABLE audit_log (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id bigint GENERATED ALWAYS AS IDENTITY,
  at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL,
  action text NOT NULL,
  subject uuid,
  detail jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, id)
);

-- Changes the graph has not seen yet. Written in the same transaction as the change.
CREATE TABLE graph_outbox (
  tenant_id uuid NOT NULL REFERENCES tenants,
  id bigint GENERATED ALWAYS AS IDENTITY,
  kind text NOT NULL CHECK (kind IN ('workload', 'task', 'fallbacks')),
  entity uuid,
  PRIMARY KEY (tenant_id, id)
);

DO $$
DECLARE name text;
BEGIN
  -- Created with SQL, because a role made in the Neon console can bypass row-level security.
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'infermizer_app') THEN CREATE ROLE infermizer_app; END IF;
  GRANT USAGE ON SCHEMA public TO infermizer_app;
  FOREACH name IN ARRAY ARRAY['members', 'employees', 'teams', 'tasks', 'model_fallbacks', 'workloads', 'usage_daily',
    'decisions', 'imports', 'erasures', 'audit_log', 'graph_outbox'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', name);
    EXECUTE format('CREATE POLICY tenant ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', name);
    EXECUTE format('GRANT SELECT ON %I TO infermizer_app', name);
  END LOOP;
END $$;
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tenants USING (id = current_tenant()) WITH CHECK (id = current_tenant());

GRANT SELECT ON tenants TO infermizer_app;
GRANT INSERT ON employees, teams, tasks, model_fallbacks, workloads, usage_daily, decisions, imports, erasures, audit_log, graph_outbox TO infermizer_app;
GRANT UPDATE (traits) ON tasks TO infermizer_app;
GRANT UPDATE ON usage_daily TO infermizer_app;
-- Deleting an employee also removes that person's workloads, usage and decisions.
GRANT DELETE ON employees, usage_daily, model_fallbacks, graph_outbox TO infermizer_app;
