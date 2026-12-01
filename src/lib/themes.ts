export const themePalettes = [
  {
    value: 'midnight',
    label: 'Midnight Vault',
    description: 'Quiet navy and ice blue.',
  },
  {
    value: 'warm-paper',
    label: 'Warm Paper',
    description: 'Soft ivory and forest green.',
  },
  {
    value: 'graphite',
    label: 'Graphite',
    description: 'Clean charcoal and lavender.',
  },
  {
    value: 'cloud',
    label: 'Cloud',
    description: 'Familiar whites and clear blue.',
  },
  {
    value: 'ocean',
    label: 'Ocean',
    description: 'Fresh teal and deep sea tones.',
  },
  {
    value: 'rose',
    label: 'Rose',
    description: 'Soft blush and muted berry.',
  },
  {
    value: 'amber',
    label: 'Amber',
    description: 'Warm sand and golden accents.',
  },
  {
    value: 'slate',
    label: 'Slate',
    description: 'Understated, neutral, and focused.',
  },
] as const;

export const THEME_PALETTE_KEY = 'vault-color-palette';
export function themePalette(value: string) {
  return (
    themePalettes.find((palette) => palette.value === value) ?? themePalettes[3]
  );
}

// Apply the saved palette before the first paint, including on the login page.
// Only fixed, validated palette identifiers are written to the DOM.
export const themePaletteScript = `try{var p=localStorage.getItem('${THEME_PALETTE_KEY}');document.documentElement.dataset.vaultTheme=${JSON.stringify(themePalettes.map((palette) => palette.value))}.includes(p)?p:'cloud'}catch{}`;
