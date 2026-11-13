# 翻译助手图标

`translation-icon.svg` 是可编辑源图，以“文 / A”组合形成统一语言标识，使用克制的深绿色与圆角轮廓。
`icon.png`、`icon.ico`、`icon.icns` 是构建使用的导出文件。

需要重新生成时，在 desktop 目录运行 `node scripts/generate-icons.cjs`。
生成脚本使用本机 Chrome 和 backend/.venv 中的 Pillow；正常打包直接使用已有图标。
