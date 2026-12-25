-- Up Migration

-- Two servers, stage 3 (ADR-0028 D-02): the restaurant server writes the time here every 10 seconds. The row reaches
-- the VPS like every other row, so the VPS knows how old its copy is. One row for the whole server: it describes the
-- server, not a branch's business (exception of ADR-0026 D-01). Overwritten in place; not history.
CREATE TABLE sync_heartbeat (
  id smallint PRIMARY KEY CHECK (id = 1),
  written_at timestamptz NOT NULL
);

-- Down Migration

DROP TABLE sync_heartbeat;
