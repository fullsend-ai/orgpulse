interface TextBoxCard {
  badge?: string
  title?: string
  subtitle?: string
  text?: string
}

export interface TextBoxData {
  layout?: string
  tone?: string
  headline?: string
  title?: string
  bullets?: string[]
  cards?: TextBoxCard[]
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function cards(value: unknown): TextBoxCard[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is TextBoxCard => !!item && typeof item === 'object')
}

export default function TextBox({ data }: { data: TextBoxData }) {
  const layout = data.layout === 'cards' ? 'cards' : 'callout'
  const tone = ['info', 'success', 'warning', 'danger'].includes(data.tone || '') ? data.tone : 'info'
  const bulletItems = Array.isArray(data.bullets) ? data.bullets.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []
  const cardItems = cards(data.cards)
  const heading = layout === 'cards' ? text(data.title) : text(data.headline)

  if (!heading && bulletItems.length === 0 && cardItems.length === 0) return null

  return (
    <section className={`text-box text-box--${layout} text-box--${tone}`} aria-label={`${tone} message${heading ? `: ${heading}` : ''}`}>
      {layout === 'cards' ? (
        <>
          {heading && <div className="text-box__title">{heading}</div>}
          <div className="text-box__cards">
            {cardItems.map((card, index) => (
              <article className="text-box__card" key={`${card.title || 'card'}-${index}`}>
                <div className="text-box__card-heading">
                  {text(card.badge) && <span className="text-box__badge">{text(card.badge)}</span>}
                  {text(card.title) && <strong>{text(card.title)}</strong>}
                </div>
                {text(card.subtitle) && <p className="text-box__subtitle">{text(card.subtitle)}</p>}
                {text(card.text) && <p className="text-box__card-text">{text(card.text)}</p>}
              </article>
            ))}
          </div>
        </>
      ) : (
        <>
          {heading && <div className="text-box__headline">{heading}</div>}
          {bulletItems.length > 0 && (
            <ul className="text-box__bullets">
              {bulletItems.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
