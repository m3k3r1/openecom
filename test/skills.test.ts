// The agent skills the repository ships, in skills/<name>/SKILL.md. A skill is
// read by an agent that has the app's tools, so each one has to be found by
// its name and may only name tools the server has.

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { competitor, PRODUCT_STATES, timelineEvent, workspace } from '../src/server/db/schema';
import { connectAgent, createTestDeps, createToken, signUp, type TestAgent, type TestDeps } from './helpers';

const SKILLS_FOLDER = fileURLToPath(new URL('../skills/', import.meta.url));

interface Skill {
  folder: string;
  frontmatter: Record<string, string>;
  body: string;
}

/** Reads a skill file: the `key: value` lines between its first two `---` lines, and the text after them. */
function readSkill(folder: string): Skill {
  const text = readFileSync(`${SKILLS_FOLDER}${folder}/SKILL.md`, 'utf8');
  const parts = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!parts?.[1] || parts[2] === undefined) throw new Error(`skills/${folder}/SKILL.md has no frontmatter`);
  const frontmatter: Record<string, string> = {};
  for (const line of parts[1].split('\n')) {
    const field = /^([a-z-]+):\s*(.*)$/.exec(line);
    if (field?.[1] && field[2] !== undefined) frontmatter[field[1]] = field[2].trim();
  }
  return { folder, frontmatter, body: parts[2] };
}

// The values of the tools' answers that have the form of a tool name. A
// skill may write them, and they name no tool.
const DATA_VALUES = new Set<string>([
  ...timelineEvent.type.enumValues,
  ...PRODUCT_STATES,
  ...competitor.state.enumValues,
  ...workspace.creditState.enumValues,
  'store_not_shopify',
]);

/** The tools a skill names: every word in it of the form of a tool name, such as list_things, that is no value. */
function toolsNamedIn(skill: Skill): string[] {
  const words = skill.body.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [];
  return [...new Set(words)].filter((word) => !DATA_VALUES.has(word));
}

const skills = readdirSync(SKILLS_FOLDER, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => readSkill(entry.name));

let test: TestDeps;
let agent: TestAgent;
let registered: Map<string, { spends: boolean }>;

beforeAll(async () => {
  test = createTestDeps();
  const user = await signUp(test.deps);
  agent = await connectAgent(test.deps, (await createToken(test.deps, user)).secret);
  const { tools } = await agent.client.listTools();
  // A tool that spends credits is one that asks for `confirm`.
  registered = new Map(
    tools.map((tool) => [tool.name, { spends: 'confirm' in (tool.inputSchema.properties ?? {}) }]),
  );
});

afterAll(async () => {
  await agent.close();
  test.cleanup();
});

describe('the agent skills', () => {
  it('include the competitor review', () => {
    expect(skills.map((skill) => skill.folder)).toContain('competitor-review');
  });

  it.each(skills)('$folder has a name that matches its folder, and a description', (skill) => {
    expect(skill.frontmatter.name).toBe(skill.folder);
    expect(skill.frontmatter.name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(skill.frontmatter.description?.length ?? 0).toBeGreaterThan(20);
    expect(skill.frontmatter.description?.length ?? 0).toBeLessThanOrEqual(1024);
  });

  it.each(skills)('$folder names only tools the server registers, and none that spends credits', (skill) => {
    const named = toolsNamedIn(skill);

    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((name) => !registered.has(name))).toEqual([]);
    expect(named.filter((name) => registered.get(name)?.spends)).toEqual([]);
  });

  it('the competitor review works from the list of competitors and the changes since a date', () => {
    const review = skills.find((skill) => skill.folder === 'competitor-review');

    expect(review && toolsNamedIn(review)).toEqual(expect.arrayContaining(['list_competitors', 'list_changes']));
  });
});
