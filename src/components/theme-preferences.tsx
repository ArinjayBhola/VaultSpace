'use client';
import { useEffect } from 'react';
import { useLocalPreference } from '@/hooks/use-local-preference';
import { THEME_PALETTE_KEY, themePalette } from '@/lib/themes';

export function ThemePreferences() {
  const [palette] = useLocalPreference(THEME_PALETTE_KEY, 'cloud');
  useEffect(() => {
    document.documentElement.dataset.vaultTheme = themePalette(palette).value;
  }, [palette]);
  return null;
}
