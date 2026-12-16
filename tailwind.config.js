/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        background: {
          DEFAULT: 'var(--bg-canvas)',
          secondary: 'var(--bg-shell)',
        },
        surface: {
          DEFAULT: 'var(--surface-card)',
          solid: 'var(--surface-card-solid)',
          panel: 'var(--surface-panel)',
          well: 'var(--surface-well)',
          secondary: 'var(--surface-subtle)',
          tertiary: 'var(--surface-hover)',
        },
        border: {
          DEFAULT: 'var(--border-subtle)',
          strong: 'var(--border-strong)',
        },
        accent: {
          DEFAULT: 'var(--accent)',
          bright: 'var(--accent-bright)',
          glow: 'var(--accent-glow)',
          hover: 'var(--accent-hover)',
          subtle: 'var(--accent-subtle)',
          fg: 'var(--accent-fg)',
          primary: 'var(--accent)',
          secondary: 'var(--upload)',
        },
        upload: {
          DEFAULT: 'var(--upload)',
          bright: 'var(--upload-bright)',
          subtle: 'var(--upload-subtle)',
        },
        content: {
          primary: 'var(--text-primary)',
          secondary: 'var(--text-secondary)',
          muted: 'var(--text-muted)',
        },
        status: {
          success: 'var(--status-success)',
          warning: 'var(--status-warning)',
          danger: 'var(--status-danger)',
          info: 'var(--accent)',
        },
      },
      fontFamily: {
        display: ['"Plus Jakarta Sans"', '"Inter"', 'system-ui', '-apple-system', 'sans-serif'],
        sans: ['"Inter"', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"Cascadia Mono"', 'Consolas', 'monospace'],
      },
      borderRadius: {
        panel: '18px',
        card: '14px',
        well: '8px',
        control: '6px',
      },
      boxShadow: {
        panel: 'var(--shadow-panel)',
        card: 'var(--shadow-card)',
        crimson: 'var(--shadow-glow-crimson)',
      },
    },
  },
  plugins: [],
};
