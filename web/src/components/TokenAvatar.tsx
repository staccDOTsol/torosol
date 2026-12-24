import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { CHAIN, LINKS } from '../lib/constants'

const OG_BANNER_RE = /(?:^|\/)(?:og-torosol\.png|api\/og\/)/i

export function sanitizeAvatarImageUrl(rawUrl: string | undefined | null, mint?: string): string {
  const trimmed = String(rawUrl ?? '').trim()
  if (trimmed && !OG_BANNER_RE.test(trimmed)) {
    if (
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('/api/img/') ||
      trimmed.startsWith('/api/media/') ||
      (/^\/api\/token-icon\/[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trimmed) && (!mint || trimmed === `/api/token-icon/${mint}`)) ||
      trimmed.startsWith('blob:')
    ) {
      return trimmed
    }
  }
  if (mint === CHAIN.TORO_MINT) {
    return LINKS.TOKEN_IMAGE
  }
  return ''
}

export interface TokenAvatarProps {
  src?: string | null
  mint?: string
  symbol: string
  name?: string
  accentColor?: string
  className?: string
  enlargeable?: boolean
  loading?: 'eager' | 'lazy'
}

export function TokenAvatar({
  src,
  mint,
  symbol,
  name,
  accentColor = '#ffb800',
  className = 'd4-avatar-xs',
  enlargeable = false,
  loading = 'lazy',
}: TokenAvatarProps) {
  const safeSrc = sanitizeAvatarImageUrl(src, mint)
  const [failed, setFailed] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [safeSrc])

  useEffect(() => {
    if (!lightboxOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setLightboxOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [lightboxOpen])

  const showImg = Boolean(safeSrc) && !failed
  const monogram = (symbol || 'TK').slice(0, 3).toUpperCase()

  if (!showImg) {
    return (
      <div
        className={`${className} d4-avatar-monogram`}
        style={{ background: `linear-gradient(135deg, ${accentColor}, #ffb800)` }}
        aria-hidden="true"
      >
        {monogram}
      </div>
    )
  }

  if (!enlargeable) {
    return (
      <div className={className}>
        <img
          src={safeSrc}
          alt={symbol}
          loading={loading}
          onError={() => setFailed(true)}
        />
      </div>
    )
  }

  return (
    <>
      <button
        type="button"
        className={`${className} d4-avatar-zoom-btn`}
        aria-label="Enlarge token image"
        title={`Enlarge ${symbol} image`}
        onClick={(e) => {
          e.stopPropagation()
          setLightboxOpen(true)
        }}
      >
        <img
          src={safeSrc}
          alt={symbol}
          loading={loading}
          onError={() => setFailed(true)}
        />
      </button>

      {lightboxOpen && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="d4-lightbox-backdrop"
              role="dialog"
              aria-modal="true"
              aria-label={`${symbol} full size image`}
              onClick={() => setLightboxOpen(false)}
            >
              <div
                className="d4-lightbox-panel"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  className="d4-lightbox-close"
                  aria-label="Close enlarged image"
                  onClick={() => setLightboxOpen(false)}
                >
                  <X size={18} />
                </button>
                <img
                  src={safeSrc}
                  alt={name ? `${name} (${symbol})` : symbol}
                  className="d4-lightbox-img"
                />
                <div className="d4-lightbox-caption">
                  <strong>{symbol}</strong>
                  {name && name !== symbol && <span>{name}</span>}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
