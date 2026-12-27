import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

/** Open for as long as it is mounted. */
export function Modal({
  onClose,
  labelledBy,
  children,
}: {
  onClose: () => void
  labelledBy: string
  children: ReactNode
}) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)

  // The browser gives the focus back only if the dialog closes before leaving the page.
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape does the same from the keyboard
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      className="fixed inset-0 h-full max-h-none w-full max-w-none items-center justify-center bg-ink/30 p-4 text-inherit backdrop-blur-sm backdrop:bg-transparent open:flex"
      onClose={(e) => {
        // StrictMode closes and reopens it on mount, and the event arrives after that.
        if (!e.currentTarget.open) onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="animate-gentle-rise flex max-h-[90vh] w-full max-w-md flex-col overflow-y-auto rounded-[2rem] bg-surface p-6 shadow-[0_24px_60px_-24px_rgba(31,45,44,0.4)]">
        <div className="-mx-6 -mt-6 mb-1 flex justify-end px-4 pt-3">
          <button
            type="button"
            aria-label={t('common.close')}
            className="rounded-full px-2 text-2xl leading-none text-ink-faint transition-colors hover:text-ink-soft"
            onClick={onClose}
          >
            &times;
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
