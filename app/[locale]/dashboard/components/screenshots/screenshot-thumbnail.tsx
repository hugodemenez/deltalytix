'use client'

import type { ComponentProps } from 'react'
import Image from 'next/image'
import type { ScreenshotThumbnailSource } from '@/lib/trade-screenshots'

type ScreenshotThumbnailProps = Pick<
  ComponentProps<typeof Image>,
  'alt' | 'sizes' | 'loading' | 'className' | 'onLoad' | 'onError'
> & {
  thumbnail: ScreenshotThumbnailSource
}

export function ScreenshotThumbnail({ thumbnail, alt, className, ...props }: ScreenshotThumbnailProps) {
  if (thumbnail.kind === 'inline') {
    // The browser selects a width from our authenticated route, without the Next optimizer.
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        {...props}
        alt={alt}
        src={thumbnail.src}
        srcSet={thumbnail.srcSet}
        className={`absolute inset-0 size-full ${className ?? ''}`}
      />
    )
  }

  return <Image {...props} alt={alt} src={thumbnail.src} className={className} fill unoptimized={thumbnail.kind === 'original'} />
}
