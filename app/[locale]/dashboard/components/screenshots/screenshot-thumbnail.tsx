'use client'

import type { ComponentProps } from 'react'
import Image from 'next/image'
import type { ScreenshotThumbnailSource } from '@/lib/trade-screenshots'

type ScreenshotThumbnailProps = Pick<
  ComponentProps<typeof Image>,
  'alt' | 'sizes' | 'loading' | 'fetchPriority' | 'className' | 'onLoad' | 'onError'
> & {
  thumbnail: ScreenshotThumbnailSource
}

export function ScreenshotThumbnail({ thumbnail, alt, className, ...props }: ScreenshotThumbnailProps) {
  if (thumbnail.kind !== 'optimized') {
    // Let the browser load signed URLs and authenticated variants directly.
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        {...props}
        alt={alt}
        src={thumbnail.src}
        srcSet={thumbnail.kind === 'inline' ? thumbnail.srcSet : undefined}
        className={`absolute inset-0 size-full ${className ?? ''}`}
      />
    )
  }

  return <Image {...props} alt={alt} src={thumbnail.src} className={className} fill />
}
