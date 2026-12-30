import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText } from '@/lib/clipboard';

const originalClipboard = Object.getOwnPropertyDescriptor(Navigator.prototype, 'clipboard');

function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, 'clipboard', {
    value,
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  if (originalClipboard) Object.defineProperty(Navigator.prototype, 'clipboard', originalClipboard);
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('copyText', () => {
  it('uses navigator.clipboard.writeText when available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    await expect(copyText('hello')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('hello');
    expect(document.body.querySelector('textarea')).toBeNull();
  });

  it('falls through to execCommand when the async clipboard rejects', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    setClipboard({ writeText });
    const execCommand = vi.fn((command: string) => {
      expect(command).toBe('copy');
      return true;
    });
    Object.defineProperty(document, 'execCommand', {
      value: execCommand,
      configurable: true,
      writable: true,
    });
    await expect(copyText('fallback')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('fallback');
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.body.querySelector('textarea')).toBeNull();
  });

  it('uses execCommand when navigator.clipboard is missing', async () => {
    setClipboard(undefined);
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', {
      value: execCommand,
      configurable: true,
      writable: true,
    });
    await expect(copyText('legacy')).resolves.toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
  });

  it('copies from a temporary readonly textarea', async () => {
    setClipboard(undefined);
    let seen: HTMLTextAreaElement | null = null;
    const execCommand = vi.fn(() => {
      seen = document.body.querySelector('textarea');
      return true;
    });
    Object.defineProperty(document, 'execCommand', {
      value: execCommand,
      configurable: true,
      writable: true,
    });
    await expect(copyText('value')).resolves.toBe(true);
    expect(seen).not.toBeNull();
    expect(seen!.value).toBe('value');
    expect(seen!.hasAttribute('readonly')).toBe(true);
    expect(document.body.querySelector('textarea')).toBeNull();
  });

  it('returns false when execCommand reports failure', async () => {
    setClipboard(undefined);
    Object.defineProperty(document, 'execCommand', {
      value: vi.fn(() => false),
      configurable: true,
      writable: true,
    });
    await expect(copyText('nope')).resolves.toBe(false);
    expect(document.body.querySelector('textarea')).toBeNull();
  });

  it('returns false when execCommand is unavailable', async () => {
    setClipboard(undefined);
    Object.defineProperty(document, 'execCommand', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    await expect(copyText('nope')).resolves.toBe(false);
    expect(document.body.querySelector('textarea')).toBeNull();
  });

  it('returns false when the fallback throws', async () => {
    setClipboard(undefined);
    const original = document.body.appendChild.bind(document.body);
    const spy = vi.spyOn(document.body, 'appendChild').mockImplementation(((node: Node) => {
      if (node instanceof HTMLTextAreaElement) throw new Error('dom broken');
      return original(node);
    }) as typeof document.body.appendChild);
    await expect(copyText('boom')).resolves.toBe(false);
    spy.mockRestore();
  });

  it('returns false when no document exists', async () => {
    setClipboard(undefined);
    vi.stubGlobal('document', undefined);
    try {
      await expect(copyText('x')).resolves.toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses the fallback when clipboard exists but writeText is not a function', async () => {
    setClipboard({ writeText: 'not-a-function' });
    Object.defineProperty(document, 'execCommand', {
      value: vi.fn(() => true),
      configurable: true,
      writable: true,
    });
    await expect(copyText('x')).resolves.toBe(true);
  });
});
