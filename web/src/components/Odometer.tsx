export function Odometer({
  value,
  className = '',
}: {
  value: string
  className?: string
  flashTrigger?: number
}) {
  return (
    <span className={`odometer odometer-static ${className}`} aria-label={value}>
      {value}
    </span>
  )
}
