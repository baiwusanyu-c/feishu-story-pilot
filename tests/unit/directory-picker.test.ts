import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDirectoryPicker, desktopDirectoryPicker, type DirectoryPickerSources } from '@/directory-picker';

afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as { __DSH_DIRECTORY_PICKER__?: unknown }).__DSH_DIRECTORY_PICKER__;
});

describe('createDirectoryPicker', () => {
  it('prefers the desktop Electron bridge when present', async () => {
    const desktop = { pick: vi.fn().mockResolvedValue('D:/desktop') };
    const uiWorkspace = { pickDirectory: vi.fn().mockResolvedValue('D:/web') };
    const pick = createDirectoryPicker({ desktop, uiWorkspace });
    await expect(pick()).resolves.toBe('D:/desktop');
    expect(desktop.pick).toHaveBeenCalledTimes(1);
    expect(uiWorkspace.pickDirectory).not.toHaveBeenCalled();
  });

  it('falls back to ctx.uiWorkspace.pickDirectory in the web GUI', async () => {
    const uiWorkspace = { pickDirectory: vi.fn().mockResolvedValue('D:/web') };
    const pick = createDirectoryPicker({ uiWorkspace });
    await expect(pick()).resolves.toBe('D:/web');
    expect(uiWorkspace.pickDirectory).toHaveBeenCalledTimes(1);
  });

  it('returns null when the user cancels either picker', async () => {
    await expect(createDirectoryPicker({ desktop: { pick: vi.fn().mockResolvedValue(null) } })()).resolves.toBeNull();
    await expect(
      createDirectoryPicker({ uiWorkspace: { pickDirectory: vi.fn().mockResolvedValue(null) } })(),
    ).resolves.toBeNull();
  });

  it('skips sources whose method is not a function', async () => {
    const uiWorkspace = { pickDirectory: vi.fn().mockResolvedValue('D:/web') };
    const sources = {
      desktop: { pick: 'nope' },
      uiWorkspace,
    } as unknown as DirectoryPickerSources;
    const pick = createDirectoryPicker(sources);
    await expect(pick()).resolves.toBe('D:/web');
  });

  it('throws the default actionable message when no source exists', async () => {
    await expect(createDirectoryPicker({})()).rejects.toThrow(
      '当前环境没有可用的系统文件夹选择器，请直接输入项目文件夹的绝对路径。',
    );
    await expect(createDirectoryPicker({ desktop: null, uiWorkspace: null })()).rejects.toThrow(
      '当前环境没有可用的系统文件夹选择器，请直接输入项目文件夹的绝对路径。',
    );
  });

  it('accepts a custom unavailable message', async () => {
    await expect(createDirectoryPicker({}, 'no picker')()).rejects.toThrow('no picker');
  });

  it('propagates errors thrown by the active picker', async () => {
    const error = new Error('dialog failed');
    const desktop = { pick: vi.fn().mockRejectedValue(error) };
    await expect(createDirectoryPicker({ desktop })()).rejects.toBe(error);
  });
});

describe('desktopDirectoryPicker', () => {
  it('returns null when the preload bridge is absent', () => {
    expect(desktopDirectoryPicker()).toBeNull();
  });

  it('returns null when the bridge has no pick function', () => {
    (globalThis as { __DSH_DIRECTORY_PICKER__?: unknown }).__DSH_DIRECTORY_PICKER__ = { pick: 'nope' };
    expect(desktopDirectoryPicker()).toBeNull();
    (globalThis as { __DSH_DIRECTORY_PICKER__?: unknown }).__DSH_DIRECTORY_PICKER__ = {};
    expect(desktopDirectoryPicker()).toBeNull();
    (globalThis as { __DSH_DIRECTORY_PICKER__?: unknown }).__DSH_DIRECTORY_PICKER__ = null;
    expect(desktopDirectoryPicker()).toBeNull();
  });

  it('returns the bridge when pick is callable', () => {
    const bridge = { pick: vi.fn().mockResolvedValue('D:/chosen') };
    (globalThis as { __DSH_DIRECTORY_PICKER__?: unknown }).__DSH_DIRECTORY_PICKER__ = bridge;
    const resolved = desktopDirectoryPicker();
    expect(resolved).toBe(bridge);
  });
});
