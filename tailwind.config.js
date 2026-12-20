/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#F7F6F3',
        paper: '#FFFCF4',
        mist: '#F2F6EC',
        forest: '#3F6B52',
        moss: '#7C9A6E',
        clay: '#B9614F',
        'amber-soft': '#C99A4E',
        bark: {
          DEFAULT: '#866C50',
          light: '#B49A78',
        },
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
          red: '#B9614F',
          yellow: '#C99A4E',
          green: '#3F6B52',
        },
      },
      fontFamily: {
        sans: ['Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        card: '18px',
      },
      boxShadow: {
        card: '0 8px 28px rgba(70, 88, 58, 0.09), 0 2px 6px rgba(70, 88, 58, 0.05)',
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
