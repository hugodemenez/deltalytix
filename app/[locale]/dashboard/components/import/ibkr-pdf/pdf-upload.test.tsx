// @vitest-environment happy-dom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PdfProcessing from './pdf-processing'
import PdfUpload, { type PdfUploadEntry } from './pdf-upload'

vi.mock('@/locales/client', () => ({
  useI18n: () => (key: string, values?: { name: string }) => values ? `${key} ${values.name}` : key,
}))

function Upload() {
  const [entries, setEntries] = useState<PdfUploadEntry[]>([])
  return (
    <>
      <PdfUpload entries={entries} setEntries={setEntries} onStart={() => {}} onParseFailure={() => {}} />
      <output>{entries.map(({ text }) => text).join('|')}</output>
    </>
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('IBKR fallback upload', () => {
  it('removes extracted text with its PDF and ignores a response for a removed file', async () => {
    const delayed = Promise.withResolvers<Response>()
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ text: 'first statement' }))
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce(Response.json({ text: 'replacement statement' }))
    vi.stubGlobal('fetch', fetch)

    const { container } = render(<Upload />)
    const input = container.querySelector('input')!
    const upload = (name: string) => {
      fireEvent.change(input, { target: { files: [new File(['pdf'], name, { type: 'application/pdf' })] } })
    }
    const remove = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: `connectionFallback.ibkrRemoveFile ${name}` }))
    }

    upload('first.pdf')
    await screen.findByText('first statement')
    remove('first.pdf')
    expect(screen.queryByText('first statement')).toBeNull()

    upload('removed-while-loading.pdf')
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    remove('removed-while-loading.pdf')
    upload('replacement.pdf')
    await screen.findByText('replacement statement')
    await act(async () => delayed.resolve(Response.json({ text: 'stale statement' })))
    expect(container.querySelector('output')?.textContent).toBe('replacement statement')
  })

  it('shows the localized unsupported-format message without starting trade matching', async () => {
    const fetch = vi.fn(async () => Response.json({
      error: { code: 'unprocessable_entity', message: 'Unsupported IBKR statement.' },
    }, { status: 422 }))
    vi.stubGlobal('fetch', fetch)
    const onFailure = vi.fn()
    const setTrades = vi.fn()
    render(<PdfProcessing
      entries={[{ file: new File([], 'activity.pdf'), text: 'Activity Statement' }]}
      processedTrades={[]}
      setProcessedTrades={setTrades}
      onFailure={onFailure}
      userId="test-user"
    />)
    expect((await screen.findByRole('alert')).textContent).toBe('connectionFallback.ibkrUnsupported')
    expect(fetch).toHaveBeenCalledOnce()
    expect(onFailure).toHaveBeenCalledOnce()
    expect(setTrades).not.toHaveBeenCalled()
  })
})
