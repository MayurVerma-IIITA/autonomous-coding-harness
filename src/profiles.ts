import { validatePlan } from './planning.ts';
import type { Requirement, Task } from './planning.ts';

const baseline = [
  ['build', 'Build and language-specific static checks pass.'],
  ['behavior', 'Mandatory functional and regression checks pass.'],
  ['maintainability', 'Independent review confirms maintainable structure and documentation.'],
  ['defensive_review', 'Independent review of generated source, dependencies and configuration identifies no unresolved blocking issues.'],
] as const;
const specialized = {
  web: [['ui', 'Critical user journeys, responsive behavior and accessibility meet the reviewed criteria.'], ['performance', 'Agreed frontend performance budgets are met.']],
  api: [['contract', 'API contracts and integration behavior meet the reviewed criteria.'], ['performance', 'Agreed API performance and resource budgets are met.']],
  cli: [['interface', 'CLI input, output, exit status and error handling meet the reviewed criteria.'], ['portability', 'Supported operating systems pass the relevant verification suite.']],
} as const;
export type ProjectProfile = keyof typeof specialized;

/** Build an operator-reviewed plan with mandatory independent quality checks. No code or tools are executed. */
export function profilePlan(profile: unknown, input: unknown) {
  if (typeof profile !== 'string' || !Object.hasOwn(specialized, profile)) throw new Error('Unsupported project profile');
  const base = validatePlan(input);
  if ([...base.requirements, ...base.tasks].some(x => x.id.startsWith('QG_'))) throw new Error('QG_ is reserved for quality gates');
  const qualityRequirements: Requirement[] = [];
  const qualityTasks: Task[] = [];
  for (const [name, description] of [...baseline, ...specialized[profile as ProjectProfile]]) {
    const requirement = `QG_${name}`;
    qualityRequirements.push({ id: requirement, description: `[${profile}] ${description}`, mandatory: true });
    qualityTasks.push({ id: `QG_verify_${name}`, description: `Collect independently reviewed evidence for ${requirement}.`, requirements: [requirement], dependsOn: base.tasks.map(t => t.id) });
  }
  return validatePlan({ requirements: [...base.requirements, ...qualityRequirements], tasks: [...base.tasks, ...qualityTasks] });
}
