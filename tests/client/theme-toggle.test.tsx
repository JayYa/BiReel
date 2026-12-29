import { act, cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeToggle } from '../../src/client/components/ThemeToggle.js';

type MediaChangeListener = (event: { matches: boolean; media: string }) => void;

function installMatchMedia(initialDark: boolean) {
  let dark = initialDark;
  const listeners = new Set<MediaChangeListener>();

  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(prefers-color-scheme: dark)' ? dark : false,
    media: query,
    addEventListener: (_type: string, listener: MediaChangeListener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: MediaChangeListener) => {
      listeners.delete(listener);
    },
  }));

  return {
    setDark(next: boolean) {
      dark = next;
      const event = { matches: next, media: '(prefers-color-scheme: dark)' };
      for (const listener of listeners) listener(event);
    },
    restore() {
      vi.unstubAllGlobals();
    },
  };
}

describe('ThemeToggle', () => {
  let media: ReturnType<typeof installMatchMedia>;

  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.theme;
    media = installMatchMedia(false);
  });

  afterEach(() => {
    cleanup();
    media.restore();
    localStorage.clear();
    delete document.documentElement.dataset.theme;
  });

  it('follows system theme when unset and toggles between light and dark on click', async () => {
    const user = userEvent.setup();
    render(<ThemeToggle />);

    const toDark = screen.getByRole('button', { name: '切换到深色主题' });
    expect(toDark).toHaveAttribute('title', '切换到深色主题');
    expect(document.documentElement.dataset.theme).toBeUndefined();

    await user.click(toDark);

    const toLight = screen.getByRole('button', { name: '切换到浅色主题' });
    expect(toLight).toHaveAttribute('title', '切换到浅色主题');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('bireel-theme')).toBe('dark');

    await user.click(toLight);

    expect(screen.getByRole('button', { name: '切换到深色主题' })).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('bireel-theme')).toBe('light');
  });

  it('tracks live OS prefers-color-scheme changes only when no manual preference is stored', async () => {
    const user = userEvent.setup();
    render(<ThemeToggle />);

    expect(screen.getByRole('button', { name: '切换到深色主题' })).toBeInTheDocument();

    act(() => {
      media.setDark(true);
    });
    expect(screen.getByRole('button', { name: '切换到浅色主题' })).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBeUndefined();

    await user.click(screen.getByRole('button', { name: '切换到浅色主题' }));
    expect(document.documentElement.dataset.theme).toBe('light');

    act(() => {
      media.setDark(false);
      media.setDark(true);
    });
    expect(screen.getByRole('button', { name: '切换到深色主题' })).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('restores valid stored theme on mount, ignores invalid values, and syncs across tabs via storage event', () => {
    localStorage.setItem('bireel-theme', 'dark');
    const { unmount } = render(<ThemeToggle />);
    expect(screen.getByRole('button', { name: '切换到浅色主题' })).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe('dark');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'bireel-theme', newValue: 'light', storageArea: localStorage }),
      );
    });
    expect(screen.getByRole('button', { name: '切换到深色主题' })).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe('light');

    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: null, storageArea: sessionStorage }));
    });
    expect(document.documentElement.dataset.theme).toBe('light');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'bireel-theme', newValue: null, storageArea: localStorage }),
      );
    });
    expect(document.documentElement.dataset.theme).toBeUndefined();

    unmount();
    localStorage.setItem('bireel-theme', 'sepia');
    media.setDark(true);
    render(<ThemeToggle />);
    expect(screen.getByRole('button', { name: '切换到浅色主题' })).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});
