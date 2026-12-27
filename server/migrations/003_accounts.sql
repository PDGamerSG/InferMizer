-- Web sign-in with passkeys. No password and no e-mail address is stored.
-- Every table belongs to a tenant like all others: the passkey and the session cookie name the
-- tenant, so the server never has to search across tenants.

-- Random ID of a member inside a passkey. It says nothing about the person.
ALTER TABLE members ADD COLUMN handle uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE members ADD UNIQUE (tenant_id, handle);

CREATE TABLE passkeys (
  tenant_id uuid NOT NULL,
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 1400),
  user_id text NOT NULL,
  public_key bytea NOT NULL,
  counter bigint NOT NULL,
  transports text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES members ON DELETE CASCADE
);

-- Only hashes are stored, so a copy of the database opens no account.
CREATE TABLE invites (
  tenant_id uuid NOT NULL,
  token_hash text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id text NOT NULL,
  -- When this person loses the owner role, the links they made stop working.
  created_by text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, user_id) REFERENCES members ON DELETE CASCADE
);

CREATE TABLE sessions (
  tenant_id uuid NOT NULL,
  token_hash text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id text NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, user_id) REFERENCES members ON DELETE CASCADE
);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['passkeys', 'invites', 'sessions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', name);
    EXECUTE format('CREATE POLICY tenant ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', name);
    EXECUTE format('GRANT SELECT, INSERT, DELETE ON %I TO infermizer_app', name);
  END LOOP;
END $$;
GRANT UPDATE (counter, used_at) ON passkeys TO infermizer_app;
GRANT UPDATE (seen_at) ON sessions TO infermizer_app;
-- Owners manage members on the web page.
GRANT INSERT, DELETE ON members TO infermizer_app;
GRANT UPDATE (role) ON members TO infermizer_app;
