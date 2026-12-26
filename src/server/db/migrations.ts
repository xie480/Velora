export const databaseMigrations = [
  {
    id: "0001_base_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS vector_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        embedding_model TEXT NOT NULL,
        dimensions INTEGER NOT NULL CHECK (dimensions > 0),
        embedding BLOB NOT NULL,
        content_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (project_id, source_id, embedding_model)
      );

      CREATE INDEX IF NOT EXISTS vector_chunks_project_model
        ON vector_chunks (project_id, embedding_model);
    `,
  },
  {
    id: "0002_provider_profiles",
    sql: `
      CREATE TABLE IF NOT EXISTS provider_profiles (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        provider_type TEXT NOT NULL CHECK (provider_type IN ('openai_compatible', 'chatgpt_plan')),
        base_url TEXT,
        api_key_ciphertext TEXT,
        model_small TEXT NOT NULL,
        model_medium TEXT NOT NULL,
        model_large TEXT NOT NULL,
        temperature REAL NOT NULL DEFAULT 0.7 CHECK (temperature >= 0 AND temperature <= 2),
        is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
        chatgpt_client_id TEXT,
        chatgpt_email TEXT,
        chatgpt_subject TEXT,
        chatgpt_scopes TEXT,
        chatgpt_id_token_ciphertext TEXT,
        chatgpt_access_token_ciphertext TEXT,
        chatgpt_refresh_token_ciphertext TEXT,
        chatgpt_expires_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        CHECK (length(trim(model_small)) > 0),
        CHECK (length(trim(model_medium)) > 0),
        CHECK (length(trim(model_large)) > 0),
        CHECK (
          (provider_type = 'openai_compatible' AND base_url IS NOT NULL)
          OR (provider_type = 'chatgpt_plan' AND base_url IS NULL)
        )
      );

      CREATE UNIQUE INDEX IF NOT EXISTS provider_profiles_single_active
        ON provider_profiles (is_active) WHERE is_active = 1;
      CREATE INDEX IF NOT EXISTS provider_profiles_provider_type
        ON provider_profiles (provider_type);
    `,
  },
  {
    id: "0003_workflow_blueprints",
    sql: `
      CREATE TABLE IF NOT EXISTS workflow_working (
        id TEXT PRIMARY KEY NOT NULL CHECK (id = 'working'),
        revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
        blueprint_json TEXT NOT NULL CHECK (json_valid(blueprint_json)),
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflow_versions (
        version INTEGER PRIMARY KEY NOT NULL CHECK (version > 0),
        parent_version INTEGER REFERENCES workflow_versions(version),
        created_at INTEGER NOT NULL,
        description TEXT NOT NULL,
        user_note TEXT NOT NULL,
        finalized INTEGER NOT NULL DEFAULT 0 CHECK (finalized IN (0, 1)),
        workflow_state_json TEXT NOT NULL CHECK (json_valid(workflow_state_json)),
        blueprint_json TEXT NOT NULL CHECK (json_valid(blueprint_json)),
        CHECK (parent_version IS NULL OR parent_version < version)
      );

      -- Version snapshots are permanent source data; protect them even from direct SQL writes.
      CREATE TRIGGER IF NOT EXISTS workflow_versions_no_update
      BEFORE UPDATE ON workflow_versions
      BEGIN
        SELECT RAISE(ABORT, 'Blueprint snapshots are immutable');
      END;

      CREATE TRIGGER IF NOT EXISTS workflow_versions_no_delete
      BEFORE DELETE ON workflow_versions
      BEGIN
        SELECT RAISE(ABORT, 'Blueprint snapshots are immutable');
      END;
    `,
  },
  {
    id: "0004_workflow_script_library",
    sql: `
      CREATE TABLE IF NOT EXISTS workflow_scripts (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        current_stage TEXT NOT NULL,
        blueprint_json TEXT NOT NULL CHECK (json_valid(blueprint_json)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      -- Keep original immutable snapshot rows and their JSON bytes untouched.
      CREATE TABLE IF NOT EXISTS workflow_version_scripts (
        version INTEGER PRIMARY KEY NOT NULL REFERENCES workflow_versions(version),
        script_id TEXT NOT NULL REFERENCES workflow_scripts(id)
      );
      CREATE INDEX IF NOT EXISTS workflow_version_scripts_script_version
        ON workflow_version_scripts (script_id, version DESC);

      CREATE TRIGGER IF NOT EXISTS workflow_version_scripts_no_update
      BEFORE UPDATE ON workflow_version_scripts
      BEGIN
        SELECT RAISE(ABORT, 'Blueprint snapshot ownership is immutable');
      END;
      CREATE TRIGGER IF NOT EXISTS workflow_version_scripts_no_delete
      BEFORE DELETE ON workflow_version_scripts
      BEGIN
        SELECT RAISE(ABORT, 'Blueprint snapshot ownership is immutable');
      END;
      CREATE TRIGGER IF NOT EXISTS workflow_versions_assign_script
      AFTER INSERT ON workflow_versions
      BEGIN
        INSERT INTO workflow_version_scripts (version, script_id)
          SELECT NEW.version, value FROM app_meta WHERE key = 'workflow_active_script';
      END;
    `,
  },
  {
    id: "0005_preserve_legacy_workflow_script",
    sql: `
      -- Expand-only backfill: neither working revisions nor old snapshots are rewritten.
      INSERT OR IGNORE INTO workflow_scripts (id, title, current_stage, blueprint_json, created_at, updated_at)
        SELECT 'script-legacy',
          COALESCE(NULLIF(json_extract(blueprint_json, '$.metadata.title'), ''), '未命名剧本'),
          COALESCE(json_extract(blueprint_json, '$.workflowState.currentStage'), 'story'),
          blueprint_json,
          COALESCE(CAST((julianday(json_extract(blueprint_json, '$.metadata.createdAt')) - 2440587.5) * 86400000 AS INTEGER), updated_at),
          updated_at
        FROM workflow_working WHERE id = 'working';
      INSERT OR IGNORE INTO workflow_scripts (id, title, current_stage, blueprint_json, created_at, updated_at)
        SELECT 'script-legacy',
          COALESCE(NULLIF(json_extract(blueprint_json, '$.metadata.title'), ''), '未命名剧本'),
          COALESCE(json_extract(blueprint_json, '$.workflowState.currentStage'), 'story'),
          blueprint_json, created_at, created_at
        FROM workflow_versions ORDER BY version DESC LIMIT 1;
      INSERT OR IGNORE INTO app_meta (key, value)
        SELECT 'workflow_active_script', id FROM workflow_scripts WHERE id = 'script-legacy';
      INSERT OR IGNORE INTO workflow_version_scripts (version, script_id)
        SELECT version, 'script-legacy' FROM workflow_versions
        WHERE EXISTS (SELECT 1 FROM workflow_scripts WHERE id = 'script-legacy');
    `,
  },
  {
    id: "runtime_save_text_v1",
    sql: `
      CREATE TABLE IF NOT EXISTS runtime_save (
        source TEXT NOT NULL, slot INTEGER NOT NULL, path TEXT NOT NULL,
        PRIMARY KEY (source, slot)
      );
      CREATE TABLE IF NOT EXISTS runtime_text (
        source TEXT NOT NULL, path TEXT NOT NULL, body TEXT NOT NULL, line TEXT NOT NULL,
        PRIMARY KEY (source, path)
      );
    `,
  },
  {
    id: "runtime_scene_spec_v1",
    sql: `CREATE TABLE IF NOT EXISTS runtime_scene_spec (
      source TEXT NOT NULL, path TEXT NOT NULL, json TEXT NOT NULL,
      PRIMARY KEY (source, path)
    );`,
  },
] as const;
