import { ServiceItem } from './service.model';

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Topic bodies are rich text (HTML) now; older topics hold plain text, so wrap those lines in paragraphs. */
export function academyHtml(description?: string): string {
  const text = String(description || '').trim();
  if (!text) return '';
  if (text.startsWith('<')) return text;
  return text
    .split(/\r?\n/)
    .map((line) => `<p>${escapeHtml(line.trim())}</p>`)
    .join('');
}

/** Plain-text preview for the topic cards and search: tags removed, entities decoded, whitespace collapsed. */
export function academySummary(html: string, max = 240): string {
  const text = html
    .replace(/<\/(p|li|h[1-6]|div|blockquote)>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

/**
 * Academy topics: only Admin sees drafts. Topics saved before the publish switch existed have no
 * `options.published`, so they stay visible. `category` holds an academy_category id; `categoryName` is its label.
 * `html` is the full body (text, bullets, photos) and `summary` the short plain-text preview.
 */
export async function shapeAcademyTopics<T extends { category: string; options: any; description?: string }>(rows: T[], isAdmin: boolean) {
  const cats = await ServiceItem.find({ type: 'academy_category' }).select('name').lean();
  const names = new Map(cats.map((c: any) => [String(c._id), c.name as string]));
  return rows
    .map((r) => {
      const html = academyHtml(r.description);
      return { ...r, html, summary: academySummary(html), published: r.options?.published !== false, categoryName: names.get(r.category) || '' };
    })
    .filter((r) => isAdmin || r.published);
}
