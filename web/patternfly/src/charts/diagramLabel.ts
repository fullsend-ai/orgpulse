export function cleanDiagramLabel(label: string | null | undefined): string | undefined {
  return label
    ? label.replace(/<a\b[^>]*>.*?<\/a>/gi, '').replace(/<img\b[^>]*\/?>/gi, '').replace(/\s+\(averages\)/gi, '').trim()
    : undefined
}
