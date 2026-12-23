import { mkdtempSync, rmSync, copyFileSync, constants } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createRequire } from 'node:module'
import { check } from '../errors.ts'

const codes = ['eng', 'chi_sim'] as const
// Both language files are installed locally. Tesseract's URL fallback is never used.
// Stage them together only when requested, outside the user's workspace.
export function languageData() {
  const dir = mkdtempSync(join(tmpdir(), 'cw-languages-'))
  const dispose = () => rmSync(dir, { recursive: true, force: true })
  try {
    const require = createRequire(import.meta.url)
    for (const code of codes) {
      const path = dirname(require.resolve('@tesseract.js-data/' + code))
      const file = code + '.traineddata.gz'
      copyFileSync(join(path, '4.0.0_best_int', file), join(dir, file), constants.COPYFILE_FICLONE)
    }
    return { dir, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}
// Invoked only in the disposable document worker. No model, API key or hosted OCR service.
export async function recognize(bytes: Uint8Array, langPath: string) {
  const { imageSize } = await import('image-size')
  const meta = imageSize(bytes)
  check(
    meta.width > 0 && meta.height > 0 && meta.width * meta.height <= 16_000_000,
    'image_dimensions',
    '识别上限为 1600 万像素，请截取需要读取的部分',
  )
  const { default: t } = await import('tesseract.js')
  const worker = await t.createWorker(codes.join('+'), t.OEM.LSTM_ONLY, {
    langPath,
    cacheMethod: 'none',
    errorHandler: () => {},
  })
  try {
    await worker.setParameters({ tessedit_pageseg_mode: t.PSM.SINGLE_BLOCK })
    const { data } = await worker.recognize(Buffer.from(bytes))
    const text = data.text.trim().slice(0, 32000)
    check(text, 'no_text', '没有识别到清晰的文字，请放大或裁剪图片')
    return { text, confidence: data.confidence }
  } finally {
    await worker.terminate()
  }
}
