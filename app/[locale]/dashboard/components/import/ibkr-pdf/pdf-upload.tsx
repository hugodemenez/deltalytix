"use client"

import React, { useCallback } from 'react'
import { useDropzone } from 'react-dropzone'
import { useI18n } from '@/locales/client'
import { Button } from "@/components/ui/button"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { FileText, Loader2, Upload, X } from 'lucide-react'
import { ScrollArea } from "@/components/ui/scroll-area"

export interface PdfUploadEntry {
  file: File
  /** Undefined while extracting, null if extraction failed. */
  text?: string | null
}

interface PdfUploadProps {
  entries: PdfUploadEntry[]
  setEntries: React.Dispatch<React.SetStateAction<PdfUploadEntry[]>>
  onStart: () => void
  onParseFailure: () => void
}

export default function PdfUpload({
  entries,
  setEntries,
  onStart,
  onParseFailure,
}: PdfUploadProps) {
  const t = useI18n()

  const onDrop = useCallback(async (acceptedFiles: File[]) => {
    const added = acceptedFiles.map((file): PdfUploadEntry => ({ file }))
    if (added.length === 0) return
    onStart()
    setEntries((current) => [...current, ...added])

    for (const entry of added) {
      let text: string | null = null
      try {
        const content = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onerror = () => reject(new Error('Could not read the PDF'))
          reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '')
          reader.readAsDataURL(entry.file)
        })
        const response = await fetch('/api/imports/ibkr/ocr', {
          method: 'POST',
          body: JSON.stringify({
            attachments: [{ name: entry.file.name, type: 'application/pdf', content }],
          }),
          headers: { 'Content-Type': 'application/json' },
        })
        if (!response.ok) throw new Error('PDF extraction failed')
        const data = await response.json()
        if (typeof data.text !== 'string' || !data.text.trim()) throw new Error('Empty PDF text')
        text = data.text
      } catch {
        onParseFailure()
      }
      // A file removed while extraction was running stays removed.
      setEntries((current) => current.map((item) => item === entry ? { ...item, text } : item))
    }
  }, [onStart, onParseFailure, setEntries])

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: {
      'application/pdf': ['.pdf']
    },
    multiple: true
  })

  return (
    <div className="flex flex-col h-full">
      <div className="flex-none space-y-4 mb-4">
        <h2 className="text-xl font-semibold text-center">
          {t('import.upload.title')}
        </h2>
        <p className="text-sm text-muted-foreground text-center">
          {t('import.upload.description')}
        </p>
      </div>

      <div className="flex-none mb-4">
        <div
          {...getRootProps()}
          className={`border-2 border-dashed rounded-lg p-4 text-center cursor-pointer transition-colors
            ${isDragActive ? 'border-primary bg-primary/5' : 'border-muted-foreground/25 hover:border-primary/50'}`}
        >
          <input {...getInputProps()} />
          <div className="space-y-2">
            <Upload className="w-8 h-8 mx-auto text-muted-foreground" />
            <div className="space-y-1">
              <p className="text-sm font-medium">
                {isDragActive ? t('import.upload.dragActive') : t('import.upload.dragInactive')}
              </p>
              <p className="text-xs text-muted-foreground">
                {t('import.upload.supportedFormats')}
              </p>
            </div>
          </div>
        </div>
      </div>

      {entries.some(({ text }) => text === undefined) && (
        <Alert className="mb-4" role="status">
          <Loader2 className="h-4 w-4 animate-spin" />
          <AlertTitle>{t('connectionFallback.ibkrExtracting')}</AlertTitle>
        </Alert>
      )}

      {entries.some(({ text }) => text === null) && (
        <Alert className="mb-4" variant="destructive">
          <AlertDescription>{t('connectionFallback.ibkrReadFailed')}</AlertDescription>
        </Alert>
      )}

      {entries.length > 0 && (
        <div className="flex-1 min-h-0">
          <div className="flex-none mb-2">
            <h3 className="text-sm font-medium">
              {t('import.upload.selectedFiles')}
            </h3>
          </div>
          <ScrollArea className="h-[calc(100%-2rem)] rounded-md border">
            <div className="p-2 space-y-1">
              {entries.map(({ file }, index) => (
                <div
                  key={index}
                  className="flex items-center justify-between p-2 rounded-lg bg-muted/50"
                >
                  <div className="flex items-center space-x-2 min-w-0">
                    <FileText className="w-4 h-4 flex-none text-muted-foreground" />
                    <span className="text-sm truncate">{file.name}</span>
                    <span className="text-xs text-muted-foreground flex-none">
                      ({(file.size / 1024 / 1024).toFixed(2)} MB)
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    type="button"
                    aria-label={t('connectionFallback.ibkrRemoveFile', { name: file.name })}
                    onClick={() => setEntries((current) => current.filter((_, i) => i !== index))}
                    className="h-6 w-6 flex-none"
                  >
                    <X className="h-3 w-3" />
                  </Button>
                </div>
              ))}
            </div>
          </ScrollArea>
        </div>
      )}
    </div>
  )
}
