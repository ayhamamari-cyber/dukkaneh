// Optional metering (env.METER="1", used in tests only): counts D1 rows read/written per
// request from the `meta` D1 returns, and reports them in the x-d1-rows response header.
export function metered(db, acc) {
  const add = m => { if (m) { acc.read += m.rows_read || 0; acc.written += m.rows_written || 0; acc.queries++; } };
  const wrapStmt = st => ({
    _inner: st,
    bind: (...a) => wrapStmt(st.bind(...a)),
    async all() { const r = await st.all(); add(r.meta); return r; },
    async run() { const r = await st.run(); add(r.meta); return r; },
    async first(col) { const r = await st.all(); add(r.meta); const row = r.results[0] ?? null; return col ? (row ? row[col] : null) : row; },
    async raw(o) { return st.raw(o); },
  });
  return {
    prepare: sql => wrapStmt(db.prepare(sql)),
    async batch(list) { const r = await db.batch(list.map(s => s._inner || s)); r.forEach(x => add(x.meta)); return r; },
    exec: sql => db.exec(sql),
  };
}
