// Text to animation with a connected AI: the model writes the scene as JSON,
// the same schema as the editor validates it (one repair round), and the
// compiler turns it into a HyperFrames composition. Without an AI, the
// built-in rules do it.

import type { AIProvider } from './types';
import { AIError } from './types';
import { extractJson } from '../engine/commands/schema';
import { SCENE_DOCS, SceneSchema, sceneFromPrompt, type Scene } from '../engine/hfScene';

const SYSTEM = `You design short motion-graphics animations for a video editor. They are rendered as HTML, CSS and a GSAP timeline (HyperFrames).
${SCENE_DOCS}`;

export interface SceneOutcome {
  scene: Scene;
  via: 'model' | 'rules';
  understood?: string[];
}

function parse(reply: string): { scene?: Scene; errors: string[] } {
  let raw: unknown;
  try {
    raw = extractJson(reply);
  } catch (e) {
    return { errors: [e instanceof Error ? e.message : String(e)] };
  }
  const r = SceneSchema.safeParse(raw);
  if (r.success) return { scene: r.data, errors: [] };
  return { errors: r.error.issues.slice(0, 8).map((i) => `${i.path.join('.')}: ${i.message}`) };
}

export async function generateScene(provider: AIProvider, prompt: string, frame: { width: number; height: number }, signal?: AbortSignal): Promise<SceneOutcome> {
  if (provider.info.id === 'builtin') {
    const r = sceneFromPrompt(prompt, frame);
    return { scene: r.scene, via: 'rules', understood: r.understood };
  }
  const user = `Frame: ${frame.width}×${frame.height} unless the request asks for another shape.\nRequest: ${prompt}`;
  const first = parse(await provider.generateText({ system: SYSTEM, user, json: true, signal }));
  if (first.scene) return { scene: first.scene, via: 'model' };
  const second = parse(
    await provider.generateText({ system: SYSTEM, user: `${user}\n\nYour previous reply was rejected:\n${first.errors.join('\n')}\nReply again with one valid JSON object.`, json: true, signal }),
  );
  if (second.scene) return { scene: second.scene, via: 'model' };
  throw new AIError(`The model's animation did not pass validation, so nothing changed. ${second.errors.slice(0, 3).join('; ')}`, 'bad-output');
}
