// The horizontal Tango logo, from brand/kit-embrace/tango-horizontal-color.svg. One t and the
// wordmark follow the theme (--tg-brand-ink), the other t is always vermilion
// (--tg-brand-vermilion). Only for large sizes; the title bar has the small `LogoMark`.
export function Logo({ className }: { className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 920 256" role="img" aria-label="Tango" className={className}>
      <path className="fill-tg-brand-ink" d="M58 20L102 20L102 132C102 143.05 110.95 152 122 152L143 152L143 196L122 196C86.65 196 58 167.35 58 132L58 104L20 104L20 60L58 60Z" />
      <path className="fill-tg-brand-vermilion" d="M198 236L154 236L154 124C154 112.95 145.05 104 134 104L113 104L113 60L134 60C169.35 60 198 88.65 198 124L198 152L236 152L236 196L198 196Z" />
      <path className="fill-tg-brand-ink" fillRule="evenodd" transform="translate(276 0)" d="M22 20H52V60H86V87H52V151Q52 169 70 169H86V196H66Q22 196 22 152V87H0V60H22ZM156 60L214 60L214 196L156 196C126.18 196 102 171.82 102 142L102 114C102 84.18 126.18 60 156 60ZM158 87L158 87C172.36 87 184 98.64 184 113L184 143C184 157.36 172.36 169 158 169L158 169C143.64 169 132 157.36 132 143L132 113C132 98.64 143.64 87 158 87ZM240 60H298C327.82 60 352 84.18 352 114V196H322V113Q322 87 296 87H270V196H240ZM428 60H486V210C486 228.78 470.78 244 452 244H384V217H447Q456 217 456 208V196H428C398.18 196 374 171.82 374 142V114C374 84.18 398.18 60 428 60ZM430 87L430 87C444.36 87 456 98.64 456 113L456 143C456 157.36 444.36 169 430 169L430 169C415.64 169 404 157.36 404 143L404 113C404 98.64 415.64 87 430 87ZM566 60L566 60C598.03 60 624 85.97 624 118L624 138C624 170.03 598.03 196 566 196L566 196C533.97 196 508 170.03 508 138L508 118C508 85.97 533.97 60 566 60ZM566 87L566 87C581.46 87 594 99.54 594 115L594 141C594 156.46 581.46 169 566 169L566 169C550.54 169 538 156.46 538 141L538 115C538 99.54 550.54 87 566 87Z" />
    </svg>
  )
}

// The symbol alone at small sizes (the title bar): the kit's favicon cut, with a wider gap
// (brand/kit-embrace/favicon.svg).
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" aria-hidden className={className}>
      <path className="fill-tg-brand-ink" d="M48 16L96 16L96 144C96 152.84 103.16 160 112 160L144 160L144 208L112 208C76.65 208 48 179.35 48 144L48 96L16 96L16 48L48 48Z" />
      <path className="fill-tg-brand-vermilion" d="M208 240L160 240L160 112C160 103.16 152.84 96 144 96L112 96L112 48L144 48C179.35 48 208 76.65 208 112L208 160L240 160L240 208L208 208Z" />
    </svg>
  )
}
