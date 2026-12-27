import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { Modal } from '@/presentation/components/common/Modal'
import '@/presentation/i18n/config'

async function renderModal() {
  const onClose = vi.fn()
  const view = render(
    <Modal labelledBy="title" onClose={onClose}>
      <h2 id="title">Privacy</h2>
      <p>content</p>
    </Modal>,
    { wrapper: StrictMode },
  )
  await act(async () => {})
  return { onClose, dialog: screen.getByRole<HTMLDialogElement>('dialog'), ...view }
}

describe('Modal', () => {
  it('opens as a modal dialog named after its label', async () => {
    const { onClose, dialog } = await renderModal()

    expect(dialog).toHaveAccessibleName('Privacy')
    expect(dialog.open).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('tells its owner when the browser closes it, as Escape does', async () => {
    const { onClose, dialog } = await renderModal()

    await act(async () => dialog.close())

    expect(onClose).toHaveBeenCalledOnce()
  })

  it('closes from the button and the backdrop, not from its content', async () => {
    const { onClose, dialog } = await renderModal()

    await userEvent.click(screen.getByText('content'))
    expect(onClose).not.toHaveBeenCalled()

    await userEvent.click(dialog)
    expect(onClose).toHaveBeenCalledTimes(1)

    await userEvent.click(screen.getByRole('button'))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('closes the dialog before leaving the page, so the focus goes back', async () => {
    const { dialog, unmount } = await renderModal()

    unmount()

    expect(dialog.open).toBe(false)
  })
})
