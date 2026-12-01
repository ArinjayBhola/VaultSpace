'use client';
import { Check } from 'lucide-react';
import { useTheme } from 'next-themes';
import { PreferenceCards } from '@/components/ui/preference-cards';
import { useLocalPreference } from '@/hooks/use-local-preference';
import { THEME_PALETTE_KEY, themePalette, themePalettes } from '@/lib/themes';

export function ThemeSettings() {
  const { theme, setTheme } = useTheme();
  const [palette, setPalette] = useLocalPreference(THEME_PALETTE_KEY, 'cloud');
  const selected = themePalette(palette);
  return (
    <>
      <div className="preference-group">
        <h3>Color palette</h3>
        <p className="muted">
          A different mood for your space. Every palette works in light and dark
          mode.
        </p>
        <div
          className="palette-options"
          role="group"
          aria-label="Color palette"
        >
          {themePalettes.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`palette-option ${selected.value === option.value ? 'chosen' : ''}`}
              aria-pressed={selected.value === option.value}
              onClick={() => setPalette(option.value)}
            >
              <span
                className="palette-preview"
                data-vault-theme={option.value}
                aria-hidden="true"
              >
                <span className="palette-preview-sidebar">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="palette-preview-workspace">
                  <span className="palette-preview-heading" />
                  <span className="palette-preview-files">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="palette-preview-swatches">
                    <i />
                    <i />
                    <i />
                  </span>
                </span>
              </span>
              <span className="palette-option-label">
                {option.label}
                {selected.value === option.value && (
                  <Check size={16} aria-hidden="true" />
                )}
              </span>
              <small>{option.description}</small>
            </button>
          ))}
        </div>
        <p className="preference-device-note" role="status">
          {selected.label} selected. Saved automatically on this browser.
        </p>
      </div>
      <div className="preference-group">
        <h3>Appearance mode</h3>
        <PreferenceCards
          kind="theme"
          value={theme ?? 'light'}
          onChange={setTheme}
        />
      </div>
    </>
  );
}
