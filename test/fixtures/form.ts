// A small, independently generated AcroForm. The two widgets named "reference"
// are different field dictionaries. Option display strings are not export IDs.
export function formFixture(variant?: (object: string, id: number) => string) {
  const stream = (s: string, props = '') =>
    '<< ' + props + ' /Length ' + Buffer.byteLength(s, 'latin1') + ' >>\nstream\n' + s + '\nendstream'
  const base =
    '/Type /Annot /Subtype /Widget /F 4 /DA (/Helv 13 Tf 0 g) /MK << /BC [0.5] /BG [1] >> /BS << /W 1 /S /S >>'
  const page = (contents: number, widgets: number[]) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 432 570] /Resources << /Font << /Helv 3 0 R >> >> /Contents ${contents} 0 R /Annots [${widgets.map((x) => x + ' 0 R').join(' ')}] >>`
  const text = (y: number, size: number, label: string, x = 38) =>
    `BT /Helv ${size} Tf ${x} ${y} Td (${label}) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>',
    '<< /Type /Pages /Kids [5 0 R 6 0 R] /Count 2 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Fields [9 0 R 10 0 R 11 0 R 12 0 R 13 0 R 14 0 R] /DR << /Font << /Helv 3 0 R >> >> /DA (/Helv 13 Tf 0 g) >>',
    page(7, [9, 10, 11, 12, 13]),
    page(8, [14]),
    stream(
      [
        '0.07 0.19 0.28 rg 0 484 432 86 re f 1 1 1 rg',
        text(522, 22, 'Exhibitor registration'),
        text(502, 10, 'HARBOR ART FAIR     /     2027'),
        '0.07 0.19 0.28 rg',
        text(444, 12, 'Reference'),
        text(378, 12, 'Region'),
        text(313, 12, 'Workshop'),
        text(190, 12, 'I need a power outlet', 70),
        text(140, 12, 'Reservation ID'),
        '0.8 G 38 66 m 392 66 l S',
        text(42, 10, 'Contact the coordinator before changing this booking.'),
        text(42, 10, '1 / 2', 372),
      ].join('\n'),
    ),
    stream(
      [
        text(510, 22, 'Coordinator record'),
        text(445, 12, 'Reference'),
        text(42, 10, '2 / 2', 372),
      ].join('\n'),
    ),
    `<< ${base} /FT /Tx /T (reference) /TU (Exhibitor reference) /MaxLen 40 /Rect [38 405 392 434] /V (ORIGINAL) /P 5 0 R >>`,
    `<< ${base} /FT /Ch /T (region) /Ff 131072 /Rect [38 340 392 368] /Opt [[(S) (South)] [(E) (East)] [(W) (West)]] /V (S) /I [0] /P 5 0 R >>`,
    `<< ${base} /FT /Ch /T (workshop) /Rect [38 234 392 304] /Opt [[(wk_a) (Glass)] [(wk_b) (Printmaking)] [(wk_c) (Painting)]] /V (wk_a) /I [0] /P 5 0 R >>`,
    `<< ${base} /FT /Btn /T (power) /TU (Power outlet) /Rect [38 184 58 204] /V /Off /AS /Off /AP << /N << /Off 15 0 R /On 16 0 R >> >> /P 5 0 R >>`,
    `<< ${base} /FT /Tx /T (ticket) /Ff 1 /Rect [38 100 392 130] /V (KEEP-37) /P 5 0 R >>`,
    `<< ${base} /FT /Tx /T (reference) /Rect [38 405 392 434] /V (SECOND) /P 6 0 R >>`,
    ...['', '2 w 4 10 m 8 6 l 16 15 l S'].map((mark) =>
      stream(
        '0 G 1 1 18 18 re S ' + mark,
        '/Type /XObject /Subtype /Form /BBox [0 0 20 20] /Resources <<>>',
      ),
    ),
  ]
  let pdf = '%PDF-1.7\n%\xE2\xE3\xCF\xD3\n'
  const offsets = objects.map((object, i) => {
    object = variant?.(object, i + 1) ?? object
    const pos = pdf.length
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`
    return String(pos).padStart(10, '0') + ' 00000 n \n'
  })
  const at = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}
