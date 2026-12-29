import { Button } from '@ui-sdk/react/button';
import { Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';

type Theme = 'light' | 'dark';

const STORAGE_KEY = 'bireel-theme';
const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

function parseTheme(value: string | null): Theme | null {
  return value === 'light' || value === 'dark' ? value : null;
}

function readStoredTheme(): Theme | null {
  try {
    return parseTheme(localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function readSystemTheme(): Theme {
  return typeof window !== 'undefined' && window.matchMedia(DARK_MEDIA_QUERY).matches ? 'dark' : 'light';
}

function applyTheme(theme: Theme | null) {
  if (theme === null) {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = theme;
  }
}

export function ThemeToggle() {
  const [stored, setStored] = useState<Theme | null>(() => readStoredTheme());
  const [system, setSystem] = useState<Theme>(() => readSystemTheme());

  useEffect(() => {
    applyTheme(stored);
  }, [stored]);

  useEffect(() => {
    const media = window.matchMedia(DARK_MEDIA_QUERY);
    const onMediaChange = (event: MediaQueryListEvent) => {
      setSystem(event.matches ? 'dark' : 'light');
    };
    media.addEventListener('change', onMediaChange);

    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        setStored(parseTheme(event.newValue));
      } else if (event.key === null) {
        setStored(null);
      }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      media.removeEventListener('change', onMediaChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const effective: Theme = stored ?? system;
  const next: Theme = effective === 'dark' ? 'light' : 'dark';
  const label = next === 'dark' ? '切换到深色主题' : '切换到浅色主题';
  const Icon = next === 'dark' ? Moon : Sun;

  function handleToggle() {
    setStored(next);
    applyTheme(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {}
  }

  return (
    <Button
      type="button"
      data-variant="ghost"
      data-theme-toggle=""
      aria-label={label}
      title={label}
      onClick={handleToggle}
    >
      <Icon aria-hidden="true" />
    </Button>
  );
}
