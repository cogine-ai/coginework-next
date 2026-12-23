import { defaultAssistant, localGuide } from '../../src/protocol/builtins.ts'
import type { Agent, ModelInfo, Turn } from '../../src/protocol/views.ts'
import { deliverables, type Target } from '../../src/protocol/delivery.ts'
import { englishCommands, templates, type Shortcut } from '../../src/protocol/shortcuts.ts'
import { language } from './language.ts'

// Never substitute text just because it matches a translation. Only the seed
// assistant and the built-in provider have localizable display names.
export function assistantName(agent: Agent | undefined) {
  if (!agent) return ''
  return language() === 'en' && agent.id === 'default' && agent.name === defaultAssistant.name
    ? 'Xiaozhi'
    : agent.name
}
export function assistantSummary(agent: Agent) {
  return language() === 'en' &&
    agent.id === 'default' &&
    agent.instructions === defaultAssistant.instructions
    ? 'Help in clear, concise Chinese. Keep key evidence and check the results.'
    : agent.instructions
}
export function modelName(model: ModelInfo) {
  return language() === 'en' && model.id === 'workbench' ? 'Local tools' : model.name
}
export function modelProvider(model: ModelInfo) {
  return language() === 'en' && model.id === 'workbench' ? 'No model needed' : model.provider
}

const englishTargets: Record<Target, string> = {
  file: 'Downloadable file',
  workbook: 'Workbook with formulas',
  document: 'Editable document',
  word: 'Word document',
  presentation: 'PowerPoint presentation',
  pdf: 'Completed PDF',
  design: 'Layered poster',
  cut: 'Video project',
}
export function targetLabel(target: Target) {
  return language() === 'en' ? englishTargets[target] : deliverables[target].label
}

const englishTemplates: typeof templates = {
  表格: {
    name: 'Net order summary',
    hint: 'Attach a table. Enter a region or leave blank for all regions.',
    instructions:
      'Find the region, category, gross amount and refund columns in the supplied orders. Filter only if the user specifies a region. Subtract refunds per row. Verify category subtotals and the grand total. Deliver an Excel workbook with formulas.',
  },
  笔记: {
    name: 'Organize notes',
    hint: 'Put the title on the first line and the body below.',
    instructions:
      'Turn the supplied title and text into an editable Markdown document. Preserve names, dates and amounts.',
  },
  海报: {
    name: 'Design an event poster',
    hint: 'Put the title on the first line and the subtitle on the second.',
    instructions:
      'Extract the title and subtitle from the supplied material. Make an editable poster with separate layers. Check that all text is visible.',
  },
  剪辑: {
    name: 'Create a short video',
    hint: 'Attach videos or photos in order. Enter a title, then one caption per line.',
    instructions:
      'Create a video project in attachment order. Preserve the captions, media and duration of each clip.',
  },
  阅读: {
    name: 'Read files',
    hint: 'Attach files. Enter a search term or leave blank for excerpts.',
    instructions:
      'Read the attached files, cite your sources and quote key passages. Don’t guess at missing information.',
  },
  提醒: {
    name: 'Send a reminder',
    hint: 'Enter your reminder.',
    instructions: 'Give a brief reminder. Preserve dates, names and the specified details.',
  },
}

export function methodTemplate(key: Shortcut) {
  return (language() === 'en' ? englishTemplates : templates)[key]
}
export function commandName(key: Shortcut) {
  return language() === 'en' ? englishCommands[key] : key
}

const englishGuide = `You’re using **Local tools**. Files are processed on this host. To chat, choose a model below the input box.

- Attach a spreadsheet and type \`/report East\` to summarize one region. Leave the region blank to include all orders.
- Type \`/note Title\` and start the body on the next line to save an editable document.
- Type \`/poster Title\` and add a subtitle on the next line. Attach up to six images, or reopen a .cw.json or .cw.zip project.
- Type \`/cut Title\`, attach video clips or photos in order, and write one caption per line. You can also reopen a .cwcut.zip project.
- Attach files and type \`/read\` for excerpts. Add a keyword to find text or cells.`

export function displayedReply(turn: Pick<Turn, 'model' | 'reply'>) {
  return language() === 'en' && turn.model === 'workbench' && turn.reply === localGuide
    ? englishGuide
    : turn.reply
}
