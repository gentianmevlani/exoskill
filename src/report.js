// Turn the event log into a "forgotten skills" report.
export function report(events, { window = 3 } = {}) {
  const per = {};
  const get = (id) => (per[id] ||= { id, surfaced: 0, usedAfterSurface: 0, usedOrganic: 0, gated: 0 });
  const surfacedAt = {}; // session -> id -> [turns]
  for (const ev of events) {
    if (ev.type === 'surfaced') {
      for (const id of ev.ids) {
        get(id).surfaced++;
        ((surfacedAt[ev.session] ||= {})[id] ||= []).push(ev.turn);
      }
    } else if (ev.type === 'used') {
      const turns = surfacedAt[ev.session]?.[ev.id] || [];
      if (turns.some((t) => ev.turn - t >= 0 && ev.turn - t <= window)) get(ev.id).usedAfterSurface++;
      else get(ev.id).usedOrganic++;
    } else if (ev.type === 'gated') {
      for (const id of String(ev.id).split(',')) get(id).gated++;
    }
  }
  const rows = Object.values(per);
  for (const r of rows) {
    r.forgotten = Math.max(0, r.surfaced - r.usedAfterSurface);
    r.uptake = r.surfaced ? r.usedAfterSurface / r.surfaced : null;
  }
  const totals = rows.reduce((t, r) => ({
    surfaced: t.surfaced + r.surfaced,
    usedAfterSurface: t.usedAfterSurface + r.usedAfterSurface,
    usedOrganic: t.usedOrganic + r.usedOrganic,
    gated: t.gated + r.gated,
  }), { surfaced: 0, usedAfterSurface: 0, usedOrganic: 0, gated: 0 });
  return { totals, rows: rows.sort((a, b) => b.forgotten - a.forgotten || b.surfaced - a.surfaced) };
}
