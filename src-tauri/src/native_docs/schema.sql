
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      sha256 TEXT,
      current_path TEXT UNIQUE,
      file_name TEXT,
      display_title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'paper',
      doi TEXT,
      source_url TEXT,
      source_provider TEXT,
      abstract_text TEXT NOT NULL DEFAULT '',
      authors_json TEXT NOT NULL DEFAULT '[]',
      publication_year INTEGER,
      tags_json TEXT NOT NULL DEFAULT '[]',
      file_size INTEGER,
      file_mtime_ms REAL,
      missing INTEGER NOT NULL DEFAULT 0,
      indexed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_documents_sha256 ON documents(sha256);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_doi ON documents(doi) WHERE doi IS NOT NULL AND doi <> '';

    CREATE TABLE IF NOT EXISTS document_aliases (
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      path TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      PRIMARY KEY(document_id, path)
    );

    CREATE TABLE IF NOT EXISTS analysis_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      built_in INTEGER NOT NULL DEFAULT 0,
      focus_areas_json TEXT NOT NULL DEFAULT '[]',
      questions_json TEXT NOT NULL DEFAULT '[]',
      metrics_json TEXT NOT NULL DEFAULT '[]',
      terminology_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      profile_id TEXT NOT NULL REFERENCES analysis_profiles(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_documents (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY(project_id, document_id)
    );

    CREATE TABLE IF NOT EXISTS patent_metadata (
      document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
      publication_number TEXT,
      application_number TEXT,
      registration_number TEXT,
      priority_date TEXT,
      filing_date TEXT,
      publication_date TEXT,
      jurisdiction TEXT,
      legal_status TEXT,
      assignees_json TEXT NOT NULL DEFAULT '[]',
      inventors_json TEXT NOT NULL DEFAULT '[]',
      family_id TEXT,
      citations_json TEXT NOT NULL DEFAULT '[]',
      claims_text TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_patent_publication ON patent_metadata(publication_number);
    CREATE INDEX IF NOT EXISTS idx_patent_family ON patent_metadata(family_id);

    CREATE TABLE IF NOT EXISTS document_chunks (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL,
      page INTEGER,
      chunk_kind TEXT NOT NULL DEFAULT 'page',
      section TEXT,
      claim TEXT,
      figure TEXT,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(document_id, ordinal)
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS document_fts USING fts5(
      document_id UNINDEXED,
      title,
      body,
      tags,
      tokenize='unicode61'
    );

    CREATE TABLE IF NOT EXISTS analysis_reports (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      profile_id TEXT NOT NULL REFERENCES analysis_profiles(id),
      status TEXT NOT NULL,
      model TEXT,
      reasoning_effort TEXT,
      report_json TEXT NOT NULL DEFAULT '{}',
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS evidence_anchors (
      id TEXT PRIMARY KEY,
      report_id TEXT NOT NULL REFERENCES analysis_reports(id) ON DELETE CASCADE,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      level TEXT NOT NULL,
      page INTEGER,
      section TEXT,
      claim TEXT,
      figure TEXT,
      quote TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS document_conflicts (
      id TEXT PRIMARY KEY,
      document_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      kind TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    PRAGMA user_version = 1;
  