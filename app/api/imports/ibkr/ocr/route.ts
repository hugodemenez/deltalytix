import PDFParser, { type Output } from 'pdf2json'
import { jsonError } from '@/lib/api/json-error'

export const maxDuration = 60

function extractTextFromPdf(pdfBuffer: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const parser = new PDFParser()
    parser.once('pdfParser_dataError', reject)
    parser.once('pdfParser_dataReady', (data: Output) => {
      try {
        const pages = data.Pages.map((page) =>
          page.Texts.flatMap((text) => text.R.map((run) => decodeURIComponent(run.T))).join(' '),
        )
        resolve(pages.join('\n').trim())
      } catch (error) {
        reject(error)
      }
    })
    parser.parseBuffer(pdfBuffer)
  })
}

export async function POST(request: Request) {
  const json = await request.json().catch(() => null)
  const attachment = json?.attachments?.[0]
  if (attachment?.type !== 'application/pdf' || typeof attachment.content !== 'string' || !attachment.content) {
    return jsonError({
      code: 'bad_request',
      message: 'A PDF attachment is required.',
      hint: 'Send a base64-encoded PDF in attachments.',
      request,
    })
  }

  try {
    const text = await extractTextFromPdf(Buffer.from(attachment.content, 'base64'))
    if (text) return Response.json({ text })
  } catch {
    // Parser failures can contain snippets of the input PDF.
  }

  console.warn('[IBKR] PDF text extraction failed', { status: 422, errorCode: 'PDF_TEXT_UNREADABLE' })
  return jsonError({
    code: 'unprocessable_entity',
    message: 'Could not extract text from the PDF.',
    hint: 'Upload an unlocked, text-based IBKR Trade Confirmation Report.',
    request,
  })
}
