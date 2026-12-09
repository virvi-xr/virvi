'use client'

import { useEffect, useRef, useState } from 'react'
import { LOCALE_INFO, LOCALE_LIST, type VirviLocale } from '@virvixr/shared'
import { useI18n } from '@/lib/i18n/context'

export interface LanguagePickerProps {
  /** Compact inline ghost trigger for footers, banners, and sign-in bars. */
  compact?: boolean
  /** Visual variant: 'footer' blends flush into the dashboard sidebar footer; 'compact' is an inline pill; 'default' is a full form field. */
  variant?: 'default' | 'compact' | 'footer'
  /** Popover open direction. Defaults to 'up' for footer, 'down' otherwise. */
  placement?: 'up' | 'down'
  /** Horizontal alignment of the floating menu relative to the trigger. */
  align?: 'left' | 'right'
  id?: string
  onSaved?: () => void
}

/**
 * Crisp inline SVG flags (16×12) for the 9 supported locales.
 * Uses vector SVG instead of regional-indicator emoji so flags render identically on Windows, macOS, Linux, and mobile.
 */
export function LocaleFlag({ locale, className = '' }: { locale: VirviLocale; className?: string }) {
  const shared = `inline-block h-3 w-4 shrink-0 rounded-[2px] ring-1 ring-white/15 ${className}`

  switch (locale) {
    case 'en':
      return (
        <svg viewBox="0 0 24 18" className={shared} aria-hidden="true">
          <rect width="24" height="18" fill="#B22234" />
          <path d="M0 2.77h24M0 5.54h24M0 8.31h24M0 11.08h24M0 13.85h24M0 16.62h24" stroke="#FFFFFF" strokeWidth="1.38" />
          <rect width="10.5" height="9.7" fill="#3C3B6E" />
          <g fill="#FFFFFF">
            <circle cx="2" cy="2" r="0.65" />
            <circle cx="4.5" cy="2" r="0.65" />
            <circle cx="7" cy="2" r="0.65" />
            <circle cx="9" cy="2" r="0.65" />
            <circle cx="3.25" cy="4" r="0.65" />
            <circle cx="5.75" cy="4" r="0.65" />
            <circle cx="8" cy="4" r="0.65" />
            <circle cx="2" cy="6" r="0.65" />
            <circle cx="4.5" cy="6" r="0.65" />
            <circle cx="7" cy="6" r="0.65" />
            <circle cx="9" cy="6" r="0.65" />
            <circle cx="3.25" cy="8" r="0.65" />
            <circle cx="5.75" cy="8" r="0.65" />
            <circle cx="8" cy="8" r="0.65" />
          </g>
        </svg>
      )
    case 'es':
      return (
        <svg viewBox="0 0 24 18" className={shared} aria-hidden="true">
          <rect width="24" height="18" fill="#AA151B" />
          <rect y="4.5" width="24" height="9" fill="#F1BF00" />
          <rect x="5" y="7" width="2.4" height="4" rx="0.6" fill="#AA151B" opacity="0.85" />
        </svg>
      )
    case 'ja':
      return (
        <svg viewBox="0 0 24 18" className={shared} aria-hidden="true">
          <rect width="24" height="18" fill="#FFFFFF" />
          <circle cx="12" cy="9" r="4.8" fill="#BC002D" />
        </svg>
      )
    case 'pt-BR':
      return (
        <svg viewBox="0 0 24 18" className={shared} aria-hidden="true">
          <rect width="24" height="18" fill="#009C3B" />
          <polygon points="12,2.2 21.5,9 12,15.8 2.5,9" fill="#FFDF00" />
          <circle cx="12" cy="9" r="3.6" fill="#002776" />
          <path d="M8.7 8.4c2.1-.6 4.7-.1 6.6 1.1" stroke="#FFFFFF" strokeWidth="0.9" fill="none" />
        </svg>
      )
    case 'ko':
      return (
        <svg viewBox="0 0 24 18" className={shared} aria-hidden="true">
          <rect width="24" height="18" fill="#FFFFFF" />
          <circle cx="12" cy="9" r="4.2" fill="#CD2E3A" />
          <path d="M7.8 9a4.2 4.2 0 0 0 8.4 0 2.1 2.1 0 0 1-4.2 0 2.1 2.1 0 0 0-4.2 0Z" fill="#0047A0" />
          <g stroke="#111827" strokeWidth="0.95" strokeLinecap="round">
            <line x1="3.4" y1="5.2" x2="5.6" y2="3" />
            <line x1="4.4" y1="6.2" x2="6.6" y2="4" />
            <line x1="18.4" y1="3" x2="20.6" y2="5.2" />
            <line x1="17.4" y1="4" x2="19.6" y2="6.2" />
            <line x1="3.4" y1="12.8" x2="5.6" y2="15" />
            <line x1="4.4" y1="11.8" x2="6.6" y2="14" />
            <line x1="18.4" y1="15" x2="20.6" y2="12.8" />
            <line x1="17.4" y1="14" x2="19.6" y2="11.8" />
          </g>
        </svg>
      )
    case 'zh-CN':
      return (
        <svg viewBox="0 0 24 18" className={shared} aria-hidden="true">
          <rect width="24" height="18" fill="#DE2910" />
          <polygon points="5.2,2.8 5.9,4.9 8.1,4.9 6.3,6.2 7,8.3 5.2,7 3.4,8.3 4.1,6.2 2.3,4.9 4.5,4.9" fill="#FFDE00" />
          <g fill="#FFDE00">
            <circle cx="9.6" cy="2.6" r="0.7" />
            <circle cx="10.9" cy="4.3" r="0.7" />
            <circle cx="10.9" cy="6.5" r="0.7" />
            <circle cx="9.6" cy="8.2" r="0.7" />
          </g>
        </svg>
      )
    case 'ru':
      return (
        <svg viewBox="0 0 24 18" className={shared} aria-hidden="true">
          <rect width="24" height="6" fill="#FFFFFF" />
          <rect y="6" width="24" height="6" fill="#0039A6" />
          <rect y="12" width="24" height="6" fill="#D52B1E" />
        </svg>
      )
    case 'fr':
      return (
        <svg viewBox="0 0 24 18" className={shared} aria-hidden="true">
          <rect width="8" height="18" fill="#002395" />
          <rect x="8" width="8" height="18" fill="#FFFFFF" />
          <rect x="16" width="8" height="18" fill="#ED2939" />
        </svg>
      )
    case 'de':
      return (
        <svg viewBox="0 0 24 18" className={shared} aria-hidden="true">
          <rect width="24" height="6" fill="#111111" />
          <rect y="6" width="24" height="6" fill="#DD0000" />
          <rect y="12" width="24" height="6" fill="#FFCE00" />
        </svg>
      )
  }
}

function GlobeTinyIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" className="h-3.5 w-3.5 shrink-0 text-gray-400" aria-hidden="true">
      <circle cx="8" cy="8" r="6" />
      <path d="M2.5 8h11M8 2a8.5 8.5 0 0 1 0 12M8 2a8.5 8.5 0 0 0 0 12" />
    </svg>
  )
}

function ChevronIcon({ open, up }: { open: boolean; up: boolean }) {
  const rotated = up ? !open : open
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`h-3.5 w-3.5 shrink-0 text-gray-500 transition-transform duration-150 ${rotated ? 'rotate-180' : ''}`}
      aria-hidden="true"
    >
      <path d="M4.5 6.25 8 9.75l3.5-3.5" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true">
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
    </svg>
  )
}

type OptionValue = 'auto' | VirviLocale

/**
 * Accessible 9-language selector with inline vector flags and native script names.
 * Seamlessly adapts to sidebar menu footers, landing/auth bars, and the Settings form.
 */
export function LanguagePicker({
  compact = false,
  variant,
  placement,
  align,
  id = 'virvi-language-select',
  onSaved,
}: LanguagePickerProps) {
  const { locale, preference, browserLocale, setLocale, t } = useI18n()
  const resolvedVariant = variant ?? (compact ? 'compact' : 'default')
  const resolvedPlacement = placement ?? (resolvedVariant === 'footer' ? 'up' : 'down')
  const resolvedAlign = align ?? (resolvedVariant === 'compact' ? 'right' : 'left')

  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])

  const options: OptionValue[] = ['auto', ...LOCALE_LIST.map((l) => l.code)]
  const selectedValue: OptionValue = preference ?? 'auto'
  const activeLocaleInfo = LOCALE_INFO[locale]
  const browserLocaleInfo = LOCALE_INFO[browserLocale]
  const listboxId = `${id}-listbox`

  const selectValue = (val: OptionValue) => {
    const next = val === 'auto' ? null : val
    setOpen(false)
    triggerRef.current?.focus()
    setLocale(next)
      .then(() => onSaved?.())
      .catch(() => {})
  }

  useEffect(() => {
    if (!open) return
    const idx = Math.max(0, options.indexOf(selectedValue))
    setActiveIndex(idx)
    requestAnimationFrame(() => optionRefs.current[idx]?.focus())

    const onMouseDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const handleListKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      const next = (activeIndex + 1) % options.length
      setActiveIndex(next)
      optionRefs.current[next]?.focus()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const next = (activeIndex - 1 + options.length) % options.length
      setActiveIndex(next)
      optionRefs.current[next]?.focus()
    } else if (e.key === 'Home') {
      e.preventDefault()
      setActiveIndex(0)
      optionRefs.current[0]?.focus()
    } else if (e.key === 'End') {
      e.preventDefault()
      const last = options.length - 1
      setActiveIndex(last)
      optionRefs.current[last]?.focus()
    } else if (e.key === 'Tab') {
      setOpen(false)
    }
  }

  const triggerClass =
    resolvedVariant === 'footer'
      ? '-mx-1.5 flex w-[calc(100%+0.75rem)] items-center justify-between gap-2 rounded-md px-1.5 py-1 text-xs text-gray-400 outline-none transition-colors hover:bg-white/[0.05] hover:text-white focus-visible:ring-1 focus-visible:ring-blue-400/70'
      : resolvedVariant === 'compact'
        ? 'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-gray-400 outline-none transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:ring-1 focus-visible:ring-blue-400/70'
        : 'flex w-full max-w-sm items-center justify-between gap-2 rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none transition-colors hover:border-gray-700 focus-visible:border-blue-400'

  const menuPositionClass =
    resolvedPlacement === 'up'
      ? 'bottom-full mb-1.5'
      : 'top-full mt-1.5'

  const menuAlignClass =
    resolvedVariant === 'footer'
      ? 'left-0 right-0'
      : resolvedVariant === 'default'
        ? 'left-0 w-full max-w-sm'
        : resolvedAlign === 'right'
          ? 'right-0 w-56'
          : 'left-0 w-56'

  return (
    <div
      ref={rootRef}
      className={
        resolvedVariant === 'default'
          ? 'relative flex flex-col gap-1.5'
          : resolvedVariant === 'footer'
            ? 'relative w-full'
            : 'relative inline-flex items-center'
      }
    >
      {resolvedVariant === 'default' && (
        <span id={`${id}-label`} className="text-xs font-medium text-gray-400">
          {t('language.label')}
        </span>
      )}

      <button
        ref={triggerRef}
        id={id}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={t('language.label')}
        onClick={() => setOpen((v) => !v)}
        className={triggerClass}
      >
        <span className="flex min-w-0 items-center gap-2">
          <LocaleFlag locale={locale} />
          <span className="truncate font-medium text-gray-200">{activeLocaleInfo.nativeName}</span>
          {preference === null && (
            <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-normal leading-none text-gray-400">
              {t('language.autoShort')}
            </span>
          )}
        </span>
        <ChevronIcon open={open} up={resolvedPlacement === 'up'} />
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={t('language.label')}
          onKeyDown={handleListKeyDown}
          className={`absolute z-50 ${menuPositionClass} ${menuAlignClass} max-h-72 overflow-y-auto rounded-lg border border-gray-800 bg-gray-950/95 p-1 shadow-2xl backdrop-blur-md`}
        >
          {/* Auto (browser default) */}
          <button
            ref={(el) => {
              optionRefs.current[0] = el
            }}
            type="button"
            role="option"
            aria-selected={selectedValue === 'auto'}
            onClick={() => selectValue('auto')}
            onMouseEnter={() => setActiveIndex(0)}
            className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors outline-none focus:bg-white/[0.08] ${
              selectedValue === 'auto'
                ? 'bg-white/[0.07] text-white'
                : 'text-gray-300 hover:bg-white/[0.05] hover:text-white'
            }`}
          >
            <span className="flex min-w-0 items-center gap-2">
              <GlobeTinyIcon />
              <span className="truncate font-medium">{t('language.autoShort')}</span>
              <span className="truncate text-[11px] text-gray-500">({browserLocaleInfo.nativeName})</span>
            </span>
            {selectedValue === 'auto' && <CheckIcon />}
          </button>

          <div className="my-1 border-t border-gray-800/80" role="separator" />

          {/* 9 supported languages */}
          {LOCALE_LIST.map((info, idx) => {
            const optionIdx = idx + 1
            const isSelected = selectedValue === info.code
            return (
              <button
                key={info.code}
                ref={(el) => {
                  optionRefs.current[optionIdx] = el
                }}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => selectValue(info.code)}
                onMouseEnter={() => setActiveIndex(optionIdx)}
                className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors outline-none focus:bg-white/[0.08] ${
                  isSelected
                    ? 'bg-white/[0.07] text-white'
                    : 'text-gray-300 hover:bg-white/[0.05] hover:text-white'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <LocaleFlag locale={info.code} />
                  <span className="truncate font-medium">{info.nativeName}</span>
                  {info.nativeName !== info.englishName && (
                    <span className="truncate text-[11px] text-gray-500">{info.englishName}</span>
                  )}
                </span>
                {isSelected && <CheckIcon />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
