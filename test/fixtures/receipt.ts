import { createCanvas } from '@napi-rs/canvas'
/** Only the rasterized pixels, not the label, reach the host. */
export function receipt(code = '3718') {
  const canvas = createCanvas(600, 180)
  const paint = canvas.getContext('2d')
  paint.fillStyle = '#fff'
  paint.fillRect(0, 0, 600, 180)
  paint.fillStyle = '#171d2c'
  paint.font = 'bold 72px Arial, sans-serif'
  paint.fillText('PO ' + code, 65, 114)
  return canvas.toBuffer('image/png')
}
