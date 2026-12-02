export function verificationFailed(result, strict) {
  return !result.ok || Boolean(strict && result.unknowns.length);
}

export function verificationReport(result, { strict = false, verbose = false } = {}) {
  const { id, ok, anchors, behaviors, unknowns, problems, proof } = result;
  const verdict = !ok ? 'FAIL' : unknowns.length === 0 ? 'PASS' : strict ? 'FAIL (strict)' : 'PASS WITH UNKNOWNS';
  const parts = [
    `${anchors.filter(a => a.ok && !a.unknown?.length).length}/${anchors.length} anchors confirmed`,
    `${behaviors.filter(b => b.result === 'pass').length}/${behaviors.length} behaviors passed`,
  ];
  if (proof?.rows?.length) parts.push(`${proof.rows.filter(row => row.ok).length}/${proof.rows.length} baseline checks passed`);
  const lines = [`${verdict}  ${id}`, '  ' + parts.join(' · ')];
  if (problems.length) lines.push('Problems', ...problems.map(problem => '  - ' + problem));
  if (unknowns.length) {
    lines.push(strict ? 'Unverified (--strict requires these checks to pass)' : 'Unverified', ...unknowns.map(u => '  - ' + u));
  }
  if (!verbose) {
    if (!ok && result.testOutput) lines.push('Add --verbose to the verify command for individual checks and test output.');
    return lines.join('\n');
  }
  if (anchors.length) {
    lines.push('Anchors', ...anchors.map(a => `  ${!a.ok ? 'MISSING' : a.unknown?.length ? 'UNKNOWN' : 'OK'}  ${a.name}  ${a.ok ? a.where : a.reason}`));
  }
  if (behaviors.length) {
    lines.push(`Behaviors (${result.tests})`, ...behaviors.map(b => `  ${b.result.toUpperCase()}  ${b.id} (${b.kind})`));
  }
  if (proof?.rows?.length) {
    lines.push('Before installation', ...proof.rows.map(p => `  ${p.ok ? 'OK' : 'FAIL'}  ${p.behavior}: ${p.before} (expected ${p.kind === 'preserves' ? 'pass' : 'fail or error'})`));
  }
  for (const dependency of result.requires || []) {
    lines.push(`Requires ${dependency.id}: ${dependency.state || 'fail'}`);
  }
  return lines.join('\n');
}
