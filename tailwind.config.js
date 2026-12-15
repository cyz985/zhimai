/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#F7F6F3',
        paper: '#FFFFFF',
        ink: '#1F2422',
        muted: '#6B736F',
        line: '#E3E1DB',
        primary: {
          DEFAULT: '#2F6A5E',
          dark: '#255449',
          soft: '#E7EFEC',
        },
        accent: '#C4703C',
        mastery: {
          red: '#C0503F',
          yellow: '#C99A3E',
          green: '#4C8C5A',
        },
      },
      fontFamily: {
        sans: ['Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        card: '12px',
      },
      boxShadow: {
        card: '0 1px 2px rgba(31, 36, 34, 0.04), 0 8px 24px rgba(31, 36, 34, 0.05)',
      },
      fontSize: {
        hint: ['12px', '18px'],
        body: ['14px', '22px'],
        subtitle: ['18px', '26px'],
        page: ['24px', '32px'],
      },
    },
  },
  plugins: [],
}
