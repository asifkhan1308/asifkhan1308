import type { Template } from '../types';

/* Most templates ship without a thumbnail image, so their cards were blank.
 * Instead of hand-drawn art that could drift from the real result, draw the
 * template itself once, mid-animation, onto a small canvas with a neutral
 * sample picture, and use that as the card image. */

const W = 320;
const H = 180;
const cache = new Map<string, string>();

function samplePicture(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 640;
  c.height = 360;
  const g = c.getContext('2d')!;
  const sky = g.createLinearGradient(0, 0, 640, 360);
  sky.addColorStop(0, '#5b6cff');
  sky.addColorStop(1, '#ff7a59');
  g.fillStyle = sky;
  g.fillRect(0, 0, 640, 360);
  g.fillStyle = 'rgba(255,255,255,0.85)';
  g.beginPath();
  g.arc(470, 110, 46, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = 'rgba(20,24,40,0.9)';
  g.beginPath();
  g.moveTo(0, 360);
  g.lineTo(150, 170);
  g.lineTo(290, 300);
  g.lineTo(420, 210);
  g.lineTo(640, 360);
  g.closePath();
  g.fill();
  return c;
}

/** A data URL of the template's own look, or '' when it cannot be drawn. */
export function templateThumbnail(template: Template): string {
  if (template.thumbnail) return template.thumbnail;
  const hit = cache.get(template.id);
  if (hit !== undefined) return hit;
  let url = '';
  try {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      const params: Record<string, unknown> = {};
      for (const p of template.parameters) params[p.id] = p.default;
      template.animationFunction(ctx, samplePicture() as unknown as HTMLImageElement, params, 0.4, '16:9');
      url = canvas.toDataURL('image/jpeg', 0.8);
    }
  } catch {
    /* a template that needs more than a picture just keeps the plain card */
  }
  cache.set(template.id, url);
  return url;
}
