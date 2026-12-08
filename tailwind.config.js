/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        /* Obsidian dark surfaces */
        charcoal: {
          950: '#090A0F',
          900: '#0B0D12',
          850: '#11131A',
          800: '#151823',
          750: '#1A1E29',
          700: '#20242F',
          600: '#2A303C'
        }
      },
      fontFamily: {
        sans: [
          '"Plus Jakarta Sans"',
          'Inter',
          'ui-sans-serif',
          'system-ui',
          '-apple-system',
          'Segoe UI',
          'Roboto',
          'Helvetica Neue',
          'Arial',
          'sans-serif'
        ],
        mono: [
          '"JetBrains Mono"',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Consolas',
          '"Liberation Mono"',
          'monospace'
        ]
      },
      keyframes: {
        'slide-in': {
          '0%': { opacity: '0', transform: 'translateY(14px) scale(0.985)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' }
        },
        'pulse-dot': {
          '0%, 100%': { opacity: '1', transform: 'scale(1)' },
          '50%': { opacity: '0.45', transform: 'scale(1.35)' }
        },
        blink: {
          '0%, 49%': { opacity: '1' },
          '50%, 100%': { opacity: '0' }
        },
        'fade-up': {
          '0%': { opacity: '0', transform: 'translateY(6px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' }
        },
        sweep: {
          '0%': { transform: 'translateX(-110%)' },
          '100%': { transform: 'translateX(420%)' }
        },
        /* horizontal cyan laser beam sweeping the CCTV viewport */
        laser: {
          '0%': { top: '-6%', opacity: '0' },
          '10%': { opacity: '1' },
          '88%': { opacity: '1' },
          '100%': { top: '106%', opacity: '0' }
        }
      },
      animation: {
        'slide-in': 'slide-in 0.5s cubic-bezier(0.21, 1.02, 0.73, 1) both',
        'pulse-dot': 'pulse-dot 1.5s ease-in-out infinite',
        blink: 'blink 1.1s step-end infinite',
        'fade-up': 'fade-up 0.25s ease-out both',
        sweep: 'sweep 2.6s cubic-bezier(0.4, 0, 0.2, 1) infinite',
        laser: 'laser 2.8s cubic-bezier(0.45, 0, 0.55, 1) infinite'
      },
      boxShadow: {
        glow: '0 0 24px rgba(245, 158, 11, 0.35)',
        'glow-sm': '0 0 14px rgba(245, 158, 11, 0.28)',
        'glow-blue': '0 0 18px rgba(56, 132, 255, 0.30)',
        'glow-rose': '0 0 18px rgba(244, 63, 94, 0.35)',
        glass: '0 10px 40px -12px rgba(0, 0, 0, 0.45)'
      }
    }
  },
  plugins: []
};
