const kinds = new Set(['input', 'deterministic', 'model', 'output', 'verify', 'repair']);
const categories = Object.freeze({
  inputConstraints: 'input', deterministicOperations: 'deterministic', reasoning: 'model',
  outputConstraints: 'output', verification: 'verify', localRepair: 'repair',
});

export function compileSkill(spec, registry) {
  if (spec?.version !== 1 || !spec.requirements || typeof spec.requirements !== 'object' || Array.isArray(spec.requirements)) {
    throw new Error('expected version 1 skill requirements');
  }
  const steps = Object.entries(spec.requirements).flatMap(([category, requirements]) => {
    if (!Object.hasOwn(categories, category) || !Array.isArray(requirements)) throw new Error(`invalid requirement category ${category}`);
    return requirements.map(({ id, operation, needs, when }) => ({ id, operation, kind: categories[category], deps: needs, when }));
  });
  if (!steps.some(({ kind }) => kind === 'input') || !steps.some(({ kind }) => kind === 'output')) {
    throw new Error('skill requires input and output constraints');
  }
  return compileAbility({ version: spec.version, steps, output: spec.output }, registry);
}

// Input is a declarative lowering of a skill. Operation implementations are
// supplied by the host from its trusted registry, never by the skill document.
export function compileAbility(spec, registry) {
  if (spec?.version !== 1 || !Array.isArray(spec.steps) || !spec.steps.length || spec.steps.length > 100) {
    throw new Error('expected a version 1 ability with 1–100 steps');
  }
  const steps = new Map();
  for (const raw of spec.steps) {
    if (!raw || typeof raw !== 'object') throw new Error('invalid ability step');
    const { id, kind, operation, deps = [], when } = raw;
    if (typeof id !== 'string' || !/^[\w-]+$/.test(id) || steps.has(id) || !kinds.has(kind) ||
        !Object.hasOwn(registry, operation) || registry[operation].kind !== kind || typeof registry[operation].run !== 'function' ||
        !Array.isArray(deps) || new Set(deps).size !== deps.length || deps.some((dep) => typeof dep !== 'string')) {
      throw new Error(`invalid ability step ${id}`);
    }
    if (when && (!deps.includes(when.step) || typeof when.field !== 'string' || typeof when.equals !== 'boolean')) {
      throw new Error(`invalid condition on ${id}`);
    }
    steps.set(id, Object.freeze({ id, kind, operation, deps: Object.freeze([...deps]),
      ...(when ? { when: Object.freeze({ step: when.step, field: when.field, equals: when.equals }) } : {}) }));
  }
  if (!steps.has(spec.output)) throw new Error('unknown ability output');
  const ordered = [], visiting = new Set(), visited = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error(`ability dependency cycle at ${id}`);
    const step = steps.get(id);
    if (!step) throw new Error(`missing dependency ${id}`);
    visiting.add(id);
    step.deps.forEach(visit);
    visiting.delete(id);
    visited.add(id);
    ordered.push(step);
  }
  visit(spec.output);
  if (ordered.length !== steps.size) throw new Error('ability contains steps outside its output graph');
  const modelDependent = new Set();
  for (const step of ordered) {
    if (step.kind === 'model' || step.deps.some((dep) => modelDependent.has(dep))) modelDependent.add(step.id);
  }
  const independent = ordered.filter(({ id }) => !modelDependent.has(id));
  return Object.freeze({ version: 1, output: spec.output,
    steps: Object.freeze([...independent, ...ordered.filter(({ id }) => modelDependent.has(id))]),
    modelIndependent: Object.freeze(independent.map(({ id }) => id)) });
}

export async function executeAbility(plan, registry, input, host) {
  const values = Object.create(null), trace = [];
  for (const step of plan.steps) {
    const { id, kind, deps, operation, when } = step;
    if (when) {
      const state = values[when.step];
      if (!state || !Object.hasOwn(state, when.field) || typeof state[when.field] !== 'boolean') {
        throw new Error(`missing condition value for ${id}`);
      }
      if (state[when.field] !== when.equals) {
        trace.push({ id, kind, status: 'skipped', milliseconds: 0 });
        continue;
      }
    }
    const definition = registry[operation];
    if (!definition || definition.kind !== kind) throw new Error(`operation unavailable for ${id}`);
    const args = Object.freeze(Object.fromEntries(deps.map((dep) => [dep, values[dep]])));
    const start = performance.now();
    values[id] = await definition.run(args, { input: kind === 'input' ? input : undefined, host });
    trace.push({ id, kind, status: 'completed', milliseconds: performance.now() - start });
  }
  return { value: values[plan.output], trace };
}
