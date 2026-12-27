-- Results of a gateway: its log, what live answers cost, and what the automatic checks found.
-- No table holds people, prompts or answers.
-- A version is a hash of the provider address and model ID behind a model name. A name can later
-- point to another model, and the results of the two must not be added up.

-- Insert-only, like decisions.
CREATE TABLE gateway_events (
  tenant_id uuid NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 80),
  entry_hash text NOT NULL CHECK (entry_hash ~ '^[0-9a-f]{64}$'),
  at timestamptz NOT NULL,
  action text NOT NULL CHECK (action IN ('promote', 'advance', 'complete', 'refuse', 'roll back', 'clear')),
  task_id uuid NOT NULL,
  current_model text NOT NULL CHECK (length(current_model) BETWEEN 1 AND 80),
  candidate_model text NOT NULL CHECK (length(candidate_model) BETWEEN 1 AND 80),
  share real NOT NULL CHECK (share BETWEEN 0 AND 1),
  automatic boolean NOT NULL,
  -- An operator skipped the evidence rule.
  override boolean NOT NULL,
  evidence text CHECK (length(evidence) <= 80),
  reason text CHECK (length(reason) <= 500),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, source, entry_hash),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks
);
CREATE INDEX gateway_events_latest ON gateway_events (tenant_id, at DESC);

CREATE TABLE gateway_costs (
  tenant_id uuid NOT NULL,
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 80),
  task_id uuid NOT NULL,
  asked_model text NOT NULL CHECK (length(asked_model) BETWEEN 1 AND 80),
  served_model text NOT NULL CHECK (length(served_model) BETWEEN 1 AND 80),
  asked_version text NOT NULL,
  served_version text NOT NULL,
  day date NOT NULL,
  requests bigint NOT NULL CHECK (requests > 0),
  priced bigint NOT NULL CHECK (priced BETWEEN 0 AND requests),
  cost_micros bigint NOT NULL CHECK (cost_micros >= 0),
  PRIMARY KEY (tenant_id, source, task_id, asked_model, served_model, asked_version, served_version, day),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks
);

CREATE TABLE gateway_checks (
  tenant_id uuid NOT NULL,
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 80),
  task_id uuid NOT NULL,
  current_model text NOT NULL CHECK (length(current_model) BETWEEN 1 AND 80),
  candidate_model text NOT NULL CHECK (length(candidate_model) BETWEEN 1 AND 80),
  current_version text NOT NULL,
  candidate_version text NOT NULL,
  day date NOT NULL,
  pairs bigint NOT NULL CHECK (pairs > 0),
  passed bigint NOT NULL CHECK (passed >= 0),
  failed bigint NOT NULL CHECK (failed >= 0),
  unscored bigint NOT NULL CHECK (unscored >= 0),
  PRIMARY KEY (tenant_id, source, task_id, current_model, candidate_model, current_version, candidate_version, day),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks,
  CHECK (passed + failed + unscored = pairs)
);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['gateway_events', 'gateway_costs', 'gateway_checks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', name);
    EXECUTE format('CREATE POLICY tenant ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', name);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO infermizer_app', name);
  END LOOP;
END $$;
GRANT UPDATE ON gateway_costs, gateway_checks TO infermizer_app;
GRANT DELETE ON gateway_costs, gateway_checks TO infermizer_app;
