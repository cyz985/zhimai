# 知脉

把课程笔记整理成知识卡，用错题诊断薄弱点，让知识体系自己生长的桌面应用。

## 技术栈

- 前端：React + TypeScript + Vite
- 桌面端：Tauri（Rust）
- 数据库：SQLite
- AI：DeepSeek、Qwen3 VL

## 本地运行

```bash
npm install
npm run tauri dev
```

## 配置 API Key

启动应用后，在设置页填写 API Key；也可以参考 `.env.example` 配置本地环境变量。设置页中的配置优先于 `.env`。

请勿提交真实 API Key。

## 数据存放位置

应用数据默认存放在 `D:\zhimai-data`，包括本地数据库 `zhimai.db` 和配置文件 `config.json`。
