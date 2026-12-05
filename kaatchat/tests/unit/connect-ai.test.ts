import { describe, expect, it } from 'vitest';
import { providerForKey } from '../../src/ui/ConnectAI';

describe('a pasted API key is recognised by its prefix', () => {
  it('knows Gemini, Claude and OpenAI keys, and nothing else', () => {
    expect(providerForKey('AIzaSyA1b2C3d4E5f6G7h8I9j0KlMnOpQrStU')).toBe('gemini');
    expect(providerForKey('  sk-ant-api03-abcDEF123_xyz-0987  ')).toBe('claude');
    expect(providerForKey('sk-proj-AbC123dEf456GhI789')).toBe('openai');
    expect(providerForKey('hello')).toBeNull();
    expect(providerForKey('')).toBeNull();
  });
});
