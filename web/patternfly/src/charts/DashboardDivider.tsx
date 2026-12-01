interface DashboardDividerProps {
  text: string
  description?: string
}

export default function DashboardDivider({ text, description }: DashboardDividerProps) {
  return (
    <section className="dashboard-divider" aria-label={text}>
      <div className="dashboard-divider__line" />
      <div className="dashboard-divider__content">
        <h2>{text}</h2>
        {description && <p>{description}</p>}
      </div>
      <div className="dashboard-divider__line" />
    </section>
  )
}
