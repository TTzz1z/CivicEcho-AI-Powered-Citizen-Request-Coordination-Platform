export function BrandMark({ size = 28, className = '' }: { size?: number; className?: string }) {
  return (
    <img
      src={`${import.meta.env.BASE_URL}civicecho-mark.svg`}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      className={`ce-brand-svg ${className}`.trim()}
    />
  )
}
