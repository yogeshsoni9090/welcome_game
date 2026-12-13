/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: {
          950: '#07080d',
          900: '#0c0e16',
          850: '#111420',
          800: '#171b2b',
          700: '#232942',
          600: '#31395a',
        },
        brand: {
          violet: '#7c5cff',
          purple: '#9d4edd',
          cyan: '#22d3ee',
          amber: '#f59e0b',
          gold: '#fbbf24',
          rose: '#f43f5e',
          emerald: '#10b981',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
        display: ['"Space Grotesk"', 'Inter', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        glow: '0 0 24px -4px rgba(124, 92, 255, 0.45)',
        'glow-cyan': '0 0 24px -4px rgba(34, 211, 238, 0.4)',
        'glow-gold': '0 0 24px -4px rgba(251, 191, 36, 0.45)',
        card: '0 8px 32px rgba(0, 0, 0, 0.45)',
      },
      backgroundImage: {
        'brand-gradient': 'linear-gradient(135deg, #7c5cff 0%, #9d4edd 50%, #22d3ee 100%)',
        'gold-gradient': 'linear-gradient(135deg, #f59e0b 0%, #fbbf24 50%, #fde68a 100%)',
        'surface-gradient': 'linear-gradient(180deg, rgba(23, 27, 43, 0.9) 0%, rgba(12, 14, 22, 0.95) 100%)',
      },
    },
  },
  plugins: [],
};
