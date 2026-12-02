interface TextBoxCard {
  badge?: string
  title?: string
  subtitle?: string
  text?: string
  deepLink?: string
  linkText?: string
}

interface TextBoxLink {
  text?: string
  deepLink?: string
}

export interface TextBoxData {
  layout?: string
  tone?: string
  headline?: string
  title?: string
  bullets?: Array<string | TextBoxLink>
  cards?: TextBoxCard[]
  deepLink?: string
  linkText?: string
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function cards(value: unknown): TextBoxCard[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is TextBoxCard => !!item && typeof item === 'object')
}

function bullets(value: unknown): TextBoxLink[] {
  if (!Array.isArray(value)) return []
  return value.flatMap(item => {
    if (typeof item === 'string' && item.trim()) return [{ text: item }]
    if (item && typeof item === 'object') {
      const link = item as TextBoxLink
      const label = text(link.text)
      if (label) return [{ text: label, ...(isDeepLink(link.deepLink) ? { deepLink: link.deepLink } : {}) }]
    }
    return []
  })
}

export default function TextBox({ data, onDeepLink }: { data: TextBoxData; onDeepLink?: (href: string) => void }) {
  const layout = data.layout === 'cards' ? 'cards' : 'callout'
  const tone = ['info', 'success', 'warning', 'danger'].includes(data.tone || '') ? data.tone : 'info'
  const bulletItems = bullets(data.bullets)
  const cardItems = cards(data.cards)
  const heading = layout === 'cards' ? text(data.title) : text(data.headline)

  if (!heading && bulletItems.length === 0 && cardItems.length === 0 && !isDeepLink(data.deepLink)) return null

  return (
    <section className={`text-box text-box--${layout} text-box--${tone}`} aria-label={`${tone} message${heading ? `: ${heading}` : ''}`}>
      {layout === 'cards' ? (
        <>
          {heading && <div className="text-box__title">{heading}</div>}
          <div className="text-box__cards">
            {cardItems.map((card, index) => {
              const cardTitle = text(card.title)
              const linkLabel = text(card.linkText) || 'View details'
              return (
                <article className="text-box__card" key={`${card.title || 'card'}-${index}`}>
                  <div className="text-box__card-heading">
                    {text(card.badge) && <span className="text-box__badge">{text(card.badge)}</span>}
                    {cardTitle && <strong>{cardTitle}</strong>}
                  </div>
                  {text(card.subtitle) && <p className="text-box__subtitle">{text(card.subtitle)}</p>}
                  {text(card.text) && <p className="text-box__card-text">{text(card.text)}</p>}
                  {isDeepLink(card.deepLink) && onDeepLink && (
                    <button
                      type="button"
                      className="text-box__deep-link"
                      aria-label={cardTitle ? `${linkLabel}: ${cardTitle}` : linkLabel}
                      onClick={() => onDeepLink(card.deepLink!)}
                    >
                      {linkLabel}
                    </button>
                  )}
                </article>
              )
            })}
          </div>
        </>
      ) : (
        <>
          {heading && <div className="text-box__headline">{heading}</div>}
          {bulletItems.length > 0 && (
            <ul className="text-box__bullets">
              {bulletItems.map((item, index) => (
                <li key={`${item.text}-${index}`}>
                  {item.deepLink && onDeepLink
                    ? <button type="button" className="text-box__deep-link" onClick={() => onDeepLink(item.deepLink!)}>{item.text}</button>
                    : item.text}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {isDeepLink(data.deepLink) && onDeepLink && (
        <button
          type="button"
          className="text-box__deep-link"
          aria-label={heading ? `${text(data.linkText) || 'View details'}: ${heading}` : text(data.linkText) || 'View details'}
          onClick={() => onDeepLink(data.deepLink!)}
        >
          {text(data.linkText) || 'View details'}
        </button>
      )}
    </section>
  )
}
import { isDeepLink } from './deepLink'
