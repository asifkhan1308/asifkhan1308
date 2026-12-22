// Every block in the Blocks catalog is a request the built-in engine turns
// into a real, valid edit plan — no dead buttons.
import { describe, expect, it } from 'vitest';
import { BLOCKS } from '../../src/ui/Blocks';
import { rulePlan } from '../../src/ai/planner';
import { validatePlan } from '../../src/engine/commands/schema';
import { asset, clip, doc } from './helpers';

const view = doc([clip('a', 'A', 0, 40), clip('b', 'A', 45, 90), clip('c', 'A', 95, 140)], [asset('A', 200)]);

describe('Blocks catalog', () => {
  it.each(BLOCKS.map((b) => [b.group, b.name, b.request.replace('{text}', 'Launch Day')]))('%s · %s plans real commands', (_g, _n, request) => {
    const plan = rulePlan(request, view, {}, 2);
    expect(plan, request).not.toBeNull();
    expect(plan!.commands.length, request).toBeGreaterThan(0);
    expect(validatePlan(plan).ok, request).toBe(true);
  });
});

describe('titles from Ask', () => {
  it('understands "Add a title…" with a capital letter and a style word, keeping the text as typed', () => {
    const p = rulePlan('Add a Kinetic title saying "Launch Day"', view, {}, 2)!;
    expect(p.commands[0]).toMatchObject({ type: 'add_text', text: 'Launch Day', animation: 'kinetic' });
    const lt = rulePlan('add a lower third title saying "Asif Khan"', view, {}, 2)!;
    expect(lt.commands[0]).toMatchObject({ type: 'add_text', text: 'Asif Khan', position: 'lower-third' });
  });
});

describe('title text with an apostrophe', () => {
  it('keeps "It\'s ready" whole inside double quotes; single quotes still work', () => {
    expect(rulePlan('Add a title saying "It\'s ready"', view, {}, 2)!.commands[0]).toMatchObject({ type: 'add_text', text: "It's ready" });
    expect(rulePlan("add a title 'Hello there'", view, {}, 2)!.commands[0]).toMatchObject({ type: 'add_text', text: 'Hello there' });
    expect(rulePlan('Add a title saying “Big news”', view, {}, 2)!.commands[0]).toMatchObject({ type: 'add_text', text: 'Big news' });
  });
});
