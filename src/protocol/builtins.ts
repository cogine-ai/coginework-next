// These are the original values persisted by the host. A client may give the
// defaults a localized presentation without rewriting saved instructions or turns.
export const defaultAssistant = {
  name: '小知',
  instructions: '用自然、简洁的中文协助用户完成工作。保留关键依据，主动检查成果。',
} as const

export const localGuide = `当前是**本地工具**模式，文件在这台主机处理。需要对话时，请在输入框下方选择模型。

- 附加表格后，输入 \`/表格 华东\` 按地区汇总，省略地区则汇总全部。
- 输入 \`/笔记 标题\`，换行写正文，保存为可编辑文档。
- 输入 \`/海报 标题\`，换行写副标题，可添加 1 至 6 张图片。可直接添加 .cw.json 或 .cw.zip 重新打开。
- 输入 \`/剪辑 标题\`，按顺序添加短视频或照片，每行写一段字幕。也可直接打开 .cwcut.zip 工程包。
- 附加文件并输入 \`/阅读\`，查看原文摘录。跟上关键词可定位原文和单元格。`
